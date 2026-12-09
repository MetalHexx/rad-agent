import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeGitHubRequest {
  method: string;
  /** The path without its query. */
  path: string;
  authorization?: string;
  /** The parsed JSON body, when the request had one. */
  body?: unknown;
}

export interface FakeGitHub {
  url: string;
  requests: FakeGitHubRequest[];
  close(): Promise<void>;
}

export interface FakeGitHubOptions {
  /** The registry's `owner/name`; every route is under `/repos/<registry>`. */
  registry: string;
  /** Who `GET /user` says is signed in. */
  login: string;
  /** The text of `.github/CODEOWNERS`; default: the login owns everything. */
  codeowners?: string;
  /** What the pull request's check runs say; default `passed`. */
  checks?: "passed" | "pending" | "failed";
}

const HEAD_SHA = "b".repeat(40);

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown, contentType = "application/json"): void {
  res.writeHead(status, { "content-type": contentType });
  res.end(typeof body === "string" ? body : JSON.stringify(body));
}

const CHECK_RUN = {
  passed: { name: "validate", status: "completed", conclusion: "success" },
  pending: { name: "validate", status: "in_progress", conclusion: null },
  failed: { name: "validate", status: "completed", conclusion: "failure" },
} as const;

/**
 * A local stand-in for the GitHub API's registry write endpoints, with one pull request (number 1) that the fake
 * opens on `POST .../pulls` and merges on `PUT .../pulls/1/merge`. Records every request and its headers.
 * Anything else, including the startup refresh's `commits/published` and `contents/registry.json`, answers 404.
 */
export async function startFakeGitHub(o: FakeGitHubOptions): Promise<FakeGitHub> {
  const requests: FakeGitHubRequest[] = [];
  const repo = `/repos/${o.registry}`;
  const codeowners = o.codeowners ?? `* @${o.login}\n`;
  let merged = false;

  const route = (method: string, path: string, res: ServerResponse): void => {
    if (method === "GET" && path === repo) {
      send(res, 200, { permissions: { push: true }, allow_merge_commit: true });
    } else if (method === "GET" && path === "/user") {
      send(res, 200, { login: o.login });
    } else if (method === "POST" && path === `${repo}/pulls`) {
      send(res, 201, { number: 1 });
    } else if (method === "GET" && path === `${repo}/pulls/1`) {
      send(res, 200, {
        number: 1,
        state: merged ? "closed" : "open",
        merged,
        head: { sha: HEAD_SHA },
        base: { ref: "main" },
      });
    } else if (method === "GET" && path === `${repo}/pulls/1/files`) {
      send(res, 200, [{ filename: "registry/acme/payments.yml" }]);
    } else if (method === "GET" && path === `${repo}/commits/${HEAD_SHA}/check-runs`) {
      send(res, 200, { total_count: 1, check_runs: [CHECK_RUN[o.checks ?? "passed"]] });
    } else if (method === "GET" && path === `${repo}/contents/.github/CODEOWNERS`) {
      send(res, 200, codeowners, "text/plain");
    } else if (method === "PUT" && path === `${repo}/pulls/1/merge`) {
      merged = true;
      send(res, 200, { merged: true });
    } else {
      send(res, 404, {});
    }
  };

  const server = createServer((req, res) => {
    const method = req.method ?? "GET";
    const path = (req.url ?? "").split("?")[0] ?? "";
    readBody(req)
      .then((raw) => {
        let body: unknown;
        if (raw !== "") {
          try {
            body = JSON.parse(raw);
          } catch {
            body = raw;
          }
        }
        const authorization = req.headers.authorization;
        requests.push({ method, path, ...(authorization !== undefined ? { authorization } : {}), ...(body !== undefined ? { body } : {}) });
        route(method, path, res);
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
