/**
 * Anatomy gate: verify generated subjects have correct anatomy per a spec.
 *
 * Pass an `AnatomySpec` with open-ended questions and validation rules; the
 * gate runs them through multi-VLM consensus and reports specific failures.
 */
import { majorityIn } from "../consensus.js";
import {
  buildAnswersSchema,
  formatReferenceLead,
  formatVoteCounts,
  runConsensusGate,
} from "./shared.js";
import type { ConsensusVerdict, VlmClientConfig, ReliabilityMatrix } from "../types.js";

/** A single anatomy question. The VLM gives an open-ended answer.
 *  Validation: gate fails if majority answer is NOT in `acceptableAnswers`. */
export interface AnatomyQuestion {
  /** Stable id. */
  key: string;
  /** Open-ended question (avoid yes/no; see ../README.md on bias). */
  question: string;
  /** Answers that count as "passing" for this question. Lowercase. */
  acceptableAnswers: string[];
  /** Optional: human-readable description for failure messages. */
  failMessage?: string;
}

/** Anatomy spec: set of questions plus optional reliability matrix. */
export interface AnatomySpec {
  /** Name for logging. */
  name: string;
  questions: AnatomyQuestion[];
  /** Optional: per-(model, question) reliability flags. False excludes vote. */
  reliability?: ReliabilityMatrix;
}

const ANATOMY_SYSTEM = `You are a precise visual observer. Describe exactly what you see in the image. Do not infer correctness or intent; just answer the literal question concretely. Output ONLY JSON.`;

function buildAnatomyPrompt(spec: AnatomySpec, hasReference: boolean): string {
  const items = spec.questions.map((q, i) => `${i + 1}. ${q.key}: ${q.question}`).join("\n");
  const fields = spec.questions.map(q => `    "${q.key}": "<value>"`).join(",\n");
  const lead = hasReference
    ? formatReferenceLead("Examine the visible features of the subject in Image 2, using Image 1 as the canonical reference. Answer each question by describing what you literally observe in Image 2.")
    : "Examine the visible features of the subject in the image. Answer each question by describing what you literally observe.";
  return `${lead}

Questions:
${items}

Respond with ONLY this JSON, no other prose:
{
  "answers": {
${fields}
  }
}`;
}

function buildAnatomySchema(spec: AnatomySpec): Record<string, unknown> {
  const props: Record<string, Record<string, unknown>> = {};
  for (const q of spec.questions) {
    props[q.key] = { type: "string" };
  }
  return buildAnswersSchema(props);
}

/** Run the anatomy gate against one image using one or more VLMs.
 *  Multi-VLM consensus with reliability filtering (top-level `reliability`
 *  overrides `spec.reliability` when provided). Pass `referenceImagePath` to
 *  send `[referenceImagePath, imagePath]` for side-by-side comparison. */
export async function gradeAnatomy(params: {
  imagePath: string;
  referenceImagePath?: string;
  spec: AnatomySpec;
  models: string[];
  reliability?: ReliabilityMatrix;
  config?: VlmClientConfig;
}): Promise<ConsensusVerdict> {
  const { imagePath, referenceImagePath, spec, models, reliability, config } = params;

  return runConsensusGate({
    gateName: "gradeAnatomy",
    models,
    imagePath,
    referenceImagePath,
    prompt: buildAnatomyPrompt(spec, Boolean(referenceImagePath)),
    system: ANATOMY_SYSTEM,
    responseSchema: buildAnatomySchema(spec),
    questions: spec.questions.map(q => ({
      key: q.key,
      evaluate: votes => {
        if (majorityIn(votes, q.acceptableAnswers)) return null;
        const msg = q.failMessage ?? q.question;
        return `${q.key}: ${msg} | got [${formatVoteCounts(votes)}], expected one of [${q.acceptableAnswers.join(", ")}]`;
      },
    })),
    reliability: reliability ?? spec.reliability,
    config,
  });
}
