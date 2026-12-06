#!/usr/bin/env bash
set -eo pipefail

# La imagen oficial ejecuta este script solamente al inicializar un volumen vacío.
# Los archivos originales se conservan comprimidos y montados como solo lectura.
echo '[seed] Importando movies y reviews de la cátedra...'
gzip -dc /seed/movies.json.gz | mongoimport \
  --host 127.0.0.1 --db peliculas-proyectos --collection movies --stopOnError
gzip -dc /seed/reviews.json.gz | mongoimport \
  --host 127.0.0.1 --db peliculas-proyectos --collection reviews --stopOnError

mongosh --quiet peliculas-proyectos --eval "$(cat <<'JS'
const movies = db.movies.countDocuments({});
const reviews = db.reviews.countDocuments({});
if (movies !== 19842 || reviews !== 61488) {
  throw new Error(`Importación incompleta: ${movies} películas, ${reviews} reseñas`);
}

db.movies.createIndex({ title: 1 });
db.movies.createIndex({ year: 1 });
db.reviews.createIndex({ movie_id: 1 });
db.reviews.createIndex({ user_id: 1 });
// No es único todavía: el agente debe resolver primero los votos duplicados.
db.reviews.createIndex({ movie_id: 1, user_id: 1 });

db.system_state.updateOne(
  { _id: 'seed' },
  { $set: { status: 'imported', datasetVersion: 1, movies, reviews, importedAt: new Date() } },
  { upsert: true }
);
print(`[seed] Importación completada: ${movies} películas, ${reviews} reseñas. Datos pendientes de limpieza.`);
JS
)"
