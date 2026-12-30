# Changelog

All notable changes to this project will be documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
