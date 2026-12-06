# DCIC-Flix26

Proyecto final de Tópicos Avanzados de Desarrollo Web (2026).

## Estado actual

Infraestructura e importación automática del dataset, más una API Node.js con
Express y conexión a MongoDB. Su endpoint de estado está en
<http://localhost:3000/health>. Incluye consultas de películas, géneros y reseñas.
El frontend está en <http://localhost:8080>: catálogo responsivo, búsqueda, filtros,
paginación, selector de perfil y detalle con reseñas históricas paginadas.
Diseño cinematográfico con superficies negras, acciones violetas y estados azules.
El selector conserva el perfil en el navegador; todavía no genera recomendaciones.
Aún no están implementados el agente de limpieza, el consumidor ni el recomendador.
Los datos importados conservan las anomalías originales.
El aviso de preparación es estático por ahora; el desbloqueo automático queda para
el bloque de coordinación del agente y recomendador. No hay envío de votos habilitado.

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
no exponen el email del usuario. Votos y recomendaciones se incorporarán después.

## Diagnóstico de calidad (solo lectura)

Ejecutar desde la raíz con Python 3, sin instalar dependencias:

```bash
python3 scripts/diagnose_dataset.py
```

Lee los archivos comprimidos originales y genera `docs/dataset-diagnosis.md` y
`docs/dataset-diagnosis.json`, con métricas, ejemplos, huellas SHA-256 y propuestas
de corrección. No se conecta a MongoDB, no modifica el dataset ni llama a un LLM.
Los conteos de distintas reglas pueden incluir los mismos documentos.
La limpieza persistente y la vista `/audit` todavía están pendientes; este informe
no representa correcciones realizadas.

## Ejecución

Con Docker Desktop en funcionamiento, desde la raíz del repositorio:

```bash
docker compose up --build
```

No requiere crear un archivo `.env` ni importar datos manualmente. El primer
arranque descarga las imágenes e importa 19.842 películas y 61.488 reseñas.
MongoDB se declara saludable una vez finalizada y verificada la importación.

En Docker Desktop aparece el proyecto `dcic-flix26`, con `frontend`, `api`, `mongo` y `rabbitmq`.
El panel de RabbitMQ está en <http://localhost:15672>, con usuario `flix` y
contraseña local de desarrollo `flix-local`. Se pueden reemplazar mediante las
variables opcionales `RABBITMQ_USER` y `RABBITMQ_PASSWORD` antes del primer arranque.

## Persistencia y redes

- MongoDB utiliza los volúmenes `mongo_data` y `mongo_config`.
- RabbitMQ utiliza `rabbitmq_data` y un hostname estable para conservar su estado.
- MongoDB pertenece a la red interna `data` y a `database_admin`, que permite
  inspección desde Compass en `mongodb://localhost:27018`. El puerto se publica
  únicamente en `127.0.0.1`; se usa 27018 porque 27017 estaba ocupado en el entorno local.
- La API comparte `data` con MongoDB y pertenece también a `public`. Publica el
  puerto 3000 en `127.0.0.1` y espera a que MongoDB esté saludable antes de arrancar.
- RabbitMQ pertenece a la red interna `messaging` y a una red `management` que
  permite publicar su panel, restringido a `127.0.0.1`; el puerto AMQP no está publicado.
- El frontend solo pertenece a `public`, compartida con la API, sin acceso a
  `data`, `database_admin`, `messaging` ni `management`. Nginx sirve la interfaz y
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

La limpieza y la indexación tendrán sus propias marcas persistentes en los próximos
bloques; la importación por sí sola no habilita recomendaciones ni nuevos votos.

Referencias: [imagen oficial de MongoDB](https://hub.docker.com/_/mongo),
[imagen oficial de RabbitMQ](https://hub.docker.com/_/rabbitmq) y
[disponibilidad de servicios en Compose](https://docs.docker.com/compose/how-tos/startup-order/).
