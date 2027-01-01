import { afterEach, beforeAll, afterAll, describe, it, expect } from "vitest";
import {
  askVlm,
  detectImageMime,
  extractFirstJsonObject,
  pingModel,
  resolveOpenAiPath,
} from "../src/vlm-client.js";
import {
  createTempFixtures,
  JPEG_BYTES,
  PNG_BYTES,
  REF_PNG_BYTES,
  sendJson,
  startMockServer,
  UNKNOWN_BYTES,
  WEBP_BYTES,
} from "./helpers.js";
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

describe("detectImageMime", () => {
  it("detects PNG, JPEG, WEBP and falls back to image/png", () => {
    expect(detectImageMime(PNG_BYTES)).toBe("image/png");
    expect(detectImageMime(JPEG_BYTES)).toBe("image/jpeg");
    expect(detectImageMime(WEBP_BYTES)).toBe("image/webp");
    expect(detectImageMime(UNKNOWN_BYTES)).toBe("image/png");
    expect(detectImageMime(new Uint8Array())).toBe("image/png");
  });
});

describe("extractFirstJsonObject", () => {
  it("extracts JSON wrapped in prose and ignores earlier non-JSON braces", () => {
    const raw = 'Scale {1-10}. Here is the JSON:\n```json\n{"scores":{"a":8},"notes":"ok {fine}"}\n```';
    expect(extractFirstJsonObject(raw)).toEqual({ scores: { a: 8 }, notes: "ok {fine}" });
  });

  it("returns null when no valid JSON object exists", () => {
    expect(extractFirstJsonObject("no braces here")).toBeNull();
    expect(extractFirstJsonObject("{unclosed")).toBeNull();
    expect(extractFirstJsonObject("[1, 2, 3]")).toBeNull();
  });
});

describe("askVlm (Ollama /api/chat)", () => {
  it("POSTs to /api/chat with JSON Schema format and multi-image array", async () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["answers"],
      properties: {
        answers: {
          type: "object",
          additionalProperties: false,
          required: ["scar"],
          properties: { scar: { type: "string", enum: ["yes", "no"] } },
        },
      },
    };
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, { message: { content: JSON.stringify({ answers: { scar: "yes" } }) } });
    });

    const result = await askVlm({
      model: "qwen3-vl:32b",
      imagePaths: [fixtures.refPngPath, fixtures.pngPath],
      prompt: "Compare images",
      system: "Be literal",
      responseSchema: schema,
      config: { baseUrl: `${srv.baseUrl}/`, extraHeaders: { "x-custom": "ok" } },
    });

    expect(result.answers).toEqual({ scar: "yes" });
    expect(srv.requests).toHaveLength(1);
    const req = srv.requests[0];
    expect(req.url).toBe("/api/chat");
    expect(req.headers["x-custom"]).toBe("ok");
    const body = req.bodyJson as Record<string, unknown>;
    expect(body.stream).toBe(false);
    expect(body.think).toBe(false);
    expect(body.format).toEqual(schema);
    const messages = body.messages as Array<{ role: string; content: string; images?: string[] }>;
    expect(messages[0]).toEqual({ role: "system", content: "Be literal" });
    expect(messages[1].images).toEqual([
      REF_PNG_BYTES.toString("base64"),
      PNG_BYTES.toString("base64"),
    ]);
  });

  it("retries once with format:'json' when Ollama returns HTTP 400 for a JSON Schema", async () => {
    let calls = 0;
    const srv = await mountServer((req, res) => {
      calls++;
      const body = req.bodyJson as { format: unknown };
      if (calls === 1) {
        expect(typeof body.format).toBe("object");
        sendJson(res, 400, { error: "schema unsupported" });
        return;
      }
      expect(body.format).toBe("json");
      sendJson(res, 200, { message: { thinking: '{"answers":{"eye":"yes"}}' } });
    });

    const result = await askVlm({
      model: "legacy-vlm",
      imagePath: fixtures.pngPath,
      prompt: "Check eye",
      system: "Sys",
      responseSchema: { type: "object", additionalProperties: false, required: [], properties: {} },
      config: { ollamaHost: srv.baseUrl },
    });

    expect(calls).toBe(2);
    expect(result.answers).toEqual({ eye: "yes" });
  });

  it("respects structuredOutput: false and throws on empty or non-object replies", async () => {
    const srv = await mountServer((req, res) => {
      const body = req.bodyJson as { format: unknown; model: string };
      expect(body.format).toBe("json");
      if (body.model === "empty") {
        sendJson(res, 200, { message: { content: "   " } });
      } else {
        sendJson(res, 200, { message: { content: "[1, 2, 3]" } });
      }
    });

    await expect(
      askVlm({
        model: "empty",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        responseSchema: { type: "object" },
        config: { baseUrl: srv.baseUrl, structuredOutput: false },
      }),
    ).rejects.toThrow(/empty response/);

    await expect(
      askVlm({
        model: "arr",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        config: { baseUrl: srv.baseUrl, structuredOutput: false },
      }),
    ).rejects.toThrow(/unparseable output/);
  });
});

describe("askVlm (OpenAI /v1/chat/completions)", () => {
  it("sends Bearer auth, detected MIME data URIs, and strict json_schema", async () => {
    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["answers"],
      properties: {
        answers: {
          type: "object",
          additionalProperties: false,
          required: ["ok"],
          properties: { ok: { type: "string", enum: ["yes", "no"] } },
        },
      },
    };
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, {
        choices: [{ message: { content: '{"answers":{"ok":"yes"}}' } }],
      });
    });

    const result = await askVlm({
      model: "gpt-4o-mini",
      imagePaths: [fixtures.jpegPath, fixtures.webpPath],
      prompt: "Compare",
      system: "Sys",
      responseSchema: schema,
      config: {
        provider: "openai",
        baseUrl: srv.baseUrl,
        apiKey: "sk-test-123",
      },
    });

    expect(result.answers).toEqual({ ok: "yes" });
    const req = srv.requests[0];
    expect(req.url).toBe("/v1/chat/completions");
    expect(req.headers.authorization).toBe("Bearer sk-test-123");
    const body = req.bodyJson as {
      response_format: Record<string, unknown>;
      messages: Array<{ content: unknown }>;
    };
    expect(body.response_format).toEqual({
      type: "json_schema",
      json_schema: {
        name: "vlm_gate_response",
        strict: true,
        schema,
      },
    });
    const parts = body.messages[1].content as Array<{
      type: string;
      image_url?: { url: string };
    }>;
    expect(parts[1].image_url?.url).toBe(`data:image/jpeg;base64,${JPEG_BYTES.toString("base64")}`);
    expect(parts[2].image_url?.url).toBe(`data:image/webp;base64,${WEBP_BYTES.toString("base64")}`);
  });

  it("falls back to response_format json_object on HTTP 400 and avoids duplicating /v1", async () => {
    let calls = 0;
    const srv = await mountServer((req, res) => {
      calls++;
      expect(req.url).toBe("/v1/chat/completions");
      const body = req.bodyJson as { response_format: { type: string } };
      if (calls === 1) {
        expect(body.response_format.type).toBe("json_schema");
        sendJson(res, 400, { error: "json_schema not supported" });
        return;
      }
      expect(body.response_format).toEqual({ type: "json_object" });
      sendJson(res, 200, {
        choices: [{ message: { content: [{ type: "text", text: '{"answers":{"a":"1"}}' }] } }],
      });
    });

    const result = await askVlm({
      model: "local-vllm",
      imagePath: fixtures.unknownPath,
      prompt: "p",
      system: "s",
      responseSchema: { type: "object", additionalProperties: false, required: [], properties: {} },
      config: { provider: "openai", baseUrl: `${srv.baseUrl}/v1` },
    });

    expect(calls).toBe(2);
    expect(result.answers).toEqual({ a: "1" });
    const firstParts = (
      (srv.requests[0].bodyJson as { messages: Array<{ content: unknown }> }).messages[1]
        .content as Array<{ image_url?: { url: string } }>
    );
    expect(firstParts[1].image_url?.url).toMatch(/^data:image\/png;base64,/);
  });

  it("handles Gemini /v1beta/openai baseUrl, extraHeaders auth override, and non-JSON 200 bodies", async () => {
    const srv = await mountServer((req, res) => {
      if (req.url === "/v1beta/openai/chat/completions") {
        expect(req.headers.authorization).toBe("Custom override");
        sendJson(res, 200, { choices: [{ message: { content: '{"answers":{"a":"ok"}}' } }] });
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>bad gateway</html>");
    });

    const ok = await askVlm({
      model: "gemini-2.5-flash",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: {
        provider: "openai",
        baseUrl: `${srv.baseUrl}/v1beta/openai`,
        apiKey: "ignored-key",
        extraHeaders: { Authorization: "Custom override" },
      },
    });
    expect(ok.answers).toEqual({ a: "ok" });

    await expect(
      askVlm({
        model: "broken-proxy",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        config: { provider: "openai", baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow(/non-JSON HTTP response/);
  });

  it("uses max_completion_tokens and omits temperature for GPT-5 and o-series models", async () => {
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, { choices: [{ message: { content: '{"answers":{"ok":"yes"}}' } }] });
    });

    for (const model of ["gpt-5-mini", "GPT-5", "o1", "o3-mini", "o4-mini"]) {
      await askVlm({
        model,
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        config: { provider: "openai", baseUrl: srv.baseUrl },
      });
      const body = srv.requests[srv.requests.length - 1].bodyJson as Record<string, unknown>;
      expect(body.max_completion_tokens).toBe(2048);
      expect("max_tokens" in body).toBe(false);
      expect("temperature" in body).toBe(false);
    }

    // Explicit temperature override on reasoning model is sent.
    await askVlm({
      model: "gpt-5-mini",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { provider: "openai", baseUrl: srv.baseUrl, temperature: 0.2 },
    });
    const overrideBody = srv.requests[srv.requests.length - 1].bodyJson as Record<string, unknown>;
    expect(overrideBody.max_completion_tokens).toBe(2048);
    expect(overrideBody.temperature).toBe(0.2);

    // Non-reasoning model preserves max_tokens and supports explicit temperature: 0 or null.
    await askVlm({
      model: "gpt-4o-mini",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { provider: "openai", baseUrl: srv.baseUrl, temperature: 0 },
    });
    const zeroTempBody = srv.requests[srv.requests.length - 1].bodyJson as Record<string, unknown>;
    expect(zeroTempBody.max_tokens).toBe(2048);
    expect("max_completion_tokens" in zeroTempBody).toBe(false);
    expect(zeroTempBody.temperature).toBe(0);

    await askVlm({
      model: "gpt-4o-mini",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: {
        provider: "openai",
        baseUrl: srv.baseUrl,
        temperature: null,
        tokenLimitParam: "max_completion_tokens",
      },
    });
    const nullTempBody = srv.requests[srv.requests.length - 1].bodyJson as Record<string, unknown>;
    expect(nullTempBody.max_completion_tokens).toBe(2048);
    expect("max_tokens" in nullTempBody).toBe(false);
    expect("temperature" in nullTempBody).toBe(false);

    // Explicit max_tokens override on reasoning model keeps temperature omitted unless overridden.
    await askVlm({
      model: "gpt-5-mini",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { provider: "openai", baseUrl: srv.baseUrl, tokenLimitParam: "max_tokens" },
    });
    const forcedMaxTokensBody = srv.requests[srv.requests.length - 1].bodyJson as Record<string, unknown>;
    expect(forcedMaxTokensBody.max_tokens).toBe(2048);
    expect("max_completion_tokens" in forcedMaxTokensBody).toBe(false);
    expect("temperature" in forcedMaxTokensBody).toBe(false);
  });

  it("omits temperature on Ollama when temperature is null and sends 0 when explicit", async () => {
    const srv = await mountServer((_req, res) => {
      sendJson(res, 200, { message: { content: '{"answers":{"ok":"yes"}}' } });
    });

    await askVlm({
      model: "qwen3-vl:32b",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { baseUrl: srv.baseUrl, temperature: null },
    });
    const omittedOpts = (srv.requests[0].bodyJson as { options: Record<string, unknown> }).options;
    expect("temperature" in omittedOpts).toBe(false);

    await askVlm({
      model: "qwen3-vl:32b",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { baseUrl: srv.baseUrl, temperature: 0 },
    });
    const zeroOpts = (srv.requests[1].bodyJson as { options: Record<string, unknown> }).options;
    expect(zeroOpts.temperature).toBe(0);
  });

  it("only retries HTTP 400 when the error body indicates schema or format rejection", async () => {
    let mode: "max_tokens" | "information" | "response_format" | "ollama_bad" = "max_tokens";
    const srv = await mountServer((_req, res) => {
      if (mode === "max_tokens") {
        sendJson(res, 400, {
          error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." },
        });
        return;
      }
      if (mode === "information") {
        sendJson(res, 400, { error: { message: "Model not found; more information in docs" } });
        return;
      }
      if (mode === "ollama_bad") {
        sendJson(res, 400, { error: "invalid image data" });
        return;
      }
      sendJson(res, 400, { error: { message: "Invalid value for 'response_format'" } });
    });

    const schema = { type: "object", additionalProperties: false, required: [], properties: {} };

    await expect(
      askVlm({
        model: "gpt-4o-mini",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        responseSchema: schema,
        config: { provider: "openai", baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow(/max_completion_tokens/);
    expect(srv.requests).toHaveLength(1);

    mode = "information";
    await expect(
      askVlm({
        model: "missing-model",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        responseSchema: schema,
        config: { provider: "openai", baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow(/Model not found/);
    expect(srv.requests).toHaveLength(2);

    mode = "ollama_bad";
    await expect(
      askVlm({
        model: "qwen3-vl:32b",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        responseSchema: schema,
        config: { baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow(/invalid image data/);
    expect(srv.requests).toHaveLength(3);

    mode = "response_format";
    await expect(
      askVlm({
        model: "gpt-4o-mini",
        imagePath: fixtures.pngPath,
        prompt: "p",
        system: "s",
        responseSchema: schema,
        config: { provider: "openai", baseUrl: srv.baseUrl },
      }),
    ).rejects.toThrow(/response_format/);
    expect(srv.requests).toHaveLength(5);
  });

  it("handles /v1beta and /v2 endpoints without duplicating /v1", async () => {
    const srv = await mountServer((req, res) => {
      if (req.url === "/v1beta/chat/completions" || req.url === "/v2/chat/completions") {
        sendJson(res, 200, { choices: [{ message: { content: '{"answers":{"a":"ok"}}' } }] });
        return;
      }
      sendJson(res, 404, { error: `unexpected path ${req.url}` });
    });

    const v1beta = await askVlm({
      model: "gemini-2.5-flash",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { provider: "openai", baseUrl: `${srv.baseUrl}/v1beta` },
    });
    expect(v1beta.answers).toEqual({ a: "ok" });

    const v2 = await askVlm({
      model: "custom-vlm",
      imagePath: fixtures.pngPath,
      prompt: "p",
      system: "s",
      config: { provider: "openai", baseUrl: `${srv.baseUrl}/v2` },
    });
    expect(v2.answers).toEqual({ a: "ok" });
  });
});

describe("resolveOpenAiPath", () => {
  it("recognizes versioned and /openai suffixes and appends /v1 otherwise", () => {
    expect(resolveOpenAiPath("https://api.openai.com", "/chat/completions")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(resolveOpenAiPath("https://api.openai.com/", "/models")).toBe(
      "https://api.openai.com/v1/models",
    );
    expect(resolveOpenAiPath("https://api.openai.com/v1", "/chat/completions")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(resolveOpenAiPath("https://generativelanguage.googleapis.com/v1beta", "/chat/completions")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/chat/completions",
    );
    expect(
      resolveOpenAiPath("https://generativelanguage.googleapis.com/v1beta/openai", "/chat/completions"),
    ).toBe("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    expect(resolveOpenAiPath("https://example.com/v1beta2", "/models")).toBe(
      "https://example.com/v1beta2/models",
    );
    expect(resolveOpenAiPath("https://example.com/v1alpha", "/models")).toBe(
      "https://example.com/v1alpha/models",
    );
    expect(resolveOpenAiPath("https://example.com/v2", "/chat/completions")).toBe(
      "https://example.com/v2/chat/completions",
    );
    expect(resolveOpenAiPath("https://example.com/openai", "/chat/completions")).toBe(
      "https://example.com/openai/chat/completions",
    );
    expect(resolveOpenAiPath("https://example.com/custom-v2", "/chat/completions")).toBe(
      "https://example.com/custom-v2/v1/chat/completions",
    );
  });
});

describe("pingModel", () => {
  it("checks /api/tags for Ollama and /v1/models for OpenAI-compatible servers", async () => {
    const srv = await mountServer((req, res) => {
      if (req.url === "/api/tags") {
        sendJson(res, 200, { models: [{ name: "qwen3-vl:32b" }] });
        return;
      }
      if (req.url === "/v1/models") {
        expect(req.headers.authorization).toBe("Bearer tok");
        sendJson(res, 200, { data: [{ id: "qwen2.5-vl-72b" }] });
        return;
      }
      sendJson(res, 404, {});
    });

    expect(await pingModel("qwen3-vl", { baseUrl: srv.baseUrl })).toBe(true);
    expect(await pingModel("qwen3-vl:32b", { baseUrl: srv.baseUrl })).toBe(true);
    expect(await pingModel("missing", { baseUrl: srv.baseUrl })).toBe(false);

    expect(
      await pingModel("qwen2.5-vl-72b", { provider: "openai", baseUrl: srv.baseUrl, apiKey: "tok" }),
    ).toBe(true);
    expect(
      await pingModel("other", { provider: "openai", baseUrl: `${srv.baseUrl}/v1`, apiKey: "tok" }),
    ).toBe(false);
  });
});
