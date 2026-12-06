"""Extrae solo binario y bibliotecas CPU de la distribución oficial versionada."""
import sys
import tarfile
import urllib.request
from pathlib import Path

arch = sys.argv[1]
if arch not in {"arm64", "amd64"}:
    raise RuntimeError(f"Arquitectura no soportada: {arch}")
url = f"https://github.com/ollama/ollama/releases/download/v0.5.7/ollama-linux-{arch}.tgz"
target = Path("/opt/ollama")
target.mkdir(parents=True, exist_ok=True)
with urllib.request.urlopen(url, timeout=120) as response:
    with tarfile.open(fileobj=response, mode="r|gz") as archive:
        for member in archive:
            name = member.name.removeprefix("./")
            gpu = any(part in name.lower() for part in ("cuda", "libcu", "rocm", "hipblas", "nvidia"))
            if name == "bin/ollama" or (name.startswith("lib/ollama/") and not gpu):
                archive.extract(member, target, filter="data")
if not (target / "bin/ollama").is_file():
    raise RuntimeError("Distribución sin binario esperado")
print("Distribución CPU instalada desde", url, flush=True)
