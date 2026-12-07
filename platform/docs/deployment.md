# Deployment guide

The deliverable is one OCI image, `coverageiq`. Every cloud needs the same
four things:

1. **Run the container** on port 8080, with health checks on `/healthz`
   (liveness) and `/readyz` (readiness).
2. **Persist `/data`.** A volume writable by uid 1000. With more than one
   replica, it must be shared (read-write-many).
3. **Provide settings** through environment variables, with the API key (or a
   managed identity) supplied as a secret. See
   [configuration.md](configuration.md).
4. **Put HTTPS and sign-in in front of it.** The app has no user management
   of its own.

Pick a topology:

| Topology | When | Pieces |
|---|---|---|
| **Single container** (`ROLE=all`) | Default; a team's daily volume | 1 replica + 1 volume |
| **Scaled** (`ROLE=api` + `ROLE=worker`) | High volume or availability needs | N api + M workers + Redis + a shared RWX volume |

---

## Build and publish the image

The build context is the **repository root**, because the image includes
`skills/`.

```bash
docker build -f platform/Dockerfile -t coverageiq:1.0.0 .

# Optional: run the test suite inside the build
docker build -f platform/Dockerfile --target test .

# Behind a TLS-inspecting proxy, pass its CA to npm during the build
docker build -f platform/Dockerfile \
  --secret id=extra_ca,src=/path/to/corporate-ca.pem -t coverageiq:1.0.0 .
```

Push the image to your registry:

```bash
# Azure Container Registry
az acr login -n <registry>
docker tag coverageiq:1.0.0 <registry>.azurecr.io/coverageiq:1.0.0
docker push <registry>.azurecr.io/coverageiq:1.0.0
# or build in the cloud, no local Docker needed:
az acr build -r <registry> -f platform/Dockerfile -t coverageiq:1.0.0 .

# AWS ECR:  <account>.dkr.ecr.<region>.amazonaws.com/coverageiq:1.0.0
# GCP:      <region>-docker.pkg.dev/<project>/<repo>/coverageiq:1.0.0
```

The image is `linux/amd64` when built on an amd64 host. For Graviton or other
ARM hosts, build with `docker buildx build --platform linux/arm64`.

---

## Docker Compose (VM or on-premises)

```bash
cp platform/.env.example platform/.env           # fill in Azure OpenAI settings
docker compose -f platform/docker-compose.yml up -d --build
```

The scaled variant runs Redis, an api container and workers:

```bash
docker compose -f platform/docker-compose.scaled.yml up -d --build --scale worker=3
```

Put a reverse proxy (Caddy, nginx, Traefik) in front for TLS. Allow request
bodies of at least `MAX_UPLOAD_MB`.

---

## Kubernetes (AKS, EKS, GKE, OpenShift, anything)

The manifests are kustomize bases under `platform/deploy/kubernetes/`.

```bash
# 1. Image: set your registry
cd platform/deploy/kubernetes/base
kustomize edit set image coverageiq=<registry>/coverageiq:1.0.0   # or edit kustomization.yaml

# 2. Secret (not part of the kustomization, so it is never committed)
kubectl create namespace coverageiq
kubectl -n coverageiq create secret generic coverageiq-secrets \
  --from-literal=AZURE_OPENAI_API_KEY=<key>
#    Using workload identity instead? Skip the key and see the Azure notes below.

# 3. Settings: edit configmap.yaml (endpoint, deployment, limits)

# 4. Deploy
kubectl apply -k platform/deploy/kubernetes/base                 # single pod
kubectl apply -k platform/deploy/kubernetes/overlays/scaled      # api x2 + workers + redis
```

**Base** (`ROLE=all`):

- one replica with the `Recreate` strategy (two pods must not share the
  in-process queue);
- a 10 Gi RWO PVC;
- non-root, `readOnlyRootFilesystem`, `/tmp` as `emptyDir`;
- liveness and readiness probes;
- an Ingress with `proxy-body-size: 60m`.

**Scaled overlay:**

- 2 api replicas with rolling updates;
- a worker Deployment with a 300 s termination grace period;
- an in-cluster Redis, for evaluation only;
- a PVC patched to **ReadWriteMany**. Set the storage class:

| Cloud | RWX storage class |
|---|---|
| AKS | `azurefile-csi` (or `azurefile-csi-premium`) |
| EKS | EFS CSI driver (`efs-sc`) |
| GKE | Filestore CSI (`standard-rwx`) |

For production, replace `redis.yaml` with a managed Redis: Azure Cache for
Redis, ElastiCache or Memorystore. Set `REDIS_URL` in `api-patch.yaml` and
`worker.yaml`; use `rediss://` for TLS.

> The manifests were checked for YAML validity, but `kubectl apply
> --dry-run` and kubeconform were not run against a cluster when they were
> written. Run `kubectl apply -k ... --dry-run=server` once against your
> cluster first.

---

## Azure (target platform)

### Option A: Azure Container Apps (recommended)

Serverless containers with built-in HTTPS, Entra ID sign-in, managed identity
and Azure Files volumes. This is the shortest path to production.

```bash
RG=rg-coverageiq; LOC=westeurope; ENV=cae-coverageiq; APP=coverageiq
ACR=<registry>; SA=<storageaccount>; AOAI=<openai-resource>; DEPLOY=<deployment>

az group create -n $RG -l $LOC
az containerapp env create -g $RG -n $ENV -l $LOC

# Persistent storage: an Azure Files share mounted at /data
az storage account create -g $RG -n $SA --sku Standard_LRS --kind StorageV2
az storage share-rm create -g $RG --storage-account $SA -n coverageiq-data --quota 100
az containerapp env storage set -g $RG -n $ENV --storage-name data \
  --azure-file-account-name $SA \
  --azure-file-account-key "$(az storage account keys list -g $RG -n $SA --query [0].value -o tsv)" \
  --azure-file-share-name coverageiq-data --access-mode ReadWrite

# The app, with a system-assigned identity
az containerapp create -g $RG -n $APP --environment $ENV \
  --image $ACR.azurecr.io/coverageiq:1.0.0 --registry-server $ACR.azurecr.io \
  --registry-identity system --system-assigned \
  --target-port 8080 --ingress external \
  --cpu 1 --memory 2Gi --min-replicas 1 --max-replicas 1 \
  --env-vars AZURE_OPENAI_ENDPOINT=https://$AOAI.openai.azure.com \
             AZURE_OPENAI_DEPLOYMENT=$DEPLOY DATA_DIR=/data

# Keyless access to Azure OpenAI: grant the app's identity the data-plane role
PRINCIPAL=$(az containerapp show -g $RG -n $APP --query identity.principalId -o tsv)
az role assignment create --assignee $PRINCIPAL --role "Cognitive Services OpenAI User" \
  --scope $(az cognitiveservices account show -g <aoai-rg> -n $AOAI --query id -o tsv)
```

The CLI does not mount volumes. Export the app's YAML, add the volume, and
re-apply it:

```bash
az containerapp show -g $RG -n $APP -o yaml > app.yaml
#   under properties.template add:
#     volumes: [{ name: data, storageType: AzureFile, storageName: data }]
#   and under the container:
#     volumeMounts: [{ volumeName: data, mountPath: /data }]
az containerapp update -g $RG -n $APP --yaml app.yaml
```

Then:

- **Sign-in.** Turn on *Authentication* in the portal (Microsoft identity
  provider, "Require authentication"). Users sign in with Entra ID before
  reaching the app; no app change is needed.
- **Probes.** Container Apps uses TCP probes by default. Add HTTP probes for
  `/healthz` and `/readyz` in the same YAML.
- **Upload size.** Container Apps ingress accepts large bodies; the app
  enforces `MAX_UPLOAD_MB`.
- **Azure Files permissions.** The image runs as uid 1000, so the SMB mount
  must be writable by that user. If `/readyz` returns 503 (`DATA_DIR is not
  writable`), check the environment storage's access mode (`ReadWrite`) and
  the mount options.
- **Keep `--max-replicas 1`** in single-container mode. To scale, deploy two
  apps from the same image:
  - `ROLE=api` with external ingress and several replicas;
  - `ROLE=worker` with no ingress, scaled by a Redis-list KEDA rule or a
    fixed count.

  Both mount the same share and set `REDIS_URL` to Azure Cache for Redis
  (`rediss://:<key>@<name>.redis.cache.windows.net:6380`, stored as a Container
  Apps secret).
- **Keys instead of identity.** Store the key as a secret and reference it:
  `az containerapp secret set ... --secrets aoai-key=<key>`, then
  `--env-vars AZURE_OPENAI_API_KEY=secretref:aoai-key`.

### Option B: AKS

Use the Kubernetes manifests above.

- **Storage.** `azurefile-csi` for the scaled overlay; the default
  `managed-csi` disk for the base.
- **Keyless Azure OpenAI.** Enable workload identity on the cluster, create a
  user-assigned identity with the **Cognitive Services OpenAI User** role,
  create a ServiceAccount annotated with
  `azure.workload.identity/client-id: <identity-client-id>`, and federate the
  identity with it. Then, in a small kustomize patch, set the pod's
  `serviceAccountName` to it and label the pod template
  `azure.workload.identity/use: "true"`. `DefaultAzureCredential` picks it up;
  leave `AZURE_OPENAI_API_KEY` unset.

### Option C: Azure App Service (Web App for Containers)

This works for the single-container topology.

- Set `WEBSITES_PORT=8080`.
- Mount an Azure Files share at `/data` (*Configuration → Path mappings*).
- Enable *Authentication* and a system-assigned identity, then grant it the
  same role.

### Azure OpenAI resource checklist

- A deployment of a model with **structured outputs** and **vision**
  (GPT-4o, GPT-4.1 or a GPT-5 family model). Put its name in
  `AZURE_OPENAI_DEPLOYMENT`.
- A tokens-per-minute quota sized for
  `WORKER_CONCURRENCY × LLM_CONCURRENCY` parallel requests of about
  100k input tokens each (most of them cached after the first call).
- Optional: a separate, cheaper vision deployment for OCR in
  `AZURE_OPENAI_VISION_DEPLOYMENT`.
- Private networking: if the resource has public access disabled, run the
  app in a VNet-integrated environment with a private endpoint to the
  resource.

---

## AWS

**ECS on Fargate** (closest to Container Apps):

- **Task definition.** Image from ECR, port 8080, 1 vCPU / 2 GB.
  - Health check:
    `CMD-SHELL, node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1))"`.
  - An EFS volume mounted at `/data`, with an EFS access point whose POSIX
    user is uid/gid 1000 and root directory `/coverageiq` owned by 1000.
  - Secrets (`AZURE_OPENAI_API_KEY` or `OPENAI_API_KEY`) from Secrets Manager
    through the `secrets` block.
- **Service.** Desired count 1 with `ROLE=all`, behind an ALB with an HTTPS
  listener. Sign-in through the ALB's OIDC or Cognito authentication action.
- **Scaling.** Two services from the same task image, `ROLE=api` (behind the
  ALB) and `ROLE=worker` (no load balancer), sharing the EFS access point.
  Set `REDIS_URL` to ElastiCache for Redis (`rediss://` with in-transit
  encryption).
- **Model access from AWS.** Point `AZURE_OPENAI_ENDPOINT` at your Azure
  resource with an API key. Alternatively, use `LLM_PROVIDER=openai` with
  `OPENAI_BASE_URL` set to any OpenAI-compatible gateway that supports
  `json_schema` structured outputs.

**App Runner** fits a demo only: it has no persistent volumes, so analyses
are lost on redeploy.

## Google Cloud

**Cloud Run:**

```bash
gcloud run deploy coverageiq --image <region>-docker.pkg.dev/<project>/<repo>/coverageiq:1.0.0 \
  --port 8080 --cpu 1 --memory 2Gi --min-instances 1 --max-instances 1 \
  --no-cpu-throttling --execution-environment gen2 \
  --set-env-vars AZURE_OPENAI_ENDPOINT=...,AZURE_OPENAI_DEPLOYMENT=...,DATA_DIR=/data \
  --set-secrets AZURE_OPENAI_API_KEY=aoai-key:latest \
  --add-volume name=data,type=nfs,location=<filestore-ip>:/coverageiq \
  --add-volume-mount volume=data,mount-path=/data
```

- **`--no-cpu-throttling` (always-allocated CPU) is required.** Analysis runs
  after the upload request returns, and throttled CPU would stall it.
- **Storage.** Use Filestore (NFS, shown above) for `/data`. A Cloud Storage
  FUSE volume works for low volume, but its rename semantics are weaker.
- **Sign-in.** Identity-Aware Proxy in front of the service.
- **Scaling.** Two services (`ROLE=api`, `ROLE=worker`) sharing the volume,
  with Memorystore for Redis on a VPC connector.

GKE: use the Kubernetes manifests with `standard-rwx` (Filestore) for the
scaled overlay.

---

## Operations

- **Logs.** JSON lines on stdout, collected by every platform. Each job logs
  its prefix, status, token usage and verification counts.
- **Backups.** Snapshot the `/data` volume. It holds all state.
- **Upgrades.** Roll out a new image tag.
  - Single container: the `Recreate` strategy, or one revision at a time on
    Container Apps.
  - Interrupted jobs are re-queued on start (`ROLE=all`) or retried by BullMQ
    (scaled).
- **Changing rules.** Edit `skills/` and rebuild. Or mount a folder over
  `/app/skills` and set `SKILLS_DIR`, then restart. Use **Re-run analysis**
  in the UI to apply the new rules to existing submissions.
- **Migrating POC data.** Copy the OneDrive input and output folders into
  `/data/input` and `/data/output`. They appear in the UI as is.
