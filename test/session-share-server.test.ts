import { connect } from "node:net";
import { createServer, request, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { createSessionShareServer } from "../src/session-share-server.js";
import { MAX_EXPORT_BYTES, SESSION_SHARE_CSP } from "../src/sessions/session-export.js";
import { S } from "../src/strings.js";
import { sharedSessionHtml } from "../ui/src/sessions/session-export-html";
import { exportSession } from "./session-export-fixtures.js";
import { shareServerFixture, shareInput, getShare } from "./session-share-fixtures.js";

const shares: ReturnType<typeof createSessionShareServer>[] = [];
afterEach(async () => {
  await Promise.all(shares.splice(0).map((share) => share.stop()));
  vi.restoreAllMocks();
});
function fixture() {
  const f = shareServerFixture();
  shares.push(f.share);
  return f;
}
const security = {
  "content-security-policy": SESSION_SHARE_CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-frame-options": "DENY",
};

it("binds only to IPv4 loopback, generates 32 random bytes, and sets bounded timeouts", async () => {
  const f = fixture();
  expect(f.share.status()).toBeNull();
  const status = await f.share.start(shareInput);
  const server = f.servers[0];
  expect(server.listen).toHaveBeenCalledExactlyOnceWith(8765, "127.0.0.1");
  expect(server.address()).toMatchObject({
    address: "127.0.0.1",
    family: "IPv4",
    port: status.port,
  });
  expect(f.randomBytes).toHaveBeenCalledExactlyOnceWith(32);
  expect(status.url).toBe(
    `http://127.0.0.1:${status.port}/s/${Buffer.alloc(32, 1).toString("base64url")}`,
  );
  expect(server.headersTimeout).toBe(10_000);
  expect(server.requestTimeout).toBe(10_000);
  expect(f.factory).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
    connectionsCheckingInterval: 1000,
    headersTimeout: 10_000,
    requestTimeout: 10_000,
  });
  expect(server.maxConnections).toBe(32);
  expect(server.maxHeadersCount).toBe(100);
  expect(server.keepAliveTimeout).toBeLessThanOrEqual(1000);
  expect(f.share.status()).toEqual(status);
  status.title = "Changed by caller";
  expect(f.share.status()?.title).toBe(shareInput.title);
});
it.each(["GET", "HEAD"])(
  "serves the exact token with %s and every security header",
  async (method) => {
    const { share } = fixture();
    const status = await share.start(shareInput);
    const result = await getShare(status.url, { method });
    expect(result.code).toBe(200);
    expect(result.body).toBe(method === "HEAD" ? "" : shareInput.content);
    expect(result.headers).toMatchObject({
      ...security,
      "content-type": "text/html; charset=utf-8",
      "content-length": String(Buffer.byteLength(shareInput.content)),
    });
    expect((await getShare(status.url, { host: `localhost:${status.port}` })).code).toBe(200);
  },
);
it.each(["wrong", "short", "root", "query", "suffix", "encoded"])(
  "rejects %s paths with 404 and security headers",
  async (kind) => {
    const { share } = fixture();
    const { url } = await share.start(shareInput);
    const base = new URL(url).origin;
    const target =
      kind === "wrong"
        ? `${base}/s/${"x".repeat(43)}`
        : kind === "short"
          ? url.slice(0, -1)
          : kind === "root"
            ? base
            : kind === "query"
              ? url + "?x=1"
              : kind === "suffix"
                ? url + "/"
                : url.replace("/s/", "/%73/");
    const result = await getShare(target);
    expect(result.code).toBe(404);
    expect(result.body).toBe(S.sessions.share.notFound);
    expect(result.headers).toMatchObject({
      ...security,
      "content-type": "text/plain; charset=utf-8",
    });
  },
);
it.each(["POST", "PUT", "OPTIONS", "DELETE"])("rejects %s and ignores the body", async (method) => {
  const { share } = fixture();
  const { url } = await share.start(shareInput);
  const body = "ignored body";
  const result = await new Promise<Awaited<ReturnType<typeof getShare>>>((resolve, reject) => {
    const req = request(
      url,
      { method, agent: false, headers: { "Content-Length": Buffer.byteLength(body) } },
      (response) => {
        let received = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          received += chunk;
        });
        response.on("end", () =>
          resolve({ code: response.statusCode!, headers: response.headers, body: received }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
  expect(result.code).toBe(405);
  expect(result.body).toBe(S.sessions.share.methodNotAllowed);
  expect(result.headers).toMatchObject({
    ...security,
    allow: "GET, HEAD",
    "content-type": "text/plain; charset=utf-8",
  });
});
it.each(["foreign.test", "127.0.0.1", "localhost", "127.0.0.1:1", "localhost:1", "[::1]:8765"])(
  "rejects Host %s",
  async (host) => {
    const { share } = fixture();
    const { url } = await share.start(shareInput);
    const result = await getShare(url, { host });
    expect(result.code).toBe(421);
    expect(result.body).toBe(S.sessions.share.wrongHost);
    expect(result.headers).toMatchObject({
      ...security,
      "content-type": "text/plain; charset=utf-8",
    });
  },
);
it("replaces the old share and token, then stops idempotently", async () => {
  const f = fixture();
  const first = await f.share.start(shareInput);
  const second = await f.share.start({ ...shareInput, sessionId: "new-session", title: "Second" });
  expect(f.servers[0].listening).toBe(false);
  await expect(getShare(first.url)).rejects.toBeDefined();
  expect((await getShare(new URL(second.url).origin + new URL(first.url).pathname)).code).toBe(404);
  expect((await getShare(second.url)).code).toBe(200);
  expect(f.randomBytes).toHaveBeenCalledTimes(2);
  expect(f.onChanged.mock.calls).toEqual([[null], [first], [null], [second]]);
  await f.share.stop();
  await f.share.stop();
  expect(f.share.status()).toBeNull();
  expect(f.onChanged).toHaveBeenLastCalledWith(null);
  await expect(getShare(second.url)).rejects.toBeDefined();
});
it("closes open keep-alive sockets immediately on stop", async () => {
  const f = fixture();
  const { url } = await f.share.start(shareInput);
  const target = new URL(url);
  const socket = connect(Number(target.port), "127.0.0.1");
  try {
    await once(socket, "connect");
    socket.write(
      `GET ${target.pathname} HTTP/1.1\r\nHost: ${target.host}\r\nConnection: keep-alive\r\n\r\n`,
    );
    await once(socket, "data");
    expect(socket.destroyed).toBe(false);
    const closed = once(socket, "close");
    const closeAll = vi.spyOn(f.servers[0], "closeAllConnections");
    await f.share.stop();
    await closed;
    expect(closeAll).toHaveBeenCalledOnce();
    expect(socket.destroyed).toBe(true);
  } finally {
    socket.destroy();
  }
});
it.each(["EADDRINUSE", "EACCES", "unexpected"])(
  "maps %s listen failures and can retry",
  async (code) => {
    let fail = true;
    const share = createSessionShareServer({
      createServer: (listener, options) => {
        const server = createServer(options, listener);
        const listen = server.listen.bind(server);
        vi.spyOn(server, "listen").mockImplementation(((_port: number, host: string) => {
          if (fail) {
            fail = false;
            queueMicrotask(() =>
              server.emit("error", Object.assign(new Error("private details"), { code })),
            );
            return server;
          }
          return listen(0, host);
        }) as Server["listen"]);
        return server;
      },
    });
    shares.push(share);
    await expect(share.start(shareInput)).rejects.toMatchObject({
      code: code === "EADDRINUSE" ? "portInUse" : "startFailed",
      message: "",
    });
    expect(share.status()).toBeNull();
    expect((await getShare((await share.start(shareInput)).url)).code).toBe(200);
  },
);
it("keeps the captured HTML after the source session is edited or removed", async () => {
  const f = fixture();
  const session = exportSession();
  const content = sharedSessionHtml(session);
  const input = { ...shareInput, content };
  const { url } = await f.share.start(input);
  session.title = "Edited";
  session.messages.length = 0;
  input.content = "Removed";
  expect((await getShare(url)).body).toBe(content);
});
it.each([
  ["HPE_INVALID_METHOD", "400 Bad Request"],
  ["ERR_HTTP_REQUEST_TIMEOUT", "408 Request Timeout"],
  ["HPE_HEADER_OVERFLOW", "431 Request Header Fields Too Large"],
])("adds security headers to %s client errors and closes after writing", async (code, status) => {
  const f = fixture();
  await f.share.start(shareInput);
  const socket = { writable: true, write: vi.fn(), destroy: vi.fn() };
  f.servers[0].emit("clientError", Object.assign(new Error("private details"), { code }), socket);
  expect(socket.write).toHaveBeenCalledOnce();
  const [response, written] = socket.write.mock.calls[0] as [string, () => void];
  const lines = response.split("\r\n");
  expect(lines[0]).toBe(`HTTP/1.1 ${status}`);
  const headers = Object.fromEntries(
    lines.slice(1, -2).map((line) => {
      const colon = line.indexOf(": ");
      return [line.slice(0, colon).toLowerCase(), line.slice(colon + 2)];
    }),
  );
  expect(headers).toEqual({ ...security, "content-length": "0", connection: "close" });
  expect(response.endsWith("\r\n\r\n")).toBe(true);
  expect(socket.destroy).not.toHaveBeenCalled();
  written();
  expect(socket.destroy).toHaveBeenCalledOnce();
});
it("destroys non-writable client sockets without writing", async () => {
  const f = fixture();
  await f.share.start(shareInput);
  const socket = { writable: false, write: vi.fn(), destroy: vi.fn() };
  f.servers[0].emit("clientError", new Error("closed"), socket);
  expect(socket.write).not.toHaveBeenCalled();
  expect(socket.destroy).toHaveBeenCalledOnce();
});
it.each([0, 1023, 65536, 1.5, NaN, Infinity, "8765", null])(
  "rejects invalid port %j before listening",
  async (port) => {
    const f = fixture();
    await expect(f.share.start({ ...shareInput, port: port as number })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(f.factory).not.toHaveBeenCalled();
  },
);
it("rejects oversized UTF-8 content before listening", async () => {
  const f = fixture();
  await expect(
    f.share.start({ ...shareInput, content: "é".repeat(MAX_EXPORT_BYTES / 2 + 1) }),
  ).rejects.toMatchObject({ code: "invalid" });
  expect(f.factory).not.toHaveBeenCalled();
});
it("serializes concurrent starts and stop without leaking a listener", async () => {
  const f = fixture();
  const first = f.share.start(shareInput);
  const second = f.share.start(shareInput);
  const stop = f.share.stop();
  await Promise.all([first, second, stop]);
  expect(f.share.status()).toBeNull();
  expect(f.servers.every((server) => !server.listening)).toBe(true);
});

it("does not let an old server error stop a queued replacement", async () => {
  const f = fixture();
  await f.share.start(shareInput);
  const replacement = f.share.start({ ...shareInput, sessionId: "replacement" });
  f.servers[0].emit("error", new Error("old listener failed"));
  const status = await replacement;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(f.share.status()).toEqual(status);
  expect((await getShare(status.url)).code).toBe(200);
});

it("hides held replies in Markdown, HTML exports, and the served share", async () => {
  const { sessionMarkdown } = await import("../src/sessions/session-export.js");
  const { sessionHtml } = await import("../ui/src/sessions/session-export-html");
  const session = exportSession();
  session.messages.push({
    id: "held",
    role: "agent",
    text: "TOP SECRET REPLY",
    createdAt: session.createdAt,
    guardrail: { held: true, rules: ["Private", "Contact"] },
  });
  const share = fixture().share;
  const { url } = await share.start({ ...shareInput, content: sharedSessionHtml(session) });
  for (const output of [
    sessionMarkdown(session, new Date()),
    sessionHtml(session, new Date()),
    (await getShare(url)).body,
  ]) {
    expect(output).toContain(S.guardrails.held("Private, Contact"));
    expect(output).not.toContain("TOP SECRET REPLY");
  }
});
