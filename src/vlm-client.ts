/**
 * Multi-provider VLM client supporting Ollama (/api/chat) and OpenAI-compatible
 * (/v1/chat/completions) vision endpoints with JSON Schema structured outputs
 * and multi-image input.
 */
import { readFile } from "node:fs/promises";
import type { VlmAnswer, VlmClientConfig, VlmProvider } from "./types.js";

const DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434";
const DEFAULT_OPENAI_HOST = "https://api.openai.com";
const DEFAULT_TIMEOUT = 120_000;
const DEFAULT_PING_TIMEOUT = 5_000;
const DEFAULT_NUM_PREDICT = 2048;
const DEFAULT_TEMPERATURE = 0.05;

export interface AskVlmParams {
  model: string;
  /** Single image path. Used when `imagePaths` is omitted or empty. */
  imagePath?: string;
  /** Ordered image paths (e.g. `[referenceImagePath, candidateImagePath]`). */
  imagePaths?: string[];
  prompt: string;
  system: string;
  /** Optional strict JSON Schema constraining the model response. */
  responseSchema?: Record<string, unknown>;
  config?: VlmClientConfig;
}

interface EncodedImage {
  base64: string;
  mime: string;
}

/** Detect PNG, JPEG, or WEBP MIME type from magic bytes; falls back to image/png. */
export function detectImageMime(bytes: Uint8Array): string {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/png";
}

/** Extract the first complete valid JSON object from a string of mixed prose and JSON.
 *  Used when a VLM wraps JSON in commentary despite format constraints. */
export function extractFirstJsonObject(text: string): unknown | null {
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const start = text.indexOf("{", searchFrom);
    if (start === -1) return null;
    let depth = 0;
    let inString = false;
    let escape = false;
    let matchedEnd = -1;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escape) escape = false;
        else if (ch === "\\") escape = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          matchedEnd = i;
          break;
        }
      }
    }
    if (matchedEnd === -1) return null;
    try {
      return JSON.parse(text.slice(start, matchedEnd + 1));
    } catch {
      searchFrom = start + 1;
    }
  }
  return null;
}

function resolveProvider(config: VlmClientConfig): VlmProvider {
  return config.provider ?? "ollama";
}

function resolveBaseUrl(config: VlmClientConfig, provider: VlmProvider): string {
  const raw =
    config.baseUrl ??
    config.ollamaHost ??
    (provider === "openai" ? DEFAULT_OPENAI_HOST : DEFAULT_OLLAMA_HOST);
  return raw.replace(/\/+$/, "");
}

function resolveOpenAiPath(baseUrl: string, suffix: "/chat/completions" | "/models"): string {
  if (/\/(v1|openai)$/.test(baseUrl)) {
    return `${baseUrl}${suffix}`;
  }
  return `${baseUrl}/v1${suffix}`;
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, target: string): boolean {
  const lower = target.toLowerCase();
  return Object.keys(headers).some(k => k.toLowerCase() === lower);
}

function buildHeaders(config: VlmClientConfig, includeJsonContentType: boolean): Record<string, string> {
  const extra = config.extraHeaders ?? {};
  const headers: Record<string, string> = {};
  if (includeJsonContentType && !hasHeaderCaseInsensitive(extra, "content-type")) {
    headers["content-type"] = "application/json";
  }
  if (config.apiKey && !hasHeaderCaseInsensitive(extra, "authorization")) {
    headers["authorization"] = `Bearer ${config.apiKey}`;
  }
  for (const [k, v] of Object.entries(extra)) {
    headers[k] = v;
  }
  return headers;
}

/** Check whether a model is available on the configured Ollama or OpenAI-compatible server. */
export async function pingModel(model: string, config: VlmClientConfig = {}): Promise<boolean> {
  const provider = resolveProvider(config);
  const baseUrl = resolveBaseUrl(config, provider);
  const timeoutMs = config.timeoutMs ?? DEFAULT_PING_TIMEOUT;
  const headers = buildHeaders(config, false);

  try {
    if (provider === "openai") {
      const url = resolveOpenAiPath(baseUrl, "/models");
      const r = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return false;
      const data = (await r.json()) as { data?: Array<{ id?: string }> };
      return (data.data ?? []).some(m => typeof m.id === "string" && m.id === model);
    }

    const r = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return false;
    const data = (await r.json()) as { models?: Array<{ name?: string }> };
    return (data.models ?? []).some(
      m => typeof m.name === "string" && (m.name === model || m.name.startsWith(model + ":")),
    );
  } catch {
    return false;
  }
}

/** Read an image file from disk and base64-encode it. */
export async function imageToBase64(imagePath: string): Promise<string> {
  const buf = await readFile(imagePath);
  return buf.toString("base64");
}

async function readEncodedImages(paths: string[]): Promise<EncodedImage[]> {
  return Promise.all(
    paths.map(async imagePath => {
      const buf = await readFile(imagePath);
      return {
        base64: buf.toString("base64"),
        mime: detectImageMime(buf),
      };
    }),
  );
}

function buildOllamaBody(params: {
  model: string;
  system: string;
  prompt: string;
  images: EncodedImage[];
  format: Record<string, unknown> | "json";
  temperature: number;
  numPredict: number;
}): Record<string, unknown> {
  return {
    model: params.model,
    messages: [
      { role: "system", content: params.system },
      { role: "user", content: params.prompt, images: params.images.map(img => img.base64) },
    ],
    stream: false,
    think: false,
    format: params.format,
    options: {
      temperature: params.temperature,
      num_predict: params.numPredict,
    },
  };
}

function buildOpenAiBody(params: {
  model: string;
  system: string;
  prompt: string;
  images: EncodedImage[];
  responseFormat: Record<string, unknown>;
  temperature: number;
  numPredict: number;
}): Record<string, unknown> {
  return {
    model: params.model,
    messages: [
      { role: "system", content: params.system },
      {
        role: "user",
        content: [
          { type: "text", text: params.prompt },
          ...params.images.map(img => ({
            type: "image_url",
            image_url: { url: `data:${img.mime};base64,${img.base64}` },
          })),
        ],
      },
    ],
    temperature: params.temperature,
    max_tokens: params.numPredict,
    response_format: params.responseFormat,
  };
}

async function postJsonWithSchemaFallback(params: {
  url: string;
  headers: Record<string, string>;
  primaryBody: Record<string, unknown>;
  fallbackBody?: Record<string, unknown>;
  timeoutMs: number;
  provider: VlmProvider;
  model: string;
}): Promise<unknown> {
  const { url, headers, primaryBody, fallbackBody, timeoutMs, provider, model } = params;
  let r = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(primaryBody),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (r.status === 400 && fallbackBody) {
    // Drain the rejected response body before issuing the relaxed fallback call.
    await r.text().catch(() => "");
    r = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(fallbackBody),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  if (!r.ok) {
    const errBody = await r.text().catch(() => "");
    throw new Error(`${provider} ${model} returned ${r.status}: ${errBody.slice(0, 300)}`);
  }

  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${provider} ${model} returned non-JSON HTTP response: ${text.slice(0, 300)}`);
  }
}

function extractRawContent(provider: VlmProvider, data: unknown): string {
  if (!data || typeof data !== "object") return "";
  if (provider === "openai") {
    const choices = (data as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
    const content = choices?.[0]?.message?.content;
    if (typeof content === "string") return content.trim();
    if (Array.isArray(content)) {
      return content
        .map(part =>
          part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
            ? (part as { text: string }).text
            : "",
        )
        .join("")
        .trim();
    }
    return "";
  }

  const msg = (data as { message?: { content?: string; thinking?: string } }).message;
  return (msg?.content || msg?.thinking || "").trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parse a JSON object from raw text, falling back to extractFirstJsonObject. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = extractFirstJsonObject(text);
  }
  return isPlainObject(parsed) ? parsed : null;
}

/** Send a structured-JSON query with one or more images to a VLM model.
 *
 *  Throws if the model returns an HTTP error, empty output, or unparseable JSON.
 *  Callers doing multi-model consensus should catch and exclude that model's vote. */
export async function askVlm(params: AskVlmParams): Promise<VlmAnswer> {
  const { model, imagePath, imagePaths, prompt, system, responseSchema, config = {} } = params;
  const resolvedPaths =
    imagePaths && imagePaths.length > 0 ? imagePaths : imagePath ? [imagePath] : [];
  if (resolvedPaths.length === 0) {
    throw new Error("askVlm requires imagePath or a non-empty imagePaths array");
  }

  const provider = resolveProvider(config);
  const baseUrl = resolveBaseUrl(config, provider);
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT;
  const temperature = config.temperature ?? DEFAULT_TEMPERATURE;
  const numPredict = config.numPredict ?? DEFAULT_NUM_PREDICT;
  const useSchema = (config.structuredOutput ?? true) && responseSchema !== undefined;
  const headers = buildHeaders(config, true);
  const encodedImages = await readEncodedImages(resolvedPaths);

  let url: string;
  let primaryBody: Record<string, unknown>;
  let fallbackBody: Record<string, unknown> | undefined;

  if (provider === "openai") {
    url = resolveOpenAiPath(baseUrl, "/chat/completions");
    const jsonObjectFormat = { type: "json_object" };
    const primaryFormat = useSchema
      ? {
          type: "json_schema",
          json_schema: {
            name: "vlm_gate_response",
            strict: true,
            schema: responseSchema,
          },
        }
      : jsonObjectFormat;
    primaryBody = buildOpenAiBody({
      model,
      system,
      prompt,
      images: encodedImages,
      responseFormat: primaryFormat,
      temperature,
      numPredict,
    });
    if (useSchema) {
      fallbackBody = buildOpenAiBody({
        model,
        system,
        prompt,
        images: encodedImages,
        responseFormat: jsonObjectFormat,
        temperature,
        numPredict,
      });
    }
  } else {
    url = `${baseUrl}/api/chat`;
    primaryBody = buildOllamaBody({
      model,
      system,
      prompt,
      images: encodedImages,
      format: useSchema ? responseSchema : "json",
      temperature,
      numPredict,
    });
    if (useSchema) {
      fallbackBody = buildOllamaBody({
        model,
        system,
        prompt,
        images: encodedImages,
        format: "json",
        temperature,
        numPredict,
      });
    }
  }

  const data = await postJsonWithSchemaFallback({
    url,
    headers,
    primaryBody,
    fallbackBody,
    timeoutMs,
    provider,
    model,
  });

  const raw = extractRawContent(provider, data);
  if (!raw) throw new Error(`${provider} ${model} returned empty response`);

  const parsed = parseJsonObject(raw);
  if (!parsed) {
    throw new Error(`${provider} ${model} returned unparseable output: ${raw.slice(0, 300)}`);
  }

  const answers: Record<string, string> = {};
  if (isPlainObject(parsed.answers)) {
    for (const [key, val] of Object.entries(parsed.answers)) {
      if (val !== null && val !== undefined) {
        answers[key] = typeof val === "string" ? val : String(val);
      }
    }
  }

  return { model, answers, raw };
}
