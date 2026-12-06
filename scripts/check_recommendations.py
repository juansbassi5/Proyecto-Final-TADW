"""Read-only HTTP checks and local latency sample through nginx + gateway."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
from pathlib import Path
import statistics
import time
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://localhost:8080")
    parser.add_argument("--output", default="docs/recommender-validation.json")
    args = parser.parse_args()

    def get(path, expected=200):
        start = time.perf_counter()
        try:
            response = urllib.request.urlopen(args.base + path, timeout=5)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            assert response.status == expected, (path, response.status)
            body = json.load(response)
        return body, (time.perf_counter() - start) * 1000

    status, _ = get("/api/status")
    assert status["ready"], status
    for path in ("/api/users/usr_0000/recommendations", "/api/users/usr_2001/recommendations",
                 "/api/users/usr_0001/recommendations?limit=25", "/api/users/usr_0001/recommendations?limit[]=2",
                 "/api/movies/not-an-id/similar", "/api/status?unknown=1"):
        get(path, 400)
    get("/api/movies/000000000000000000000000/similar", 404)
    catalog, _ = get("/api/movies?limit=100")
    paths = []
    for index, movie in enumerate(catalog["items"], 1):
        paths.extend([f'/api/movies/{movie["_id"]}/similar?limit=12',
                      f'/api/users/usr_{index:04}/recommendations?limit=12'])

    def measure(path):
        body, elapsed = get(path)
        ids = [m["_id"] for m in body["items"]]
        assert len(ids) <= 12 and len(ids) == len(set(ids)), path
        if "movieId" in body:
            assert body["movieId"] not in ids
        assert all(m.get("reason") for m in body["items"]), path
        return elapsed

    # A short warmup precedes the measured mixed workload.
    for path in paths[:6]:
        measure(path)
    with ThreadPoolExecutor(max_workers=5) as executor:
        elapsed = sorted(executor.map(measure, paths))
    report = {"measuredAt": datetime.now(timezone.utc).isoformat(), "base": args.base,
              "scope": "Local HTTP via nginx and Node gateway; excludes poster downloads and cold initialization",
              "requests": len(elapsed), "concurrency": 5, "modelStatus": status,
              "latencyMs": {"median": round(statistics.median(elapsed), 2),
                            "p95": round(elapsed[math.ceil(.95 * len(elapsed)) - 1], 2),
                            "p99": round(elapsed[math.ceil(.99 * len(elapsed)) - 1], 2),
                            "max": round(max(elapsed), 2)},
              "checks": ["valid user bounds", "invalid parameters rejected", "missing movie 404",
                         "no duplicates", "similar excludes reference", "nonempty explanations"]}
    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    Path(args.output).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if report["latencyMs"]["p95"] >= 100:
        raise SystemExit("p95 did not meet the local 100 ms target")


if __name__ == "__main__":
    main()
