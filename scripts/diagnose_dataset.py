#!/usr/bin/env python3
"""Diagnóstico de solo lectura del Extended JSON original, sin dependencias externas."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
SPAM = {"", "...", "???", "1234", "none", "asdf", "n/a", "test"}
SHORT = {"ok", "idk", "nice", "good", "movie"}


def oid(value):
    return value.get("$oid") if isinstance(value, dict) else str(value)


def normalized_title(value):
    return " ".join(str(value).split()).casefold()


def year_value(value):
    if type(value) is int:
        return value
    match = re.fullmatch(r"(?:circa )?(\d{4})è?", str(value))
    return int(match[1]) if match else None


def date_kind(value):
    if isinstance(value, dict) and "$date" in value:
        raw = value["$date"]
        if isinstance(raw, dict) and "$numberLong" in raw:
            try:
                datetime.fromtimestamp(int(raw["$numberLong"]) / 1000, timezone.utc)
                return "bson"
            except (ValueError, OverflowError, OSError):
                return "invalid"
        try:
            datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
            return "bson"
        except ValueError:
            return "invalid"
    if type(value) is int:
        try:
            datetime.fromtimestamp(value / 1000, timezone.utc)
            return "epoch_ms"
        except (ValueError, OverflowError, OSError):
            return "invalid"
    if isinstance(value, str):
        try:
            datetime.fromisoformat(value.replace("Z", "+00:00"))
            return "iso_string"
        except ValueError:
            pass
        if re.fullmatch(r"\d{2}/\d{2}/\d{4}", value):
            try:
                datetime.strptime(value, "%d/%m/%Y")
                day, month, _ = map(int, value.split("/"))
                return "ambiguous_day_month" if day <= 12 and day != month else "day_month_year"
            except ValueError:
                return "invalid"
        if value == "yesterday" or re.fullmatch(r"circa \d{4}", value):
            return "imprecise"
    return "invalid"


def diagnose(dataset):
    rows = {}
    fingerprints = {}
    for name in ("movies", "reviews"):
        path = dataset / (name + ".json.gz")
        fingerprints[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            rows[name] = [json.loads(line) for line in stream if line.strip()]
    metrics = Counter()
    examples = defaultdict(list)
    affected = defaultdict(set)

    def flag(code, collection, row, field, reason):
        metrics[code] += 1
        affected[collection].add(oid(row["_id"]))
        if len(examples[code]) < 3:
            value = row.get(field)
            if "." in field:
                parent, child = field.split(".")
                value = row.get(parent, {}).get(child)
            if isinstance(value, str) and len(value) > 240:
                value = value[:240] + "…"
            examples[code].append({"collection": collection, "id": oid(row["_id"]),
                                   "title": row.get("title"), "field": field,
                                   "before": value, "observation": reason})

    movie_ids = {oid(m["_id"]) for m in rows["movies"]}
    imdb_groups, title_groups, vote_groups = defaultdict(list), defaultdict(list), defaultdict(list)
    for m in rows["movies"]:
        title = m.get("title", "")
        if title != " ".join(title.split()):
            flag("movie_title_whitespace", "movies", m, "title", "Normalizar espacios, conservando el título original en auditoría.")
        year = m.get("year")
        if year is None:
            flag("movie_year_missing", "movies", m, "year", "No inventar el año; intentar recuperar de una fuente corroborante.")
        elif isinstance(year, str):
            flag("movie_year_string", "movies", m, "year", "Clasificar formatos numéricos, circa y rangos antes de convertir.")
            if year_value(year) is None:
                flag("movie_year_range_or_unparsed", "movies", m, "year", "Puede ser un rango legítimo de una serie; preservar extremos y tipo de contenido.")
            elif year.startswith("circa"):
                flag("movie_year_approximate", "movies", m, "year", "Conservar indicador de aproximación si se extrae el año.")
        runtime = m.get("runtime")
        if runtime is None:
            flag("movie_runtime_missing", "movies", m, "runtime", "Desconocida; no convertir en cero.")
        elif isinstance(runtime, str):
            flag("movie_runtime_string", "movies", m, "runtime", "Convertir minutos o h/m explícitos a minutos enteros.")
        elif type(runtime) is int and runtime <= 0:
            flag("movie_runtime_nonpositive", "movies", m, "runtime", "No asumir valor absoluto: corroborar o marcar duración desconocida.")
        genres = m.get("genres")
        if isinstance(genres, str):
            flag("movie_genres_string", "movies", m, "genres", "Separar por coma, barra o pipe, quitar espacios y deduplicar.")
        elif genres is None:
            flag("movie_genres_missing", "movies", m, "genres", "Representar como lista vacía; no inferir géneros sin evidencia.")
        imdb = m.get("imdb", {})
        score = imdb.get("rating")
        if isinstance(score, str):
            flag("movie_imdb_rating_string", "movies", m, "imdb.rating", "Convertir número válido o vacío a null, sin inventar calificación.")
        elif isinstance(score, (int, float)) and not 0 <= score <= 10:
            flag("movie_imdb_rating_out_of_range", "movies", m, "imdb.rating", "No dividir por diez automáticamente: corroborar escala o dejar null.")
        if isinstance(imdb.get("votes"), str):
            flag("movie_imdb_votes_string", "movies", m, "imdb.votes", "Quitar separadores de miles y convertir a entero no negativo.")
        if type(imdb.get("id")) is int and imdb["id"] > 0:
            imdb_groups[imdb["id"]].append(m)
        parsed_year = year_value(year)
        if parsed_year is not None:
            title_groups[(normalized_title(title), parsed_year)].append(m)

    date_counts = Counter()
    llm_candidates = 0
    for r in rows["reviews"]:
        if oid(r.get("movie_id")) not in movie_ids:
            flag("review_orphan", "reviews", r, "movie_id", "Referencia inexistente incluso antes de deduplicar películas.")
        comment = r.get("comment", "").strip().casefold()
        if comment in SPAM:
            flag("review_spam_candidate", "reviews", r, "comment", "Clasificar texto basura; preservar voto válido si la política separa voto de comentario.")
        elif comment in SHORT:
            flag("review_short_comment", "reviews", r, "comment", "Texto corto no equivale a spam: clasificar sin borrarlo automáticamente.")
        score = r.get("rating")
        if score is None:
            flag("review_rating_null", "reviews", r, "rating", "Inferencia semántica con LLM cuando existe texto informativo.")
            if comment not in SPAM | SHORT and len(comment) >= 30 and oid(r.get("movie_id")) in movie_ids:
                llm_candidates += 1
        elif isinstance(score, str):
            flag("review_rating_string", "reviews", r, "rating", "Convertir solo enteros de 1 a 5; validar después de la conversión.")
        if score is not None:
            try:
                valid = float(score).is_integer() and 1 <= float(score) <= 5
            except (ValueError, TypeError):
                valid = False
            if not valid:
                flag("review_rating_invalid", "reviews", r, "rating", "No recortar a 1/5: descartar el valor e inferir por texto útil o conservar null.")
        kind = date_kind(r.get("date"))
        date_counts[kind] += 1
        if kind != "bson":
            flag("review_date_" + kind, "reviews", r, "date", "Convertir solo fechas recuperables; no usar la fecha actual para yesterday/circa ni adivinar día/mes.")
        vote_groups[(r.get("user_id"), oid(r.get("movie_id")))].append(r)

    def duplicate_summary(groups):
        repeated = [group for group in groups.values() if len(group) > 1]
        return {"groups": len(repeated), "documents": sum(map(len, repeated)),
                "excess_documents": sum(len(group) - 1 for group in repeated),
                "examples": [[{"id": oid(r["_id"]), "title": r.get("title"),
                               "year": r.get("year"), "movie_id": oid(r.get("movie_id")),
                               "user_id": r.get("user_id"), "rating": r.get("rating")}
                              for r in group[:5]] for group in repeated[:3]]}

    imdb_duplicates = duplicate_summary(imdb_groups)
    imdb_duplicates["groups_with_title_or_year_disagreement"] = sum(
        len({(normalized_title(m["title"]), year_value(m.get("year"))) for m in group}) > 1
        for group in imdb_groups.values() if len(group) > 1)
    return {"schema_version": 1, "source": "Archivos semilla originales; diagnóstico de solo lectura.",
            "sha256": fingerprints, "totals": {k: len(v) for k, v in rows.items()},
            "metrics": dict(sorted(metrics.items())),
            "affected_before_duplicate_analysis": {k: len(v) for k, v in affected.items()},
            "review_date_formats": dict(date_counts),
            "llm_null_rating_candidates_before_deduplication": llm_candidates,
            "duplicates": {"same_imdb_id_candidates": imdb_duplicates,
                           "same_normalized_title_and_year_candidates": duplicate_summary(title_groups),
                           "same_user_movie_votes": duplicate_summary(vote_groups)},
            "examples": dict(examples)}


def markdown(report):
    lines = ["# Diagnóstico inicial del dataset", "",
             "Análisis de los archivos originales, sin modificar MongoDB ni los archivos semilla.", "",
             f"Películas: **{report['totals']['movies']:,}**. Reseñas: **{report['totals']['reviews']:,}**.", "",
             "## Hallazgos", "", "| Regla | Casos |", "| --- | ---: |"]
    lines += [f"| `{key}` | {value} |" for key, value in report["metrics"].items()]
    lines += ["", "Los conteos se superponen: un registro puede tener varias anomalías. No sumarlos como documentos únicos.",
              "Las categorías `missing`, `approximate`, `short_comment` y candidatos a duplicado requieren criterio; no son todas errores confirmados.",
              "El análisis de fechas usa Extended JSON: `$date` representa un BSON Date al importar.", "",
              "## Candidatos a duplicado", "", "| Evidencia | Grupos | Documentos | Excedentes potenciales |", "| --- | ---: | ---: | ---: |"]
    for key, item in report["duplicates"].items():
        lines.append(f"| `{key}` | {item['groups']} | {item['documents']} | {item['excess_documents']} |")
    disagreement = report["duplicates"]["same_imdb_id_candidates"]["groups_with_title_or_year_disagreement"]
    lines += ["", f"Grupos con igual IMDb y discrepancias en título/año normalizados: **{disagreement}**.",
              "Los grupos por IMDb y por título/año se superponen y no deben sumarse. Coincidencia de título/año no prueba identidad.",
              "Primero corroborar identidad y conservar una película canónica, luego reasignar todas las reseñas y recién después eliminar redundancias.",
              "Después de reasignar pueden aparecer nuevas colisiones usuario/película: los conteos actuales no predicen el total final.", "",
              "## Política propuesta para la limpieza", "",
              "1. Guardar ejecución, regla, documento, campo, antes/después, motivo y resultado en auditoría persistente antes de perder el valor original.",
              "2. Normalizar espacios, géneros y formatos inequívocos. Conservar el indicador de aproximación y los rangos legítimos de series.",
              "3. Duraciones negativas y ratings fuera de escala: corroborar con un duplicado consistente o marcar desconocido. No aplicar valor absoluto, límites ni factores arbitrarios.",
              "4. Fechas ISO y epoch en milisegundos son recuperables. Fechas día/mes ambiguas requieren confirmar la convención; yesterday y circa deben conservarse como información imprecisa, con fecha exacta null si no hay evidencia adicional.",
              "5. Separar comentario basura de voto válido. Textos breves como good u ok no se descartan por su longitud. Preservar evidencia de registros depurados en auditoría.",
              "6. Resolver duplicados de votos tras reasignar películas: fecha más reciente solo cuando es confiable; si falta, aplicar desempate determinístico documentado y auditar conflictos. Finalmente crear índice único usuario/película.",
              "7. LLM para ratings faltantes o inválidos con texto útil: validar respuesta entera 1–5, registrar modelo, justificación y estado. Un error del modelo no debe marcar la limpieza como completada.",
              "8. Aplicar las reglas con reanudación e idempotencia; solo anunciar datos listos cuando se completen los controles de integridad.", "",
              "## LLM", "",
              f"Ratings nulos candidatos preliminares con comentario de al menos 30 caracteres, no clasificado como basura/corto, y película existente: **{report['llm_null_rating_candidates_before_deduplication']}**.",
              "Este número se calcula antes de deduplicar votos. No incluye ratings presentes pero inválidos, que también pueden necesitar inferencia.",
              "En esta etapa no se llamó a ningún LLM ni se corrigieron registros.", "",
              "## Ejemplos y reproducibilidad", "",
              "`dataset-diagnosis.json` contiene hasta tres ejemplos por regla y grupos de duplicados, con IDs y valores originales. No incluye emails.",
              "Los SHA-256 identifican exactamente los archivos analizados. El resultado es determinístico para el mismo dataset y script.", "",
              "```bash", "python3 scripts/diagnose_dataset.py", "```", ""]
    for key, samples in report["examples"].items():
        lines += [f"### {key}", "", "```json", json.dumps(samples[:1], ensure_ascii=False, indent=2), "```", ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=ROOT / "dataset")
    parser.add_argument("--output", type=Path, default=ROOT / "docs")
    args = parser.parse_args()
    report = diagnose(args.dataset)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "dataset-diagnosis.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (args.output / "dataset-diagnosis.md").write_text(markdown(report), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("totals", "metrics", "llm_null_rating_candidates_before_deduplication")}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
