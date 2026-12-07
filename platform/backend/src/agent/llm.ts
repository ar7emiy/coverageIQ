// ============================================================================
// LLM provider layer.
//
//   azure-openai  Azure OpenAI (the intended production target). API key, or
//                 Microsoft Entra ID via DefaultAzureCredential when no key is
//                 set (managed identity in Azure, `az login` locally).
//   openai        Any OpenAI-compatible Chat Completions endpoint (OpenAI,
//                 or a gateway in front of another cloud's models) — keeps the
//                 image usable outside Azure.
//   mock          Deterministic, offline heuristics (agent/mock.ts) for demos,
//                 CI and local development. The UI shows a "demo mode" banner.
//
// The pipeline only uses two operations: a structured (JSON-schema) call and
// a page transcription (OCR) call.
// ============================================================================
import { AzureOpenAI, OpenAI } from 'openai';
import type { Config } from '../config.js';

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  calls: number;
}

export const emptyUsage = (): Usage => ({ promptTokens: 0, completionTokens: 0, cachedTokens: 0, calls: 0 });

export function addUsage(into: Usage, u: Usage): void {
  into.promptTokens += u.promptTokens;
  into.completionTokens += u.completionTokens;
  into.cachedTokens += u.cachedTokens;
  into.calls += u.calls;
}

export interface StructuredRequest {
  /** Schema name, also used by the mock provider to pick a behavior. */
  name: string;
  schema: Record<string, unknown>;
  system: string;
  /**
   * User turns in order. Put the large, identical-across-calls content
   * (the policy document) FIRST so the provider's automatic prompt caching
   * can reuse it for every rule evaluated on the same document.
   */
  userParts: string[];
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** True for the offline mock — results are not a real analysis. */
  readonly demo: boolean;
  structured<T>(req: StructuredRequest): Promise<{ data: T; usage: Usage }>;
  transcribePage(png: Buffer, page: number): Promise<{ text: string; usage: Usage }>;
}

/** Errors worth recording on the rule as MANUAL_REVIEW rather than retrying forever. */
export class LlmError extends Error {
  constructor(message: string, readonly kind: 'refusal' | 'truncated' | 'content-filter' | 'invalid-json' | 'api') {
    super(message);
    this.name = 'LlmError';
  }
}

const OCR_PROMPT =
  'Transcribe all text on this scanned insurance policy page exactly as written, in reading order. ' +
  'Preserve wording, numbering, punctuation and dollar amounts verbatim; do not summarize, translate or correct. ' +
  'Render tables row by row with cells separated by " | ". Output only the transcription. ' +
  'If the page has no legible text, output nothing.';

/** Shared implementation for Azure OpenAI and OpenAI-compatible endpoints. */
class ChatCompletionsProvider implements LlmProvider {
  readonly demo = false;

  constructor(
    readonly name: string,
    private readonly client: OpenAI,
    readonly model: string,
    private readonly visionClient: OpenAI,
    private readonly visionModel: string,
    private readonly cfg: Config['llm'],
  ) {}

  private options() {
    return {
      max_completion_tokens: this.cfg.maxOutputTokens,
      ...(this.cfg.temperature !== undefined ? { temperature: this.cfg.temperature } : {}),
      ...(this.cfg.reasoningEffort ? { reasoning_effort: this.cfg.reasoningEffort } : {}),
    };
  }

  async structured<T>(req: StructuredRequest): Promise<{ data: T; usage: Usage }> {
    let completion;
    try {
      completion = await this.client.chat.completions.create({
        model: this.model,
        messages: [
          { role: 'system', content: req.system },
          ...req.userParts.map(content => ({ role: 'user' as const, content })),
        ],
        response_format: { type: 'json_schema', json_schema: { name: req.name, schema: req.schema, strict: true } },
        ...this.options(),
      });
    } catch (err) {
      throw describeApiError(err);
    }
    const choice = completion.choices[0];
    const usage = toUsage(completion.usage);
    if (choice?.message?.refusal) throw new LlmError(`Model refused: ${choice.message.refusal}`, 'refusal');
    if (choice?.finish_reason === 'length') {
      throw new LlmError(`Output exceeded LLM_MAX_OUTPUT_TOKENS (${this.cfg.maxOutputTokens})`, 'truncated');
    }
    if (choice?.finish_reason === 'content_filter') throw new LlmError('Blocked by the content filter', 'content-filter');
    const content = choice?.message?.content;
    if (!content) throw new LlmError('Empty response', 'invalid-json');
    try {
      return { data: JSON.parse(content) as T, usage };
    } catch {
      throw new LlmError('Response was not valid JSON', 'invalid-json');
    }
  }

  async transcribePage(png: Buffer, page: number): Promise<{ text: string; usage: Usage }> {
    let completion;
    try {
      completion = await this.visionClient.chat.completions.create({
        model: this.visionModel,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: `${OCR_PROMPT}\n(Page ${page})` },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}`, detail: 'high' } },
            ],
          },
        ],
        ...this.options(),
      });
    } catch (err) {
      throw describeApiError(err);
    }
    return { text: completion.choices[0]?.message?.content ?? '', usage: toUsage(completion.usage) };
  }
}

function toUsage(u: OpenAI.Completions.CompletionUsage | undefined): Usage {
  return {
    promptTokens: u?.prompt_tokens ?? 0,
    completionTokens: u?.completion_tokens ?? 0,
    cachedTokens: u?.prompt_tokens_details?.cached_tokens ?? 0,
    calls: 1,
  };
}

/** Turn SDK errors into one-line, secret-free messages for the job record. */
export function describeApiError(err: unknown): LlmError {
  if (err instanceof OpenAI.APIError) {
    const status = err.status ? `HTTP ${err.status}` : 'connection error';
    const hint =
      err.status === 401 || err.status === 403 ? ' — check the API key / managed identity role (Cognitive Services OpenAI User)'
      : err.status === 404 ? ' — check the endpoint, deployment name and API version'
      : err.status === 429 ? ' — rate limited after retries; lower LLM_CONCURRENCY or raise the deployment quota'
      : err.status === 400 ? ' — the deployment may not support structured outputs (json_schema); use a model/API version that does'
      : '';
    return new LlmError(`${status}: ${err.message.split('\n')[0]}${hint}`, 'api');
  }
  return new LlmError(err instanceof Error ? err.message : String(err), 'api');
}

export async function createProvider(cfg: Config): Promise<LlmProvider> {
  const llm = cfg.llm;
  const common = { maxRetries: llm.maxRetries, timeout: llm.timeoutMs };

  if (llm.provider === 'azure-openai') {
    const { endpoint, apiKey, apiVersion, deployment } = llm.azure;
    if (!endpoint || !deployment) throw new Error('azure-openai needs AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_DEPLOYMENT');
    const vision = llm.azure.visionDeployment ?? deployment;
    let auth: { apiKey: string } | { azureADTokenProvider: () => Promise<string> };
    if (apiKey) auth = { apiKey };
    else {
      // Keyless: managed identity / workload identity / az login.
      const { DefaultAzureCredential, getBearerTokenProvider } = await import('@azure/identity');
      auth = { azureADTokenProvider: getBearerTokenProvider(new DefaultAzureCredential(), 'https://cognitiveservices.azure.com/.default') };
    }
    const make = (dep: string) => new AzureOpenAI({ endpoint, apiVersion, deployment: dep, ...auth, ...common });
    const client = make(deployment);
    return new ChatCompletionsProvider('azure-openai', client, deployment, vision === deployment ? client : make(vision), vision, llm);
  }

  if (llm.provider === 'openai') {
    const { apiKey, baseUrl, model } = llm.openai;
    if (!apiKey || !model) throw new Error('openai provider needs OPENAI_API_KEY and OPENAI_MODEL');
    const client = new OpenAI({ apiKey, baseURL: baseUrl, ...common });
    return new ChatCompletionsProvider('openai', client, model, client, llm.openai.visionModel ?? model, llm);
  }

  const { MockProvider } = await import('./mock.js');
  return new MockProvider();
}
