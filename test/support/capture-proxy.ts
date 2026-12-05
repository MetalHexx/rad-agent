import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface CaptureProxy {
  url: string;
  /** Hostnames (no port) of every request the proxy refused, in arrival order. */
  hosts: string[];
  close(): Promise<void>;
}

function hostnameOf(target: string | undefined): string {
  if (!target) return "";
  try {
    return new URL(target.includes("://") ? target : `http://${target}`).hostname;
  } catch {
    return target;
  }
}

/** A forward proxy that records the host of every `CONNECT` and absolute-URI request and refuses it with 403. */
export async function startCaptureProxy(): Promise<CaptureProxy> {
  const hosts: string[] = [];
  const server = createServer((req, res) => {
    hosts.push(hostnameOf(req.url));
    res.writeHead(403, { connection: "close" }).end("refused by capture proxy");
  });
  server.on("connect", (req, socket) => {
    hosts.push(hostnameOf(req.url));
    socket.on("error", () => {});
    socket.end("HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    hosts,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Environment overrides that route a run's HTTP and HTTPS traffic through the capture proxy. */
export function proxyEnv(proxy: CaptureProxy): NodeJS.ProcessEnv {
  return { HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, ALL_PROXY: undefined };
}

export function reachedPiDev(proxy: CaptureProxy): boolean {
  return proxy.hosts.some((host) => host === "pi.dev" || host.endsWith(".pi.dev"));
}
