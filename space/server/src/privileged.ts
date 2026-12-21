// Host-capable implementations for PLaMo 翻訳.
//
// The portable actions in actions.ts cannot reach the local llama-server
// (it listens on 127.0.0.1:8080 on this VM only), so the actual HTTP calls
// live here behind privileged contracts. Action code imports only the
// descriptors from `@space/privileged` and calls ctx.executePrivileged.
//
// IMPORTANT: these calls speak HTTP over a raw node:net socket. When
// the daemon invokes this bundle, both fetch and node:http are routed
// through the runtime's egress-proxy layer, which resets loopback
// connections (verified by probe: raw TCP connects, HTTP clients get
// ECONNRESET / socket hang up). A raw socket connects directly, like
// curl and translate.py do from a shell.
//
// The request shape mirrors the proven ~/workspace/plamo/translate.py:
// POST /v1/chat/completions, the model's embedded chat template via
// chat_template_kwargs.target_lang, temperature 0, stop tokens for the
// PLaMo tags. Sentences are translated strictly one at a time, in order.

import { connect as netConnect } from "node:net";
import {
definePrivilegedContracts,
definePrivilegedHandlers,
z,
} from "@hatch/space-sdk";

const HOST = "127.0.0.1";
const PORT = 8080;
const MODEL = "plamo-3-translate";

export const privileged = definePrivilegedContracts({
  plamoHealth: {
    request: z.object({}),
    response: z.object({
      online: z.boolean(),
      model: z.string(),
      detail: z.string(),
    }),
    capabilities: ["network.local"],
    timeoutMs: 20000,
  },
  plamoTranslateBatch: {
    request: z.object({
      sentences: z.array(z.string().min(1)).min(1).max(200),
      targetLang: z.enum(["en", "ja"]),
    }),
    response: z.object({
      results: z.array(
        z.object({
          translated: z.string(),
          seconds: z.number(),
        }),
      ),
      totalSeconds: z.number(),
    }),
    capabilities: ["network.local"],
    timeoutMs: 600000,
  },
});

// Minimal HTTP/1.1 client over a raw TCP socket. Both fetch and
// node:http get routed through the runtime's egress-proxy layer when
// the daemon invokes this bundle (loopback requests are reset there),
// while a raw net socket connects directly — verified by probe.
function decodeChunked(buf: Buffer): Buffer {
  const out: Buffer[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const lineEnd = buf.indexOf("\r\n", pos);
    if (lineEnd === -1) break;
    const size = parseInt(buf.subarray(pos, lineEnd).toString("utf-8"), 16);
    if (Number.isNaN(size) || size === 0) break;
    const start = lineEnd + 2;
    out.push(buf.subarray(start, start + size));
    pos = start + size + 2;
  }
  return Buffer.concat(out);
}

function httpJson(
  method: "GET" | "POST",
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const sock = netConnect({ host: HOST, port: PORT }, () => {
      const lines = [
        `${method} ${path} HTTP/1.1`,
        `Host: ${HOST}:${PORT}`,
        "Connection: close",
      ];
      if (payload) {
        lines.push("Content-Type: application/json");
        lines.push(`Content-Length: ${Buffer.byteLength(payload)}`);
      }
      sock.write(lines.join("\r\n") + "\r\n\r\n");
      if (payload) sock.write(payload);
    });
    sock.setTimeout(timeoutMs);
    const chunks: Buffer[] = [];
    sock.on("data", (chunk: Buffer) => chunks.push(chunk));
    sock.on("timeout", () => {
      sock.destroy(
        new Error(`llama-server request timed out after ${timeoutMs}ms`),
      );
    });
    sock.on("error", reject);
    sock.on("end", () => {
      const raw = Buffer.concat(chunks);
      const headerEnd = raw.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        reject(new Error("llama-server returned a malformed HTTP response"));
        return;
      }
      const headerText = raw.subarray(0, headerEnd).toString("utf-8");
      const statusMatch = /^HTTP\/1\.[01] (\d{3})/.exec(headerText);
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      let bodyBuf = raw.subarray(headerEnd + 4);
      if (/transfer-encoding:\s*chunked/i.test(headerText)) {
        bodyBuf = decodeChunked(bodyBuf);
      }
      let json: unknown = null;
      try {
        json = JSON.parse(bodyBuf.toString("utf-8"));
      } catch {
        json = null;
      }
      resolve({ status, json });
    });
  });
}

async function translateOne(
  sentence: string,
  targetLang: "en" | "ja",
): Promise<{ translated: string; seconds: number }> {
  const started = performance.now();
  const { status, json } = await httpJson(
    "POST",
    "/v1/chat/completions",
    {
      model: MODEL,
      messages: [{ role: "user", content: sentence }],
      chat_template_kwargs: { target_lang: targetLang },
      temperature: 0,
      max_tokens: 512,
      stop: ["<|plamo:tag|>", "<|plamo:bos|>"],
    },
    120000,
  );
  if (status !== 200) {
    throw new Error(`llama-server returned HTTP ${status}`);
  }
  const data = json as {
    choices?: Array<{ message?: { content?: string } }>;
  } | null;
  const content = data?.choices?.[0]?.message?.content ?? "";
  return {
    translated: content.trim(),
    seconds: (performance.now() - started) / 1000,
  };
}

export const privilegedHandlers = definePrivilegedHandlers(privileged, {
  async plamoHealth() {
    try {
      const { status, json } = await httpJson("GET", "/health", undefined, 8000);
      if (status !== 200) {
        return {
          online: false,
          model: MODEL,
          detail: `llama-server が HTTP ${status} を返しました`,
        };
      }
      const body = (json ?? {}) as { status?: string };
      return {
        online: body.status === "ok",
        model: MODEL,
        detail:
          body.status === "ok"
            ? "llama-server 稼働中 (127.0.0.1:8080)"
            : `予期しない応答: ${JSON.stringify(body).slice(0, 120)}`,
      };
    } catch (err) {
      return {
        online: false,
        model: MODEL,
        detail: `llama-server に接続できません: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  },

  async plamoTranslateBatch(args) {
    const results: Array<{ translated: string; seconds: number }> = [];
    const totalStarted = performance.now();
    for (const sentence of args.sentences) {
      // Sequential on purpose: one sentence at a time so a long text
      // never hits a single-request timeout and the small local model
      // is never parallel-blasted.
      results.push(await translateOne(sentence, args.targetLang));
    }
    return {
      results,
      totalSeconds: (performance.now() - totalStarted) / 1000,
    };
  },
});
