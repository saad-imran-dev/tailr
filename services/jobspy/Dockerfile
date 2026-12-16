FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app.py .

# `docker build --target test -t tailr-jobspy-test services/jobspy && docker run --rm tailr-jobspy-test`
FROM base AS test
RUN pip install pytest==9.2.0 httpx==0.29.0
COPY test_app.py .
CMD ["python", "-m", "pytest", "-q", "-p", "no:cacheprovider"]

# Last stage, so a plain build (docker compose) gets the service and not the tests.
FROM base AS runtime
RUN useradd --system --no-create-home sidecar
USER sidecar
EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8099/health', timeout=3)"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8099"]
