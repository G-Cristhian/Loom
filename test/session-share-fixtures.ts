import { createServer, type Server, type RequestListener, request } from "node:http";
import { vi } from "vitest";
import { createSessionShareServer } from "../src/session-share-server.js";

export const shareInput = {
  sessionId: "shared-session",
  title: "A conversation",
  port: 8765,
  content: "<!doctype html><h1>Ada</h1><p>Snapshot café</p>",
};
export function shareServerFixture(onChanged = vi.fn()) {
  const servers: Server[] = [];
  const factory = vi.fn((listener: RequestListener) => {
    const server = createServer(listener);
    servers.push(server);
    const listen = server.listen.bind(server);
    vi.spyOn(server, "listen").mockImplementation(((port: number, host: string) => {
      expectPort(port);
      return listen(0, host);
    }) as Server["listen"]);
    return server;
  });
  let token = 0;
  const randomBytes = vi.fn((size: number) => Buffer.alloc(size, ++token));
  const share = createSessionShareServer({ createServer: factory, randomBytes, onChanged });
  return { share, servers, factory, randomBytes, onChanged };
}
function expectPort(port: number) {
  if (port !== 8765) throw new Error("Unexpected test port");
}
export function getShare(
  url: string,
  options: {
    method?: string;
    host?: string;
    agent?: import("node:http").Agent;
    body?: string;
  } = {},
) {
  return new Promise<{
    code: number;
    headers: import("node:http").IncomingHttpHeaders;
    body: string;
  }>((resolve, reject) => {
    const req = request(
      url,
      {
        method: options.method ?? "GET",
        headers: options.host ? { Host: options.host } : {},
        agent: options.agent ?? false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            code: response.statusCode!,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}
