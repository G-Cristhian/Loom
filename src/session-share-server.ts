import { createServer, type RequestListener, type Server } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { MAX_EXPORT_BYTES, SESSION_SHARE_CSP } from "./sessions/session-export.js";
import { validSharePort, type SessionShareRequest, type SessionShareStatus, type SessionShareErrorCode } from "./sessions/session-share.js";
import { StorageError } from "./storage-result.js";
import { S } from "./strings.js";

export class SessionShareError extends Error {
  constructor(public readonly code: SessionShareErrorCode, port: number) { super(S.sessions.share[code](port)); }
}

export function createSessionShareServer(options: {
  createServer?: (listener: RequestListener) => Server;
  randomBytes?: (size: number) => Buffer;
  onChanged?: (status: SessionShareStatus | null) => void;
} = {}) {
  let active: { server: Server; status: SessionShareStatus } | undefined;
  let pending = Promise.resolve();
  function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const result = pending.then(action);
    pending = result.then(() => {}, () => {});
    return result;
  }
  const status = (): SessionShareStatus | null => active ? { ...active.status } : null;
  async function close(server: Server) {
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  }
  async function stop() {
    const previous = active;
    active = undefined;
    if (previous) await close(previous.server);
    options.onChanged?.(null);
  }
  return {
    status,
    stop: () => enqueue(stop),
    start(input: SessionShareRequest & { title: string }): Promise<SessionShareStatus> {
      const { sessionId, title, content, port } = input;
      if (!validSharePort(port) || typeof content !== "string" || Buffer.byteLength(content, "utf8") > MAX_EXPORT_BYTES)
        return Promise.reject(new StorageError("invalid"));
      return enqueue(async () => {
        await stop();
        let server: Server | undefined;
        try {
          const token = (options.randomBytes ?? randomBytes)(32).toString("base64url");
          const expected = Buffer.from(token);
          const html = Buffer.from(content, "utf8");
          let listeningPort = port;
          server = (options.createServer ?? createServer)((request, response) => {
            request.resume();
            const host = request.headers.host;
            let code = 200;
            let body: string | Buffer = html;
            if (host !== `127.0.0.1:${listeningPort}` && host !== `localhost:${listeningPort}`) {
              code = 421; body = S.sessions.share.wrongHost;
            } else if (request.method !== "GET" && request.method !== "HEAD") {
              code = 405; body = S.sessions.share.methodNotAllowed;
              response.setHeader("Allow", "GET, HEAD");
            } else {
              const supplied = Buffer.from(request.url?.startsWith("/s/") ? request.url.slice(3) : "");
              if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
                code = 404; body = S.sessions.share.notFound;
              }
            }
            response.writeHead(code, {
              "Content-Type": code === 200 ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
              "Content-Length": Buffer.byteLength(body),
              "Content-Security-Policy": SESSION_SHARE_CSP,
              "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
              "Cache-Control": "no-store", "X-Frame-Options": "DENY",
            });
            response.end(request.method === "HEAD" ? undefined : body);
          });
          server.headersTimeout = 10_000;
          server.requestTimeout = 10_000;
          server.maxHeadersCount = 100;
          server.keepAliveTimeout = 1000;
          const listener = server;
          await new Promise<void>((resolve, reject) => {
            const failed = (error: Error) => { listener.removeListener("listening", ready); reject(error); };
            const ready = () => { listener.removeListener("error", failed); resolve(); };
            listener.once("error", failed);
            listener.once("listening", ready);
            listener.listen(port, "127.0.0.1");
          });
          const address = server.address();
          if (!address || typeof address === "string") throw new Error();
          listeningPort = address.port;
          active = { server, status: { url: `http://127.0.0.1:${listeningPort}/s/${token}`, sessionId, title, port: listeningPort } };
          server.on("error", () => { void enqueue(async () => { if (active?.server === listener) await stop(); }); });
          options.onChanged?.(status());
          return status()!;
        } catch (error) {
          if (server) await close(server);
          const code = (error as NodeJS.ErrnoException)?.code;
          throw new SessionShareError(code === "EADDRINUSE" ? "portInUse" : "startFailed", port);
        }
      });
    },
  };
}
export type SessionShareServer = ReturnType<typeof createSessionShareServer>;
