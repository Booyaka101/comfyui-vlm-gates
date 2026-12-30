/**
 * Shared gate helpers for multi-model execution, strict JSON Schemas, and vote formatting.
 */
import { runWithConcurrency } from "../concurrency.js";
import { askVlm } from "../vlm-client.js";
import type { VlmAnswer, VlmClientConfig } from "../types.js";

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
}): Promise<VlmAnswer[]> {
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
  return answers;
}

/** Format a vote map as `answer=count, ...` for failure diagnostics. */
export function formatVoteCounts(votes: Map<string, number>): string {
  return [...votes.entries()].map(([ans, n]) => `${ans}=${n}`).join(", ");
}
