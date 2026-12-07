# CoverageIQ Platform

A self-contained, cloud-neutral packaging of CoverageIQ: **one Docker image**
that serves an Angular web app, accepts policy PDF uploads, extracts the text
(with OCR for scanned pages), runs the AI analysis against the rules in
[`../skills/`](../skills/), and shows the result in the same viewer the POC
uses.

It replaces the POC's external pieces — the Copilot Studio agent and the
OneDrive hand-off — with components that run inside the container:

| POC (unchanged, still in the repo) | Platform (this folder) |
|---|---|
| Copilot Studio agent reads `AGENT_SYSTEM_INSTRUCTIONS.md` + skills | Built-in agent pipeline loads the **same** `skills/` folder |
| Agent writes `NNN_<name>_analysis.md` to OneDrive via MCP | Pipeline writes the same file to `$DATA_DIR/output/` |
| PDF dropped into the OneDrive input folder | PDF uploaded in the UI, stored in `$DATA_DIR/input/` |
| `server/` (Node) or `server-python/` + `public/index.html` | Fastify API + Angular 22 SPA, one container |
| Microsoft model behind Copilot Studio | Azure OpenAI (or any OpenAI-compatible endpoint) |

Nothing outside `platform/` was modified. The POC servers still work against
the same folder layout, and they can read the analyses the platform writes
(this is covered by a test).

## Quick start

```bash
# From the repository root (the build needs ../skills)
docker build -f platform/Dockerfile -t coverageiq:latest .

# Demo mode (no AI credentials): the full pipeline runs with a keyword matcher
docker run --rm -p 8080:8080 -v coverageiq-data:/data coverageiq:latest
# -> http://localhost:8080

# With Azure OpenAI
docker run --rm -p 8080:8080 -v coverageiq-data:/data \
  -e AZURE_OPENAI_ENDPOINT=https://<resource>.openai.azure.com \
  -e AZURE_OPENAI_DEPLOYMENT=<deployment-name> \
  -e AZURE_OPENAI_API_KEY=<key> \
  coverageiq:latest
```

Or with Compose: `cp platform/.env.example platform/.env`, fill it in, then
`docker compose -f platform/docker-compose.yml up --build`.

Without credentials the app runs in **demo mode**. A banner says so, and
every rule comes back as `MANUAL_REVIEW` with keyword-matched evidence. Use
it to try the workflow, never for real analysis.

## Local development

Requires Node 22+ and poppler-utils (`pdfinfo`, `pdftotext`, `pdftoppm`).

```bash
cd platform
npm ci
npm test                      # 41 backend/contract tests
npm run dev                   # API on :8080 (tsx watch)
npm start -w web              # Angular dev server on :4200, proxies /api
npm run build                 # production build of all three packages
```

## Layout

```
platform/
├── shared/        @coverageiq/shared   analysis contract: types, parser, renderer,
│                                       citation + highlight helpers (used by both sides)
├── backend/       @coverageiq/backend  Fastify API, PDF extraction, agent pipeline,
│                                       job queue, filesystem store
├── web/           @coverageiq/web      Angular 22 SPA (zoneless, signals, pdf.js, three.js)
├── deploy/kubernetes/                  kustomize base (single pod) + scaled overlay
├── Dockerfile (+ .dockerignore)        multi-stage build; context = repo root
├── docker-compose.yml                  single container
├── docker-compose.scaled.yml           api + workers + Redis
├── .env.example                        every setting, documented
└── docs/
    ├── architecture.md                 components, data flow, storage, scaling
    ├── analysis-pipeline.md            PDF processing, agent, verification, limits
    ├── configuration.md                environment variable reference
    └── deployment.md                   Docker, Kubernetes, Azure, AWS, GCP
```

## Documentation

- [Architecture](docs/architecture.md)
- [Analysis pipeline](docs/analysis-pipeline.md)
- [Configuration reference](docs/configuration.md)
- [Deployment guide](docs/deployment.md): Docker, Kubernetes, Azure Container
  Apps, AWS ECS/Fargate, Google Cloud Run

The POC and its Copilot Studio design are documented in the repository root
[`README.md`](../README.md) and [`docs/`](../docs/).
