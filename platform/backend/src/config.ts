// ============================================================================
// Runtime configuration — environment variables only (12-factor), so the same
// image runs unchanged on Azure, AWS, GCP, Kubernetes or a laptop.
// See platform/.env.example for the documented list.
// ============================================================================
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** Repo checkout root when running from source (backend/src or backend/dist). */
const sourceRoot = path.resolve(here, '../../..');

function str(name: string, fallback?: string): string | undefined {
  const v = process.env[name];
  return v !== undefined && v.trim() !== '' ? v.trim() : fallback;
}
function int(name: string, fallback: number): number {
  const v = str(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Environment variable ${name} must be a number, got "${v}"`);
  return n;
}
function bool(name: string, fallback: boolean): boolean {
  const v = str(name);
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

export type Role = 'all' | 'api' | 'worker';
export type ProviderName = 'azure-openai' | 'openai' | 'mock';

export interface Config {
  role: Role;
  host: string;
  port: number;
  dataDir: string;
  skillsDir: string;
  webDir: string;
  maxUploadMb: number;
  maxPages: number;
  maxDocumentChars: number;
  basicAuth?: { user: string; password: string };
  redisUrl?: string;
  workerConcurrency: number;
  pdf: { ocrEnabled: boolean; ocrMaxPages: number; ocrDpi: number; scannedPageMinChars: number; toolTimeoutMs: number };
  llm: {
    provider: ProviderName;
    concurrency: number;
    maxOutputTokens: number;
    temperature?: number;
    reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high';
    timeoutMs: number;
    maxRetries: number;
    azure: {
      endpoint?: string;
      apiKey?: string;
      apiVersion: string;
      deployment?: string;
      visionDeployment?: string;
    };
    openai: { apiKey?: string; baseUrl?: string; model?: string; visionModel?: string };
  };
}

export function loadConfig(): Config {
  const role = (str('ROLE', 'all') as Role);
  if (!['all', 'api', 'worker'].includes(role)) throw new Error(`ROLE must be all, api or worker (got "${role}")`);

  const azureEndpoint = str('AZURE_OPENAI_ENDPOINT');
  const openaiKey = str('OPENAI_API_KEY');
  // Default provider: Azure OpenAI when an endpoint is configured, else the
  // generic OpenAI-compatible API when a key is present, else demo/mock.
  const provider = (str('LLM_PROVIDER') ?? (azureEndpoint ? 'azure-openai' : openaiKey ? 'openai' : 'mock')) as ProviderName;
  if (!['azure-openai', 'openai', 'mock'].includes(provider)) {
    throw new Error(`LLM_PROVIDER must be azure-openai, openai or mock (got "${provider}")`);
  }

  const user = str('BASIC_AUTH_USER');
  const password = str('BASIC_AUTH_PASSWORD');
  if ((user && !password) || (!user && password)) throw new Error('Set both BASIC_AUTH_USER and BASIC_AUTH_PASSWORD, or neither');

  const temperature = str('LLM_TEMPERATURE');
  const effort = str('LLM_REASONING_EFFORT') as Config['llm']['reasoningEffort'];

  return {
    role,
    host: str('HOST', '0.0.0.0')!,
    port: int('PORT', 8080),
    dataDir: path.resolve(str('DATA_DIR', path.join(sourceRoot, 'platform/.data'))!),
    skillsDir: path.resolve(str('SKILLS_DIR', path.join(sourceRoot, 'skills'))!),
    webDir: path.resolve(str('WEB_DIR', path.join(sourceRoot, 'platform/web/dist/web/browser'))!),
    maxUploadMb: int('MAX_UPLOAD_MB', 50),
    maxPages: int('MAX_PAGES', 400),
    // ~4 chars per token: 400k chars ≈ 100k tokens, which fits 128k-context
    // deployments with room for instructions and output. Raise it for
    // larger-context deployments (e.g. 1M-token models).
    maxDocumentChars: int('MAX_DOCUMENT_CHARS', 400_000),
    basicAuth: user && password ? { user, password } : undefined,
    redisUrl: str('REDIS_URL'),
    workerConcurrency: int('WORKER_CONCURRENCY', 2),
    pdf: {
      ocrEnabled: bool('OCR_ENABLED', true),
      ocrMaxPages: int('OCR_MAX_PAGES', 40),
      ocrDpi: int('OCR_DPI', 150),
      scannedPageMinChars: int('SCANNED_PAGE_MIN_CHARS', 40),
      toolTimeoutMs: int('PDF_TOOL_TIMEOUT_MS', 120_000),
    },
    llm: {
      provider,
      concurrency: int('LLM_CONCURRENCY', 4),
      maxOutputTokens: int('LLM_MAX_OUTPUT_TOKENS', 8000),
      temperature: temperature !== undefined ? Number(temperature) : undefined,
      reasoningEffort: effort,
      timeoutMs: int('LLM_TIMEOUT_MS', 300_000),
      maxRetries: int('LLM_MAX_RETRIES', 4),
      azure: {
        endpoint: azureEndpoint,
        apiKey: str('AZURE_OPENAI_API_KEY'),
        apiVersion: str('AZURE_OPENAI_API_VERSION', '2024-10-21')!,
        deployment: str('AZURE_OPENAI_DEPLOYMENT'),
        visionDeployment: str('AZURE_OPENAI_VISION_DEPLOYMENT'),
      },
      openai: {
        apiKey: openaiKey,
        baseUrl: str('OPENAI_BASE_URL'),
        model: str('OPENAI_MODEL'),
        visionModel: str('OPENAI_VISION_MODEL'),
      },
    },
  };
}
