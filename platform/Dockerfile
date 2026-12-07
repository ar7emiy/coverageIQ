# syntax=docker/dockerfile:1.7
# ============================================================================
# CoverageIQ platform image — Angular UI + Node API + analysis worker.
#
# Build from the REPOSITORY ROOT (the image includes the unchanged skills/
# folder, which is the agent's rule set):
#
#   docker build -f platform/Dockerfile -t coverageiq:latest .
#   docker build -f platform/Dockerfile --target test .     # run the test suite
#
# Behind a TLS-inspecting corporate proxy, pass its CA certificate as a build
# secret (never baked into the image):
#   docker build --secret id=extra_ca,src=/path/to/proxy-ca.pem -f platform/Dockerfile .
#
# Runs anywhere that runs a Linux container: Azure Container Apps / App
# Service / AKS, AWS ECS / App Runner / EKS, Google Cloud Run / GKE, or a VM.
# Configuration is environment variables only (see platform/.env.example).
# ============================================================================

ARG NODE_IMAGE=node:22-bookworm-slim

# ---------- 1. install all dependencies (cached on the manifests) ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app/platform
COPY platform/package.json platform/package-lock.json ./
COPY platform/shared/package.json shared/
COPY platform/backend/package.json backend/
COPY platform/web/package.json web/
RUN --mount=type=cache,target=/root/.npm --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --no-audit --no-fund

# ---------- 2. build shared + backend + Angular ----------
FROM deps AS build
COPY platform/ ./
RUN npm run build

# ---------- 3. test (optional target: --target test) ----------
# Runs the backend suite: parser parity with the POC, PDF extraction on the
# sample policies, the agent pipeline, the Azure OpenAI request contract and
# the HTTP API. Needs poppler and the repo files the tests read (read-only).
FROM build AS test
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
COPY skills/ /app/skills/
COPY test_coverageIQ_data/ /app/test_coverageIQ_data/
COPY server/parseAnalysis.js /app/server/parseAnalysis.js
COPY public/index.html /app/public/index.html
RUN npm test

# ---------- 4. production-only node_modules for the server ----------
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app/platform
COPY platform/package.json platform/package-lock.json ./
COPY platform/shared/package.json shared/
COPY platform/backend/package.json backend/
COPY platform/web/package.json web/
RUN --mount=type=cache,target=/root/.npm --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund -w @coverageiq/backend -w @coverageiq/shared

# ---------- 5. runtime ----------
FROM ${NODE_IMAGE} AS runtime
# poppler-utils: pdfinfo / pdftotext / pdftoppm (PDF text extraction and OCR
# page rendering). tini: PID 1 that reaps the poppler child processes.
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils tini ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown node:node /data

WORKDIR /app
# Same relative layout as the repository, so default paths also work.
COPY --from=prod-deps /app/platform/node_modules platform/node_modules
COPY --from=build /app/platform/package.json platform/package.json
COPY --from=build /app/platform/shared/package.json platform/shared/package.json
COPY --from=build /app/platform/shared/dist platform/shared/dist
COPY --from=build /app/platform/backend/package.json platform/backend/package.json
COPY --from=build /app/platform/backend/dist platform/backend/dist
COPY --from=build /app/platform/web/dist/web/browser platform/web/dist/web/browser
COPY skills/ skills/

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    ROLE=all \
    DATA_DIR=/data \
    SKILLS_DIR=/app/skills \
    WEB_DIR=/app/platform/web/dist/web/browser

USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "platform/backend/dist/main.js"]
