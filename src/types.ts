/**
 * Shared types for VLM gates.
 */

/** Supported VLM backend providers. */
export type VlmProvider = "ollama" | "openai";

/** Token limit parameter mode for OpenAI-compatible Chat Completions requests. */
export type TokenLimitParam = "auto" | "max_tokens" | "max_completion_tokens";

/** Result of a single VLM model's response to a structured query. */
export interface VlmAnswer {
  model: string;
  answers: Record<string, string>;
  raw: string;
}

/** Outcome of a multi-VLM consensus gate. */
export interface ConsensusVerdict {
  passed: boolean;
  failures: string[];
  /** For each question id, a map of model -> answer it gave. */
  perQuestionVotes: Record<string, Record<string, string>>;
  perModel: VlmAnswer[];
  /** Non-fatal errors from models that failed while at least one model succeeded. */
  modelErrors?: string[];
}

/** Configuration for the VLM client. Defaults to local Ollama. */
export interface VlmClientConfig {
  /** Backend provider protocol. Default: "ollama". */
  provider?: VlmProvider;
  /** Base URL for the VLM server. Overrides `ollamaHost` when set. */
  baseUrl?: string;
  /** Ollama-compatible base URL (kept for v0.1 compatibility). Default: http://127.0.0.1:11434 */
  ollamaHost?: string;
  /** Optional Bearer token for OpenAI-compatible or authenticated endpoints. */
  apiKey?: string;
  /** Optional extra HTTP headers merged into each request. */
  extraHeaders?: Record<string, string>;
  /** Use strict JSON Schema structured outputs when a schema is provided. Default: true. */
  structuredOutput?: boolean;
  /** Max concurrent VLM requests for multi-model/batch calls. Positive integer, default: 1. */
  concurrency?: number;
  /** Per-call temperature. Set to null to omit; omitted by default on OpenAI GPT-5/o-series reasoning models. Default: 0.05 otherwise. */
  temperature?: number | null;
  /** Token limit field for OpenAI-compatible requests. "auto" selects max_completion_tokens for GPT-5/o-series models. Default: "auto". */
  tokenLimitParam?: TokenLimitParam;
  /** Max tokens per response. Default: 2048. */
  numPredict?: number;
  /** Per-call request timeout in ms. Default: 120000 (2 min). */
  timeoutMs?: number;
}

/** Reliability matrix: per-(model, question) flag indicating whether
 *  the model's answer to that question should be trusted. False entries
 *  exclude the model's vote on that specific question (e.g. qwen3-vl
 *  is biased on tusk anatomy; use other VLMs for tusk_root_position). */
export type ReliabilityMatrix = Record<string, Record<string, boolean>>;
