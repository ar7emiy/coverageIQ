# Platform architecture

## Components

```mermaid
flowchart LR
  subgraph Browser
    UI[Angular SPA<br/>viewer + upload]
  end
  subgraph Container["coverageiq image (ROLE=all)"]
    API[Fastify API<br/>/api/*, static SPA]
    Q[Job queue<br/>in-process or BullMQ]
    W[Analysis worker]
    PDF[poppler-utils<br/>pdfinfo / pdftotext / pdftoppm]
    AG[Agent pipeline<br/>RULE-000 → gated rules]
  end
  FS[("$DATA_DIR<br/>input/ output/ jobs/")]
  SK[("skills/<br/>read-only")]
  AOAI[Azure OpenAI<br/>chat + vision deployments]

  UI -- upload / poll / fetch --> API
  API --> FS
  API --> Q --> W
  W --> PDF
  W --> AG --> AOAI
  AG --> SK
  W --> FS
```

| Package | Responsibility |
|---|---|
| `shared` | The analysis **contract**: TypeScript types, a markdown parser that ports `server/parseAnalysis.js` exactly, the markdown renderer the pipeline uses to write analyses, and the citation, section and highlight helpers the viewer uses. Both the backend and the web app import it, so the format is defined in one place. |
| `backend` | `config.ts` (environment variables), `pdf/extract.ts` (poppler + OCR), `agent/*` (skills loader, prompts, LLM providers, evidence verification, pipeline), `jobs/*` (processor, queues), `storage/store.ts` (filesystem), `api/app.ts` (HTTP), `main.ts` (roles, shutdown). |
| `web` | Angular 22 standalone components with signals. It ports the POC viewer (coverage cards, rule deck, filters, search, pdf.js highlights, the cube loader) and adds upload, job progress, re-run and download. The POC stylesheet is copied verbatim into `src/styles/coverageiq.css`. |

## Request and job flow

1. **Upload.** The browser sends `POST /api/submissions` (multipart, one PDF).
   - The API checks the size (`MAX_UPLOAD_MB`) and the `%PDF-` magic bytes.
   - It allocates the next free 3-digit prefix with an exclusive create, so
     concurrent uploads cannot collide.
   - It stores the file as `input/NNN_<sanitized-name>.pdf`, writes
     `jobs/NNN.json` with status `queued`, enqueues the prefix and returns
     `202`.
2. **Extraction.** The worker sets the status to `extracting`.
   - It runs `pdfinfo` (page count, damage check), then `pdftotext`, and
     splits the output into pages.
   - Pages without a text layer are rendered with `pdftoppm` and transcribed
     by the vision deployment.
3. **Analysis.** The status moves through `classifying`, then `evaluating`
   with a progress count.
   - RULE-000 classifies the four coverage parts.
   - Only the rules of the parts marked present are evaluated, in parallel
     (`LLM_CONCURRENCY`).
   - Every quote is checked against the extracted text. See
     [analysis-pipeline.md](analysis-pipeline.md).
4. **Output.** The worker renders the POC markdown format and writes it
   atomically to `output/NNN_<name>_analysis.md`. Older outputs for the same
   prefix are removed. The job becomes `complete`, carrying token usage and
   verification counts, or `failed` with a user-facing error.
5. **View.** The SPA polls `GET /api/submissions` every 3 s.
   - When `outputUpdatedAt` changes, it fetches `GET /api/submissions/:prefix`,
     which returns the parsed analysis in the same JSON shape as the POC
     server.
   - It then renders the analysis and loads `/pdf` into pdf.js for
     highlights.

## HTTP API

| Method & path | Purpose |
|---|---|
| `GET /healthz` | Liveness: the process is up. |
| `GET /readyz` | Readiness: `DATA_DIR` is writable. Reports the role, queue kind and provider. |
| `GET /api/info` | Version, provider, model, demo flag, upload limit, the loaded rules. |
| `GET /api/submissions` | Every prefix with its input/output file names, job state and `outputUpdatedAt`. |
| `GET /api/submissions/:prefix` | Parsed analysis (POC-compatible JSON) plus job info. |
| `GET /api/submissions/:prefix/pdf` | The uploaded PDF (inline). |
| `GET /api/submissions/:prefix/analysis.md` | The raw markdown (download). |
| `POST /api/submissions` | Upload (multipart field `file`). Returns `202` and the new job; `413` too large, `415` not a PDF, `400` no file. |
| `POST /api/submissions/:prefix/reanalyze` | Queue the analysis again. Returns `409` if a job is already queued or running. |
| anything else | The SPA (`index.html` fallback; hashed assets cached as immutable). |

## Storage

All state is files under `DATA_DIR`. There is no database.

```
$DATA_DIR/
├── input/   NNN_<name>.pdf              uploaded policies
├── output/  NNN_<name>_analysis.md      analyses (same format as the POC/OneDrive)
└── jobs/    NNN.json                    job status, usage, verification, errors
```

`input/` and `output/` use exactly the POC's folder contract. That gives you
the following:

- **Migration.** Copy an existing OneDrive or `test_coverageIQ_data` folder
  into the volume and the platform lists those submissions. Prefixes without
  a job file show as plain analyses, or as "Analyze now" when only the PDF
  exists.
- **Interoperability.** The POC servers (`server/`, `server-python/`) can be
  pointed at the same folders.
- **Backup** is a copy of the volume.

Writes go to a temporary file and are then renamed, so readers never see a
half-written analysis.

## Roles and scaling

`ROLE` selects what a container does:

| Role | Serves | Runs jobs | Queue |
|---|---|---|---|
| `all` (default) | API + UI | yes, in-process | `InlineQueue`: FIFO, `WORKER_CONCURRENCY` jobs at a time; re-queues interrupted jobs on start |
| `api` | API + UI | no | `RedisQueue` (BullMQ); `REDIS_URL` required |
| `worker` | `/healthz` and `/readyz` only | yes | `RedisQueue`; `REDIS_URL` required |

**Single container (`all`).** This is the right default. Analysis work is
dominated by model latency, and one container handles a small team's volume.
Run one replica: the in-process queue is not shared between replicas.

**Scaled.** Run N `api` replicas behind a load balancer and M `worker`
replicas sharing:

- a Redis instance (BullMQ; jobs are retried once, with a 10-minute lock);
- a **shared read-write-many volume** for `DATA_DIR` (Azure Files, EFS,
  Filestore or NFS).

The compose file `docker-compose.scaled.yml` and the kustomize overlay
`deploy/kubernetes/overlays/scaled` set this up.

Shutdown is graceful. On `SIGTERM` the HTTP server stops accepting
connections. What happens to running jobs depends on the queue:

- **BullMQ workers** wait for their active jobs to finish, so set the
  platform's termination grace period long enough. The Kubernetes worker uses
  300 s.
- **`ROLE=all`.** A job cut off by the restart is re-queued when the
  container starts again.

`tini` is PID 1, so signals reach Node.

## Security model

- **Container.** It runs as the non-root `node` user (uid 1000) and works with
  a read-only root filesystem when `/tmp` is writable. Only `DATA_DIR` and
  `/tmp` are written.
- **Authentication.** The app has none of its own beyond optional HTTP Basic
  auth (`BASIC_AUTH_USER` / `BASIC_AUTH_PASSWORD`, timing-safe compare). In
  production, put it behind the platform's identity layer:
  - Azure Container Apps built-in authentication (Entra ID);
  - an OIDC proxy or ingress auth;
  - AWS ALB + Cognito / OIDC;
  - Google IAP.
- **Secrets.** Secrets come only from environment variables. On Azure, prefer
  managed identity: leave `AZURE_OPENAI_API_KEY` empty and the backend uses
  `DefaultAzureCredential`. API errors are logged without keys.
- **Uploads.**
  - Size-capped while streaming.
  - Checked for PDF magic bytes, then for readability by `pdfinfo` before
    analysis.
  - File names are sanitized; prefixes are allocated by the server.
  - Poppler tools run with timeouts and as the unprivileged user.
- **Prompt injection.**
  - The policy text is wrapped in page markers and presented as data, in a
    separate message from the instructions.
  - Output is constrained by a strict JSON schema.
  - The renderer forces single-line fields and strips heading syntax, so
    model output cannot inject sections into the markdown.
  - Quotes that are not found in the document are marked "Unverified", and a
    favorable verdict that rests only on them is downgraded to
    `MANUAL_REVIEW`.
- **Web.** The UI ships with all its assets: fonts, pdf.js and its worker,
  three.js and gsap. It makes no CDN or third-party requests. Responses carry
  `nosniff`, `SAMEORIGIN` and a same-origin referrer policy.
