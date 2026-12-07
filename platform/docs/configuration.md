# Configuration reference

Everything is an environment variable, so the same image runs unchanged on
any platform. [`../.env.example`](../.env.example) is a ready-to-copy version
of this table. Put API keys and passwords in your platform's secret store
(Azure Key Vault references, AWS Secrets Manager, GCP Secret Manager,
Kubernetes Secrets), not in plain configuration.

## AI provider

| Variable | Default | Description |
|---|---|---|
| `LLM_PROVIDER` | auto | `azure-openai`, `openai` or `mock`. Auto: `azure-openai` if `AZURE_OPENAI_ENDPOINT` is set, else `openai` if `OPENAI_API_KEY` is set, else `mock` (demo mode). |
| `AZURE_OPENAI_ENDPOINT` | — | `https://<resource>.openai.azure.com` (or `.cognitiveservices.azure.com`). |
| `AZURE_OPENAI_DEPLOYMENT` | — | Deployment name of the analysis model. Must support `json_schema` structured outputs. |
| `AZURE_OPENAI_API_KEY` | — | **Secret.** Leave empty to use Microsoft Entra ID (`DefaultAzureCredential`: managed identity, workload identity, environment credentials, `az login`). The identity needs the **Cognitive Services OpenAI User** role. |
| `AZURE_OPENAI_API_VERSION` | `2024-10-21` | Data-plane API version. |
| `AZURE_OPENAI_VISION_DEPLOYMENT` | analysis deployment | Deployment used to OCR scanned pages (needs image input). |
| `OPENAI_API_KEY` | — | **Secret.** For OpenAI or any OpenAI-compatible gateway. |
| `OPENAI_BASE_URL` | OpenAI | Base URL of a compatible endpoint. |
| `OPENAI_MODEL` | — | Model name for analysis. |
| `OPENAI_VISION_MODEL` | `OPENAI_MODEL` | Model for OCR. |

## Model call tuning

| Variable | Default | Description |
|---|---|---|
| `LLM_CONCURRENCY` | `4` | Rules evaluated in parallel per document. Lower it if you hit rate limits (429s). |
| `LLM_MAX_OUTPUT_TOKENS` | `8000` | `max_completion_tokens` per call. Reasoning models count reasoning tokens against this. |
| `LLM_REASONING_EFFORT` | unset | `minimal`, `low`, `medium` or `high`, for reasoning models only. |
| `LLM_TEMPERATURE` | unset | Leave unset for reasoning models, which reject it. |
| `LLM_TIMEOUT_MS` | `300000` | Per-request timeout. |
| `LLM_MAX_RETRIES` | `4` | SDK retries with backoff on 429/5xx. |
| `MAX_DOCUMENT_CHARS` | `400000` | Larger documents are rejected; ~4 characters per token. |

## PDF processing

| Variable | Default | Description |
|---|---|---|
| `MAX_UPLOAD_MB` | `50` | Upload size limit. Also raise your ingress body limit to match. |
| `MAX_PAGES` | `400` | Page limit. |
| `OCR_ENABLED` | `true` | OCR scanned pages with the vision model. |
| `OCR_MAX_PAGES` | `40` | Most scanned pages OCR'd per document. |
| `OCR_DPI` | `150` | Render resolution for OCR. |
| `SCANNED_PAGE_MIN_CHARS` | `40` | A page with fewer letters or digits than this is treated as scanned. |
| `PDF_TOOL_TIMEOUT_MS` | `120000` | Timeout for each poppler command. |

## Runtime

| Variable | Default (image) | Description |
|---|---|---|
| `ROLE` | `all` | `all` = API + UI + in-process worker. `api` and `worker` split them and need `REDIS_URL`. |
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address. |
| `DATA_DIR` | `/data` | Persistent storage (`input/`, `output/`, `jobs/`). Mount a volume here. |
| `REDIS_URL` | — | Enables the BullMQ queue, e.g. `redis://host:6379` or `rediss://:<password>@host:6380` (TLS). |
| `WORKER_CONCURRENCY` | `2` | Documents analyzed at once per worker. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug` or `trace`. JSON logs go to stdout. |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASSWORD` | — | Optional HTTP Basic auth (**secret**). Set both or neither. `/healthz` and `/readyz` stay open. |
| `SKILLS_DIR` | `/app/skills` | Rule definitions. Mount a different folder to change the rules without rebuilding. |
| `WEB_DIR` | built-in | The Angular build to serve. |

The image runs as uid/gid 1000. A mounted `DATA_DIR` must be writable by that
user. `/readyz` returns `503` when it isn't.

## Throughput sizing

Per document, the pipeline makes about 1 + (number of gated rules) model
calls, `LLM_CONCURRENCY` at a time. At most `WORKER_CONCURRENCY` ×
`LLM_CONCURRENCY` requests are in flight per worker. Size your Azure OpenAI
deployment's tokens-per-minute quota for that, or lower the two values. The
SDK's backoff absorbs short bursts of 429s.
