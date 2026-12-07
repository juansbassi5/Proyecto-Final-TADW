# DCIC-Flix26

Proyecto final de Tópicos Avanzados de Desarrollo Web (2026).

## Inicio rápido

Requisito: Docker Desktop en funcionamiento y acceso a Internet para descargar
imágenes y el modelo local la primera vez. Desde la raíz del repositorio:

```bash
docker compose up --build
```

Abrir <http://localhost:8080>. Auditoría por URL directa: <http://localhost:8080/audit>.
No requiere claves, `.env`, importaciones ni creación manual de colas. El primer
arranque tarda por la limpieza y el LLM; se puede explorar el catálogo mientras
trabaja. La prueba local completó el LLM en unos 23 minutos; el tiempo depende del
equipo. Recomendaciones y votos se habilitan automáticamente al finalizar.
Los reinicios reutilizan datos y modelo guardados. Para detener conservando datos:
`docker compose down` (sin `-v`).

## Estado actual

Infraestructura e importación automática del dataset, más una API Node.js con
Express y conexión a MongoDB. Su endpoint de estado está en
<http://localhost:3000/health>. Incluye consultas de películas, géneros y reseñas.
El frontend está en <http://localhost:8080>: catálogo responsivo, búsqueda, filtros,
paginación, selector de perfil y detalle con reseñas históricas paginadas.
Diseño cinematográfico con superficies negras, acciones violetas y estados azules.
El selector conserva el perfil en el navegador y cambia las recomendaciones personales.
El recomendador Python/FastAPI prepara películas similares y perfiles de los 2.000 usuarios.
La limpieza determinística y semántica están implementadas y se ejecutan automáticamente.
La auditoría visual está disponible en <http://localhost:8080/audit>.
El estado de preparación es dinámico: el catálogo sigue abierto durante la limpieza
/indexación y las recomendaciones se habilitan automáticamente cuando están listas.
El formulario permite publicar o actualizar puntuación y comentario juntos. La API
publica en RabbitMQ y el servicio `ingestion` persiste la interacción y notifica al
recomendador. La interfaz distingue envío en cola de valoración guardada.
El arranque desde cero y el flujo funcional se validaron con el proyecto aislado
`flix-prueba`. Incluye traducción de sinopsis y reseñas al español y un chat
cinéfilo con contexto del catálogo, mediante un servicio local de IA independiente.
Los archivos semilla conservan las anomalías originales; el procesamiento modifica MongoDB.

## API del catálogo

- `GET /api/movies`: listado con `page` (predeterminado 1), `limit` (20, máximo 100),
  `search` (título, coincidencia parcial sin distinguir mayúsculas) y `genre`.
- `GET /api/genres`: géneros disponibles para los filtros.
- `GET /api/movies/:id`: ficha completa de la película.
- `GET /api/movies/:id/reviews`: reseñas históricas, con `page` y `limit`.

Ejemplo: <http://localhost:3000/api/movies?search=matrix&limit=5>.
Los listados devuelven `items` y `pagination` (`page`, `limit`, `total`, `pages`).
Los parámetros inválidos devuelven 400 y las películas inexistentes 404.
La API adapta los géneros para su lectura sin modificar el dataset. Las reseñas
no exponen el email del usuario. Las nuevas valoraciones usan el circuito asincrónico descrito más abajo.

## Diagnóstico de calidad (solo lectura)

Ejecutar desde la raíz con Python 3, sin instalar dependencias:

```bash
python3 scripts/diagnose_dataset.py
```

Lee los archivos comprimidos originales y genera `docs/dataset-diagnosis.md` y
`docs/dataset-diagnosis.json`, con métricas, ejemplos, huellas SHA-256 y propuestas
de corrección. No se conecta a MongoDB, no modifica el dataset ni llama a un LLM.
Los conteos de distintas reglas pueden incluir los mismos documentos.
El informe describe el dataset original, no las correcciones realizadas. La evidencia
persistente de correcciones e inferencias se consulta desde `/audit`.

## Auditoría visual `/audit`

Acceso directo: <http://localhost:8080/audit> (también admite `/audit/`). No hay enlace
en la navegación pública del catálogo. Es una vista de solo lectura; la URL oculta
no implementa autenticación.

- Resumen de operaciones aplicadas, documentos únicos intervenidos, ratings inferidos
  y ratings pendientes. Estado independiente de limpieza determinística e inferencia.
- Métricas por regla: operaciones registradas, aplicadas y escrituras pendientes.
  Son operaciones, no necesariamente documentos diferentes ni todo el diagnóstico inicial.
- Filtros por regla, colección, estado e ID; paginación de diez operaciones.
- Cada registro despliega valores anteriores y nuevos, motivo, ID, fecha y, para
  inferencias, comentario, modelo, digest, versión de prompt y hash del texto.
- Los registros eliminados conservan evidencia archivada. La API excluye emails y
  otros campos de credenciales de los documentos, incluso en estructuras anidadas.
- Los grupos de identidad en revisión muestran las películas conservadas y sus
  diferencias. No se presentan como correcciones terminadas.
- El resumen se actualiza cada diez segundos mientras la pestaña está visible;
  los detalles abiertos se conservan. `Actualizar datos` renueva también los listados.
  Las fechas se muestran en hora argentina.

Endpoints: `GET /api/audit/summary`, `GET /api/audit/records` y
`GET /api/audit/findings`. Los listados validan paginación y los registros validan
filtros e IDs. La auditoría no habilita votos ni recomendaciones.

## Limpieza determinística y auditoría

`quality-agent` es un servicio independiente en la red `data`. Espera la importación
de MongoDB, ejecuta las reglas, valida integridad y termina con código 0. Por eso
`Exited (0)` es su estado normal después de completar la tarea; no es un servidor HTTP.
En próximos arranques consulta la versión persistida y omite el trabajo completado.

Reglas implementadas:

- Títulos, años, duraciones, géneros y valores IMDb con tipos consistentes. Los años
  aproximados conservan `year_precision`; los rangos conservan `year_end`.
- Fechas recuperables convertidas a BSON Date UTC. Fechas ambiguas o imprecisas quedan
  en `null` con `date_status`; el valor original se conserva en auditoría.
- No se adivinan duraciones negativas ni escalas de ratings inválidos: quedan desconocidos.
- Películas redundantes con identidad corroborada por IMDb, título normalizado, año/rango,
  tipo y directores. Diferencias de duración verificable impiden el borrado automático.
  Se conserva la película más completa y se desempata por ID. Primero se reasignan reseñas.
- Reseñas huérfanas archivadas y retiradas. Comentarios basura clasificados como spam,
  conservando sus votos válidos; textos breves como `good` no se descartan por longitud.
- Votos repetidos resueltos después de reasignar películas: fecha fiable más reciente,
  luego rating válido, texto útil e ID estable. Índice único `(movie_id, user_id)` al finalizar.
- Ratings nulos o inválidos con texto útil marcados `rating_status: pending_llm`.

Persistencia:

- `quality_audit`: regla, documento, campo, antes/después, motivo y estado de cada operación.
  Para eliminaciones se conserva el documento completo. Se escribe antes de modificar datos.
- `movie_redirects`: película retirada y película canónica conservada.
- `quality_findings`: identidades ambiguas para revisión, sin borrado automático.
- `system_state`, `_id: deterministic_cleanup`: versión, métricas y validación final.

Un bloqueo con vencimiento evita dos limpiadores simultáneos. Operaciones pendientes
se recuperan desde el diario; las actualizaciones y eliminaciones pueden repetirse sin
duplicar efectos. Si un proceso cae sin liberar el bloqueo, se espera su vencimiento
(hasta unos dos minutos). Una segunda simulación tras limpiar debe proponer cero cambios.
Esta marca **no significa saneamiento semántico completo**: no anuncia datos listos
ni desbloquea recomendaciones hasta completar la etapa semántica y preparar el recomendador.

```bash
# Ver el resultado de la ejecución automática
docker compose logs quality-agent

# Simular sin escribir en MongoDB
docker compose run --rm quality-agent npm run plan

# Revalidar, recuperar operaciones pendientes y confirmar idempotencia
docker compose run --rm quality-agent node src/index.js --verify

# Pruebas de reglas (desde quality-agent, luego de npm ci)
npm test

# Desde la raíz: integración sobre una base temporal aislada, eliminada al finalizar
docker compose run --rm --no-deps -v "$PWD/quality-agent/test:/app/test:ro" -e TEST_MONGODB_URI=mongodb://mongo:27017 quality-agent npm test
```

Resultado de la primera ejecución: **19.168 películas, 60.656 reseñas y 34.006
operaciones auditadas**. Se retiraron 674 películas redundantes, reasignaron 2.284
referencias, retiraron 350 reseñas huérfanas y resolvieron 482 votos redundantes.
Quedaron 2.129 ratings para LLM y 23 grupos de identidad en revisión. Las métricas
cuentan operaciones durante el proceso, también sobre registros posteriormente deduplicados;
no deben sumarse como documentos únicos corregidos.

Se guardó un respaldo local previo a la primera limpieza en
`backups/pre-cleanup-v1.archive.gz`, excluido de Git. Los archivos originales de
`dataset/` siguen intactos y permiten reproducir el arranque frío.

## Inferencia semántica con LLM local

`rating-agent` espera a que termine `quality-agent` y a que Ollama esté disponible.
Descarga automáticamente `qwen2.5:0.5b` la primera vez y conserva el modelo en
`ollama_data`. No requiere API keys, instalaciones en el host ni comandos de inicialización.
La primera construcción requiere Internet y tiempo para descargar la distribución y el modelo.

La imagen `docker/ollama` usa la distribución oficial de Ollama 0.5.7 y extrae solo
el binario y las bibliotecas CPU mediante streaming. Excluye CUDA/ROCm para reducir
el uso de disco; no necesita GPU. El LLM no publica puertos y comparte `inference`
con `rating-agent` y `assistant`; `model_download` permite obtener el modelo.

Procedimiento:

1. Prueba semántica real sobre textos positivo, negativo y mixto antes de imputar.
2. Agrupar textos idénticos por SHA-256 y consultar caché por texto, digest del modelo
   y versión del prompt. Se infiere sobre el comentario; no sobre la reputación del film.
3. Procesar hasta cuatro textos por bloque, con una llamada por reseña y JSON estructurado de rating entero 1–5 y
   justificación breve. Temperatura 0 y semilla fija para limitar variación.
4. Validar IDs, cantidad de respuestas, escala y justificación. Respuestas inválidas
   se reintentan hasta tres veces; no existe un rating por defecto ante fallos.
5. Guardar resultado en caché y una operación anticipada en `quality_audit` por reseña,
   con antes/después, modelo, digest, versión de prompt, hash del texto y motivo.
6. Aplicar rating con `rating_status: imputed_llm` y conservar su procedencia.
   Operaciones pendientes se recuperan al reiniciar; un bloqueo evita workers simultáneos.
7. Marcar `system_state.semantic_cleanup` completo solo si no hay candidatos ni
   operaciones pendientes y todos los ratings inferidos cumplen el contrato.

La caché reduce 2.129 reseñas pendientes a 842 textos distintos en este dataset.
La versión del prompt es explícita; cambiarla exige una política de reimputación,
no se sobrescriben automáticamente ratings ya inferidos. Son estimaciones del modelo,
no calificaciones originales del usuario. Una prueba de tres textos no constituye una
evaluación de precisión general. Los 23 grupos de identidad conservados siguen en revisión.
Al completar ambas etapas, sus marcas persistidas habilitan la indexación automática del recomendador.
La ejecución local completó y auditó las 2.129 inferencias; los reinicios reutilizan ese resultado.

```bash
docker compose logs -f rating-agent
```

Referencias de implementación:
[API de generación y JSON estructurado](https://docs.ollama.com/api/generate),
[modelo Qwen 2.5 0.5B](https://ollama.com/library/qwen2.5:0.5b) y
[distribución oficial versionada](https://github.com/ollama/ollama/releases/tag/v0.5.7).

## Ejecución

Con Docker Desktop en funcionamiento, desde la raíz del repositorio:

```bash
docker compose up --build
```

No requiere crear un archivo `.env` ni importar datos manualmente. El primer
arranque descarga las imágenes e importa 19.842 películas y 61.488 reseñas.
Luego el agente aplica la limpieza determinística y persiste su estado y auditoría.
MongoDB se declara saludable una vez finalizada y verificada la importación.

En Docker Desktop aparece el proyecto `dcic-flix26`, con `frontend`, `api`, `mongo`,
`rabbitmq`, `recommender`, `ingestion`, `assistant`, `ollama` y las tareas `quality-agent` y `rating-agent`.
Las tareas de limpieza terminan con código 0; no son servidores permanentes.
El panel de RabbitMQ está en <http://localhost:15672>, con usuario `flix` y
contraseña local de desarrollo `flix-local`. Se pueden reemplazar mediante las
variables opcionales `RABBITMQ_USER` y `RABBITMQ_PASSWORD` antes del primer arranque.

## Persistencia y redes

- MongoDB utiliza los volúmenes `mongo_data` y `mongo_config`.
- RabbitMQ utiliza `rabbitmq_data` y un hostname estable para conservar su estado.
- MongoDB pertenece exclusivamente a la red interna `data`, sin puertos publicados.
  La inspección se realiza con `docker compose exec mongo mongosh peliculas-proyectos`.
  No se expone una conexión directa para Compass: la red auxiliar anterior permitía
  acceso desde el frontend por IP y se retiró al verificar el aislamiento.
- La API comparte `data` con MongoDB y pertenece también a `public`. Publica el
  puerto 3000 en `127.0.0.1` y espera a que MongoDB esté saludable antes de arrancar.
- RabbitMQ pertenece a la red interna `messaging` y a una red `management` que
  permite publicar su panel, restringido a `127.0.0.1`; el puerto AMQP no está publicado.
- El frontend solo pertenece a `public`, compartida con la API, sin acceso a
  `data`, `messaging`, `recommendations` ni `management`. Nginx sirve la interfaz y
  reenvía `/api/` a `api:3000`; el navegador nunca consulta MongoDB directamente.
- Los posters provienen de las URLs del dataset. Si no cargan, se muestra el
  título como alternativa. La interfaz no requiere fuentes ni librerías externas.

`dataset/` conserva los dos archivos comprimidos y el script original de la cátedra.
El script adaptado `docker/mongo/init.sh`, montado en `/docker-entrypoint-initdb.d/`,
importa mediante streaming sin escribir en los archivos originales y crea los índices.
La marca `system_state` con `_id: seed` registra la importación, no la limpieza.

Al detener y volver a iniciar los contenedores se conservan los datos y no se repite
la importación. Para detenerlos conservando los volúmenes:

```bash
docker compose down
```

No usar `docker compose down -v` para un reinicio normal: elimina los volúmenes.

## Comprobaciones

```bash
docker compose ps
docker compose logs mongo
docker compose exec mongo mongosh --quiet peliculas-proyectos --eval 'printjson({movies: db.movies.countDocuments({}), reviews: db.reviews.countDocuments({}), seed: db.system_state.findOne({_id: "seed"})})'
```

La limpieza usa las marcas `deterministic_cleanup` y `semantic_cleanup`. El recomendador
registra su preparación en `system_state.recommendations`; el estado HTTP consulta el
proceso vivo, evitando anunciar disponibilidad a partir de una marca antigua.

Referencias: [imagen oficial de MongoDB](https://hub.docker.com/_/mongo),
[imagen oficial de RabbitMQ](https://hub.docker.com/_/rabbitmq) y
[disponibilidad de servicios en Compose](https://docs.docker.com/compose/how-tos/startup-order/).

## Motor de recomendaciones

Servicio independiente Python 3.12 / FastAPI / scikit-learn, inspirado en los bloques
1 y 2 del [notebook de la cátedra](https://colab.research.google.com/drive/1Av1hm_iXxvadhd74Y3XBdZ6hn-h1uvES?usp=sharing).
Usa contenido y calidad ponderada: no es filtrado colaborativo, no predice una
puntuación del usuario y no llama a un LLM en una petición de recomendaciones.
Elegimos este enfoque por su explicabilidad y porque puede recomendar películas
con pocas reseñas usando los metadatos disponibles.

### Representación y búsqueda de candidatas

- `CountVectorizer` convierte géneros, dirección y los primeros cinco integrantes
  del reparto en conteos. Cada nombre completo se conserva como un token con su
  rol: `director_janedoe` y `actor_janedoe` son características diferentes.
- Géneros se repiten tres veces y directores dos. Esto aumenta su influencia en la
  bolsa de palabras; no se interpreta como un porcentaje directo del resultado.
- La sinopsis usa unigramas y bigramas, stop words inglesas y hasta 20.000 términos.
  Se usa `plot`, o `fullplot` si falta, con un límite de 3.000 caracteres.
- Se normaliza cada grupo por separado; se concatenan metadatos con factor
  `sqrt(0.75)` y sinopsis con `sqrt(0.25)`, y se normaliza el vector combinado.
  Con ambos grupos presentes, el coseno combina 75% metadatos y 25% sinopsis.
  Si falta un grupo se aprovecha el disponible. Sin ambos, se usa el fallback
  para perfiles y se devuelve una lista vacía de similares, sin inventar afinidad.
- El producto de vectores normalizados equivale a similitud coseno. Se calcula en
  bloques de 128 películas contra el catálogo y se guardan las 50 coincidencias
  positivas más cercanas, excluyendo por ID a la película consultada. Nunca se
  materializa la matriz densa completa N × N. Empates se resuelven por ID estable.

### Calidad y personalización

La calidad IMDb se calcula como `W = (v*R + m*C)/(v+m)`, donde `R` es rating IMDb,
`v` sus votos, `C` la media de ratings válidos del catálogo y `m` el percentil 95
 de votos válidos (mínimo 1). `m` suaviza el promedio; no se aplica como filtro
que elimine todo el catálogo poco votado. Ante falta de datos se usa `C`.
La calidad normalizada es `Q = W/10`, separada de la escala de reseñas 1–5.

Las similares se ordenan por `coseno * (0.8 + 0.2*Q)` dentro de las 50 candidatas.
La calidad ajusta la afinidad sin transformar las sugerencias en un ranking global.

Para un usuario, se toman todas sus reseñas: 4–5 son señales positivas, 1–2 negativas
y 3 neutral. El peso es `abs(rating-3)`; las notas `imputed_llm` pesan la mitad.
Se combinan los vecinos precalculados de sus películas: `A = suma_positiva / peso_positivo
- 0.5 * suma_negativa / peso_negativo` (denominadores con mínimo 1).
Se conservan candidatas con A positiva y se ordenan por `A * (0.8 + 0.2*Q)`.
La penalización negativa se aproxima con los 50 vecinos guardados; no se compara
el historial contra todo el catálogo en una petición.

Se excluyen todas las películas ya reseñadas, incluso las de rating ausente o neutral.
Se agregan alternativas de calidad cuando faltan candidatas; un perfil sin historial
útil recibe el ranking ponderado. El fallback también considera afinidad negativa.
Una pasada de diversidad posterga películas tras dos del mismo director o cuatro
del mismo primer género. Si faltan resultados se recuperan las postergadas.
Se guardan hasta 24 por usuario; la portada muestra 12. Las explicaciones se derivan
de los datos y distinguen explícitamente notas estimadas del LLM de las originales.

### Arranque, persistencia y eventos

`recommender` arranca junto al catálogo. Consulta las marcas durables de finalización
que escriben los agentes en `system_state`: ambas deben estar completas antes de
indexar. Esta es la señal de datos listos elegida para esta etapa; no requiere una
notificación efímera y funciona aunque el recomendador arranque después de los agentes.
El contrato incluye versión de limpieza, prompt, digest y fecha de finalización.

Se persiste un JSON comprimido, publicado mediante reemplazo atómico, en el volumen
`recommendation_models`. Su firma incluye el contrato de limpieza y la versión del
algoritmo. Los perfiles se guardan en `recommendation_profiles`, identificados por
firma y usuario. Tras un fallo se reutiliza el modelo válido y se completan únicamente
los perfiles faltantes. Un archivo truncado o de otra generación se reconstruye.
Los cambios de algoritmo requieren actualizar `MODEL_VERSION`.

Al reiniciar, se carga el archivo y los perfiles; no se vuelve a vectorizar ni calcular
similitudes. Las respuestas para similares y perfiles se mantienen en memoria.
Los endpoints HTTP no entrenan, no leen reseñas, no consultan el LLM y no recorren
el catálogo. Se despliega una instancia del recomendador; escalar réplicas requeriría
coordinar la escritura del artefacto y distribuir invalidaciones.

Para futuras valoraciones se declara automáticamente el exchange durable
`flix.events` (topic) y la cola durable `recommendations.refresh`, vinculada a
`review.persisted`. Contrato del evento, a publicar **después de persistir el voto**:

```json
{"type":"review.persisted","eventId":"identificador-unico","userId":"usr_0001","movieId":"id-de-pelicula"}
```

El recomendador usa `userId` para releer el historial real y recalcular solo ese
perfil en segundo plano, persistirlo y luego confirmar el mensaje. Reentregas son
idempotentes respecto del resultado: no agregan votos ni alteran el catálogo.
Mensajes inválidos van a `recommendations.invalid`; fallos de MongoDB dejan el
mensaje sin confirmar para reentrega. El servicio `ingestion` publica este evento con confirmación del broker. Su registro
persistido permite recuperar notificaciones pendientes después de un fallo.

### Contratos HTTP y redes

- `GET /api/status`: `ready`, `phase`, versión y progreso cuando corresponde.
- `GET /api/users/:userId/recommendations?limit=12`: perfil, modo, fecha e `items`.
- `GET /api/movies/:id/similar?limit=12`: película de referencia e `items`.
- `limit`: 1–24; usuarios `usr_0001` a `usr_2000`. Parámetros inválidos: 400;
  película inexistente: 404; recomendador en preparación/no disponible: 503.
- `/health` interno indica proceso vivo, no que las recomendaciones estén listas.
  El catálogo no depende de la disponibilidad del recomendador.

```mermaid
flowchart LR
  Browser[Navegador] --> Frontend[Frontend nginx]
  Frontend -->|public /api| API[API Node]
  API -->|data| Mongo[(MongoDB)]
  API -->|recommendations| Reco[Recomendador FastAPI]
  Reco -->|data: estado y perfiles| Mongo
  Agents[Agentes de limpieza] -->|data: señal persistida| Mongo
  API -->|messaging: review.submitted| Rabbit[(RabbitMQ)]
  Rabbit --> Ingestion[Consumidor de interacciones]
  Ingestion -->|data: voto y comentario| Mongo
  Ingestion -->|messaging: review.persisted| Rabbit
  Rabbit -->|messaging: review.persisted| Reco
  Reco --> Volume[(Volumen de modelo)]
  API -->|assistance| Assistant[Traducción y chat]
  Assistant -->|data| Mongo
  Assistant -->|inference| Ollama[Ollama local]
```

La red `recommendations` es interna y solo la comparten API y recomendador.
El recomendador además pertenece a `data` y `messaging`, sin puertos publicados.
El frontend sigue conectado únicamente a `public`: no accede ni resuelve MongoDB,
RabbitMQ o el recomendador directamente.

### Verificación del recomendador

```bash
# Reglas y ciclo frío/caliente sobre una base temporal aislada (se elimina al terminar)
docker compose run --rm --no-deps -e TEST_MONGODB_URI=mongodb://mongo:27017 recommender python -m unittest discover -s tests -v

# Comprobaciones HTTP y 200 solicitudes mixtas, concurrencia 5, a través de nginx/API
python3 scripts/check_recommendations.py
```

El resultado medido queda en `docs/recommender-validation.json`. La latencia incluye
HTTP por nginx y gateway, pero excluye imágenes de posters e inicialización.
Es una medición local, no una garantía de rendimiento en cualquier equipo.
Las pruebas de preferencias verifican comportamiento con casos controlados; no
constituyen una evaluación de precisión predictiva sobre usuarios reales.

Referencias: [CountVectorizer](https://scikit-learn.org/stable/modules/generated/sklearn.feature_extraction.text.CountVectorizer.html),
[similitud coseno](https://scikit-learn.org/stable/modules/generated/sklearn.metrics.pairwise.cosine_similarity.html),
[ciclo de vida FastAPI](https://fastapi.tiangolo.com/advanced/events/).

## Valoraciones y reseñas asincrónicas

La ficha permite elegir 1–5 estrellas y escribir una reseña de 3–4.000 caracteres.
El selector determina la identidad; es una simulación académica, sin autenticación.
Si el usuario ya valoró la película se recupera su reseña y el siguiente envío la
actualiza. Nunca se agrega un segundo voto para la misma pareja usuario/película.
Las notas históricas inferidas se identifican como estimadas por IA; una valoración
explícita del usuario reemplaza la estimación y retira su metadata de inferencia
sin borrar el registro histórico de auditoría de limpieza.

- `POST /api/movies/:id/reviews`: cuerpo `{requestId,userId,rating,comment}`.
  `requestId` es un UUID v4 generado en el navegador. Se rechazan campos extra,
  puntuaciones fuera de escala, usuarios fuera del universo y comentarios vacíos
  o basura evidente. La API exige limpieza completa y recomendador operativo.
- La API valida y consulta datos, pero **no escribe el voto ni un registro de envío
  en MongoDB**. Publica un mensaje persistente en `reviews.submit`, cola durable,
  y responde **202** únicamente después de la confirmación de RabbitMQ.
- `GET /api/interactions/:requestId` permite distinguir `queued`, `processing`,
  `persisted` o `rejected`. Un ID válido aún desconocido devuelve 202/queued:
  expresa que no hay recibo del consumidor, no certifica que exista en la cola.
- `GET /api/movies/:id/my-review?userId=usr_0001` devuelve la valoración del perfil
  para precargar el formulario. Los endpoints no exponen emails.

`ingestion` es otro contenedor y proceso Node, con redes `data` y `messaging`, sin
puertos publicados. Comparte imagen y módulos de contrato/mensajería con la API,
pero se ejecuta con `node src/consumer.js`; tiene un ciclo de vida independiente.
Espera la limpieza completa y verifica el índice único `(movie_id,user_id)`.
Declara automáticamente las colas, usa prefetch 1 y confirmaciones manuales.

La persistencia usa un registro recuperable en `interaction_events`:

1. Guarda el mensaje y su huella de contenido por UUID, con estado `received`.
2. Actualiza atómicamente la reseña por usuario/película. Guarda el último evento
   aplicado; un mensaje antiguo no pisa uno posterior. El orden es la fecha de
   aceptación del gateway, con UUID como desempate para el mismo milisegundo.
3. Marca el evento `applied`; publica `review.persisted` y espera confirmación.
4. Marca `complete` y recién entonces confirma el mensaje de entrada.

No requiere transacciones multi-documento ni replica set: si falla entre pasos,
el registro anterior a la escritura permite repetirlos. Al arrancar recupera
estados `received`/`applied` y luego atiende la cola. Un fallo transitorio cierra la
conexión, deja el mensaje sin confirmar y reintenta tras una pausa. Mensajes con
contrato inválido, película inexistente o UUID reutilizado con otro contenido van
a `reviews.invalid`; no se pierden silenciosamente. Las notificaciones pueden
repetirse ante un fallo; el recomendador reconstruye el perfil desde el estado
real y las reentregas no suman votos. Es entrega al menos una vez con procesamiento
idempotente, no una promesa de entrega exactamente una vez.

La interfaz conserva el UUID durante un reintento del mismo contenido y evita un
segundo clic mientras envía. Muestra el estado de cola y consulta el recibo; al
persistirse actualiza reseñas y recomendaciones. Si cambia el contenido genera
otro UUID. El estado en memoria del navegador no se conserva tras recargar la página.
Ante un error de red ambiguo se puede reintentar el mismo envío sin duplicarlo.

La API también pertenece a `messaging` para publicar. El frontend sigue solo en
`public` y no tiene acceso directo a MongoDB, RabbitMQ ni al recomendador.

Pruebas desde la raíz del repositorio con MongoDB ya funcionando:

```bash
docker compose run --rm --no-deps -v "$PWD/api/test:/app/test:ro" -e TEST_MONGODB_URI=mongodb://mongo:27017 api npm test
```

Las pruebas crean y eliminan bases `flix_test_*` aisladas. Verifican validación,
bloqueo durante preparación, que la API no escriba directamente, recuperación tras
fallo de notificación, reentrega, actualización sin duplicados, mensajes atrasados y
rechazo de huérfanas. Referencia: [confirmaciones de RabbitMQ](https://www.rabbitmq.com/docs/confirms).

## Validación manual de entrega

El 6/12/2026 se probó un arranque desde cero en `flix-prueba`, con volúmenes nuevos:
se importaron 19.842 películas y 61.488 reseñas; la limpieza determinística terminó
con código 0 y dejó 19.168 películas y 60.656 reseñas. El LLM completó 2.129 ratings
sobre 842 textos únicos. Después el recomendador se preparó automáticamente para
19.168 películas y 2.000 perfiles en 33,95 segundos. Se comprobó manualmente catálogo
abierto durante limpieza, votos bloqueados hasta preparación y posterior funcionamiento
de recomendaciones, similares y envío de reseñas.

El reinicio habitual confirmó que no se repiten la limpieza ni las inferencias.
El reinicio completo con la topología final confirmó `reusedModel: true`: carga del
modelo de 19.168 películas y 2.000 perfiles en 2,85 segundos, sin repetir limpieza,
inferencias ni similitudes. Los agentes finalizaron con código 0.

La comprobación de redes detectó una vía por la IP de la red auxiliar de Compass,
aunque el DNS de Mongo estaba aislado. Se retiró esa red: Mongo pertenece solamente
a `data` (interna). Se volvió a probar DNS, TCP por cada IP de Mongo y conectividad
permitida frontend → API. El resultado se registra en `docs/network-validation.json`.
El script se puede repetir sin escribir en MongoDB:

```bash
python3 scripts/check_networks.py --project flix-prueba
```

La verificación tras recrear todos los contenedores confirmó también ausencia de
puertos publicados de MongoDB. Los volúmenes y el dataset se conservaron.

La revisión final pasó 24 pruebas automáticas: 4 de API/ingesta/auditoría, 12 del
agente de calidad y 8 del recomendador. Las integraciones usan bases temporales
independientes del catálogo. La medición HTTP final hizo 200 consultas con concurrencia
5: mediana 4,81 ms, p95 9,10 ms y máximo 11,74 ms. Son resultados locales sobre
el modelo listo, no tiempos de inicialización ni descarga de imágenes.

Para ejecutar las comprobaciones en la instancia de prueba, agregar
`-p flix-prueba` después de `docker compose`. El comando de entrega habitual sigue
siendo `docker compose up --build`.

## Revisión de código

Se retiraron estilos de la sección de novedades que ya no existe y comentarios
redundantes; se unificó el formato de JavaScript, HTML y CSS para facilitar la lectura.
Se conservaron los comentarios sobre orden de operaciones, recuperación y reglas de datos.

La revisión corrigió validación de comentarios con letras Unicode, errores JSON/413,
reconexión del publicador ante cierre del canal y mensajes sin ruta, respuestas de
reseñas fuera de orden y bloqueo del formulario ante pérdida de estado. También
se ajustó la herramienta de evaluación de ratings al host interno de MongoDB.
Los errores de cliente no se presentan como fallos de disponibilidad.

Tras los cambios pasaron 28 pruebas: 8 de API/ingesta/publicación, 12 de calidad y
8 de recomendación. Se ejecutaron en contenedores temporales con MongoDB y RabbitMQ
separados de los datos de la aplicación. La prueba real de reconexión requiere
`TEST_RABBITMQ_HOST` apuntando a un broker desechable; se omite si no está definido.
El resumen de hallazgos y alcance está en `docs/code-audit.json`.

## Traducción al español y asistente cinéfilo

El servicio `assistant` usa Node/Express y Ollama con `qwen2.5:3b`, separado de
las consultas rápidas del recomendador. El modelo de 0,5B sigue dedicado a inferir
ratings de limpieza; el de 3B se descarga automáticamente después de completar
esa limpieza y se conserva en `ollama_data`. La descarga adicional es de unos
1,9 GB; no requiere API keys, `.env` ni servicios externos de inferencia.

### Traducción dinámica

El selector de contenido permite Original o Español (IA). Al elegir español, las
sinopsis/tramas visibles y los comentarios de la página de reseñas se traducen
sin modificar los documentos originales. Los títulos y los nombres de la ficha
se conservan; el prompt pide preservar también nombres propios dentro del texto.
Se usa el texto completo mostrado (fullplot si existe; de lo contrario plot),
dividido en fragmentos de hasta 1.100 caracteres para evitar truncarlo al inferir.
Se admiten fuentes de hasta 50.000 caracteres. Las traducciones son generadas por
un modelo pequeño y pueden contener errores de redacción o significado.

Cada traducción queda persistida por hash del texto, nombres de contexto, idioma,
versión del prompt, modelo y digest. Cambiar el comentario o sinopsis crea otra
clave; no se devuelve una traducción antigua para un texto nuevo. Las respuestas
completas se reutilizan al recargar o reiniciar. La primera petición puede tardar
muchos segundos o minutos en CPU y varias reseñas se encolan; la interfaz muestra
progreso, conserva el original y permite volver a él en cualquier momento.

### Chat basado en catálogo

El botón “Asistente cinéfilo” abre una conversación. Permite pedir sugerencias por
género/período o consultar y comparar títulos del catálogo. Ejemplos:

- “Recomendame ciencia ficción de los años 90, sin terror”.
- “¿Qué tienen en común Inception e Interstellar?”.
- “¿De qué trata?” después de una respuesta con películas.

La recuperación interpreta géneros habituales en español/inglés, años, décadas y
exclusiones simples, y reconoce títulos originales mencionados. Si no hay títulos
ni filtros nuevos reutiliza las películas de la conversación anterior; sin contexto
usa candidatas populares por votos IMDb. Es una recuperación acotada por reglas,
no una búsqueda semántica arbitraria. Las restricciones que no reconoce no se
convierten automáticamente en filtros garantizados.

El LLM recibe solo las candidatas recuperadas y hasta seis turnos de contexto,
acotados antes de inferir. Para comparaciones recibe coincidencias de géneros y
directores calculadas desde Mongo; esas coincidencias se muestran aparte como
evidencia. La salida estructurada solo puede seleccionar índices de las películas
proporcionadas. El servidor valida la selección y dibuja tarjetas desde MongoDB,
no desde títulos o enlaces inventados. Las preguntas explícitas sobre coincidencias de títulos se responden directamente
con géneros y directores comunes, sin inferencia ni extrapolación de temas. Las otras
respuestas usan el LLM. La respuesta narrativa puede equivocarse;
se identifica como generada por IA. No reemplaza las recomendaciones personales
ni afirma usar el historial del usuario activo.

### Trabajos, caché y fallos

- `POST /api/assistant/translations`: `{collection,id,field,language:"es"}`.
  Solo admite `movies.plot`, `movies.fullplot` y `reviews.comment`; el servidor
  obtiene el original desde MongoDB, no acepta un texto fuente arbitrario.
- `POST /api/assistant/chat`: `{question,history}`. Consulta de 3–600 caracteres,
  hasta seis turnos previos validados y tres referencias de película por turno.
- `GET /api/assistant/jobs/:jobId`: `queued`, `running`, `complete` o `failed`.
- `GET /api/assistant/status`: disponibilidad del modelo, independiente del
  estado del recomendador y del catálogo.

La API devuelve 202 con un identificador y la web consulta el progreso; no espera
minutos dentro de la petición HTTP. El servicio mantiene una cola de trabajos en
`assistant_jobs`, con un único generador con dos hilos de inferencia para controlar consumo CPU. Los chats
tienen prioridad sobre traducciones aún en cola. Se limita a 40 trabajos pendientes;
se devuelve 429 cuando se supera ese umbral. Una salida inválida o truncada marca
fallo y ofrece reintento; no se presenta el original como si fuera traducción.
Al reiniciar se recuperan trabajos en ejecución. Se despliega una sola instancia;
varias réplicas requerirían bloqueos/leases antes de compartir la cola.

Las traducciones se conservan; los trabajos de chat tienen TTL de siete días.
El historial visible se mantiene en memoria del navegador y se pierde al recargar.
Las preguntas enviadas quedan dentro de los trabajos persistidos hasta su vencimiento.
No hay autenticación ni separación de historiales por cuenta: el alcance sigue
siendo la demostración local con perfiles sintéticos. El texto se renderiza con
textContent, sin ejecutar HTML de las respuestas.

`assistant` pertenece a `data`, `inference` y `assistance` (interna), sin puertos
publicados. La API comparte `assistance`; el frontend conserva únicamente `public`.
El LLM no participa en endpoints de recomendaciones; su latencia se mide aparte.
Las fuentes del modelo y protocolo son [Qwen 2.5 en Ollama](https://ollama.com/library/qwen2.5)
y [API de generación estructurada](https://docs.ollama.com/api/generate).

Archivos: `api/src/assistant.js` (servidor), `assistant-jobs.js` (cola y caché),
`assistant-model.js` (Ollama y traducción), `assistant-catalog.js` (recuperación/chat),
`assistant-proxy.js` (gateway), y `frontend/public/assistant-ui.js` (interfaz).
Las pruebas `api/test/assistant.test.js` verifican contratos, selección restringida,
fragmentación, caché, cambios de fuente y recuperación en una base temporal.

Ollama se configura con `OLLAMA_MAX_LOADED_MODELS=1` para que el modelo de limpieza
no compita en memoria con el asistente. La recuperación del chat usa hasta cuatro
candidatas y sinopsis acotadas, y la generación usa hasta 260 tokens de respuesta.
Las preguntas sobre coincidencias verificables evitan inferencia. Las mediciones
bajo carga se registran junto con las pruebas de las funciones de IA.

### Validación de las funciones de IA

Se comprobaron con Ollama real una sinopsis, una reseña, una sugerencia por género/
década y una comparación de títulos, además de 13 pruebas de API con Mongo y
RabbitMQ temporales. La interfaz mostró los textos traducidos, permitió recuperar
el original y abrió la ficha desde una tarjeta de chat. Tras reiniciar `assistant`,
los cuatro resultados permanecieron iguales y repetir la traducción devolvió HTTP
200 con la misma clave en unos 32 ms.

Con inferencia activa, 200 consultas al recomendador (concurrencia 5) dieron
p95 de 58,89 ms, p99 de 162,86 ms y máximo de 184,11 ms: el objetivo de 100 ms
se alcanza en p95, pero algunas consultas aisladas lo superan. La primera respuesta
generativa de chat medida tardó unos 198,5 segundos en esta CPU. Estos tiempos no
son garantías para otros equipos. Las traducciones observadas fueron comprensibles
pero literales y con errores de redacción. Resultados y alcance reproducible en
`docs/assistant-validation.json`.
