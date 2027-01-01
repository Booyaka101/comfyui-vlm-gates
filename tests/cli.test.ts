import { afterAll, afterEach, beforeAll, describe, it, expect } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCli } from "../src/cli.js";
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

function captureIo() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (s: string) => out.push(s),
      stderr: (s: string) => err.push(s),
    },
  };
}

describe("CLI (runCli)", () => {
  it("runs identity gate with --spec, --reference, --json and exits 0 on pass / 1 on fail", async () => {
    const specPath = join(fixtures.dir, "ormak.json");
    await writeFile(
      specPath,
      JSON.stringify({
        name: "Ormak",
        features: [{ key: "scar", question: "Scar on left cheek?", required: true }],
      }),
    );

    let answer = "yes";
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, {
        message: { content: JSON.stringify({ answers: { scar: answer } }) },
      });
    });

    const passCap = captureIo();
    const passCode = await runCli(
      [
        "gate",
        "--gate",
        "identity",
        "--spec",
        specPath,
        "--reference",
        fixtures.refPngPath,
        "--image",
        fixtures.pngPath,
        "--models",
        "m1,m2",
        "--base-url",
        srv.baseUrl,
        "--json",
      ],
      passCap.io,
    );
    expect(passCode).toBe(0);
    const passJson = JSON.parse(passCap.out.join("\n")) as {
      passed: boolean;
      failures: string[];
      perQuestionVotes: Record<string, Record<string, string>>;
    };
    expect(passJson.passed).toBe(true);
    expect(passJson.failures).toEqual([]);
    expect(passJson.perQuestionVotes).toEqual({ scar: { m1: "yes", m2: "yes" } });

    answer = "no";
    const failCap = captureIo();
    const failCode = await runCli(
      [
        "gate",
        "--gate",
        "identity",
        "--spec",
        specPath,
        "--image",
        fixtures.pngPath,
        "--models",
        "m1",
        "--base-url",
        srv.baseUrl,
        "--json",
      ],
      failCap.io,
    );
    expect(failCode).toBe(1);
    expect(JSON.parse(failCap.out.join("\n")).passed).toBe(false);
  });

  it("supports anatomy --preset human|orc and framing --intent", async () => {
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { messages: Array<{ content: string }> };
      if (body.messages[1].content.includes("shot_type")) {
        sendJson(res, 200, {
          message: {
            content: JSON.stringify({
              answers: {
                shot_type: "close-up",
                subject_count: "1",
                subject_facing: "toward camera",
                match_intent: "matches",
                match_reason: "Matches portrait close-up",
              },
            }),
          },
        });
        return;
      }
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            answers: {
              hand_anatomy: "five_per_hand",
              eye_alignment: "aligned_symmetric",
              ear_count: "two_normal_ears",
              teeth_visible: "normal_human_teeth",
              visible_artifacts: "none",
            },
          }),
        },
      });
    });

    const anatCap = captureIo();
    expect(
      await runCli(
        [
          "gate",
          "--gate",
          "anatomy",
          "--preset",
          "human",
          "--image",
          fixtures.pngPath,
          "--models",
          "m1",
          "--base-url",
          srv.baseUrl,
        ],
        anatCap.io,
      ),
    ).toBe(0);
    expect(anatCap.out.join("\n")).toContain("PASS (anatomy)");

    const frameCap = captureIo();
    expect(
      await runCli(
        [
          "gate",
          "--gate",
          "framing",
          "--intent",
          "close-up portrait",
          "--reference",
          fixtures.refPngPath,
          "--image",
          fixtures.pngPath,
          "--models",
          "m1",
          "--base-url",
          srv.baseUrl,
          "--json",
        ],
        frameCap.io,
      ),
    ).toBe(0);
    expect(JSON.parse(frameCap.out.join("\n")).passed).toBe(true);
    const frameImages = (srv.requests[1].bodyJson as { messages: Array<{ images?: string[] }> }).messages[1].images;
    expect(frameImages).toEqual([REF_PNG_BYTES.toString("base64"), PNG_BYTES.toString("base64")]);

    const anatRefCap = captureIo();
    expect(
      await runCli(
        [
          "gate",
          "--gate",
          "anatomy",
          "--preset",
          "human",
          "--reference",
          fixtures.refPngPath,
          "--image",
          fixtures.pngPath,
          "--models",
          "m1",
          "--base-url",
          srv.baseUrl,
        ],
        anatRefCap.io,
      ),
    ).toBe(0);
    const anatRefImages = (srv.requests[2].bodyJson as { messages: Array<{ images?: string[] }> }).messages[1].images;
    expect(anatRefImages).toEqual([REF_PNG_BYTES.toString("base64"), PNG_BYTES.toString("base64")]);
  });

  it("reports partial modelErrors in both JSON and text CLI output", async () => {
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { model: string };
      if (body.model === "flaky") {
        sendJson(res, 500, { error: "boom" });
        return;
      }
      sendJson(res, 200, {
        message: {
          content: JSON.stringify({
            answers: {
              shot_type: "close-up",
              subject_count: "1",
              subject_facing: "toward camera",
              match_intent: "matches",
              match_reason: "Matches",
            },
          }),
        },
      });
    });

    const jsonCap = captureIo();
    expect(
      await runCli(
        [
          "gate",
          "--gate",
          "framing",
          "--intent",
          "close-up",
          "--image",
          fixtures.pngPath,
          "--models",
          "good,flaky",
          "--base-url",
          srv.baseUrl,
          "--json",
        ],
        jsonCap.io,
      ),
    ).toBe(0);
    const parsed = JSON.parse(jsonCap.out.join("\n")) as { modelErrors?: string[] };
    expect(parsed.modelErrors).toHaveLength(1);
    expect(parsed.modelErrors?.[0]).toContain("flaky");

    const textCap = captureIo();
    expect(
      await runCli(
        [
          "gate",
          "--gate",
          "framing",
          "--intent",
          "close-up",
          "--image",
          fixtures.pngPath,
          "--models",
          "good,flaky",
          "--base-url",
          srv.baseUrl,
        ],
        textCap.io,
      ),
    ).toBe(0);
    expect(textCap.out.join("\n")).toContain("Model errors (partial):");
  });

  it("supports score and ping subcommands across providers", async () => {
    const srv = await mountServer((req, res) => {
      if (req.url === "/v1/models") {
        sendJson(res, 200, { data: [{ id: "vision-pro" }] });
        return;
      }
      const body = req.bodyJson as { messages: Array<{ content: Array<{ image_url?: { url: string } }> }> };
      const candUrl = body.messages[1].content[2]?.image_url?.url ?? "";
      const isWinner = candUrl.includes(PNG_BYTES.toString("base64"));
      const val = isWinner ? 9 : 6;
      sendJson(res, 200, {
        choices: [
          {
            message: {
              content: JSON.stringify({
                scores: {
                  skin_texture: val,
                  eye_detail: val,
                  lighting_cinematography: val,
                  composition_framing: val,
                  wardrobe_detail: val,
                  absence_of_artifacts: val,
                  color_grading: val,
                  anatomy_correctness: val,
                  identity_consistency: val,
                  overall_masterpiece_bar: val,
                },
                notes: isWinner ? "Best render" : "Soft focus",
              }),
            },
          },
        ],
      });
    });

    const scoreCap = captureIo();
    const scoreCode = await runCli(
      [
        "score",
        "--images",
        `${fixtures.jpegPath},${fixtures.pngPath}`,
        "--reference",
        fixtures.refPngPath,
        "--model",
        "vision-pro",
        "--provider",
        "openai",
        "--base-url",
        srv.baseUrl,
        "--api-key",
        "k",
        "--json",
      ],
      scoreCap.io,
    );
    expect(scoreCode).toBe(0);
    const parsed = JSON.parse(scoreCap.out.join("\n")) as { winner: string; allScores: unknown[] };
    expect(parsed.winner).toBe(fixtures.pngPath);
    expect(parsed.allScores).toHaveLength(2);
    expect(
      (srv.requests[0].bodyJson as { messages: Array<{ content: Array<{ image_url?: { url: string } }> }> })
        .messages[1].content[1]?.image_url?.url,
    ).toContain(REF_PNG_BYTES.toString("base64"));

    const pingOkCap = captureIo();
    expect(
      await runCli(
        ["ping", "--model", "vision-pro", "--provider", "openai", "--base-url", srv.baseUrl, "--json"],
        pingOkCap.io,
      ),
    ).toBe(0);
    expect(JSON.parse(pingOkCap.out.join("\n")).ok).toBe(true);

    const pingMissCap = captureIo();
    expect(
      await runCli(
        ["ping", "--model", "nope", "--provider", "openai", "--base-url", srv.baseUrl],
        pingMissCap.io,
      ),
    ).toBe(1);
  });

  it("returns exit code 2 on CLI validation and network errors", async () => {
    const badIdentitySpec = join(fixtures.dir, "bad-identity.json");
    const badAnatomySpec = join(fixtures.dir, "bad-anatomy.json");
    const badAnatomyEmptyAns = join(fixtures.dir, "bad-anatomy-empty.json");
    const badFramingSpec = join(fixtures.dir, "bad-framing.json");
    const badRubric = join(fixtures.dir, "bad-rubric.json");
    await Promise.all([
      writeFile(badIdentitySpec, JSON.stringify({ name: "X", features: [{ key: "k", question: "q" }] })),
      writeFile(badAnatomySpec, JSON.stringify({ name: "X", questions: [{ key: "k", acceptableAnswers: ["ok"] }] })),
      writeFile(
        badAnatomyEmptyAns,
        JSON.stringify({ name: "X", questions: [{ key: "k", question: "q", acceptableAnswers: [""] }] }),
      ),
      writeFile(badFramingSpec, JSON.stringify([])),
      writeFile(badRubric, JSON.stringify({ aspects: [{ key: "lighting" }] })),
    ]);

    const cases: string[][] = [
      [],
      ["unknown-cmd"],
      ["gate", "--gate", "identity"],
      ["gate", "--gate", "bogus", "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "anatomy", "--preset", "human", "--spec", "x.json", "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "anatomy", "--preset", "human", "--context-hint", "h", "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "framing", "--intent", "wide", "--context-hint", "h", "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "framing", "--intent", "   ", "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "anatomy", "--preset", "human", "--reference", "   ", "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "anatomy", "--preset", "human", "--reliability", "", "--image", fixtures.pngPath, "--models", "m1"],
      ["score", "--images", fixtures.pngPath, "--model", "m1", "--rubric", ""],
      ["score", "--images", fixtures.pngPath, "--model", "m1", "--reference", " "],
      ["gate", "--gate", "identity", "--spec", badIdentitySpec, "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "anatomy", "--spec", badAnatomySpec, "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "anatomy", "--spec", badAnatomyEmptyAns, "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "framing", "--spec", badFramingSpec, "--image", fixtures.pngPath, "--models", "m1"],
      ["gate", "--gate", "identity", "--spec", badIdentitySpec, "--image", fixtures.pngPath, "--models", "m1", "--model", "m1"],
      ["score", "--images", fixtures.pngPath, "--model", "m1", "--rubric", badRubric],
      ["score", "--images", fixtures.pngPath, "--model", "m1", "--models", "m1"],
      ["score", "--images", fixtures.pngPath, "--model", "m1", "--gate", "identity"],
      ["ping", "--model", "m1", "--image", fixtures.pngPath],
      ["ping", "--model", "m1", "--reference", fixtures.refPngPath],
      ["ping", "--model", "m1", "--provider", "bad"],
      ["ping", "--model", "m1", "--concurrency", "0"],
      ["ping", "--model", "m1", "--concurrency", "-1"],
      ["ping", "--bogus-flag", "1"],
    ];

    for (const argv of cases) {
      const cap = captureIo();
      const code = await runCli(argv, cap.io);
      expect(code).toBe(2);
    }

    const negCap = captureIo();
    expect(await runCli(["ping", "--model", "m1", "--concurrency", "-1"], negCap.io)).toBe(2);
    expect(negCap.err.join("\n")).toContain("positive integer");

    const netSrv = await mountServer((_req, res) => {
      sendJson(res, 500, { error: "boom" });
    });
    const netCap = captureIo();
    const netCode = await runCli(
      [
        "gate",
        "--gate",
        "framing",
        "--intent",
        "wide shot",
        "--image",
        fixtures.pngPath,
        "--models",
        "m1",
        "--base-url",
        netSrv.baseUrl,
      ],
      netCap.io,
    );
    expect(netCode).toBe(2);
    expect(netCap.err.join("\n")).toContain("error:");
  });

  it("prints help and version with exit code 0", async () => {
    const helpCap = captureIo();
    expect(await runCli(["--help"], helpCap.io)).toBe(0);
    expect(helpCap.out.join("\n")).toContain("comfyui-vlm-gates gate");
    expect(helpCap.out.join("\n")).toContain("comfyui-vlm-gates score");
    expect(helpCap.out.join("\n")).toContain("comfyui-vlm-gates ping");

    const verCap = captureIo();
    expect(await runCli(["--version"], verCap.io)).toBe(0);
    expect(verCap.out.join("\n").trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
