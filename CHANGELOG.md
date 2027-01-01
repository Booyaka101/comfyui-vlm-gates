# Changelog

All notable changes to this project will be documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] - 2027-01-01

### Fixed
- Patch release to republish the npm tarball with compiled `dist/` outputs after `0.3.0` was packed without `dist/` built first.

### Changed
- Bumped dev-dependency overrides in `#17` (`minimatch` to `11.0.28` and `@isaacs/nonrecursive-glob-match` to `1.1.13`) to resolve Dependabot alert #41 (`GHSA-p9q2-3w37-w9wr` / `CVE-2026-162207`) while keeping all packages past the 72h cooldown guard.

## [0.3.0] - 2027-01-01

### Added
- `VlmClientConfig.tokenLimitParam` (`"auto" | "max_tokens" | "max_completion_tokens"`, default `"auto"`) and `TokenLimitParam` type export. Under `provider: "openai"`, `"auto"` detects GPT-5 and o-series reasoning models (`o1`, `o3`, `o4`, `gpt-5*`), sends `max_completion_tokens`, and omits `temperature` unless explicitly provided.
- `VlmClientConfig.temperature` now accepts `null` to omit temperature on either provider, while preserving explicit `temperature: 0`.
- Optional `referenceImagePath` and top-level `reliability` (overriding `spec.reliability`) on `gradeAnatomy`, and optional `referenceImagePath` on `gradeFraming`.
- Optional `modelErrors?: string[]` on `ConsensusVerdict` and `FramingVerdict` (plus partial-error reporting in CLI text and JSON output) when some models fail while at least one succeeds.
- CLI `--reference` support on `gate --gate anatomy` and `gate --gate framing`, `--spec` and `--rubric` item field validation, empty optional path flag rejection, and per-subcommand flag rejection with exit code 2.
- `npm run lint` step in `.github/workflows/ci.yml`.

### Fixed
- Restricted HTTP 400 fallback retries in `askVlm` to errors mentioning `response_format`, `json_schema`, `schema`, or `format`, preserving original errors for unrelated 400 responses.
- Fixed `resolveOpenAiPath` so trailing `/v\d+(?:alpha|beta\d*)?` and `/openai` segments (such as `/v1beta`, `/v2`, `/v1beta/openai`) are not suffixed with `/v1`.
- Rejected missing, `null`, boolean, empty-string, and non-finite aspect scores in `scoreImageQuality` with a descriptive error naming the invalid keys instead of silently coercing them to `0`.
- Replaced dead `""` entries in `ORC_ANATOMY` (`tusk_tip_direction`, `tusk_thickness`) with `"no_tusks_visible"` in both prompts and `acceptableAnswers`.
- Trimmed all extracted observation fields in `gradeFraming` so whitespace-padded `" mismatch "` populates `reliableMismatches`.
- Fixed `__dirname` in `examples/retry-with-rejects.ts` for ESM using `fileURLToPath(import.meta.url)`.
- Updated copyright notice in `LICENSE` and `README.md` to `Christo Bosch`.

## [0.2.0] - 2026-12-30

### Added
- Multi-provider VLM client supporting both Ollama (`/api/chat`) and OpenAI-compatible (`/v1/chat/completions`) endpoints (vLLM, LM Studio, llama.cpp, OpenRouter, OpenAI, Gemini OpenAI-compat) with optional `apiKey` Bearer auth and `extraHeaders`.
- Strict JSON Schema structured outputs across all gates and quality scoring (`format: schema` on Ollama, `response_format: json_schema` on OpenAI-compatible servers), with automatic single-retry fallback on HTTP 400.
- Multi-image `imagePaths[]` support in `askVlm`, magic-byte MIME detection (`detectImageMime` for PNG, JPEG, WEBP), and optional `referenceImagePath` in `gradeIdentity`, `scoreImageQuality`, and `pickBestByQuality` for side-by-side reference comparison.
- `reliability?: ReliabilityMatrix` filtering on `gradeFraming` via `tallyVotes`/`majorityIn`.
- Bounded `runWithConcurrency` helper and `VlmClientConfig.concurrency` (default `1`) across all multi-model gates and `pickBestByQuality`.
- Zero-dependency `comfyui-vlm-gates` CLI (`gate`, `score`, `ping`) with `--json` output and deterministic exit codes (`0` pass, `1` fail, `2` error).
- `pingModel` support for OpenAI-compatible `GET /v1/models` alongside Ollama `GET /api/tags`.

### Fixed
- Fixed silent all-zero scores in `scoreImageQuality` when a model wraps JSON in prose by falling back to `extractFirstJsonObject` and throwing a descriptive error when no valid `scores` object is present.

## [0.1.0] - 2026-05-01

Initial release. Extracted from production use in an AI video pipeline that needed to gate every cast/keyframe render to catch bad outputs (vampire fangs, mirrored scars, blue eyes on dark-eyed characters, T-pose with arms at sides, extreme-close-up rendering as medium shot).

### Added
- `gradeIdentity` — character-feature gate with multi-VLM consensus
- `gradeAnatomy` — anatomy gate with bias-calibrated open-ended questions
- `gradeFraming` — shot composition gate (intent vs observation)
- `scoreImageQuality` + `pickBestByQuality` — 10-aspect rubric scoring for tie-breaking
- Reliability matrix support for excluding biased `(model, question)` pairs
- Presets: `ORC_ANATOMY` and `HUMAN_ANATOMY`
- Examples: basic-identity, concept-passport-picker, retry-with-rejects
- Documentation: bias calibration deep-dive
