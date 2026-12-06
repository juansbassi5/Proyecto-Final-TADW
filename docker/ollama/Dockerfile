FROM python:3.12-slim-bookworm AS install
ARG TARGETARCH
COPY install_cpu.py /tmp/install_cpu.py
RUN python /tmp/install_cpu.py "$TARGETARCH"

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libgomp1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=install /opt/ollama/ /usr/local/
ENV OLLAMA_HOST=0.0.0.0:11434
EXPOSE 11434
ENTRYPOINT ["ollama"]
CMD ["serve"]
