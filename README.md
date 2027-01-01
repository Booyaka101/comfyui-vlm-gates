<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.svg" />
    <img alt="comfyui-vlm-gates banner" src=".github/assets/banner-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="#quick-start">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-1-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-1-light.svg" />
      <img alt="Quick Start" src=".github/assets/btn-1-dark.svg" height="34" />
    </picture>
  </a>&nbsp;
  <a href="#pipeline">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-2-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-2-light.svg" />
      <img alt="Gate Pipeline" src=".github/assets/btn-2-dark.svg" height="34" />
    </picture>
  </a>&nbsp;
  <a href="docs/why-bias-calibration.md">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-3-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-3-light.svg" />
      <img alt="Calibration Docs" src=".github/assets/btn-3-dark.svg" height="34" />
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/Booyaka101/comfyui-vlm-gates/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Booyaka101/comfyui-vlm-gates/ci.yml?branch=main&style=flat-square&label=ci&labelColor=181816&color=1f6f4a" /></a>
  <a href="https://github.com/Booyaka101/comfyui-vlm-gates/actions/workflows/guards.yml"><img alt="Guards" src="https://img.shields.io/github/actions/workflow/status/Booyaka101/comfyui-vlm-gates/guards.yml?branch=main&style=flat-square&label=guards&labelColor=181816&color=1f6f4a" /></a>
  <a href="CHANGELOG.md"><img alt="Version 0.3.0" src="https://img.shields.io/badge/version-0.3.0-c24d2c?style=flat-square&labelColor=181816" /></a>
  <a href="#quick-start"><img alt="Node >=18" src="https://img.shields.io/badge/node-%3E%3D18-1f6f4a?style=flat-square&labelColor=181816" /></a>
  <a href="LICENSE"><img alt="License Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-5c5a54?style=flat-square&labelColor=181816" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a>&nbsp;&middot;&nbsp;<a href="#pipeline">Pipeline</a>&nbsp;&middot;&nbsp;<a href="#telemetry">Telemetry</a>&nbsp;&middot;&nbsp;<a href="#why-bias-calibration-matters">Bias Calibration</a>&nbsp;&middot;&nbsp;<a href="#reference">Reference</a>
</p>

Multi-VLM consensus gates, quality scoring, and a zero-dependency CLI for AI image pipelines. Runs rendered images through Ollama (`/api/chat`) or OpenAI-compatible (`/v1/chat/completions`) Vision-Language Models with strict JSON Schema outputs, side-by-side reference-image checks, strict majority voting, and a per-`(model, question)` reliability matrix so broken renders fail before they propagate downstream.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/demo-light.svg" />
    <img alt="Illustrative concept-passport-picker terminal run" src=".github/assets/demo-dark.svg" width="100%" />
  </picture>
</p>

<p align="center"><sub>Illustrative output format from <code>examples/concept-passport-picker.ts</code>.</sub></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img alt="" src=".github/assets/divider-dark.svg" width="100%" />
</picture>

## Quick Start

Requires Node.js 18+ (running the Vitest 5 test suite uses Node 22+) and either a local Ollama server or any OpenAI-compatible VLM endpoint (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI, or Gemini OpenAI-compat):

```bash
ollama pull qwen3-vl:32b
ollama pull qwen3.6:35b           # optional, for multi-model consensus
ollama pull llama3.2-vision:11b   # optional, fast tie-breaker
```

Install the package:

```bash
npm install comfyui-vlm-gates
```

Run an identity gate with a canonical reference passport and pick the highest-scoring passing candidate:

```ts
import {
  gradeIdentity,
  pickBestByQuality,
  PHOTOREAL_PORTRAIT_RUBRIC,
} from "comfyui-vlm-gates";

// Verify a render still looks like the intended character against its reference
const verdict = await gradeIdentity({
  imagePath: "renders/hero-shot.png",
  referenceImagePath: "renders/passport.png",
  spec: ORMAK_SPEC,                // your CharacterIdentitySpec schema
  models: ["qwen3-vl:32b", "qwen3.6:35b"],
  reliability: ORC_RELIABILITY,    // optional: exclude biased (model, question) pairs
  config: {
    provider: "ollama",            // or "openai" for vLLM / LM Studio / hosted APIs
    concurrency: 1,                // default 1 for single-GPU VRAM safety
  },
});
if (!verdict.passed) {
  console.error("identity drifted:", verdict.failures);
  // re-render with a bumped seed, or save to rejects dir for review
}

// Among multiple candidates that passed, pick the highest-quality one
const { winner } = await pickBestByQuality({
  imagePaths: ["candidate-a.png", "candidate-b.png", "candidate-c.png"],
  referenceImagePath: "renders/passport.png",
  model: "qwen3-vl:32b",
  rubric: PHOTOREAL_PORTRAIT_RUBRIC,  // 10 aspects x 10 points = 100 max
});
```

### CLI

Use the zero-dependency `comfyui-vlm-gates` binary in batch ComfyUI scripts or CI (`0` = pass, `1` = fail, `2` = CLI or network error):

```bash
# Identity gate with reference passport and JSON output
comfyui-vlm-gates gate \
  --gate identity \
  --spec ./ormak.json \
  --reference ./passport.png \
  --image ./shot.png \
  --models qwen3-vl:32b,qwen3.6:35b \
  --json

# Anatomy gate using a built-in preset (human | orc)
comfyui-vlm-gates gate --gate anatomy --preset human --image ./shot.png --models qwen3-vl:32b

# Framing gate against an OpenAI-compatible VLM server
comfyui-vlm-gates gate \
  --gate framing \
  --intent "extreme close-up on the eyes" \
  --image ./shot.png \
  --models gpt-4o-mini \
  --provider openai \
  --base-url https://api.openai.com \
  --api-key "$VLM_API_KEY"

# Rank candidates by quality and ping model availability
comfyui-vlm-gates score --images a.png,b.png --reference ./passport.png --model qwen3-vl:32b --json
comfyui-vlm-gates ping --model qwen3-vl:32b
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img alt="" src=".github/assets/divider-dark.svg" width="100%" />
</picture>

## Pipeline

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pipeline-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/pipeline-light.svg" />
    <img alt="comfyui-vlm-gates architecture pipeline" src=".github/assets/pipeline-dark.svg" width="100%" />
  </picture>
</p>

Diffusion pipelines running at scale (auto cast builds, episode keyframes, batch character renders) accumulate silent defects whenever `prompt + render + save` skips verification:

- A render saves with **vampire fangs** instead of requested boar tusks, and downstream PuLID locks the bad geometry across every angled ref.
- A character's scar **mirrors to the wrong cheek** because the model has fragile left/right understanding.
- An **"extreme close-up on the eyes"** prompt produces a medium head-and-shoulders shot when the canny template is ignored.
- A character with **dark amber eyes** in the passport drifts to **bright blue** in the eye-CU ref because PuLID strength was too loose.
- A **"T-pose"** reference renders with **arms at sides** because PuLID held the passport's pose.

Three binary gates plus one tie-breaking quality scorer cover those failure modes:

| Gate | Catches |
|------|---------|
| `gradeIdentity` | "Is this still the same character?" Features must match a spec (braid, scar, age tier, etc). |
| `gradeAnatomy` | "Does the subject have correct anatomy?" Tusks rooted in lower jaw, 5 fingers, normal eye alignment, no AI artifacts. |
| `gradeFraming` | "Does the framing match the intent?" Extreme close-up rendered tight, wide rendered wide, back-of-head shows no face. |
| `scoreImageQuality` | Rank multiple passing candidates across 10 aspects (skin texture, eye detail, lighting, composition, wardrobe, artifacts, color grading, anatomy, identity, masterpiece bar). |

Each gate queries the configured VLMs through Ollama's `/api/chat` endpoint or an OpenAI-compatible `/v1/chat/completions` endpoint using strict JSON Schema structured outputs (falling back to JSON mode on HTTP 400, `temperature: 0.05` by default) and applies strict `>50%` majority voting. A reliability matrix filters out known-biased `(model, question)` votes before tallying:

```diff
# Illustrative vote trace on ORC_ANATOMY (tusk_root_position)
- qwen3-vl:32b        -> "above_lip"  [excluded: cartoon-orc prior]
- llama3.2-vision:11b -> "at_lip"     [excluded: low fine-feature acuity]
+ qwen3.6:35b         -> "below_lip"  [counted -> PASS]
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img alt="" src=".github/assets/divider-dark.svg" width="100%" />
</picture>

## Telemetry

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/metrics-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/metrics-light.svg" />
    <img alt="comfyui-vlm-gates package structure and defaults" src=".github/assets/metrics-dark.svg" width="100%" />
  </picture>
</p>

All values above are verified directly from `package.json`, `src/gates/quality.ts`, and `src/presets/orc-anatomy.ts`: 10 rubric aspects totaling 100 max points, 3 binary gates plus 1 quality scorer, 5 of 10 `(model, question)` pairs masked out in `ORC_ANATOMY.reliability` (2 for `qwen3-vl:32b`, 3 for `llama3.2-vision:11b`), and 0 external runtime dependencies.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img alt="" src=".github/assets/divider-dark.svg" width="100%" />
</picture>

## Why Bias Calibration Matters

Single-VLM gates fail silently when the model carries a domain bias. From the calibration run that drove this library:

> Take a literal photo of a warthog with two thick lower-jaw tusks pointing UP. Ask `qwen3-vl:32b` "where are the tusk roots?" with the multi-choice options `below_lip` / `above_lip` / `at_lip`. It reliably answers **`above_lip`**. Its training set has more cartoon-orc-fang images than warthog photos, and the prior overrides literal observation.

Four fixes are built in (see [`docs/why-bias-calibration.md`](docs/why-bias-calibration.md) for the full write-up):

1. **Open-ended phrasing**: describe what to look for instead of A/B/C/D options, removing the answer-letter telegraph.
2. **Multi-VLM consensus**: strict majority voting across diverse models (`qwen3-vl:32b`, `qwen3.6:35b`, `llama3.2-vision:11b`) so a single model's bias gets outvoted.
3. **Reliability matrix**: blacklist any `(model, question)` pair that fails ground-truth calibration while keeping that model's votes on other questions.
4. **"Medium" as acceptable**: where a binary forces miscategorization (thick/thin turns medium tusks into "thin"), include the middle option as a pass.

When adding a new VLM or question, test it against a **known-correct ground-truth photo** before trusting it on production renders:

```ts
import { gradeAnatomy } from "comfyui-vlm-gates";
import { ORC_ANATOMY } from "comfyui-vlm-gates/presets/orc-anatomy";

const groundTruthPath = "warthog-reference-photo.jpg";
const verdict = await gradeAnatomy({
  imagePath: groundTruthPath,
  spec: ORC_ANATOMY,
  models: ["qwen3-vl:32b", "qwen3.6:35b"],
});
console.log(verdict.perQuestionVotes);
// Add wrong (model, question) pairs to spec.reliability with `false`.
```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img alt="" src=".github/assets/divider-dark.svg" width="100%" />
</picture>

## Reference

<details><summary><strong>API &amp; Client Configuration</strong></summary>

### High-level gates

- `gradeIdentity({ imagePath, referenceImagePath?, spec, models, reliability?, contextHint?, config? }) -> Promise<ConsensusVerdict>`
  Verify an image matches a character's `CharacterIdentitySpec`. Pass `referenceImagePath` to send `[referenceImagePath, imagePath]` for side-by-side comparison. Each feature is a yes/no question; the gate fails if any required feature misses strict majority `"yes"` (or any forbidden feature misses `"no"`).
- `gradeAnatomy({ imagePath, referenceImagePath?, spec, models, reliability?, config? }) -> Promise<ConsensusVerdict>`
  Verify subjects have correct anatomy via open-ended questions and `acceptableAnswers` lists. Pass `referenceImagePath` for side-by-side comparison and top-level `reliability` to override `spec.reliability`. Built-in specs live under `presets/orc-anatomy.ts` and `presets/human-anatomy.ts`.
- `gradeFraming({ imagePath, referenceImagePath?, intent, models, reliability?, config? }) -> Promise<FramingVerdict>`
  Verify shot composition matches a `FramingIntent` description. Pass `referenceImagePath` for side-by-side comparison. Evaluates `shot_type`, `subject_count`, `subject_facing`, `match_intent`, and `match_reason`. Applies optional `reliability` filtering to `match_intent` votes and requires a strict majority of reliable voters to report `"matches"`.
- `scoreImageQuality({ imagePath, referenceImagePath?, model, rubric?, config? }) -> Promise<QualityScore>`
  Rate one image on a configurable rubric (default: 10 cinematic photoreal aspects, 100 max). Pass `referenceImagePath` so `identity_consistency` is judged against the canonical reference.
- `pickBestByQuality({ imagePaths, referenceImagePath?, model, rubric?, config? }) -> Promise<{ winner, allScores }>`
  Score N candidates with bounded concurrency (`config.concurrency`) and return the highest-scoring path. Stable descending sort keeps input order as the deterministic tie-breaker.

### Low-level exports

- **VLM client (`src/vlm-client.ts`)**: `askVlm`, `pingModel`, `imageToBase64`, `detectImageMime`, `extractFirstJsonObject`
- **Concurrency (`src/concurrency.ts`)**: `runWithConcurrency`
- **Consensus (`src/consensus.ts`)**: `tallyVotes`, `majorityAnswer`, `majorityIn`, `buildVoteAudit`
- **Types (`src/types.ts`)**: `VlmProvider`, `TokenLimitParam`, `VlmAnswer`, `ConsensusVerdict`, `VlmClientConfig`, `ReliabilityMatrix`, `AskVlmParams`

### `VlmClientConfig` defaults

| Option | Default | Notes |
|--------|---------|-------|
| `provider` | `"ollama"` | `"ollama"` (`/api/chat`) or `"openai"` (`/v1/chat/completions`) |
| `baseUrl` | provider default | Overrides `ollamaHost` (`http://127.0.0.1:11434` for Ollama, `https://api.openai.com` for OpenAI) |
| `ollamaHost` | `http://127.0.0.1:11434` | Legacy Ollama base URL (kept for v0.1 compatibility) |
| `apiKey` | `undefined` | Optional Bearer token for OpenAI-compatible or authenticated endpoints |
| `extraHeaders` | `undefined` | Optional extra HTTP headers merged into requests |
| `structuredOutput` | `true` | Enforce strict JSON Schema responses with schema-only HTTP 400 fallback to JSON mode |
| `concurrency` | `1` | Positive integer max concurrent VLM requests |
| `temperature` | `0.05` | Deterministic sampling; set `null` to omit (omitted by default on OpenAI GPT-5/o-series models) |
| `tokenLimitParam` | `"auto"` | OpenAI token-limit field (`"auto"`, `"max_tokens"`, or `"max_completion_tokens"`); `"auto"` uses `max_completion_tokens` for GPT-5/o-series models |
| `numPredict` | `2048` | Max tokens per response (`max_tokens` or `max_completion_tokens` for OpenAI) |
| `timeoutMs` | `120000` | Per-call request timeout in ms (2 min) |

</details>

<details><summary><strong>Presets &amp; Quality Rubric</strong></summary>

### Anatomy presets

- **`ORC_ANATOMY`** ([`src/presets/orc-anatomy.ts`](src/presets/orc-anatomy.ts)): 5 questions (`tusk_root_position`, `tusk_tip_direction`, `tusk_thickness`, `skin_color`, `visible_artifacts`) with calibrated reliability flags excluding `qwen3-vl:32b` on `tusk_root_position` and `tusk_tip_direction`, and `llama3.2-vision:11b` on all three tusk checks.
- **`HUMAN_ANATOMY`** ([`src/presets/human-anatomy.ts`](src/presets/human-anatomy.ts)): 5 questions (`hand_anatomy`, `eye_alignment`, `ear_count`, `teeth_visible`, `visible_artifacts`).

### Default quality rubric (`PHOTOREAL_PORTRAIT_RUBRIC`)

10 aspects scored 1-10 each (`maxTotal: 100`):

1. `skin_texture`
2. `eye_detail`
3. `lighting_cinematography`
4. `composition_framing`
5. `wardrobe_detail`
6. `absence_of_artifacts`
7. `color_grading`
8. `anatomy_correctness`
9. `identity_consistency`
10. `overall_masterpiece_bar`

</details>

<details><summary><strong>Examples, Development &amp; Contributing</strong></summary>

### Runnable examples

See the [`examples/`](examples) directory:

- [`basic-identity.ts`](examples/basic-identity.ts): gate one render against a character spec
- [`concept-passport-picker.ts`](examples/concept-passport-picker.ts): gate N candidates and pick the best-scoring passer
- [`retry-with-rejects.ts`](examples/retry-with-rejects.ts): render-gate-retry loop with reject archival

### Local development

```bash
git clone https://github.com/Booyaka101/comfyui-vlm-gates.git
cd comfyui-vlm-gates
npm ci
npm run typecheck
npm test
npm run build
npm run lint
```

### Contributing

PRs welcome. Particular interest in:

- New domain presets (anime characters, product photography, architecture, vehicles)
- Additional VLM model integrations (Florence-2, InternVL, Pixtral)
- Calibration data for existing presets across more VLM versions

</details>

<details><summary><strong>Bug Archive &amp; License</strong></summary>

### Real-world bug archive

Extracted from production use in an AI video pipeline. Each slug below represents a failure that would have shipped without consensus gating:

- `vampire-fang-tusks` (anatomy gate)
- `bilateral-tattoos-on-both-cheeks` (identity gate with landmark anchoring)
- `blue-eyes-on-dark-eyed-character` (identity feature: eye color)
- `T-pose-rendered-as-arms-at-sides` (framing gate: pose intent vs observation)
- `extreme-close-up-rendered-as-medium-shot` (framing gate: shot type)

### License

Apache-2.0. Copyright 2026-2027 Christo Bosch. See [`LICENSE`](LICENSE).

</details>
