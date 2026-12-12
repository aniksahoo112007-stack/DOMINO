import { GoogleGenAI, ThinkingLevel, Type, type Schema } from '@google/genai';
import { validateSafeEndpointUrl } from '../security';
import type { JsonSchemaObject } from './contracts';
import {
  type AiProviderAdapter,
  type ProviderGenerationRequest,
  type ProviderGenerationResponse,
  createTypedProviderError,
  extractSafeErrorString,
  parseRetryAfterMs,
} from './types';

function createAttemptSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, externalSignal]);
  }
  return externalSignal;
}

export function isAllowedOpenRouterFreeModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return normalized === 'openrouter/free' || normalized.endsWith(':free');
}

export function toGeminiResponseSchema(schema: JsonSchemaObject): Schema {
  const typeMap: Record<JsonSchemaObject['type'], Type> = {
    object: Type.OBJECT,
    array: Type.ARRAY,
    string: Type.STRING,
    number: Type.NUMBER,
    integer: Type.INTEGER,
    boolean: Type.BOOLEAN,
  };

  const out: Schema = {
    type: typeMap[schema.type],
  };

  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.required && schema.required.length > 0) out.required = schema.required;
  if (schema.properties) {
    const props: Record<string, Schema> = {};
    for (const [key, val] of Object.entries(schema.properties)) {
      props[key] = toGeminiResponseSchema(val);
    }
    out.properties = props;
  }
  if (schema.items) {
    out.items = toGeminiResponseSchema(schema.items);
  }
  return out;
}

export function extractCloudflareResponseText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const root = payload as Record<string, unknown>;
  const result = root.result;

  if (typeof result === 'string') {
    return result.trim();
  }

  if (result && typeof result === 'object') {
    const resObj = result as Record<string, unknown>;
    const resp = resObj.response;
    if (typeof resp === 'string') {
      return resp.trim();
    }
    if (resp !== undefined && resp !== null && typeof resp === 'object') {
      // Cloudflare Workers AI frequently returns pre-parsed JSON objects inside result.response
      return JSON.stringify(resp);
    }
    if (Array.isArray(resObj.choices) && resObj.choices.length > 0) {
      const first = resObj.choices[0] as { message?: { content?: unknown } };
      const content = first?.message?.content;
      if (typeof content === 'string') return content.trim();
      if (content && typeof content === 'object') return JSON.stringify(content);
    }
  }

  return '';
}

function extractCloudflareFinishReason(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const result = (payload as { result?: Record<string, unknown> }).result;
  if (!result || typeof result !== 'object') return undefined;
  if (typeof result.finish_reason === 'string') return result.finish_reason;
  if (Array.isArray(result.choices) && result.choices.length > 0) {
    const first = result.choices[0] as { finish_reason?: unknown };
    if (typeof first?.finish_reason === 'string') return first.finish_reason;
  }
  return undefined;
}

export function parseCloudflareErrorEnvelope(
  payload: unknown,
  httpStatus: number
): { code: string; message: string } {
  if (payload && typeof payload === 'object') {
    const root = payload as {
      errors?: Array<{ code?: number | string; message?: unknown } | string>;
      messages?: Array<{ code?: number | string; message?: unknown } | string>;
      error?: unknown;
    };

    if (Array.isArray(root.errors) && root.errors.length > 0) {
      const first = root.errors[0];
      if (typeof first === 'string' && first.trim()) {
        return { code: `CF_HTTP_${httpStatus}`, message: first.trim() };
      }
      if (first && typeof first === 'object') {
        const cfCode = first.code !== undefined ? `CF_${String(first.code)}` : `CF_HTTP_${httpStatus}`;
        const msg = extractSafeErrorString(first.message ?? first);
        return { code: cfCode, message: msg || `Cloudflare Workers AI error (${cfCode}).` };
      }
    }

    if (root.error) {
      return {
        code: `CF_HTTP_${httpStatus}`,
        message: extractSafeErrorString(root.error),
      };
    }

    if (Array.isArray(root.messages) && root.messages.length > 0) {
      return {
        code: `CF_HTTP_${httpStatus}`,
        message: extractSafeErrorString(root.messages[0]),
      };
    }
  }

  return {
    code: `CF_HTTP_${httpStatus}`,
    message: `Cloudflare Workers AI returned HTTP ${httpStatus}.`,
  };
}

export class GeminiProvider implements AiProviderAdapter {
  readonly id = 'gemini';
  readonly name = 'Google Gemini (Server-Side SDK)';
  readonly isLocalAdapter = false;

  isConfigured(): boolean {
    const key = process.env.GEMINI_API_KEY?.trim();
    return Boolean(key && key !== 'MY_GEMINI_API_KEY');
  }

  getModelName(): string {
    return process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen';
  }

  async generateStructuredJson(req: ProviderGenerationRequest): Promise<ProviderGenerationResponse> {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      throw createTypedProviderError('GEMINI_API_KEY is not configured on the server.', {
        kind: 'auth_invalid',
        status: 401,
        errorCode: 'GEMINI_UNCONFIGURED',
      });
    }

    const model = this.getModelName();
    const started = performance.now();
    const isJson = req.responseMode !== 'text';
    const isGemini4Or3 = /^gemini-[34]/i.test(model);

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
        timeout: req.timeoutMs,
      },
    });

    const contents =
      isJson && req.jsonSchemaDescription
        ? `${req.userPrompt}\n\nReturn strictly valid JSON containing EVERY required key:\n${req.jsonSchemaDescription}`
        : req.userPrompt;

    const thinkingLevel =
      req.thinkingLevel === 'MEDIUM' ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW;

    const response = await ai.models.generateContent({
      model,
      contents,
      config: {
        systemInstruction: req.systemInstruction,
        ...(isJson ? { responseMimeType: 'application/json' } : {}),
        ...(isJson && req.jsonSchema ? { responseSchema: toGeminiResponseSchema(req.jsonSchema) } : {}),
        ...(isGemini4Or3 ? { thinkingConfig: { thinkingLevel } } : {}),
        abortSignal: req.signal,
      },
    });

    const text = (response.text ?? '').trim();
    const latencyMs = Number((performance.now() - started).toFixed(1));
    const usage = response.usageMetadata;
    const resolvedModel =
      (response as { modelVersion?: string }).modelVersion?.trim() || model;
    const finishReason = response.candidates?.[0]?.finishReason
      ? String(response.candidates[0].finishReason)
      : undefined;

    return {
      text,
      model,
      resolvedModel,
      finishReason,
      latencyMs,
      tokenUsage: usage
        ? {
            promptTokens: usage.promptTokenCount,
            completionTokens: usage.candidatesTokenCount,
            totalTokens: usage.totalTokenCount,
          }
        : undefined,
    };
  }
}

export class OpenAiCompatibleHttpProvider implements AiProviderAdapter {
  readonly id: string;
  readonly name: string;
  readonly isLocalAdapter: boolean;
  private readonly getEndpoint: () => string | undefined;
  private readonly getApiKey: () => string | undefined;
  private readonly getModel: () => string;
  private readonly extraHeaders?: () => Record<string, string>;
  private readonly enforceFreeModel?: boolean;

  constructor(config: {
    id: string;
    name: string;
    isLocalAdapter: boolean;
    getEndpoint: () => string | undefined;
    getApiKey: () => string | undefined;
    getModel: () => string;
    extraHeaders?: () => Record<string, string>;
    enforceFreeModel?: boolean;
  }) {
    this.id = config.id;
    this.name = config.name;
    this.isLocalAdapter = config.isLocalAdapter;
    this.getEndpoint = config.getEndpoint;
    this.getApiKey = config.getApiKey;
    this.getModel = config.getModel;
    this.extraHeaders = config.extraHeaders;
    this.enforceFreeModel = config.enforceFreeModel;
  }

  isConfigured(): boolean {
    const endpoint = this.getEndpoint()?.trim();
    if (!endpoint) return false;
    if (!this.isLocalAdapter && !this.getApiKey()?.trim()) return false;
    return validateSafeEndpointUrl(endpoint, this.isLocalAdapter).ok;
  }

  getModelName(): string {
    return this.getModel();
  }

  async generateStructuredJson(req: ProviderGenerationRequest): Promise<ProviderGenerationResponse> {
    const rawEndpoint = this.getEndpoint()?.trim();
    if (!rawEndpoint) {
      throw createTypedProviderError(`${this.name} endpoint is not configured.`, {
        kind: 'auth_invalid',
        status: 401,
        errorCode: 'ENDPOINT_UNCONFIGURED',
      });
    }

    const validated = validateSafeEndpointUrl(rawEndpoint, this.isLocalAdapter);
    if (!validated.ok) {
      throw createTypedProviderError(`Blocked unsafe endpoint for ${this.name}: ${validated.reason}`, {
        kind: 'malformed_request',
        status: 400,
        errorCode: 'UNSAFE_ENDPOINT',
      });
    }

    const apiKey = this.getApiKey()?.trim();
    if (!this.isLocalAdapter && !apiKey) {
      throw createTypedProviderError(`${this.name} API key is not configured.`, {
        kind: 'auth_invalid',
        status: 401,
        errorCode: 'API_KEY_UNCONFIGURED',
      });
    }

    const model = this.getModel();
    if (this.enforceFreeModel && !isAllowedOpenRouterFreeModel(model)) {
      throw createTypedProviderError(
        `OpenRouter is restricted to free models ("openrouter/free" or ":free" suffix). Refusing configured model "${model}".`,
        {
          kind: 'invalid_model',
          status: 400,
          errorCode: 'OPENROUTER_NON_FREE_MODEL_BLOCKED',
        }
      );
    }

    const started = performance.now();
    const isJson = req.responseMode !== 'text';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(this.extraHeaders ? this.extraHeaders() : {}),
    };
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const targetUrl = validated.url.toString().replace(/\/$/, '') + '/chat/completions';
    const userContent =
      isJson && req.jsonSchemaDescription
        ? `${req.userPrompt}\n\nReturn strictly valid JSON containing EVERY required key:\n${req.jsonSchemaDescription}`
        : req.userPrompt;

    type ResponseFormatMode = 'json_schema' | 'json_object' | 'none';

    const executeCompletion = async (mode: ResponseFormatMode) => {
      const bodyPayload: Record<string, unknown> = {
        model,
        temperature: isJson ? 0.15 : 0.3,
        messages: [
          { role: 'system', content: req.systemInstruction },
          { role: 'user', content: userContent },
        ],
      };

      if (typeof req.maxTokens === 'number' && req.maxTokens > 0) {
        bodyPayload.max_tokens = req.maxTokens;
      }

      // Keep reasoning effort low on reasoning models so hidden chain-of-thought tokens do not exhaust output budgets
      if (this.id === 'openrouter' && req.maxTokens) {
        bodyPayload.reasoning = { effort: 'low' };
      } else if (this.id === 'groq' && /gpt-oss|qwen|deepseek-r1/i.test(model)) {
        bodyPayload.reasoning_effort = 'low';
      }

      if (isJson && mode === 'json_schema' && req.jsonSchema) {
        bodyPayload.response_format = {
          type: 'json_schema',
          json_schema: {
            name: req.schemaName || 'domino_structured_output',
            strict: true,
            schema: req.jsonSchema,
          },
        };
      } else if (isJson && mode === 'json_object') {
        bodyPayload.response_format = { type: 'json_object' };
      }

      return fetch(targetUrl, {
        method: 'POST',
        headers,
        signal: createAttemptSignal(req.timeoutMs, req.signal),
        body: JSON.stringify(bodyPayload),
      });
    };

    // Groq supports native strict JSON Schema on openai/gpt-oss-* and llama-4 models;
    // openrouter/free routes dynamically across free models with uneven response_format support.
    const initialMode: ResponseFormatMode = !isJson
      ? 'none'
      : this.id === 'openrouter' && model === 'openrouter/free'
        ? 'none'
        : req.jsonSchema
          ? 'json_schema'
          : 'json_object';

    const parseErrorResponse = async (res: Response) => {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      const rawBody = await res.text().catch(() => '');
      let parsedMsg = '';
      let parsedCode: string | undefined;
      try {
        const parsedErr = JSON.parse(rawBody) as {
          error?: { message?: unknown; code?: unknown; type?: unknown } | string;
          message?: unknown;
        };
        if (parsedErr.error && typeof parsedErr.error === 'object') {
          parsedMsg = extractSafeErrorString(parsedErr.error.message ?? parsedErr.error);
          if (parsedErr.error.code !== undefined) parsedCode = String(parsedErr.error.code);
          else if (parsedErr.error.type !== undefined) parsedCode = String(parsedErr.error.type);
        } else {
          parsedMsg = extractSafeErrorString(parsedErr.error ?? parsedErr.message ?? rawBody);
        }
      } catch {
        parsedMsg = rawBody.slice(0, 220).trim();
      }
      return { retryAfterMs, parsedMsg, parsedCode };
    };

    let response = await executeCompletion(initialMode);

    if (!response.ok) {
      const firstErr = await parseErrorResponse(response);
      const isFormatRejection =
        initialMode !== 'none' &&
        response.status === 400 &&
        (firstErr.parsedCode === 'json_validate_failed' ||
          /json_validate_failed|json_schema|failed to validate json|response_format|structured output/i.test(
            firstErr.parsedMsg
          ));

      if (isFormatRejection && !req.signal?.aborted) {
        // Downgrade cleanly: json_schema -> json_object (or none), preserving strict server-side Zod validation
        const fallbackMode: ResponseFormatMode = initialMode === 'json_schema' ? 'json_object' : 'none';
        response = await executeCompletion(fallbackMode);
        if (!response.ok) {
          const secondErr = await parseErrorResponse(response);
          const isSecondFormatRejection =
            fallbackMode === 'json_object' &&
            response.status === 400 &&
            (secondErr.parsedCode === 'json_validate_failed' ||
              /json_validate_failed|response_format/i.test(secondErr.parsedMsg));

          if (isSecondFormatRejection && !req.signal?.aborted) {
            response = await executeCompletion('none');
            if (!response.ok) {
              const thirdErr = await parseErrorResponse(response);
              throw createTypedProviderError(
                `${this.name} returned HTTP ${response.status}: ${thirdErr.parsedMsg || response.statusText}`,
                {
                  status: response.status,
                  errorCode: thirdErr.parsedCode ?? `HTTP_${response.status}`,
                  retryAfterMs: thirdErr.retryAfterMs,
                }
              );
            }
          } else {
            throw createTypedProviderError(
              `${this.name} returned HTTP ${response.status}: ${secondErr.parsedMsg || response.statusText}`,
              {
                status: response.status,
                errorCode: secondErr.parsedCode ?? `HTTP_${response.status}`,
                retryAfterMs: secondErr.retryAfterMs,
              }
            );
          }
        }
      } else {
        throw createTypedProviderError(
          `${this.name} returned HTTP ${response.status}: ${firstErr.parsedMsg || response.statusText}`,
          {
            status: response.status,
            errorCode: firstErr.parsedCode ?? `HTTP_${response.status}`,
            retryAfterMs: firstErr.retryAfterMs,
          }
        );
      }
    }

    let json: {
      model?: string;
      choices?: Array<{ finish_reason?: string; message?: { content?: unknown } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    try {
      json = (await response.json()) as typeof json;
    } catch {
      throw createTypedProviderError(`${this.name} returned a non-JSON HTTP envelope.`, {
        kind: 'malformed_response',
        status: response.status,
        errorCode: 'MALFORMED_HTTP_ENVELOPE',
      });
    }

    const firstChoice = json.choices?.[0];
    const rawContent = firstChoice?.message?.content;
    const text =
      typeof rawContent === 'string'
        ? rawContent.trim()
        : rawContent && typeof rawContent === 'object'
          ? JSON.stringify(rawContent)
          : '';
    const finishReason =
      typeof firstChoice?.finish_reason === 'string' ? firstChoice.finish_reason : undefined;

    const resolvedModel = typeof json.model === 'string' && json.model.trim() ? json.model.trim() : model;
    const latencyMs = Number((performance.now() - started).toFixed(1));

    return {
      text,
      model,
      resolvedModel,
      finishReason,
      latencyMs,
      tokenUsage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
            totalTokens: json.usage.total_tokens,
          }
        : undefined,
    };
  }
}

export class CloudflareWorkersAiProvider implements AiProviderAdapter {
  readonly id = 'cloudflare';
  readonly name = 'Cloudflare Workers AI';
  readonly isLocalAdapter = false;

  isConfigured(): boolean {
    return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && process.env.CLOUDFLARE_API_TOKEN?.trim());
  }

  getModelName(): string {
    return process.env.CLOUDFLARE_MODEL?.trim() || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
  }

  async generateStructuredJson(req: ProviderGenerationRequest): Promise<ProviderGenerationResponse> {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!accountId || !token) {
      throw createTypedProviderError('Cloudflare Workers AI credentials are not configured.', {
        kind: 'auth_invalid',
        status: 401,
        errorCode: 'CLOUDFLARE_UNCONFIGURED',
      });
    }
    if (!/^[a-zA-Z0-9_-]{8,64}$/.test(accountId)) {
      throw createTypedProviderError('Invalid CLOUDFLARE_ACCOUNT_ID format.', {
        kind: 'malformed_request',
        status: 400,
        errorCode: 'INVALID_ACCOUNT_ID',
      });
    }

    const model = this.getModelName();
    const started = performance.now();
    const isJson = req.responseMode !== 'text';
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
    const userContent =
      isJson && req.jsonSchemaDescription
        ? `${req.userPrompt}\n\nReturn strictly valid JSON containing EVERY required key:\n${req.jsonSchemaDescription}`
        : req.userPrompt;

    const invokeCf = async (withJsonSchema: boolean) => {
      const payload: Record<string, unknown> = {
        messages: [
          { role: 'system', content: req.systemInstruction },
          { role: 'user', content: userContent },
        ],
        max_tokens: req.maxTokens ?? (isJson ? 1600 : 64),
        temperature: isJson ? 0.15 : 0.3,
      };
      if (isJson && withJsonSchema && req.jsonSchema) {
        payload.response_format = {
          type: 'json_schema',
          json_schema: req.jsonSchema,
        };
      }
      return fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        signal: createAttemptSignal(req.timeoutMs, req.signal),
        body: JSON.stringify(payload),
      });
    };

    const tryNativeSchema = isJson && Boolean(req.jsonSchema);
    let response = await invokeCf(tryNativeSchema);

    let rawBody = await response.text().catch(() => '');
    let payload: unknown = null;
    try {
      payload = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      payload = null;
    }

    if (!response.ok && tryNativeSchema && response.status === 400 && !req.signal?.aborted) {
      // Retry without native response_format if the specific Workers AI model rejects JSON schema grammar
      response = await invokeCf(false);
      rawBody = await response.text().catch(() => '');
      try {
        payload = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
      const parsed = parseCloudflareErrorEnvelope(payload, response.status);
      throw createTypedProviderError(parsed.message, {
        status: response.status,
        errorCode: parsed.code,
        retryAfterMs,
      });
    }

    if (!payload || typeof payload !== 'object') {
      throw createTypedProviderError('Cloudflare Workers AI returned an empty or non-JSON response envelope.', {
        kind: 'malformed_response',
        status: response.status,
        errorCode: 'CF_MALFORMED_ENVELOPE',
      });
    }

    const cfObj = payload as { success?: boolean };
    if (cfObj.success === false) {
      const parsed = parseCloudflareErrorEnvelope(payload, response.status);
      throw createTypedProviderError(parsed.message, {
        status: response.status >= 400 ? response.status : 502,
        errorCode: parsed.code,
      });
    }

    const text = extractCloudflareResponseText(payload);
    if (!text) {
      throw createTypedProviderError('Cloudflare Workers AI returned an empty model response.', {
        kind: 'malformed_response',
        status: response.status,
        errorCode: 'CF_EMPTY_RESPONSE',
      });
    }

    const finishReason = extractCloudflareFinishReason(payload);
    const latencyMs = Number((performance.now() - started).toFixed(1));
    return { text, model, resolvedModel: model, finishReason, latencyMs };
  }
}

export const DEFAULT_PROVIDER_PRIORITY = [
  'groq',
  'openrouter',
  'cloudflare',
  'gemini',
  'ollama',
  'lmstudio',
  'openai_compatible',
];

export function createDefaultProviderAdapters(): AiProviderAdapter[] {
  return [
    new OpenAiCompatibleHttpProvider({
      id: 'groq',
      name: 'Groq Cloud',
      isLocalAdapter: false,
      getEndpoint: () => 'https://api.groq.com/openai/v1',
      getApiKey: () => process.env.GROQ_API_KEY,
      getModel: () => process.env.GROQ_MODEL?.trim() || 'llama-3.3-70b-versatile',
    }),
    new OpenAiCompatibleHttpProvider({
      id: 'openrouter',
      name: 'OpenRouter',
      isLocalAdapter: false,
      getEndpoint: () => 'https://openrouter.ai/api/v1',
      getApiKey: () => process.env.OPENROUTER_API_KEY,
      getModel: () => process.env.OPENROUTER_MODEL?.trim() || 'openrouter/free',
      extraHeaders: () => ({ 'X-Title': 'DOMINO Consequence Intelligence' }),
      enforceFreeModel: true,
    }),
    new GeminiProvider(),
    new CloudflareWorkersAiProvider(),
    new OpenAiCompatibleHttpProvider({
      id: 'ollama',
      name: 'Ollama (Local)',
      isLocalAdapter: true,
      getEndpoint: () => process.env.OLLAMA_BASE_URL,
      getApiKey: () => undefined,
      getModel: () => process.env.OLLAMA_MODEL?.trim() || 'llama3.2',
    }),
    new OpenAiCompatibleHttpProvider({
      id: 'lmstudio',
      name: 'LM Studio (Local)',
      isLocalAdapter: true,
      getEndpoint: () => process.env.LMSTUDIO_BASE_URL,
      getApiKey: () => undefined,
      getModel: () => process.env.LMSTUDIO_MODEL?.trim() || 'local-model',
    }),
    new OpenAiCompatibleHttpProvider({
      id: 'openai_compatible',
      name: 'OpenAI-Compatible Local Endpoint',
      isLocalAdapter: true,
      getEndpoint: () => process.env.OPENAI_COMPAT_BASE_URL,
      getApiKey: () => process.env.OPENAI_COMPAT_API_KEY,
      getModel: () => process.env.OPENAI_COMPAT_MODEL?.trim() || 'local-model',
    }),
  ];
}
