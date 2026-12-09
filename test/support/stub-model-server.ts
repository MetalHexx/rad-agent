import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

export interface StubRequest {
  model: string;
  toolNames: string[];
  messages: unknown[];
}

/** What the stub says next: plain text, or one tool call (`arguments` is an object the stub sends as a JSON string). */
export type StubReply = { text: string } | { toolCall: { name: string; arguments: Record<string, unknown> } };

export interface StubModelOptions {
  /** Decides each reply from the request and its zero-based position; `undefined` falls back to `stub reply: <last user text>`. */
  reply?: (req: StubRequest, n: number) => StubReply | undefined;
}

export interface StubModel {
  port: number;
  requests: StubRequest[];
  close(): Promise<void>;
}

interface ChatBody {
  model?: string;
  messages?: Array<{ role?: string; content?: unknown }>;
  tools?: Array<{ function?: { name?: string } }>;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : ""))
    .join("");
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function streamReply(res: ServerResponse, model: string, reply: StubReply): void {
  const base = { id: "chatcmpl-stub", object: "chat.completion.chunk", created: 0, model };
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  const [delta, finish] =
    "toolCall" in reply
      ? [
          {
            role: "assistant",
            tool_calls: [
              { index: 0, id: "call_1", type: "function", function: { name: reply.toolCall.name, arguments: JSON.stringify(reply.toolCall.arguments) } },
            ],
          },
          "tool_calls",
        ]
      : [{ role: "assistant", content: reply.text }, "stop"];
  const frames = [
    { ...base, choices: [{ index: 0, delta, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
  ];
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
  res.end("data: [DONE]\n\n");
}

/** An OpenAI-compatible chat-completions server on 127.0.0.1 that answers `stub reply: <last user text>`, or whatever `reply` scripts. */
export async function startStubModel(options: StubModelOptions = {}): Promise<StubModel> {
  const requests: StubRequest[] = [];
  const server = createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.split("?")[0]?.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    readBody(req)
      .then((raw) => {
        const body = JSON.parse(raw) as ChatBody;
        const messages = body.messages ?? [];
        const model = body.model ?? "stub-model";
        const request: StubRequest = {
          model,
          toolNames: (body.tools ?? []).flatMap((tool) => (tool.function?.name ? [tool.function.name] : [])),
          messages,
        };
        requests.push(request);
        const scripted = options.reply?.(request, requests.length - 1);
        const lastUser = [...messages].reverse().find((m) => m.role === "user");
        streamReply(res, model, scripted ?? { text: `stub reply: ${textOf(lastUser?.content)}` });
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Registers the stub as provider `stub` (model `stub-model`) in `<agentDir>/models.json`. */
export async function writeStubModelsJson(agentDir: string, port: number): Promise<void> {
  const models = {
    providers: {
      stub: {
        baseUrl: `http://127.0.0.1:${port}/v1`,
        api: "openai-completions",
        apiKey: "stub-key",
        models: [
          {
            id: "stub-model",
            name: "Stub",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 32000,
            maxTokens: 1024,
          },
        ],
      },
    },
  };
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "models.json"), JSON.stringify(models, null, 2));
}
