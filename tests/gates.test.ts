import { afterAll, afterEach, beforeAll, describe, it, expect } from "vitest";
import { runWithConcurrency } from "../src/concurrency.js";
import { gradeAnatomy } from "../src/gates/anatomy.js";
import { gradeFraming } from "../src/gates/framing.js";
import { gradeIdentity } from "../src/gates/identity.js";
import { pickBestByQuality, scoreImageQuality } from "../src/gates/quality.js";
import { HUMAN_ANATOMY } from "../src/presets/human-anatomy.js";
import { ORC_ANATOMY } from "../src/presets/orc-anatomy.js";
import { createTempFixtures, PNG_BYTES, REF_PNG_BYTES, sendJson, startMockServer } from "./helpers.js";
import type { MockServer, TempFixtures } from "./helpers.js";

let fixtures: TempFixtures;
let activeServers: MockServer[] = [];

beforeAll(async () => {
  fixtures = await createTempFixtures();
});

afterEach(async () => {
  await Promise.all(activeServers.map(s => s.close()));
  activeServers = [];
});

afterAll(async () => {
  await fixtures.cleanup();
});

async function mountServer(
  handler: Parameters<typeof startMockServer>[0],
): Promise<MockServer> {
  const srv = await startMockServer(handler);
  activeServers.push(srv);
  return srv;
}

describe("gradeIdentity", () => {
  const spec = {
    name: "Ormak",
    features: [
      { key: "braid", question: "Does the character have a thick braid?", required: true },
      { key: "blue_eyes", question: "Are the eyes bright blue?", required: false },
    ],
  };

  it("sends [referenceImagePath, imagePath], explains Image 1 vs Image 2, and attaches strict schema", async () => {
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, {
        message: { content: JSON.stringify({ answers: { braid: "yes", blue_eyes: "no" } }) },
      });
    });

    const verdict = await gradeIdentity({
      imagePath: fixtures.pngPath,
      referenceImagePath: fixtures.refPngPath,
      spec,
      models: ["m1", "m2"],
      config: { baseUrl: srv.baseUrl },
    });

    expect(verdict.passed).toBe(true);
    expect(verdict.failures).toEqual([]);
    expect(verdict.modelErrors).toBeUndefined();
    expect(srv.requests).toHaveLength(2);

    const body = srv.requests[0].bodyJson as {
      format: {
        additionalProperties: boolean;
        required: string[];
        properties: {
          answers: {
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, { enum: string[] }>;
          };
        };
      };
      messages: Array<{ content: string; images?: string[] }>;
    };
    expect(body.format.additionalProperties).toBe(false);
    expect(body.format.required).toEqual(["answers"]);
    expect(body.format.properties.answers.additionalProperties).toBe(false);
    expect(body.format.properties.answers.required).toEqual(["braid", "blue_eyes"]);
    expect(body.format.properties.answers.properties.braid.enum).toEqual(["yes", "no"]);
    expect(body.messages[1].content).toContain("Image 1 is the canonical reference");
    expect(body.messages[1].content).toContain("Image 2 is the candidate render");
    expect(body.messages[1].images).toEqual([
      REF_PNG_BYTES.toString("base64"),
      PNG_BYTES.toString("base64"),
    ]);
  });

  it("tolerates partial model failures and respects concurrency bounds across models", async () => {
    let active = 0;
    let peak = 0;
    const srv = await mountServer(async (req, res) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 30));
      active--;

      const body = req.bodyJson as { model: string };
      if (body.model === "flaky") {
        sendJson(res, 500, { error: "oom" });
        return;
      }
      sendJson(res, 200, {
        message: { content: JSON.stringify({ answers: { braid: "yes", blue_eyes: "no" } }) },
      });
    });

    const verdict = await gradeIdentity({
      imagePath: fixtures.pngPath,
      spec,
      models: ["m1", "flaky", "m2"],
      config: { baseUrl: srv.baseUrl, concurrency: 2 },
    });

    expect(peak).toBe(2);
    expect(verdict.passed).toBe(true);
    expect(verdict.perModel.map(m => m.model)).toEqual(["m1", "m2"]);
    expect(verdict.modelErrors).toHaveLength(1);
    expect(verdict.modelErrors?.[0]).toContain("flaky");
    expect(verdict.modelErrors?.[0]).toContain("500");
  });
});

describe("gradeAnatomy", () => {
  it("attaches strict string-key schema and honors reliability", async () => {
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { model: string };
      const hand = body.model === "biased" ? "more_than_five" : "five_per_hand";
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            answers: {
              hand_anatomy: hand,
              eye_alignment: "aligned_symmetric",
              ear_count: "two_normal_ears",
              teeth_visible: "normal_human_teeth",
              visible_artifacts: "none",
            },
          }),
        },
      });
    });

    const verdict = await gradeAnatomy({
      imagePath: fixtures.pngPath,
      spec: {
        ...HUMAN_ANATOMY,
        reliability: { biased: { hand_anatomy: false } },
      },
      models: ["biased", "reliable"],
      config: { baseUrl: srv.baseUrl },
    });

    expect(verdict.passed).toBe(true);
    const schema = (srv.requests[0].bodyJson as { format: { properties: { answers: { required: string[]; properties: Record<string, { type: string }> } } } }).format;
    expect(schema.properties.answers.required).toEqual(HUMAN_ANATOMY.questions.map(q => q.key));
    expect(schema.properties.answers.properties.hand_anatomy).toEqual({ type: "string" });
  });

  it("supports ORC_ANATOMY no_tusks_visible, top-level reliability override, referenceImagePath, and modelErrors", async () => {
    for (const q of ORC_ANATOMY.questions) {
      expect(q.acceptableAnswers).not.toContain("");
    }
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { model: string };
      if (body.model === "down") {
        sendJson(res, 500, { error: "boom" });
        return;
      }
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            answers: {
              tusk_root_position: body.model === "overridden" ? "above_lip" : "no_tusks_visible",
              tusk_tip_direction: "no_tusks_visible",
              tusk_thickness: "no_tusks_visible",
              skin_color: "green",
              visible_artifacts: "none",
            },
          }),
        },
      });
    });

    const verdict = await gradeAnatomy({
      imagePath: fixtures.pngPath,
      referenceImagePath: fixtures.refPngPath,
      spec: {
        ...ORC_ANATOMY,
        reliability: { overridden: { tusk_root_position: true } },
      },
      reliability: { overridden: { tusk_root_position: false } },
      models: ["overridden", "good", "down"],
      config: { baseUrl: srv.baseUrl },
    });

    expect(verdict.passed).toBe(true);
    expect(verdict.modelErrors).toHaveLength(1);
    expect(verdict.modelErrors?.[0]).toContain("down");
    const firstMsg = (srv.requests[0].bodyJson as { messages: Array<{ content: string; images?: string[] }> }).messages[1];
    expect(firstMsg.content).toContain("Image 1 is the canonical reference");
    expect(firstMsg.images).toEqual([REF_PNG_BYTES.toString("base64"), PNG_BYTES.toString("base64")]);
  });
});

describe("gradeFraming", () => {
  it("filters match_intent votes via reliability matrix and enforces strict majority", async () => {
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { model: string };
      const match = body.model === "biased-framing" ? "mismatch" : "matches";
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            answers: {
              shot_type: "extreme close-up",
              subject_count: "1",
              subject_facing: "toward camera",
              match_intent: match,
              match_reason: match === "matches" ? "Eyes fill the frame" : "Too wide",
            },
          }),
        },
      });
    });

    // Without reliability, 1-1 tie fails strict majority.
    const tieVerdict = await gradeFraming({
      imagePath: fixtures.pngPath,
      intent: { description: "extreme close-up on the eyes" },
      models: ["biased-framing", "good-framing"],
      config: { baseUrl: srv.baseUrl },
    });
    expect(tieVerdict.passed).toBe(false);
    expect(tieVerdict.failures[0]).toContain("biased-framing reports mismatch");

    // With reliability excluding biased-framing on match_intent, good-framing carries strict majority.
    const filteredVerdict = await gradeFraming({
      imagePath: fixtures.pngPath,
      intent: { description: "extreme close-up on the eyes" },
      models: ["biased-framing", "good-framing"],
      reliability: { "biased-framing": { match_intent: false } },
      config: { baseUrl: srv.baseUrl },
    });
    expect(filteredVerdict.passed).toBe(true);
    expect(filteredVerdict.failures).toEqual([]);

    // When all models are excluded, gate fails with no votes.
    const noVotesVerdict = await gradeFraming({
      imagePath: fixtures.pngPath,
      intent: { description: "extreme close-up on the eyes" },
      models: ["biased-framing"],
      reliability: { "biased-framing": { match_intent: false } },
      config: { baseUrl: srv.baseUrl },
    });
    expect(noVotesVerdict.passed).toBe(false);
    expect(noVotesVerdict.failures[0]).toContain("no votes");
  });

  it("trims observation fields, sends referenceImagePath, and surfaces modelErrors", async () => {
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { model: string };
      if (body.model === "flaky") {
        sendJson(res, 500, { error: "crash" });
        return;
      }
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            answers: {
              shot_type: "  Extreme Close-Up  ",
              subject_count: " 1 ",
              subject_facing: " Toward Camera ",
              match_intent: " mismatch ",
              match_reason: " Eyes cropped too loosely ",
            },
          }),
        },
      });
    });

    const verdict = await gradeFraming({
      imagePath: fixtures.pngPath,
      referenceImagePath: fixtures.refPngPath,
      intent: { description: "extreme close-up on the eyes" },
      models: ["m1", "flaky"],
      config: { baseUrl: srv.baseUrl },
    });

    expect(verdict.passed).toBe(false);
    expect(verdict.observations[0].shot_type).toBe("extreme close-up");
    expect(verdict.observations[0].subject_count).toBe("1");
    expect(verdict.observations[0].subject_facing).toBe("toward camera");
    expect(verdict.observations[0].match_intent).toBe("mismatch");
    expect(verdict.observations[0].match_reason).toBe("Eyes cropped too loosely");
    expect(verdict.failures[0]).toContain("m1 reports mismatch:");
    expect(verdict.modelErrors).toHaveLength(1);
    expect(verdict.modelErrors?.[0]).toContain("flaky");

    const firstMsg = (srv.requests[0].bodyJson as { messages: Array<{ content: string; images?: string[] }> }).messages[1];
    expect(firstMsg.content).toContain("Image 1 is the canonical reference");
    expect(firstMsg.images).toEqual([REF_PNG_BYTES.toString("base64"), PNG_BYTES.toString("base64")]);
  });
});

describe("scoreImageQuality and pickBestByQuality", () => {
  const miniRubric = {
    maxPerAspect: 5,
    aspects: [
      { key: "lighting", description: "Quality of lighting" },
      { key: "identity_consistency", description: "Matches reference" },
    ],
  };

  it("recovers prose-wrapped JSON instead of returning silent zeros", async () => {
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, {
        message: {
          content:
            'Sure! Here is my rating:\n```json\n{"scores":{"lighting":5,"identity_consistency":4},"notes":"Strong key light."}\n```',
        },
      });
    });

    const result = await scoreImageQuality({
      imagePath: fixtures.pngPath,
      referenceImagePath: fixtures.refPngPath,
      model: "qwen3-vl:32b",
      rubric: miniRubric,
      config: { baseUrl: srv.baseUrl },
    });

    expect(result.total).toBe(9);
    expect(result.maxTotal).toBe(10);
    expect(result.scores).toEqual({ lighting: 5, identity_consistency: 4 });
    expect(result.notes).toBe("Strong key light.");

    const body = srv.requests[0].bodyJson as {
      format: {
        additionalProperties: boolean;
        required: string[];
        properties: {
          scores: {
            additionalProperties: boolean;
            required: string[];
            properties: Record<string, { type: string; minimum: number; maximum: number }>;
          };
          notes: { type: string };
        };
      };
      messages: Array<{ content: string; images?: string[] }>;
    };
    expect(body.format.additionalProperties).toBe(false);
    expect(body.format.required).toEqual(["scores", "notes"]);
    expect(body.format.properties.scores.properties.lighting).toEqual({
      type: "integer",
      minimum: 1,
      maximum: 5,
    });
    expect(body.messages[1].content).toContain("Image 1 is the canonical reference");
    expect(body.messages[1].images).toHaveLength(2);
  });

  it("throws a descriptive error when JSON lacks a valid scores object", async () => {
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, {
        message: { content: JSON.stringify({ notes: "Forgot scores" }) },
      });
    });

    await expect(
      scoreImageQuality({
        imagePath: fixtures.pngPath,
        model: "qwen3-vl:32b",
        rubric: miniRubric,
        config: { baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow(/valid "scores" object/);
  });

  it("rejects missing, null, boolean, empty-string, and non-finite aspect scores while accepting numeric strings and 0", async () => {
    let rawPayload = "";
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, { message: { content: rawPayload } });
    });

    // Missing lighting key.
    rawPayload = JSON.stringify({ scores: { identity_consistency: 4 }, notes: "ok" });
    await expect(
      scoreImageQuality({
        imagePath: fixtures.pngPath,
        model: "qwen3-vl:32b",
        rubric: miniRubric,
        config: { baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow("scoreImageQuality (qwen3-vl:32b) missing/invalid aspect score(s): lighting");

    // Null, empty string, whitespace string, boolean, non-numeric, and Infinity.
    const badCases = [
      '{"scores":{"lighting":null,"identity_consistency":""},"notes":"bad"}',
      '{"scores":{"lighting":"   ","identity_consistency":false},"notes":"bad"}',
      '{"scores":{"lighting":true,"identity_consistency":"abc"},"notes":"bad"}',
      '{"scores":{"lighting":1e309,"identity_consistency":{}},"notes":"bad"}',
    ];
    for (const payload of badCases) {
      rawPayload = payload;
      await expect(
        scoreImageQuality({
          imagePath: fixtures.pngPath,
          model: "qwen3-vl:32b",
          rubric: miniRubric,
          config: { baseUrl: srv.baseUrl },
        }),
      ).rejects.toThrow(
        "scoreImageQuality (qwen3-vl:32b) missing/invalid aspect score(s): lighting, identity_consistency",
      );
    }

    // Numeric strings and explicit finite 0 remain valid.
    rawPayload = JSON.stringify({ scores: { lighting: " 4 ", identity_consistency: 0 }, notes: "ok" });
    const valid = await scoreImageQuality({
      imagePath: fixtures.pngPath,
      model: "qwen3-vl:32b",
      rubric: miniRubric,
      config: { baseUrl: srv.baseUrl },
    });
    expect(valid.scores).toEqual({ lighting: 4, identity_consistency: 0 });
    expect(valid.total).toBe(4);
  });

  it("honors concurrency bounds and preserves order in pickBestByQuality", async () => {
    let active = 0;
    let peak = 0;
    const srv = await mountServer(async (req, res) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 35));
      active--;

      const body = req.bodyJson as { messages: Array<{ images?: string[] }> };
      const candidateB64 = body.messages[1].images?.[1];
      const score = candidateB64 === PNG_BYTES.toString("base64") ? 5 : 3;
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            scores: { lighting: score, identity_consistency: score },
            notes: `score=${score}`,
          }),
        },
      });
    });

    const picked = await pickBestByQuality({
      imagePaths: [fixtures.jpegPath, fixtures.pngPath, fixtures.webpPath],
      referenceImagePath: fixtures.refPngPath,
      model: "m1",
      rubric: miniRubric,
      config: { baseUrl: srv.baseUrl, concurrency: 2 },
    });

    expect(peak).toBe(2);
    expect(picked.winner).toBe(fixtures.pngPath);
    expect(picked.allScores.map(s => s.path)).toEqual([
      fixtures.jpegPath,
      fixtures.pngPath,
      fixtures.webpPath,
    ]);
  });
});

describe("runWithConcurrency", () => {
  it("validates positive integer concurrency and defaults to sequential (1)", async () => {
    await expect(runWithConcurrency([1], 0, async x => x)).rejects.toThrow(RangeError);
    await expect(runWithConcurrency([1], -2, async x => x)).rejects.toThrow(RangeError);
    await expect(runWithConcurrency([1], 1.5, async x => x)).rejects.toThrow(RangeError);
    await expect(runWithConcurrency([1], Number.NaN, async x => x)).rejects.toThrow(RangeError);
    expect(await runWithConcurrency([], 3, async x => x)).toEqual([]);

    let active = 0;
    let peak = 0;
    const out = await runWithConcurrency([10, 20, 30], undefined, async n => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 10));
      active--;
      return n * 2;
    });
    expect(peak).toBe(1);
    expect(out).toEqual([20, 40, 60]);
  });
});
