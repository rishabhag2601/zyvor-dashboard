# Two-stage build: dependencies are installed in a "builder" image, and only the
# installed packages plus our code are copied into a slim runtime image.

FROM python:3.12-slim AS builder
WORKDIR /build
COPY pyproject.toml ./
COPY app ./app
# Installs the project and its dependencies into /install (no dev tools).
RUN pip install --no-cache-dir --prefix=/install .

FROM python:3.12-slim
WORKDIR /srv
# Run as a non-root user: if the app is ever compromised, it can't modify the system.
RUN useradd --create-home --uid 10001 appuser
COPY --from=builder /install /usr/local
COPY app ./app
USER appuser
EXPOSE 8000
# Docker marks the container unhealthy if the liveness endpoint stops answering.
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/v1/health/live')" || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
