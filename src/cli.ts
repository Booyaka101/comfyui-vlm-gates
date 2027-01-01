#!/usr/bin/env node
/**
 * Zero-dependency CLI for comfyui-vlm-gates.
 *
 * Exit codes:
 *   0 - gate passed / score succeeded / ping model available
 *   1 - gate failed / ping model unavailable
 *   2 - CLI validation, file, or network/VLM error
 */
import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { pingModel } from "./vlm-client.js";
import { gradeIdentity } from "./gates/identity.js";
import type { CharacterIdentitySpec } from "./gates/identity.js";
import { gradeAnatomy } from "./gates/anatomy.js";
import type { AnatomySpec } from "./gates/anatomy.js";
import { gradeFraming } from "./gates/framing.js";
import type { FramingIntent } from "./gates/framing.js";
import { pickBestByQuality } from "./gates/quality.js";
import type { QualityRubric } from "./gates/quality.js";
import { HUMAN_ANATOMY } from "./presets/human-anatomy.js";
import { ORC_ANATOMY } from "./presets/orc-anatomy.js";
import type { ReliabilityMatrix, VlmClientConfig, VlmProvider } from "./types.js";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: line => process.stdout.write(`${line}\n`),
  stderr: line => process.stderr.write(`${line}\n`),
};

const BOOLEAN_FLAGS = new Set(["json", "no-structured-output", "help", "version"]);
const VALUE_FLAGS = new Set([
  "gate",
  "preset",
  "spec",
  "intent",
  "reliability",
  "image",
  "images",
  "models",
  "model",
  "provider",
  "base-url",
  "api-key",
  "reference",
  "context-hint",
  "rubric",
  "concurrency",
  "timeout",
]);

const SHARED_FLAGS = [
  "provider",
  "base-url",
  "api-key",
  "concurrency",
  "timeout",
  "no-structured-output",
  "json",
  "help",
  "version",
];

const COMMAND_ALLOWED_FLAGS: Record<string, Set<string>> = {
  gate: new Set([
    ...SHARED_FLAGS,
    "gate",
    "preset",
    "spec",
    "intent",
    "reliability",
    "image",
    "models",
    "reference",
    "context-hint",
  ]),
  score: new Set([...SHARED_FLAGS, "images", "image", "model", "reference", "rubric"]),
  ping: new Set([...SHARED_FLAGS, "model"]),
};

class CliUsageError extends Error {}

const HELP_TEXT = `Usage:
  comfyui-vlm-gates gate --gate <identity|anatomy|framing> --image <path> --models <m1,m2> [options]
  comfyui-vlm-gates score --images <p1,p2> --model <model> [options]
  comfyui-vlm-gates ping --model <model> [options]

Gate options:
  --gate <identity|anatomy|framing>  Gate type (required)
  --image <path>                     Candidate image path (required)
  --models <m1,m2,...>               Comma-separated model names (required)
  --preset <human|orc>               Built-in anatomy preset (anatomy gate)
  --spec <path>                      JSON spec file (identity, anatomy, or framing)
  --intent <text>                    Inline framing intent description (framing gate)
  --reference <path>                 Canonical reference image path (identity, anatomy, or framing gate)
  --reliability <path>               JSON ReliabilityMatrix file
  --context-hint <text>              Optional context hint (identity gate)

Score options:
  --images <p1,p2,...>               Comma-separated candidate image paths (required)
  --model <model>                    VLM model name (required)
  --reference <path>                 Canonical reference image path
  --rubric <path>                    Optional QualityRubric JSON file

Ping options:
  --model <model>                    VLM model name (required)

Shared options:
  --provider <ollama|openai>         Backend provider (default: ollama)
  --base-url <url>                   Server base URL
  --api-key <key>                    Bearer API key (or VLM_API_KEY env var)
  --concurrency <n>                  Positive integer max concurrency (default: 1)
  --timeout <ms>                     Per-request timeout in ms
  --no-structured-output             Disable JSON Schema format constraints
  --json                             Print machine-readable JSON output
  -h, --help                         Show this help
  -v, --version                      Print version`;

interface ParsedArgs {
  command?: string;
  flags: Record<string, string>;
  bools: Set<string>;
}

function isKnownFlagToken(token: string): boolean {
  if (token === "-h" || token === "-v") return true;
  if (!token.startsWith("--")) return false;
  const body = token.slice(2);
  const eq = body.indexOf("=");
  const name = eq === -1 ? body : body.slice(0, eq);
  return BOOLEAN_FLAGS.has(name) || VALUE_FLAGS.has(name);
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string> = {};
  const bools = new Set<string>();
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "-h") {
      bools.add("help");
      continue;
    }
    if (token === "-v") {
      bools.add("version");
      continue;
    }
    if (!token.startsWith("--")) {
      if (token.startsWith("-")) {
        throw new CliUsageError(`Unknown flag: ${token}`);
      }
      positionals.push(token);
      continue;
    }

    const body = token.slice(2);
    const eq = body.indexOf("=");
    const name = eq === -1 ? body : body.slice(0, eq);

    if (BOOLEAN_FLAGS.has(name)) {
      if (eq !== -1) {
        throw new CliUsageError(`Flag --${name} does not accept a value`);
      }
      bools.add(name);
      continue;
    }

    if (!VALUE_FLAGS.has(name)) {
      throw new CliUsageError(`Unknown flag: --${name}`);
    }

    let value: string;
    if (eq !== -1) {
      value = body.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next === undefined || isKnownFlagToken(next)) {
        throw new CliUsageError(`Missing value for --${name}`);
      }
      value = next;
      i++;
    }
    flags[name] = value;
  }

  if (positionals.length > 1) {
    throw new CliUsageError(`Unexpected positional arguments: ${positionals.slice(1).join(" ")}`);
  }

  return { command: positionals[0], flags, bools };
}

function optionalFlag(flags: Record<string, string>, name: string): string | undefined {
  if (flags[name] === undefined) return undefined;
  const v = flags[name].trim();
  if (!v) throw new CliUsageError(`Flag --${name} must be non-empty`);
  return v;
}

function requireFlag(flags: Record<string, string>, name: string): string {
  const v = flags[name]?.trim();
  if (!v) throw new CliUsageError(`Missing required flag --${name}`);
  return v;
}

function parseCsvList(raw: string, flagName: string): string[] {
  const parts = raw
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new CliUsageError(`Flag --${flagName} requires at least one non-empty item`);
  }
  return parts;
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new CliUsageError(`Flag --${flagName} must be a positive integer, got "${raw}"`);
  }
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new CliUsageError(`Flag --${flagName} must be a positive integer, got "${raw}"`);
  }
  return n;
}

function buildClientConfig(flags: Record<string, string>, bools: Set<string>): VlmClientConfig {
  const config: VlmClientConfig = {};
  if (flags.provider !== undefined) {
    if (flags.provider !== "ollama" && flags.provider !== "openai") {
      throw new CliUsageError(`Invalid --provider "${flags.provider}" (expected "ollama" or "openai")`);
    }
    config.provider = flags.provider as VlmProvider;
  }
  if (flags["base-url"] !== undefined) {
    config.baseUrl = flags["base-url"];
  }
  const apiKey = flags["api-key"] ?? process.env.VLM_API_KEY;
  if (apiKey) {
    config.apiKey = apiKey;
  }
  if (flags.concurrency !== undefined) {
    config.concurrency = parsePositiveInt(flags.concurrency, "concurrency");
  }
  if (flags.timeout !== undefined) {
    config.timeoutMs = parsePositiveInt(flags.timeout, "timeout");
  }
  if (bools.has("no-structured-output")) {
    config.structuredOutput = false;
  }
  return config;
}

async function readJsonFile<T>(filePath: string, label: string): Promise<T> {
  const text = await readFile(filePath, "utf8");
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new CliUsageError(`Invalid JSON in ${label} (${filePath}): ${(e as Error).message}`);
  }
}

async function readPackageVersion(): Promise<string> {
  const pkgUrl = new URL("../package.json", import.meta.url);
  const raw = await readFile(pkgUrl, "utf8");
  const pkg = JSON.parse(raw) as { version?: string };
  return pkg.version ?? "0.0.0";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedFlags(command: string, flags: Record<string, string>): void {
  const allowed = COMMAND_ALLOWED_FLAGS[command];
  if (!allowed) return;
  for (const name of Object.keys(flags)) {
    if (!allowed.has(name)) {
      throw new CliUsageError(`Flag --${name} is not supported for the ${command} command`);
    }
  }
}

function assertNonEmptyStringField(
  item: Record<string, unknown>,
  field: string,
  label: string,
  index: number,
): void {
  const value = item[field];
  if (typeof value !== "string" || !value.trim()) {
    throw new CliUsageError(`${label} item #${index + 1} must include a non-empty "${field}" string`);
  }
}

function validateArrayItems(
  container: unknown,
  arrayKey: string,
  label: string,
  specPath: string,
  validateItem: (item: Record<string, unknown>, index: number) => void,
): void {
  if (!isPlainObject(container) || !Array.isArray(container[arrayKey]) || container[arrayKey].length === 0) {
    throw new CliUsageError(`${label} (${specPath}) must include a non-empty "${arrayKey}" array`);
  }
  const items = container[arrayKey] as unknown[];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isPlainObject(item)) {
      throw new CliUsageError(`${label} item #${i + 1} must be a JSON object`);
    }
    assertNonEmptyStringField(item, "key", label, i);
    validateItem(item, i);
  }
}

function formatVerdictSummary(
  gate: string,
  passed: boolean,
  failures: string[],
  modelErrors?: string[],
): string {
  const lines = [`${passed ? "PASS" : "FAIL"} (${gate})`];
  for (const f of failures) lines.push(`  - ${f}`);
  if (modelErrors && modelErrors.length > 0) {
    lines.push("Model errors (partial):");
    for (const e of modelErrors) lines.push(`  - ${e}`);
  }
  return lines.join("\n");
}

async function handleGate(
  flags: Record<string, string>,
  bools: Set<string>,
  config: VlmClientConfig,
  io: CliIo,
): Promise<number> {
  const gate = requireFlag(flags, "gate");
  const imagePath = requireFlag(flags, "image");
  const models = parseCsvList(requireFlag(flags, "models"), "models");
  const asJson = bools.has("json");
  const reliabilityPath = optionalFlag(flags, "reliability");
  const referencePath = optionalFlag(flags, "reference");
  const reliability = reliabilityPath
    ? await readJsonFile<ReliabilityMatrix>(reliabilityPath, "--reliability")
    : undefined;
  if (reliability !== undefined && !isPlainObject(reliability)) {
    throw new CliUsageError(`Reliability file (${reliabilityPath}) must be a JSON object`);
  }

  if (gate === "identity") {
    if (flags.preset !== undefined) throw new CliUsageError("--preset is only supported for the anatomy gate");
    if (flags.intent !== undefined) throw new CliUsageError("--intent is only supported for the framing gate");
    const specPath = requireFlag(flags, "spec");
    const rawSpec = await readJsonFile<
      CharacterIdentitySpec & { reliability?: ReliabilityMatrix }
    >(specPath, "--spec");
    validateArrayItems(rawSpec, "features", "Identity spec", specPath, (item, i) => {
      assertNonEmptyStringField(item, "question", "Identity spec", i);
      if (typeof item.required !== "boolean") {
        throw new CliUsageError(`Identity spec item #${i + 1} must include a boolean "required" field`);
      }
    });
    if (rawSpec.reliability !== undefined && !isPlainObject(rawSpec.reliability)) {
      throw new CliUsageError(`Identity spec (${specPath}) "reliability" must be a JSON object`);
    }
    const verdict = await gradeIdentity({
      imagePath,
      referenceImagePath: referencePath,
      spec: rawSpec,
      contextHint: flags["context-hint"],
      models,
      reliability: reliability ?? rawSpec.reliability,
      config,
    });
    io.stdout(
      asJson
        ? JSON.stringify(verdict)
        : formatVerdictSummary(gate, verdict.passed, verdict.failures, verdict.modelErrors),
    );
    return verdict.passed ? 0 : 1;
  }

  if (gate === "anatomy") {
    if (flags.intent !== undefined) throw new CliUsageError("--intent is only supported for the framing gate");
    if (flags["context-hint"] !== undefined) {
      throw new CliUsageError("--context-hint is only supported for the identity gate");
    }
    if (flags.preset !== undefined && flags.spec !== undefined) {
      throw new CliUsageError("Specify either --preset or --spec for anatomy gate, not both");
    }
    let spec: AnatomySpec;
    if (flags.preset !== undefined) {
      if (flags.preset === "human") spec = { ...HUMAN_ANATOMY };
      else if (flags.preset === "orc") spec = { ...ORC_ANATOMY };
      else throw new CliUsageError(`Unknown --preset "${flags.preset}" (expected "human" or "orc")`);
    } else if (flags.spec !== undefined) {
      const loaded = await readJsonFile<AnatomySpec>(flags.spec, "--spec");
      validateArrayItems(loaded, "questions", "Anatomy spec", flags.spec, (item, i) => {
        assertNonEmptyStringField(item, "question", "Anatomy spec", i);
        const acceptable = item.acceptableAnswers;
        if (
          !Array.isArray(acceptable) ||
          acceptable.length === 0 ||
          !acceptable.every(a => typeof a === "string" && a.trim().length > 0)
        ) {
          throw new CliUsageError(
            `Anatomy spec item #${i + 1} must include a non-empty "acceptableAnswers" array of non-empty strings`,
          );
        }
      });
      if (loaded.reliability !== undefined && !isPlainObject(loaded.reliability)) {
        throw new CliUsageError(`Anatomy spec (${flags.spec}) "reliability" must be a JSON object`);
      }
      spec = { ...loaded };
    } else {
      throw new CliUsageError("Anatomy gate requires --preset <human|orc> or --spec <path>");
    }

    const verdict = await gradeAnatomy({
      imagePath,
      referenceImagePath: referencePath,
      spec,
      models,
      reliability,
      config,
    });
    io.stdout(
      asJson
        ? JSON.stringify(verdict)
        : formatVerdictSummary(gate, verdict.passed, verdict.failures, verdict.modelErrors),
    );
    return verdict.passed ? 0 : 1;
  }

  if (gate === "framing") {
    if (flags.preset !== undefined) throw new CliUsageError("--preset is only supported for the anatomy gate");
    if (flags["context-hint"] !== undefined) {
      throw new CliUsageError("--context-hint is only supported for the identity gate");
    }
    let intent: FramingIntent;
    if (flags.spec !== undefined && flags.intent !== undefined) {
      throw new CliUsageError("Specify either --spec or --intent for framing gate, not both");
    }
    if (flags.spec !== undefined) {
      const loaded = await readJsonFile<FramingIntent>(flags.spec, "--spec");
      if (!isPlainObject(loaded) || typeof loaded.description !== "string" || !loaded.description.trim()) {
        throw new CliUsageError(`Framing spec (${flags.spec}) must include a non-empty "description"`);
      }
      intent = loaded;
    } else if (flags.intent !== undefined) {
      if (!flags.intent.trim()) {
        throw new CliUsageError("Flag --intent must be non-empty");
      }
      intent = { description: flags.intent };
    } else {
      throw new CliUsageError("Framing gate requires --spec <path> or --intent <text>");
    }

    const verdict = await gradeFraming({
      imagePath,
      referenceImagePath: referencePath,
      intent,
      models,
      reliability,
      config,
    });
    io.stdout(
      asJson
        ? JSON.stringify(verdict)
        : formatVerdictSummary(gate, verdict.passed, verdict.failures, verdict.modelErrors),
    );
    return verdict.passed ? 0 : 1;
  }

  throw new CliUsageError(`Invalid --gate "${gate}" (expected "identity", "anatomy", or "framing")`);
}

async function handleScore(
  flags: Record<string, string>,
  bools: Set<string>,
  config: VlmClientConfig,
  io: CliIo,
): Promise<number> {
  const imagesRaw = flags.images ?? flags.image;
  if (!imagesRaw) throw new CliUsageError("Missing required flag --images");
  const imagePaths = parseCsvList(imagesRaw, flags.images ? "images" : "image");
  const model = requireFlag(flags, "model");
  const referencePath = optionalFlag(flags, "reference");
  const rubricPath = optionalFlag(flags, "rubric");
  const rubric = rubricPath
    ? await readJsonFile<QualityRubric>(rubricPath, "--rubric")
    : undefined;
  if (rubric !== undefined) {
    validateArrayItems(rubric, "aspects", "Rubric file", rubricPath!, (item, i) => {
      assertNonEmptyStringField(item, "description", "Rubric file", i);
    });
  }

  const result = await pickBestByQuality({
    imagePaths,
    referenceImagePath: referencePath,
    model,
    rubric,
    config,
  });

  if (bools.has("json")) {
    io.stdout(JSON.stringify(result));
  } else {
    io.stdout(`Winner: ${result.winner}`);
    for (const entry of result.allScores) {
      io.stdout(`  ${entry.path}: ${entry.score.total}/${entry.score.maxTotal} ${entry.score.notes}`.trimEnd());
    }
  }
  return 0;
}

async function handlePing(
  flags: Record<string, string>,
  bools: Set<string>,
  config: VlmClientConfig,
  io: CliIo,
): Promise<number> {
  const model = requireFlag(flags, "model");
  const provider = config.provider ?? "ollama";
  const ok = await pingModel(model, config);
  if (bools.has("json")) {
    io.stdout(JSON.stringify({ model, provider, ok }));
  } else {
    io.stdout(ok ? `OK: ${model} is available (${provider})` : `UNAVAILABLE: ${model} (${provider})`);
  }
  return ok ? 0 : 1;
}

/** Run the CLI with explicit argv and output sinks; returns process exit code. */
export async function runCli(argv: string[], io: CliIo = DEFAULT_IO): Promise<number> {
  try {
    const parsed = parseCliArgs(argv);
    if (parsed.bools.has("version")) {
      io.stdout(await readPackageVersion());
      return 0;
    }
    if (parsed.bools.has("help") || !parsed.command) {
      io.stdout(HELP_TEXT);
      return parsed.bools.has("help") ? 0 : 2;
    }

    const config = buildClientConfig(parsed.flags, parsed.bools);
    assertAllowedFlags(parsed.command, parsed.flags);

    switch (parsed.command) {
      case "gate":
        return await handleGate(parsed.flags, parsed.bools, config, io);
      case "score":
        return await handleScore(parsed.flags, parsed.bools, config, io);
      case "ping":
        return await handlePing(parsed.flags, parsed.bools, config, io);
      default:
        throw new CliUsageError(`Unknown command "${parsed.command}" (expected "gate", "score", or "ping")`);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    io.stderr(`error: ${message}`);
    return 2;
  }
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
