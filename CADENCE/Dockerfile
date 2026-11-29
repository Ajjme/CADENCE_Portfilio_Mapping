# The FastAPI backend as a container, for Google Cloud Run (or any Docker host,
# like a Duke VCM VM). The precomputed files aren't in the image: the backend
# downloads them from Cloudflare R2 when it starts (CADENCE_DATA_URL).
#
# Deploy from this CADENCE folder (see DEPLOY_BACKEND.md for the one-time setup):
#
#   gcloud run deploy cadence-api --source . --region us-east1 \
#     --memory 2Gi --cpu 1 --max-instances 1 --timeout 1800 --allow-unauthenticated \
#     --set-env-vars CADENCE_DATA_URL=<R2 address>,CADENCE_API_ORIGINS=<frontend address>

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Installed in place (-e) so the code finds Data/ next to it, the same way it
# does in the repository.
COPY pyproject.toml ./
COPY src ./src
RUN pip install -e ".[api,geo]"

COPY Data ./Data
COPY Data_Catalogs ./Data_Catalogs

# Cloud Run tells the container which port to listen on in PORT.
EXPOSE 8080
CMD exec python -m uvicorn cadence.api.main:app --app-dir src --host 0.0.0.0 --port ${PORT:-8080}
