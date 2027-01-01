/**
 * Shared gate helpers for multi-model execution, strict JSON Schemas, and vote formatting.
 */
import { runWithConcurrency } from "../concurrency.js";
import { buildVoteAudit, tallyVotes } from "../consensus.js";
import { askVlm } from "../vlm-client.js";
import type { ConsensusVerdict, ReliabilityMatrix, VlmAnswer, VlmClientConfig } from "../types.js";

/** Build a strict JSON Schema matching `{ "answers": { ...properties } }`. */
export function buildAnswersSchema(
  properties: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["answers"],
    properties: {
      answers: {
        type: "object",
        additionalProperties: false,
        required: Object.keys(properties),
        properties,
      },
    },
  };
}

/** Build the ordered image list `[referenceImagePath, imagePath]` when a reference is provided. */
export function resolveImagePaths(imagePath: string, referenceImagePath?: string): string[] {
  return referenceImagePath ? [referenceImagePath, imagePath] : [imagePath];
}

/** Standard two-image framing preamble used across reference-aware prompts. */
export function formatReferenceLead(task: string): string {
  return `Two images are provided: Image 1 is the canonical reference, and Image 2 is the candidate render. ${task}`;
}

/** Query multiple VLM models with bounded concurrency, tolerating partial failures.
 *  Throws if zero models succeed. */
export async function queryModels(params: {
  gateName: string;
  models: string[];
  imagePaths: string[];
  prompt: string;
  system: string;
  responseSchema: Record<string, unknown>;
  config?: VlmClientConfig;
}): Promise<{ answers: VlmAnswer[]; errors: string[] }> {
  const { gateName, models, imagePaths, prompt, system, responseSchema, config } = params;
  if (models.length === 0) {
    throw new Error(`${gateName} requires at least one VLM model`);
  }

  const settled = await runWithConcurrency(models, config?.concurrency, async model => {
    try {
      const answer = await askVlm({
        model,
        imagePaths,
        prompt,
        system,
        responseSchema,
        config,
      });
      return { ok: true as const, answer };
    } catch (e) {
      return { ok: false as const, error: `${model}: ${(e as Error).message}` };
    }
  });

  const answers: VlmAnswer[] = [];
  const errors: string[] = [];
  for (const item of settled) {
    if (item.ok) answers.push(item.answer);
    else errors.push(item.error);
  }

  if (answers.length === 0) {
    throw new Error(`all ${models.length} VLMs failed:\n  ${errors.join("\n  ")}`);
  }
  return { answers, errors };
}

/** Format a vote map as `answer=count, ...` for failure diagnostics. */
export function formatVoteCounts(votes: Map<string, number>): string {
  return [...votes.entries()].map(([ans, n]) => `${ans}=${n}`).join(", ");
}

/** Question evaluator plugged into `runConsensusGate`. Returns a failure message or null on pass. */
export interface ConsensusQuestion {
  key: string;
  evaluate: (votes: Map<string, number>) => string | null;
}

/** Run a consensus gate across multiple VLMs and collect per-question pass/fail verdicts. */
export async function runConsensusGate(params: {
  gateName: string;
  models: string[];
  imagePath: string;
  referenceImagePath?: string;
  prompt: string;
  system: string;
  responseSchema: Record<string, unknown>;
  questions: ConsensusQuestion[];
  reliability?: ReliabilityMatrix;
  config?: VlmClientConfig;
}): Promise<ConsensusVerdict> {
  const {
    gateName,
    models,
    imagePath,
    referenceImagePath,
    prompt,
    system,
    responseSchema,
    questions,
    reliability,
    config,
  } = params;

  const { answers, errors } = await queryModels({
    gateName,
    models,
    imagePaths: resolveImagePaths(imagePath, referenceImagePath),
    prompt,
    system,
    responseSchema,
    config,
  });

  const failures: string[] = [];
  const audit = buildVoteAudit(
    questions.map(q => q.key),
    answers,
  );

  for (const q of questions) {
    const votes = tallyVotes(q.key, answers, reliability);
    if (votes.size === 0) {
      failures.push(`${q.key}: no votes (no reliable VLMs answered)`);
      continue;
    }
    const failure = q.evaluate(votes);
    if (failure !== null) {
      failures.push(failure);
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    perQuestionVotes: audit,
    perModel: answers,
    ...(errors.length > 0 ? { modelErrors: errors } : {}),
  };
}
