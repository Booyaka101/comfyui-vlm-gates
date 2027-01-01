/**
 * Quality scorer: rank multiple renders by a configurable rubric.
 *
 * Designed for tie-breaking: when multiple candidates pass binary gates
 * (identity, anatomy, framing), score each one and pick the highest.
 */
import { runWithConcurrency } from "../concurrency.js";
import { askVlm, parseJsonObject } from "../vlm-client.js";
import { formatReferenceLead, resolveImagePaths } from "./shared.js";
import type { VlmClientConfig } from "../types.js";

/** Single aspect to rate. */
export interface QualityAspect {
  /** Key in the response JSON. Stable id. */
  key: string;
  /** Description shown to the VLM. Be specific about what makes 1 vs 10. */
  description: string;
}

/** Configurable rubric for quality scoring. */
export interface QualityRubric {
  /** Aspects to rate. Each scored 1-10. */
  aspects: QualityAspect[];
  /** Optional: max score per aspect. Default 10. */
  maxPerAspect?: number;
}

/** Result of a single image's quality scoring. */
export interface QualityScore {
  /** Sum across all aspects. Max = aspects.length * maxPerAspect. */
  total: number;
  /** Max possible total (for normalization to 0-1). */
  maxTotal: number;
  /** Per-aspect scores (key -> 1..maxPerAspect). */
  scores: Record<string, number>;
  /** VLM's one-line note on strongest+weakest aspect. */
  notes: string;
  /** Raw VLM response for debugging. */
  raw: string;
}

/** Default rubric: cinematic photoreal portraits. 10 aspects x 10 = 100 max. */
export const PHOTOREAL_PORTRAIT_RUBRIC: QualityRubric = {
  aspects: [
    { key: "skin_texture",            description: "Visible micro-pores, subsurface scattering, no plastic look. 1=plastic, 10=hasselblad-grade." },
    { key: "eye_detail",              description: "Catchlight present, iris detail visible, NO blue-eye-default-AI tell. 1=dead doll eyes, 10=alive." },
    { key: "lighting_cinematography", description: "Directional rim/key light, deliberate shadow falloff, dramatic mood. 1=flat, 10=Roger Deakins." },
    { key: "composition_framing",     description: "Rule of thirds, depth, intentional negative space. 1=centered/snapshot, 10=film-grade." },
    { key: "wardrobe_detail",         description: "Fabric weave, leather grain, weathering authentic at pixel level. 1=blob, 10=museum." },
    { key: "absence_of_artifacts",    description: "No extra fingers, merged limbs, fabric phasing, hairline glitches. 1=many tells, 10=clean." },
    { key: "color_grading",           description: "Filmic palette, no flat-digital look, deliberate warmth/coolness. 1=raw default, 10=DI-graded." },
    { key: "anatomy_correctness",     description: "Hands, face, proportions look like real anatomy. 1=AI tell, 10=indistinguishable." },
    { key: "identity_consistency",    description: "Looks like the SAME character (vs prior shots / reference). 1=drift, 10=locked." },
    { key: "overall_masterpiece_bar", description: "Would a paying client mistake this for a film still? 1=clearly AI, 10=ship it." },
  ],
};

const QUALITY_SYSTEM = `You are a precise visual critic for cinematic photoreal images. Rate each aspect on a 1-10 integer scale where 1 is unusable and 10 is shipped-grade. Reserve 9-10 for genuinely outstanding work; be honest, not generous. Output ONLY JSON.`;

function buildQualityPrompt(rubric: QualityRubric, hasReference: boolean): string {
  const max = rubric.maxPerAspect ?? 10;
  const items = rubric.aspects.map((a, i) => `${i + 1}. ${a.key}: ${a.description}`).join("\n");
  const fields = rubric.aspects.map(a => `    "${a.key}": <1-${max}>`).join(",\n");
  const lead = hasReference
    ? formatReferenceLead(`Rate Image 2 on each aspect (1-${max} each), comparing Image 2 against Image 1 for identity consistency:`)
    : `Rate this image on each aspect (1-${max} each):`;
  return `${lead}

${items}

Then add a one-sentence note describing the strongest AND weakest aspect.

Respond with ONLY this JSON (numbers as integers):
{
  "scores": {
${fields}
  },
  "notes": "<one short sentence>"
}`;
}

function buildQualitySchema(rubric: QualityRubric, maxPerAspect: number): Record<string, unknown> {
  const scoreProperties: Record<string, Record<string, unknown>> = {};
  for (const aspect of rubric.aspects) {
    scoreProperties[aspect.key] = { type: "integer", minimum: 1, maximum: maxPerAspect };
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["scores", "notes"],
    properties: {
      scores: {
        type: "object",
        additionalProperties: false,
        required: rubric.aspects.map(a => a.key),
        properties: scoreProperties,
      },
      notes: { type: "string" },
    },
  };
}

function parseAspectScore(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export async function scoreImageQuality(params: {
  imagePath: string;
  referenceImagePath?: string;
  model: string;
  rubric?: QualityRubric;
  config?: VlmClientConfig;
}): Promise<QualityScore> {
  const { imagePath, referenceImagePath, model, rubric = PHOTOREAL_PORTRAIT_RUBRIC, config } = params;
  const maxPerAspect = rubric.maxPerAspect ?? 10;
  if (!Number.isInteger(maxPerAspect) || maxPerAspect < 1) {
    throw new RangeError(`rubric.maxPerAspect must be a positive integer, got ${String(maxPerAspect)}`);
  }
  const maxTotal = rubric.aspects.length * maxPerAspect;
  const imagePaths = resolveImagePaths(imagePath, referenceImagePath);

  const a = await askVlm({
    model,
    imagePaths,
    prompt: buildQualityPrompt(rubric, Boolean(referenceImagePath)),
    system: QUALITY_SYSTEM,
    responseSchema: buildQualitySchema(rubric, maxPerAspect),
    config,
  });

  const parsed = parseJsonObject(a.raw);
  const rawScores = parsed?.scores;
  if (!rawScores || typeof rawScores !== "object" || Array.isArray(rawScores)) {
    throw new Error(
      `scoreImageQuality (${model}) returned output without a valid "scores" object: ${a.raw.slice(0, 300)}`,
    );
  }

  const scoreMap = rawScores as Record<string, unknown>;
  const scores: Record<string, number> = {};
  const invalidKeys: string[] = [];
  let total = 0;
  for (const aspect of rubric.aspects) {
    if (!Object.hasOwn(scoreMap, aspect.key)) {
      invalidKeys.push(aspect.key);
      continue;
    }
    const n = parseAspectScore(scoreMap[aspect.key]);
    if (n === null) {
      invalidKeys.push(aspect.key);
      continue;
    }
    const clamped = Math.max(0, Math.min(maxPerAspect, Math.round(n)));
    scores[aspect.key] = clamped;
    total += clamped;
  }

  if (invalidKeys.length > 0) {
    throw new Error(
      `scoreImageQuality (${model}) missing/invalid aspect score(s): ${invalidKeys.join(", ")}`,
    );
  }

  return {
    total,
    maxTotal,
    scores,
    notes: typeof parsed?.notes === "string" ? parsed.notes : "",
    raw: a.raw,
  };
}

/** Pick the best of several images. Scores each with bounded concurrency and
 *  returns the highest. Ties broken by input order (first-rendered wins). */
export async function pickBestByQuality(params: {
  imagePaths: string[];
  referenceImagePath?: string;
  model: string;
  rubric?: QualityRubric;
  config?: VlmClientConfig;
}): Promise<{ winner: string; allScores: Array<{ path: string; score: QualityScore }> }> {
  const { imagePaths, referenceImagePath, model, rubric, config } = params;
  if (imagePaths.length === 0) throw new Error("pickBestByQuality: no images provided");

  const allScores = await runWithConcurrency(imagePaths, config?.concurrency, async p => ({
    path: p,
    score: await scoreImageQuality({ imagePath: p, referenceImagePath, model, rubric, config }),
  }));

  // Sort descending by total. Stable sort keeps input order as the deterministic tie-breaker.
  const sorted = [...allScores].sort((a, b) => b.score.total - a.score.total);
  return { winner: sorted[0].path, allScores };
}
