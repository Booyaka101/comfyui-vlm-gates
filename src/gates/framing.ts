/**
 * Framing gate: verify a render's shot composition matches a stated intent.
 *
 * The gate asks the VLM open-ended questions about what is actually in frame
 * (shot type, subject count, subject facing) and compares against intent.
 */
import { tallyVotes, majorityIn } from "../consensus.js";
import {
  buildAnswersSchema,
  formatReferenceLead,
  formatVoteCounts,
  queryModels,
  resolveImagePaths,
} from "./shared.js";
import type { ReliabilityMatrix, VlmAnswer, VlmClientConfig } from "../types.js";

/** Stated intent for a shot: what the render SHOULD show. */
export interface FramingIntent {
  /** Free-form description of what was requested. */
  description: string;
}

/** What the VLM observed. Each field is the VLM's literal answer. */
export interface FramingObservation {
  model: string;
  shot_type: string;       // "extreme close-up" | "close-up" | "medium" | "wide" | etc
  subject_count: string;   // numeric or text count
  subject_facing: string;  // "toward camera" | "away" | "left profile" | etc
  match_intent: string;    // "matches" | "mismatch"
  match_reason: string;    // one-line VLM rationale
  raw: string;
}

/** Verdict: does the render's framing match the intent? */
export interface FramingVerdict {
  passed: boolean;
  failures: string[];
  observations: FramingObservation[];
  /** Non-fatal errors from models that failed while at least one model succeeded. */
  modelErrors?: string[];
}

const FRAMING_SYSTEM = `You are a precise cinematographer evaluating image composition. Describe what you literally see: shot distance, subject count, subject facing direction. Then judge whether the observation matches the stated intent. Output ONLY JSON.`;

const FRAMING_SCHEMA = buildAnswersSchema({
  shot_type: { type: "string" },
  subject_count: { type: "string" },
  subject_facing: { type: "string" },
  match_intent: { type: "string", enum: ["matches", "mismatch"] },
  match_reason: { type: "string" },
});

function buildFramingPrompt(intent: string, hasReference: boolean): string {
  const lead = hasReference
    ? formatReferenceLead("Examine Image 2 and describe its composition objectively, comparing against Image 1 where relevant.")
    : "Examine the image and describe its composition objectively.";
  return `${lead}

INTENT (what the renderer was asked to produce): "${intent}"

Answer each:
1. shot_type: how tight is the framing? Use one of: "extreme close-up" (eye-level detail only), "close-up" (face fills frame), "medium close-up" (head and shoulders), "medium" (waist up), "medium wide" (full body), "wide" (figure small in frame), "establishing" (figure dominated by environment).
2. subject_count: how many distinct subjects are visible? A number.
3. subject_facing: which way is the primary subject facing the camera? Use one of: "toward camera", "three-quarter toward", "profile (perpendicular)", "three-quarter away", "fully away (back to camera)".
4. match_intent: does what you observe match the intent? Use one of: "matches", "mismatch".
5. match_reason: one short sentence explaining the match or mismatch.

Respond with ONLY this JSON:
{
  "answers": {
    "shot_type": "<value>",
    "subject_count": "<number>",
    "subject_facing": "<value>",
    "match_intent": "matches | mismatch",
    "match_reason": "<one sentence>"
  }
}`;
}

function answerToObservation(a: VlmAnswer): FramingObservation {
  return {
    model: a.model,
    shot_type:      String(a.answers.shot_type ?? "").trim().toLowerCase(),
    subject_count:  String(a.answers.subject_count ?? "").trim(),
    subject_facing: String(a.answers.subject_facing ?? "").trim().toLowerCase(),
    match_intent:   String(a.answers.match_intent ?? "").trim().toLowerCase(),
    match_reason:   String(a.answers.match_reason ?? "").trim(),
    raw:            a.raw,
  };
}

/** Run the framing gate against one image using one or more VLMs.
 *  Applies optional reliability filtering to `match_intent` votes and requires
 *  a strict majority of reliable voters to report `"matches"`. Pass
 *  `referenceImagePath` to send `[referenceImagePath, imagePath]` for side-by-side comparison. */
export async function gradeFraming(params: {
  imagePath: string;
  referenceImagePath?: string;
  intent: FramingIntent;
  models: string[];
  reliability?: ReliabilityMatrix;
  config?: VlmClientConfig;
}): Promise<FramingVerdict> {
  const { imagePath, referenceImagePath, intent, models, reliability, config } = params;
  const imagePaths = resolveImagePaths(imagePath, referenceImagePath);

  const { answers, errors } = await queryModels({
    gateName: "gradeFraming",
    models,
    imagePaths,
    prompt: buildFramingPrompt(intent.description, Boolean(referenceImagePath)),
    system: FRAMING_SYSTEM,
    responseSchema: FRAMING_SCHEMA,
    config,
  });

  const observations = answers.map(answerToObservation);
  const votes = tallyVotes("match_intent", answers, reliability);
  const failures: string[] = [];

  if (votes.size === 0) {
    failures.push("match_intent: no votes (no reliable VLMs answered)");
  } else if (!majorityIn(votes, ["matches"])) {
    const reliableMismatches = observations.filter(
      o => o.match_intent === "mismatch" && reliability?.[o.model]?.match_intent !== false,
    );
    if (reliableMismatches.length > 0) {
      for (const m of reliableMismatches) {
        failures.push(
          `${m.model} reports mismatch: shot_type=${m.shot_type}, subject_count=${m.subject_count}, facing=${m.subject_facing} (${m.match_reason})`,
        );
      }
    } else {
      failures.push(`match_intent: expected matches; got [${formatVoteCounts(votes)}]`);
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    observations,
    ...(errors.length > 0 ? { modelErrors: errors } : {}),
  };
}
