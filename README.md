# DCIC-Flix26

Catálogo cinematográfico con reseñas, auditoría de calidad y recomendaciones personalizadas. Proyecto final de Tópicos Avanzados de Desarrollo Web (UNS).

## 1. Ejecución

Desde la raíz del repositorio, con Docker y Compose disponibles:

```bash
docker compose up --build
```

Abrir el [catálogo](http://localhost:8080). Para la entrega, colocar junto al Compose el archivo `.env` adjunto en Moodle. En desarrollo, copiar `.env.example` a `.env` e ingresar la clave de Google AI Studio en `GEMINI_API_KEY`. Se requiere conexión a Internet y cuota de Gemini. Compose importa el dataset, declara las colas e inicia los agentes automáticamente.

Durante la limpieza se puede explorar el catálogo y leer reseñas. Cuando ambas etapas de saneamiento terminan y el recomendador carga sus índices, se habilitan las recomendaciones y el formulario de valoración. Los agentes de limpieza finalizan con código 0. En arranques posteriores, conservar los volúmenes permite reutilizar datos, inferencias e índices.

Si falta la clave de Gemini o se agota su cuota, el agente de ratings se detiene. La portada muestra «La preparación del catálogo falló» junto con el motivo, en lugar de quedar en espera. Después de corregir el `.env` o esperar la cuota, `docker compose up` retoma la inferencia desde los lotes ya guardados.

## 2. Arquitectura y redes

Las etiquetas de las conexiones indican la red de Compose por la que viaja cada consulta o mensaje.

```mermaid
flowchart LR
    Web[Navegador] -->|localhost:8080| F[Frontend Next.js / Nginx]
    F -->|public| A[API Express]
    A -->|recommendations| R[Recomendador]
    A -->|assistance| S[Asistente]
    A -->|messaging| B[RabbitMQ]
    B -->|messaging| I[Ingesta]
    I -->|messaging| B
    B -->|messaging| R
    A & I & R & S -->|data| M[(MongoDB)]
    Q[Agente de calidad] -->|data| M
    L[Agente de ratings] -->|data| M
    L & S -->|HTTPS| O[Gemini API]
```

Next.js genera las páginas del catálogo y de auditoría durante la construcción de la imagen. Nginx sirve la exportación estática y reenvía las consultas `/api/` al gateway. El frontend solo pertenece a `public` y consulta la API mediante Nginx. MongoDB solo pertenece a `data`, una red interna sin puerto publicado. Se verificó que el frontend no puede resolver el nombre de Mongo ni conectarse por su IP. Las redes internas `messaging`, `recommendations`, y `assistance` limitan cada comunicación a sus participantes. `management` permite acceder al panel de RabbitMQ desde localhost y `gemini_egress` permite a rating-agent y assistant consultar Gemini. [Verificación de aislamiento](docs/network-validation.json).

**Recorrido de una valoración.** La API publica voto y comentario juntos en la cola durable `reviews.submit` y devuelve HTTP 202 cuando RabbitMQ confirma la recepción. El consumidor `ingestion` guarda la reseña en MongoDB y publica `review.persisted`. El identificador de la interacción permite reintentar sin duplicar el voto. El recomendador recibe el evento y actualiza únicamente el perfil afectado.

## 3. Limpieza e inferencia de ratings

1. **Reglas determinísticas.** `quality-agent` normaliza títulos, años, duraciones, géneros, ratings IMDb y fechas. Al deduplicar películas reasigna las reseñas al registro conservado. También depura spam, reseñas huérfanas y votos duplicados por usuario y película. Las identidades ambiguas quedan en revisión.
   - **Valores no verificables.** Las reglas no adivinan valores. Un año o una duración negativos, un rating IMDb no numérico o fuera de 0–10 (por ejemplo `60`) y una fecha `dd/mm` ambigua se guardan como desconocidos. El valor original queda en `quality_audit`. En el dataset de la cátedra esto afecta a 90 años, 78 duraciones, 268 ratings IMDb (193 mayores que 10, 57 negativos y 18 textos) y 70 fechas de reseña ambiguas.
   - **Deduplicación conservadora.** Primero se fusionan las películas con el mismo IMDb, título, año, tipo y dirección, y sin conflicto de duración: 674 registros. Una pasada de respaldo revisa después las copias con el mismo IMDb que esa regla no agrupa. Exige el mismo tipo, el mismo título sin artículo inicial, duraciones compatibles y los mismos años conocidos. Tolera una copia sin año y la falta de dirección solo en series. Conserva la copia con año y fusionó 23 registros más:
     - 12 con una copia sin año: en 3 el año original era negativo y en 9 ya faltaba en el dataset;
     - 10 series sin dirección registrada;
     - 1 con una variante de título con artículo inicial («The Cross of Iron» y «Cross of Iron»).

     En total se fusionaron 697 registros y no quedan grupos con el mismo IMDb en revisión. Si dos obras distintas comparten IMDb, no se fusionan y quedan visibles en `/audit`.
2. **Inferencia semántica.** Si una reseña válida tiene texto pero carece de nota, `rating-agent` pide a Gemini un entero de 1 a 5 y una justificación. Valida la respuesta, identifica la nota como estimada y reutiliza la inferencia para textos idénticos. El modelo predeterminado es `gemini-flash-lite-latest` y puede configurarse con `GEMINI_MODEL`. En una prueba de arranque en frío con Gemini real se completaron 2.129 calificaciones auditadas, sin pendientes, y el recomendador alcanzó `ready: true`. La prueba incluyó un cambio de modelo y la reanudación desde lotes guardados.
3. **Persistencia.** Cada corrección guarda su regla, motivo y valores anteriores y nuevos en `quality_audit`. Los agentes registran su finalización en `system_state`. El recomendador consulta esas marcas incluso si arranca después de que terminaron los agentes.

## 4. Auditoría visual

La ruta oculta [localhost:8080/audit](http://localhost:8080/audit) se abre por URL directa y no figura en la navegación pública. El tablero muestra operaciones por regla, documentos intervenidos y notas inferidas o pendientes. Para inspeccionar un caso, filtrar por regla o colección y desplegar un registro: muestra el antes, el después y el motivo. Para notas imputadas también muestra el comentario, el modelo y la justificación. Una película puede tener varias correcciones, por lo que el total de operaciones puede superar el de documentos.

## 5. Motor de recomendaciones

Se eligió **filtrado por contenido** porque una película con pocas reseñas puede recomendarse a partir de su ficha. El modelo permite explicar cada sugerencia por coincidencias de género, dirección, reparto o trama. La personalización incorpora el historial del usuario sin exigir que otros perfiles hayan visto las mismas películas.

- **Similares.** Python y scikit-learn representan los metadatos y la sinopsis con `CountVectorizer`. Los nombres conservan su rol para distinguir actuación de dirección. Con ambos grupos disponibles, la similitud coseno pondera 75 % los metadatos y 25 % el texto. Se calculan similitudes en bloques de 128 películas y se guardan los 50 vecinos positivos más cercanos por título.
- **Calidad.** Dentro de esos vecinos se ordena por `similitud × (0,8 + 0,2 × Q)`. La calidad `Q` es el rating IMDb ponderado y normalizado a 0–1. Combina la media de la película y la del catálogo según la cantidad de votos, de modo que una sola nota alta tiene poca influencia.
- **Para cada perfil.** Las notas 4–5 favorecen a los vecinos de las películas que gustaron, 1–2 los penalizan y 3 es neutral. La distancia a 3 determina el peso y una nota inferida pesa la mitad. Se excluyen películas ya reseñadas, se ajusta por calidad y se diversifican género y dirección. Cuando falta historial útil, se ofrecen títulos por calidad ponderada.
- **Latencia y reinicio.** Los vecinos se guardan en el volumen del modelo y los perfiles en MongoDB. Las consultas HTTP leen resultados en memoria. Para 19.145 películas y 2.000 perfiles, la construcción del modelo tardó 54,3 s en la última medición; una medición anterior, con 19.168 películas y el equipo menos cargado, dio 33,95 s. La reutilización tardó entre 2,85 s y 9,3 s según la carga del equipo. La latencia se midió con 200 consultas locales por nginx:
- con 5 clientes concurrentes desde un contenedor, a través de `host.docker.internal`, el p95 fue 25,09 ms ([medición](docs/recommender-validation.json)); una medición anterior desde el host dio 9,10 ms;
- con un cliente secuencial desde el host, el p95 fue de 14 a 21 ms según el endpoint.

Al reiniciar con los volúmenes persistidos, se reutilizan los datos saneados y el modelo. El catálogo se puede explorar mientras el recomendador carga los resultados guardados. Las recomendaciones y las nuevas valoraciones se habilitan cuando `/api/status` devuelve `ready: true`.

## 6. IA en la interfaz

El servicio `assistant` usa Gemini Flash-Lite mediante HTTPS. Procesa las solicitudes en segundo plano y guarda los resultados en MongoDB. La latencia de trabajos nuevos depende de la red y de la cuota. Solo los dos servicios de inferencia reciben la clave.

- **Traducción al español.** El selector «Español (IA)» traduce la sinopsis y las reseñas visibles. Los títulos del catálogo se localizan por lotes con Gemini y se guardan en MongoDB para reutilizarlos en las tarjetas, las recomendaciones y la ficha. Después de la limpieza, el asistente también traduce en segundo plano los títulos aún pendientes, de a 32 y empezando por las películas con más votos en IMDb. Para reservar cuota de Gemini a la traducción y al chat, ese relleno se limita a 60 lotes por día UTC. El tope se configura con `TITLE_BACKFILL_DAILY_BATCHES`; el valor `0` lo desactiva. Los títulos visibles en pantalla se traducen igual, a pedido. El buscador acepta el título original y el español disponible, incluso sin tildes. Los resultados se conservan al reiniciar.
- **Chat cinéfilo.** El chat consulta MongoDB por título, género, dirección, año o década y límites de duración. Los pedidos verificables se resuelven con las fichas y sin esperar a Gemini. Las preguntas narrativas se procesan con Gemini a partir de candidatas del catálogo y del historial reciente. Para «Recomendame ciencia ficción de los años 90, sin terror», devuelve tres sugerencias con tarjetas que abren las fichas. Si el pedido indica una cantidad, devuelve esa cantidad, hasta 10. Las coincidencias de género y dirección entre títulos se verifican en el catálogo. La interfaz identifica las respuestas generadas, que pueden contener errores.
