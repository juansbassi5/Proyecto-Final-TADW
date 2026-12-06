# Diagnóstico inicial del dataset

Análisis de los archivos originales, sin modificar MongoDB ni los archivos semilla.

Películas: **19,842**. Reseñas: **61,488**.

## Hallazgos

| Regla | Casos |
| --- | ---: |
| `movie_genres_missing` | 43 |
| `movie_genres_string` | 378 |
| `movie_imdb_rating_out_of_range` | 250 |
| `movie_imdb_rating_string` | 153 |
| `movie_imdb_votes_string` | 424 |
| `movie_runtime_missing` | 316 |
| `movie_runtime_nonpositive` | 78 |
| `movie_runtime_string` | 255 |
| `movie_title_whitespace` | 417 |
| `movie_year_approximate` | 104 |
| `movie_year_missing` | 113 |
| `movie_year_range_or_unparsed` | 4 |
| `movie_year_string` | 321 |
| `review_date_ambiguous_day_month` | 70 |
| `review_date_day_month_year` | 109 |
| `review_date_epoch_ms` | 177 |
| `review_date_imprecise` | 381 |
| `review_date_iso_string` | 173 |
| `review_orphan` | 350 |
| `review_rating_invalid` | 1211 |
| `review_rating_null` | 928 |
| `review_rating_string` | 873 |
| `review_short_comment` | 440 |
| `review_spam_candidate` | 957 |

Los conteos se superponen: un registro puede tener varias anomalías. No sumarlos como documentos únicos.
Las categorías `missing`, `approximate`, `short_comment` y candidatos a duplicado requieren criterio; no son todas errores confirmados.
El análisis de fechas usa Extended JSON: `$date` representa un BSON Date al importar.

## Candidatos a duplicado

| Evidencia | Grupos | Documentos | Excedentes potenciales |
| --- | ---: | ---: | ---: |
| `same_imdb_id_candidates` | 651 | 1348 | 697 |
| `same_normalized_title_and_year_candidates` | 663 | 1371 | 708 |
| `same_user_movie_votes` | 458 | 916 | 458 |

Grupos con igual IMDb y discrepancias en título/año normalizados: **13**.
Los grupos por IMDb y por título/año se superponen y no deben sumarse. Coincidencia de título/año no prueba identidad.
Primero corroborar identidad y conservar una película canónica, luego reasignar todas las reseñas y recién después eliminar redundancias.
Después de reasignar pueden aparecer nuevas colisiones usuario/película: los conteos actuales no predicen el total final.

## Política propuesta para la limpieza

1. Guardar ejecución, regla, documento, campo, antes/después, motivo y resultado en auditoría persistente antes de perder el valor original.
2. Normalizar espacios, géneros y formatos inequívocos. Conservar el indicador de aproximación y los rangos legítimos de series.
3. Duraciones negativas y ratings fuera de escala: corroborar con un duplicado consistente o marcar desconocido. No aplicar valor absoluto, límites ni factores arbitrarios.
4. Fechas ISO y epoch en milisegundos son recuperables. Fechas día/mes ambiguas requieren confirmar la convención; yesterday y circa deben conservarse como información imprecisa, con fecha exacta null si no hay evidencia adicional.
5. Separar comentario basura de voto válido. Textos breves como good u ok no se descartan por su longitud. Preservar evidencia de registros depurados en auditoría.
6. Resolver duplicados de votos tras reasignar películas: fecha más reciente solo cuando es confiable; si falta, aplicar desempate determinístico documentado y auditar conflictos. Finalmente crear índice único usuario/película.
7. LLM para ratings faltantes o inválidos con texto útil: validar respuesta entera 1–5, registrar modelo, justificación y estado. Un error del modelo no debe marcar la limpieza como completada.
8. Aplicar las reglas con reanudación e idempotencia; solo anunciar datos listos cuando se completen los controles de integridad.

## LLM

Ratings nulos candidatos preliminares con comentario de al menos 30 caracteres, no clasificado como basura/corto, y película existente: **928**.
Este número se calcula antes de deduplicar votos. No incluye ratings presentes pero inválidos, que también pueden necesitar inferencia.
En esta etapa no se llamó a ningún LLM ni se corrigieron registros.

## Ejemplos y reproducibilidad

`dataset-diagnosis.json` contiene hasta tres ejemplos por regla y grupos de duplicados, con IDs y valores originales. No incluye emails.
Los SHA-256 identifican exactamente los archivos analizados. El resultado es determinístico para el mismo dataset y script.

```bash
python3 scripts/diagnose_dataset.py
```

### movie_runtime_missing

```json
[
  {
    "collection": "movies",
    "id": "573a13b2f29313caabd3abd0",
    "title": "Kidulthood",
    "field": "runtime",
    "before": null,
    "observation": "Desconocida; no convertir en cero."
  }
]
```

### movie_year_missing

```json
[
  {
    "collection": "movies",
    "id": "573a13bbf29313caabd55537",
    "title": "Patti Smith: Dream of Life",
    "field": "year",
    "before": null,
    "observation": "No inventar el año; intentar recuperar de una fuente corroborante."
  }
]
```

### movie_year_string

```json
[
  {
    "collection": "movies",
    "id": "573a1392f29313caabcda241",
    "title": "The Black Cat",
    "field": "year",
    "before": "circa 1934",
    "observation": "Clasificar formatos numéricos, circa y rangos antes de convertir."
  }
]
```

### movie_year_approximate

```json
[
  {
    "collection": "movies",
    "id": "573a1392f29313caabcda241",
    "title": "The Black Cat",
    "field": "year",
    "before": "circa 1934",
    "observation": "Conservar indicador de aproximación si se extrae el año."
  }
]
```

### movie_imdb_rating_string

```json
[
  {
    "collection": "movies",
    "id": "573a1399f29313caabcec871",
    "title": "Highway 61",
    "field": "imdb.rating",
    "before": "7.2",
    "observation": "Convertir número válido o vacío a null, sin inventar calificación."
  }
]
```

### movie_imdb_votes_string

```json
[
  {
    "collection": "movies",
    "id": "573a13c2f29313caabd67674",
    "title": "Neon Flesh",
    "field": "imdb.votes",
    "before": "1,208",
    "observation": "Quitar separadores de miles y convertir a entero no negativo."
  }
]
```

### movie_genres_string

```json
[
  {
    "collection": "movies",
    "id": "573a1398f29313caabceacb4",
    "title": "Apartment Zero",
    "field": "genres",
    "before": "Drama / Thriller",
    "observation": "Separar por coma, barra o pipe, quitar espacios y deduplicar."
  }
]
```

### movie_title_whitespace

```json
[
  {
    "collection": "movies",
    "id": "573a13c0f29313caabd60bfb",
    "title": "  Beastly",
    "field": "title",
    "before": "  Beastly",
    "observation": "Normalizar espacios, conservando el título original en auditoría."
  }
]
```

### movie_imdb_rating_out_of_range

```json
[
  {
    "collection": "movies",
    "id": "573a13a9f29313caabd1e5a5",
    "title": "Immortal (Ad Vitam)",
    "field": "imdb.rating",
    "before": 60.0,
    "observation": "No dividir por diez automáticamente: corroborar escala o dejar null."
  }
]
```

### movie_runtime_string

```json
[
  {
    "collection": "movies",
    "id": "573a1394f29313caabce05e0",
    "title": "Gunfight at the O.K. Corral",
    "field": "runtime",
    "before": "122",
    "observation": "Convertir minutos o h/m explícitos a minutos enteros."
  }
]
```

### movie_runtime_nonpositive

```json
[
  {
    "collection": "movies",
    "id": "573a13a0f29313caabd02a73",
    "title": "Small Time Crooks",
    "field": "runtime",
    "before": -94,
    "observation": "No asumir valor absoluto: corroborar o marcar duración desconocida."
  }
]
```

### movie_genres_missing

```json
[
  {
    "collection": "movies",
    "id": "573a13d2f29313caabd90999",
    "title": "Winter in the Blood",
    "field": "genres",
    "before": null,
    "observation": "Representar como lista vacía; no inferir géneros sin evidencia."
  }
]
```

### movie_year_range_or_unparsed

```json
[
  {
    "collection": "movies",
    "id": "573a13baf29313caabd521ac",
    "title": "   Death Note",
    "field": "year",
    "before": "2006è2007",
    "observation": "Puede ser un rango legítimo de una serie; preservar extremos y tipo de contenido."
  }
]
```

### review_rating_invalid

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da1372a",
    "title": null,
    "field": "rating",
    "before": 10,
    "observation": "No recortar a 1/5: descartar el valor e inferir por texto útil o conservar null."
  }
]
```

### review_short_comment

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da0eb98",
    "title": null,
    "field": "comment",
    "before": "idk",
    "observation": "Texto corto no equivale a spam: clasificar sin borrarlo automáticamente."
  }
]
```

### review_rating_null

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da164e4",
    "title": null,
    "field": "rating",
    "before": null,
    "observation": "Inferencia semántica con LLM cuando existe texto informativo."
  }
]
```

### review_rating_string

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da11ff6",
    "title": null,
    "field": "rating",
    "before": "4",
    "observation": "Convertir solo enteros de 1 a 5; validar después de la conversión."
  }
]
```

### review_date_ambiguous_day_month

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da0d98b",
    "title": null,
    "field": "date",
    "before": "06/04/2024",
    "observation": "Convertir solo fechas recuperables; no usar la fecha actual para yesterday/circa ni adivinar día/mes."
  }
]
```

### review_date_iso_string

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da0b8a1",
    "title": null,
    "field": "date",
    "before": "2026-02-18",
    "observation": "Convertir solo fechas recuperables; no usar la fecha actual para yesterday/circa ni adivinar día/mes."
  }
]
```

### review_spam_candidate

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da0c8cc",
    "title": null,
    "field": "comment",
    "before": "asdf",
    "observation": "Clasificar texto basura; preservar voto válido si la política separa voto de comentario."
  }
]
```

### review_date_imprecise

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da11153",
    "title": null,
    "field": "date",
    "before": "yesterday",
    "observation": "Convertir solo fechas recuperables; no usar la fecha actual para yesterday/circa ni adivinar día/mes."
  }
]
```

### review_orphan

```json
[
  {
    "collection": "reviews",
    "id": "6af3753f68313c9a2da18b29",
    "title": null,
    "field": "movie_id",
    "before": {
      "$oid": "6af3753e68313c9a2da09cfb"
    },
    "observation": "Referencia inexistente incluso antes de deduplicar películas."
  }
]
```

### review_date_epoch_ms

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da13198",
    "title": null,
    "field": "date",
    "before": 1707057516000,
    "observation": "Convertir solo fechas recuperables; no usar la fecha actual para yesterday/circa ni adivinar día/mes."
  }
]
```

### review_date_day_month_year

```json
[
  {
    "collection": "reviews",
    "id": "6af3753e68313c9a2da0bde3",
    "title": null,
    "field": "date",
    "before": "14/04/2026",
    "observation": "Convertir solo fechas recuperables; no usar la fecha actual para yesterday/circa ni adivinar día/mes."
  }
]
```
