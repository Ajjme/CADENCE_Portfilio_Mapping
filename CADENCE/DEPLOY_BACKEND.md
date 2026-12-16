# Deploying the backend to Google Cloud Run

The FastAPI backend runs as a container on Cloud Run, built from `Dockerfile`
in this folder. The frontend on Cloudflare calls it.

## Settings

| Setting | Value | Why |
| --- | --- | --- |
| Memory | 2 GiB | A run of the 6 default assets peaked at 971 MB locally. Cloud Run also counts files on disk as memory: the precomputed files (about 190 MB) and each run's results |
| CPU | 1 | |
| Max instances | 1 | Keeps a run and its Results on the same server, since each server has its own disk |
| Request timeout | 30 minutes | Runs and the Market Study can take several minutes |
| `CADENCE_DATA_URL` | The R2 `precomputed/v2` address | Where the backend downloads the precomputed files when it starts |
| `CADENCE_API_ORIGINS` | The frontend's address | Lets the frontend call the backend from the browser |

Cloud Run stops the server when nobody is using it and starts it again on the
next request. The first request after that waits while it starts and
downloads the precomputed files. Runs aren't kept once the server stops.

## One-time setup

1. In the [Google Cloud console](https://console.cloud.google.com/), create a
   project and link a billing account. Cloud Run's free tier covers demo use,
   but it needs a billing account.
2. Under Billing → Budgets & alerts, add a small budget (like $5) with email
   alerts, so any unexpected cost shows up early.
3. Install the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install),
   then run `gcloud init` to log in and pick the project.

## Deploy

From this `CADENCE` folder, on one line:

```
gcloud run deploy cadence-api --source . --region us-east1 --memory 2Gi --cpu 1 --max-instances 1 --timeout 1800 --allow-unauthenticated --set-env-vars "CADENCE_DATA_URL=https://pub-70415b32649b4091baaff3a091a87a07.r2.dev/precomputed/v2,CADENCE_API_ORIGINS=https://cadence-frontend.cadence-mapping.workers.dev"
```

Keep the quotes around the `--set-env-vars` value. Without them, PowerShell
splits it at the comma and joins the two settings into one with a space, so
the backend gets a broken `CADENCE_DATA_URL` and crashes at startup trying to
download its data. Command Prompt works either way.

The first time, it asks to turn on the Cloud Run, Cloud Build, and Artifact
Registry services and to create a place for the images. Answer yes to each.
Google builds the container from `Dockerfile` (a few minutes), then prints
the service URL, ending in `run.app`.

Check it at `<service URL>/api/health` and `<service URL>/docs`.

To deploy new code, run the same command again.

## Point the frontend at it

In `frontend`, make `.env.production.local` (git ignores it) with:

```
VITE_API_URL=<service URL>
```

then run `npm run deploy` there.

## Moving to another host later

The same `Dockerfile` runs on any Docker host, like a Duke VCM VM. Set the same
two environment variables there, give it HTTPS, and change `VITE_API_URL`.
