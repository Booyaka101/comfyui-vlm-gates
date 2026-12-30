/**
 * Identity gate: verify a rendered character matches an expected feature spec.
 *
 * Use when you have a known character and want to confirm the render is
 * "still that character" (passport-comparable, post-character-LoRA, etc).
 * Each feature is a yes/no question; failures list missing-required or
 * present-forbidden features.
 */
import { tallyVotes, majorityIn, buildVoteAudit } from "../consensus.js";
import { buildAnswersSchema, formatVoteCounts, queryModels } from "./shared.js";
import type { ConsensusVerdict, VlmClientConfig, ReliabilityMatrix } from "../types.js";

/** Feature definition for an identity gate.
 *  - `key`: stable id (e.g. "hair_braid")
 *  - `question`: phrased open-endedly to avoid AI bias (see ../README.md)
 *  - `required`: if true, "yes" must be the majority answer; if false, "no". */
export interface IdentityFeature {
  key: string;
  question: string;
  required: boolean;
}

/** Identity spec: the expected features for a known character. */
export interface CharacterIdentitySpec {
  name: string;
  features: IdentityFeature[];
}

const IDENTITY_SYSTEM = `You are a precise visual observer. For each yes/no question, answer ONLY based on what you literally see in the image. Do not infer story, do not assume identity. Output ONLY JSON.`;

function buildIdentityPrompt(
  spec: CharacterIdentitySpec,
  contextHint: string,
  hasReference: boolean,
): string {
  const items = spec.features
    .map((f, i) => `${i + 1}. ${f.key}: ${f.question}  Answer "yes" or "no".`)
    .join("\n");
  const hintSuffix = contextHint ? ` ${contextHint}` : "";
  const lead = hasReference
    ? `Two images are provided: Image 1 is the canonical reference, and Image 2 is the candidate render. Judge Image 2 against Image 1 and the feature list below.${hintSuffix}`
    : `Examine the image.${hintSuffix}`;
  return `${lead}

For each question answer literally yes/no based ONLY on what you see.

${items}

Respond with ONLY this JSON:
{
  "answers": {
${spec.features.map(f => `    "${f.key}": "<yes | no>"`).join(",\n")}
  }
}`;
}

function buildIdentitySchema(spec: CharacterIdentitySpec): Record<string, unknown> {
  const props: Record<string, Record<string, unknown>> = {};
  for (const f of spec.features) {
    props[f.key] = { type: "string", enum: ["yes", "no"] };
  }
  return buildAnswersSchema(props);
}

/** Run the identity gate against one image using one or more VLMs.
 *
 *  Pass `referenceImagePath` to send `[referenceImagePath, imagePath]` so the
 *  VLM compares the candidate render directly against the canonical reference. */
export async function gradeIdentity(params: {
  imagePath: string;
  referenceImagePath?: string;
  spec: CharacterIdentitySpec;
  contextHint?: string;
  models: string[];
  reliability?: ReliabilityMatrix;
  config?: VlmClientConfig;
}): Promise<ConsensusVerdict> {
  const { imagePath, referenceImagePath, spec, contextHint = "", models, reliability, config } = params;
  const imagePaths = referenceImagePath ? [referenceImagePath, imagePath] : [imagePath];

  const answers = await queryModels({
    gateName: "gradeIdentity",
    models,
    imagePaths,
    prompt: buildIdentityPrompt(spec, contextHint, Boolean(referenceImagePath)),
    system: IDENTITY_SYSTEM,
    responseSchema: buildIdentitySchema(spec),
    config,
  });

  const failures: string[] = [];
  const featureKeys = spec.features.map(f => f.key);
  const audit = buildVoteAudit(featureKeys, answers);

  for (const f of spec.features) {
    const votes = tallyVotes(f.key, answers, reliability);
    if (votes.size === 0) {
      failures.push(`${f.key}: no votes (no reliable VLMs answered)`);
      continue;
    }
    const wantedAnswer = f.required ? "yes" : "no";
    if (!majorityIn(votes, [wantedAnswer])) {
      failures.push(`${f.key}: expected ${wantedAnswer} (${f.question}); got [${formatVoteCounts(votes)}]`);
    }
  }

  return {
    passed: failures.length === 0,
    failures,
    perQuestionVotes: audit,
    perModel: answers,
  };
}
