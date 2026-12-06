FROM python:3.12-slim-bookworm
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OPENBLAS_NUM_THREADS=2 OMP_NUM_THREADS=2
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home flix && mkdir /models && chown flix /models
COPY src ./src
COPY tests ./tests
USER flix
CMD ["uvicorn", "src.app:app", "--host", "0.0.0.0", "--port", "8000"]
