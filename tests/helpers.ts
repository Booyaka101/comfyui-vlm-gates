import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
  bodyJson: unknown;
}

export interface MockServer {
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}

export async function startMockServer(
  handler: (
    req: CapturedRequest,
    res: ServerResponse,
    rawReq: IncomingMessage,
  ) => void | Promise<void>,
): Promise<MockServer> {
  const requests: CapturedRequest[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const bodyText = Buffer.concat(chunks).toString("utf8");
    let bodyJson: unknown = null;
    if (bodyText) {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = null;
      }
    }
    const captured: CapturedRequest = {
      method: req.method ?? "GET",
      url: req.url ?? "/",
      headers: req.headers,
      bodyText,
      bodyJson,
    };
    requests.push(captured);
    await handler(captured, res, req);
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to bind mock server");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

export interface TempFixtures {
  dir: string;
  pngPath: string;
  refPngPath: string;
  jpegPath: string;
  webpPath: string;
  unknownPath: string;
  cleanup: () => Promise<void>;
}

// Minimal valid magic-byte headers for MIME detection tests.
export const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
export const REF_PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x02]);
export const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
export const WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);
export const UNKNOWN_BYTES = Buffer.from([0x01, 0x02, 0x03, 0x04]);

export async function createTempFixtures(): Promise<TempFixtures> {
  const dir = await mkdtemp(join(tmpdir(), "comfyui-vlm-gates-test-"));
  const pngPath = join(dir, "candidate.png");
  const refPngPath = join(dir, "reference.png");
  const jpegPath = join(dir, "photo.jpg");
  const webpPath = join(dir, "render.webp");
  const unknownPath = join(dir, "raw.bin");

  await Promise.all([
    writeFile(pngPath, PNG_BYTES),
    writeFile(refPngPath, REF_PNG_BYTES),
    writeFile(jpegPath, JPEG_BYTES),
    writeFile(webpPath, WEBP_BYTES),
    writeFile(unknownPath, UNKNOWN_BYTES),
  ]);

  return {
    dir,
    pngPath,
    refPngPath,
    jpegPath,
    webpPath,
    unknownPath,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
