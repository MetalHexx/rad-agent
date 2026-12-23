import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import type { GitHubWorld } from "./github-world.js";

export interface GitHubWorldServer {
  /** The address to give as the GitHub API, without a trailing slash. */
  url: string;
  /** Requests that carried an `Authorization` header: the borrowed sign-in must never be sent to a local address. */
  authorized: string[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Puts an in-memory GitHub behind a local HTTP server on 127.0.0.1, for runs of the real command. */
export async function startGitHubWorldServer(world: GitHubWorld): Promise<GitHubWorldServer> {
  const authorized: string[] = [];
  const server = createServer((req, res) => {
    readBody(req)
      .then((raw) => {
        if (req.headers.authorization !== undefined) authorized.push(`${req.method} ${req.url}`);
        const answer = world.handle(req.method ?? "GET", req.url ?? "/", raw === "" ? undefined : (JSON.parse(raw) as unknown));
        if (answer.status === 204 || answer.body === undefined) {
          res.writeHead(answer.status).end();
          return;
        }
        res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    authorized,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
