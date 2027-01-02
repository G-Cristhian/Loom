import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { MAX_EDITOR_BYTES } from "./projects/editor.js";
import { record } from "./record.js";
import { WEB_CHANNELS, sanitizeAgentResponse, sanitizeScheduleResponse } from "./web-channels.js";
import { StorageError } from "./storage-result.js";
import { invokeStorageAction, type RegisteredAction } from "./storage-ipc.js";

export const BROWSER_CHANNELS = new Set(Object.keys(WEB_CHANNELS));
const EVENTS = new Set([
  "agentTests:progress",
  "guardrails:heldChanged",
  "agents:knowledgeBaseChanged",
  "workflows:run-changed",
  "schedules:open",
  "schedules:statusChanged",
  "schedules:runsChanged",
  "sessions:event",
  "share:changed",
]);
const FIVE_MINUTES = 300_000,
  SESSION_LIFETIME = 12 * 60 * 60 * 1000,
  SESSION_ABSOLUTE = 7 * 24 * 60 * 60 * 1000;
const BODY_LIMIT = 1024 * 1024,
  IMAGE_LIMIT = 17 * 1024 * 1024;
const EDITOR_LIMIT = MAX_EDITOR_BYTES * 6 + BODY_LIMIT;
const MAX_BODY = Math.max(IMAGE_LIMIT, EDITOR_LIMIT);
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const HEADERS = {
  "Content-Security-Policy": CSP,
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
};
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".json": "application/json",
};
export function constantTimePasscode(expected: unknown, supplied: unknown): boolean {
  if (typeof expected !== "string" || !expected || typeof supplied !== "string" || !supplied)
    return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(typeof supplied === "string" ? supplied : "");
  const padded = Buffer.alloc(a.length);
  b.copy(padded, 0, 0, a.length);
  return timingSafeEqual(a, padded) && a.length === b.length;
}
function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { ...HEADERS, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}
class BodyTooLarge extends Error {}
async function body(
  req: IncomingMessage,
  limit = MAX_BODY,
): Promise<{ value: unknown; size: number }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        reject(new BodyTooLarge());
        req.removeAllListeners("data");
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        resolve({ value: JSON.parse(Buffer.concat(chunks).toString("utf8")), size });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.on("aborted", () => reject(new Error("aborted")));
  });
}
export function createWebAccessServer(options: {
  registry: ReadonlyMap<string, RegisteredAction>;
  uiDirectory: string;
  now?: () => number;
}) {
  let server: Server | undefined,
    port = 0,
    passcode = "",
    network: "local" | "lan" = "local";
  const sessions = new Map<string, { created: number; last: number }>();
  let allowedHosts = new Set<string>(),
    advertisedUrls: string[] = [];
  function refreshHosts() {
    const addresses = new Set<string>();
    if (network === "lan")
      for (const entries of Object.values(networkInterfaces()))
        for (const entry of entries ?? [])
          if (entry.family === "IPv4" && !entry.internal) addresses.add(entry.address);
    allowedHosts = new Set([
      `127.0.0.1:${port}`,
      `localhost:${port}`,
      ...[...addresses].map((address) => `${address}:${port}`),
    ]);
    advertisedUrls = port
      ? [
          `http://127.0.0.1:${port}/`,
          ...[...addresses].map((address) => `http://${address}:${port}/`),
        ]
      : [];
  }
  const linkCodes = new Map<string, number>();
  const streams = new Map<ServerResponse, string>();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  function dropStream(res: ServerResponse) {
    streams.delete(res);
    res.destroy();
  }
  function writeStream(res: ServerResponse, data: string, isHeartbeat = false) {
    try {
      if (!res.write(data) && (isHeartbeat || res.writableLength > 1024 * 1024)) dropStream(res);
    } catch {
      dropStream(res);
    }
  }
  const attempts = new Map<string, number[]>();
  let globalFailures: number[] = [];
  const now = options.now ?? Date.now;
  function endSessions() {
    sessions.clear();
    for (const stream of streams.keys()) stream.end();
    streams.clear();
  }
  function validSession(req: IncomingMessage): string | undefined {
    const id = /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (!id) return undefined;
    const session = sessions.get(id);
    if (
      !session ||
      now() - session.last >= SESSION_LIFETIME ||
      now() - session.created >= SESSION_ABSOLUTE
    ) {
      sessions.delete(id);
      return undefined;
    }
    session.last = now();
    return id;
  }
  function failures(ip: string) {
    const cutoff = now() - FIVE_MINUTES;
    globalFailures = globalFailures.filter((t) => t > cutoff);
    for (const [key, times] of attempts) {
      const recent = times.filter((t) => t > cutoff);
      if (recent.length) attempts.set(key, recent);
      else attempts.delete(key);
    }
    return attempts.get(ip) ?? [];
  }
  function rateLimited(ip: string, res: ServerResponse, global = false): boolean {
    const recent = failures(ip);
    if (recent.length < 5 && (!global || globalFailures.length < 30)) return false;
    const next = Math.max(
      recent.length >= 5 ? recent[0] + FIVE_MINUTES : 0,
      global && globalFailures.length >= 30 ? globalFailures[0] + FIVE_MINUTES : 0,
    );
    res.setHeader("Retry-After", Math.max(1, Math.ceil((next - now()) / 1000)));
    json(res, 429, {});
    return true;
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host;
    if (!host || !allowedHosts.has(host)) {
      json(res, 421, {});
      return;
    }
    if (
      (req.headers.origin !== undefined || (req.method !== "GET" && req.method !== "HEAD")) &&
      req.headers.origin !== `http://${host}`
    ) {
      json(res, 403, {});
      return;
    }
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path.startsWith("/api/")) {
      if (path === "/api/login" && req.method === "POST") {
        const ip = req.socket.remoteAddress ?? "unknown";
        if (rateLimited(ip, res)) return;
        let parsed: { value: unknown; size: number };
        try {
          parsed = await body(req, BODY_LIMIT);
        } catch (error) {
          json(res, error instanceof BodyTooLarge ? 413 : 400, {});
          return;
        }
        if (rateLimited(ip, res)) return;
        const recent = failures(ip);
        const credentials = record(parsed.value);
        const code = typeof credentials?.code === "string" ? credentials.code : "";
        const expiry = linkCodes.get(code);
        const validCode = !!passcode && expiry !== undefined && now() < expiry;
        if (expiry !== undefined) linkCodes.delete(code);
        if (!validCode && !constantTimePasscode(passcode, credentials?.passcode)) {
          const globallyLimited = rateLimited(ip, res, true);
          if (attempts.size >= 1024 && !attempts.has(ip))
            attempts.delete(attempts.keys().next().value!);
          attempts.set(ip, [...recent, now()]);
          globalFailures.push(now());
          if (!globallyLimited) json(res, 401, {});
          return;
        }
        const id = randomBytes(32).toString("base64url");
        if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value!);
        sessions.set(id, { created: now(), last: now() });
        json(res, 200, { token: id });
        return;
      }
      const session = validSession(req);
      if (!session) {
        json(res, 401, {});
        return;
      }
      if (path === "/api/logout" && req.method === "POST") {
        sessions.delete(session);
        for (const [stream, id] of streams)
          if (id === session) {
            stream.end();
            streams.delete(stream);
          }
        json(res, 200, { ok: true });
        return;
      }
      if (path === "/api/ping" && req.method === "GET") {
        json(res, 200, { ok: true });
        return;
      }
      if (path === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          ...HEADERS,
          "Content-Type": "text/event-stream",
          Connection: "keep-alive",
        });
        res.write(": connected\n\n");
        streams.set(res, session);
        req.on("close", () => streams.delete(res));
        return;
      }
      if (path === "/api/invoke" && req.method === "POST") {
        let parsed: { value: unknown; size: number };
        try {
          parsed = await body(req);
        } catch (error) {
          json(res, error instanceof BodyTooLarge ? 413 : 400, {});
          return;
        }
        const value = record(parsed.value),
          channel = value?.channel,
          args = value?.args;
        const limit =
          channel === "sessions:send"
            ? IMAGE_LIMIT
            : channel === "editor:write"
              ? EDITOR_LIMIT
              : BODY_LIMIT;
        if (parsed.size > limit) {
          json(res, 413, {});
          return;
        }
        if (typeof channel !== "string" || !Object.hasOwn(WEB_CHANNELS, channel)) {
          json(res, 200, { ok: false, code: "desktopOnly" });
          return;
        }
        const entry = options.registry.get(channel);
        if (!entry || !Array.isArray(args)) {
          json(res, 200, { ok: false, code: "invalid" });
          return;
        }
        const undefinedArgs = value?.undefinedArgs;
        if (undefinedArgs !== undefined) {
          if (
            !Array.isArray(undefinedArgs) ||
            undefinedArgs.some(
              (index) =>
                !Number.isInteger(index) ||
                index < 0 ||
                index >= args.length ||
                args[index] !== null,
            ) ||
            new Set(undefinedArgs).size !== undefinedArgs.length
          ) {
            json(res, 200, { ok: false, code: "invalid" });
            return;
          }
          for (const index of undefinedArgs) args[index] = undefined;
        }
        const policy = WEB_CHANNELS[channel];
        const action = policy.browserAction
          ? (entry.browserAction ??
            (async () => {
              throw new StorageError("desktopOnly");
            }))
          : (entry.browserAction ?? entry.action);
        const result = await invokeStorageAction({ ...entry, action }, args);
        if (result.ok && "sanitize" in policy) result.value = policy.sanitize(result.value);
        json(res, 200, result);
        return;
      }
      json(res, 404, {});
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      json(res, 405, {});
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      json(res, 400, {});
      return;
    }
    const root = resolve(options.uiDirectory),
      file = resolve(root, `.${decoded === "/" ? "/index.html" : decoded}`);
    if (!file.startsWith(root + sep)) {
      json(res, 404, {});
      return;
    }
    try {
      let content = await readFile(file);
      if (file.endsWith(`${sep}index.html`))
        content = Buffer.from(
          content
            .toString()
            .replace("connect-src 'none'", "connect-src 'self'")
            .replace("form-action 'none'", "form-action 'self'"),
        );
      res.writeHead(200, {
        ...HEADERS,
        "Content-Type": mime[extname(file)] ?? "application/octet-stream",
      });
      res.end(req.method === "HEAD" ? undefined : content);
    } catch {
      json(res, 404, {});
    }
  }
  async function stop() {
    linkCodes.clear();
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = undefined;
    endSessions();
    const previous = server;
    server = undefined;
    port = 0;
    refreshHosts();
    if (previous)
      await new Promise<void>((resolve) => {
        previous.close(() => resolve());
        previous.closeAllConnections();
      });
  }
  return {
    async start(config: { port: number; network: "local" | "lan"; passcode: string }) {
      await stop();
      network = config.network;
      passcode = config.passcode;
      server = createServer({ headersTimeout: 10_000, requestTimeout: 30_000 }, (req, res) => {
        void handle(req, res).catch(() => {
          if (!res.headersSent) json(res, 500, {});
          else res.end();
        });
      });
      server.maxConnections = 128;
      server.maxHeadersCount = 100;
      const listen = (requested: number) =>
        new Promise<void>((resolve, reject) => {
          const s = server!;
          const failed = (e: Error) => {
            s.off("listening", ready);
            reject(e);
          };
          const ready = () => {
            s.off("error", failed);
            resolve();
          };
          s.once("error", failed);
          s.once("listening", ready);
          s.listen(requested, network === "local" ? "127.0.0.1" : "0.0.0.0");
        });
      try {
        await listen(config.port);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
        await listen(0);
      }
      heartbeat = setInterval(() => {
        refreshHosts();
        for (const res of streams.keys()) writeStream(res, ": heartbeat\n\n", true);
      }, 25_000);
      heartbeat.unref();
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No listening address");
      port = address.port;
      refreshHosts();
      return this.urls();
    },
    stop,
    urls() {
      return [...advertisedUrls];
    },
    port: () => port,
    changePasscode(value: string) {
      passcode = value;
      linkCodes.clear();
      endSessions();
    },
    createLinkCode() {
      for (const [code, expiry] of linkCodes) if (expiry <= now()) linkCodes.delete(code);
      if (linkCodes.size >= 1024) linkCodes.delete(linkCodes.keys().next().value!);
      const code = randomBytes(32).toString("base64url"),
        expiresAt = now() + 600_000;
      linkCodes.set(code, expiresAt);
      return { code, expiresAt };
    },
    broadcast(channel: string, payload: unknown) {
      if (!EVENTS.has(channel)) return;
      if (channel === "share:changed") payload = null;
      payload = sanitizeScheduleResponse(sanitizeAgentResponse(payload));
      const data = `event: ${channel}\ndata: ${JSON.stringify(payload ?? null)}\n\n`;
      for (const [res, id] of streams) {
        const session = sessions.get(id);
        if (
          !session ||
          now() - session.last >= SESSION_LIFETIME ||
          now() - session.created >= SESSION_ABSOLUTE
        ) {
          sessions.delete(id);
          streams.delete(res);
          res.end();
        } else writeStream(res, data);
      }
    },
    streamCount: () => streams.size,
  };
}
