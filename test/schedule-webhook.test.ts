import { createServer, type RequestListener, type Server } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import {
  requestScheduleWebhook,
  sendScheduleWebhook,
  WEBHOOK_TIMEOUT_MS,
  type WebhookPayload,
} from "../src/schedule-webhook.js";
import { webhookSecret, webhookUrl } from "../src/schedules/webhook.js";
import { S } from "../src/strings.js";
import { deferred, savedAgent, identity } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput } from "./schedule-fixtures.js";
import { StorageError } from "../src/storage-result.js";
import type { ScheduleFileStore } from "../src/schedule-files.js";
import type { SavedSchedule } from "../src/schedules/schedule.js";

const text = S.schedules.webhook;
const url = "https://hooks.example.test/result";
const payload: WebhookPayload = {
  scheduleName: "Daily review",
  agentName: "Ada",
  prompt: "Review the changes.",
  response: "  Full reply\n\tTail\n",
  timestamp: scheduleDate,
};
const reply = { response: payload.response, finishedAt: payload.timestamp };
function fixture(secret = false) {
  const schedule: SavedSchedule = {
    ...scheduleInput({ output: { webhook: { url, ...(secret ? { secret: "keychain" } : {}) } } }),
    id: "review",
    createdAt: scheduleDate,
    updatedAt: scheduleDate,
  };
  const schedules = {
    webhookTarget: vi.fn<ScheduleFileStore["webhookTarget"]>(async () => ({
      url,
      ...(secret ? { secret: "test-secret" } : {}),
    })),
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
  const agents = { get: vi.fn(async () => savedAgent()) };
  return {
    schedule,
    schedules,
    fetch,
    agents,
    send: () => sendScheduleWebhook(schedule, reply, { schedules, fetch, agents }),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("accepts HTTPS and an empty URL without changing either", () => {
  expect(webhookUrl(url)).toBe(url);
  expect(webhookUrl("")).toBeUndefined();
  expect(webhookUrl("https://example.test/" + "a".repeat(1979))).toHaveLength(2000);
});
it.each([
  "http://example.test",
  "ftp://example.test",
  "javascript:alert(1)",
  "data:text/plain,test",
  "https://user@example.test",
  "https://:password@example.test",
  "https://user:password@example.test",
  "https://example.test/" + "a".repeat(1980),
  " https://example.test",
  "https://example.test/path space",
  "https://example.test/\t",
  "https://example.test/\r\n",
  "https://example.test/\0",
  "https://example.test/\x7f",
  "https://example.test/\x85",
  "https://example.test/\u00a0",
  " ",
  null,
  {},
  1,
  undefined,
])("rejects invalid webhook URL %j", (value) => {
  expect(() => webhookUrl(value)).toThrowError(
    expect.objectContaining({ code: "invalid", field: "output.webhook.url" }),
  );
});
it("trims secrets and accepts the 512-character boundary", () => {
  expect(webhookSecret("  secret value  ")).toBe("secret value");
  expect(webhookSecret(" " + "s".repeat(512) + " ")).toHaveLength(512);
});
it.each([
  "",
  " ",
  "x".repeat(513),
  "secret\n",
  "secret\r",
  "\tsecret",
  "secret\0",
  "secret\x7f",
  "secret\x85",
  "secret\u2028",
  "secret\u2029",
  "\u0100",
  "🔒",
  null,
  1,
  {},
])("rejects secrets that cannot be header values: %j", (value) => {
  expect(() => webhookSecret(value)).toThrowError(
    expect.objectContaining({ code: "invalid", field: "output.webhook.secret" }),
  );
});
it.each([false, true])(
  "sends exactly the JSON fields and headers with manual redirects, secret: %s",
  async (secret) => {
    const f = fixture(secret);
    expect(await f.send()).toBeUndefined();
    expect(f.fetch).toHaveBeenCalledExactlyOnceWith(url, {
      method: "POST",
      body: JSON.stringify(payload),
      headers: {
        "Content-Type": "application/json",
        ...(secret ? { "X-Loom-Secret": "test-secret" } : {}),
      },
      signal: expect.any(AbortSignal),
      redirect: "manual",
    });
    expect(f.schedules.webhookTarget).toHaveBeenCalledExactlyOnceWith(
      f.schedule.id,
      f.schedule.createdAt,
    );
  },
);
it.each([200, 201, 202, 204, 299, 302, 307, 399, 400, 500])(
  "handles HTTP %i without reading its body or retrying",
  async (status) => {
    const f = fixture();
    const cancel = vi.fn(async () => {});
    const response = {
      status,
      body: { cancel },
      text: vi.fn(),
      json: vi.fn(),
      arrayBuffer: vi.fn(),
    } as unknown as Response;
    f.fetch.mockResolvedValue(response);
    expect(await f.send()).toBe(
      status < 300 ? undefined : status < 400 ? text.redirect(status) : `HTTP ${status}`,
    );
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.text).not.toHaveBeenCalled();
    expect(response.json).not.toHaveBeenCalled();
    expect(response.arrayBuffer).not.toHaveBeenCalled();
    expect(f.fetch).toHaveBeenCalledOnce();
  },
);
it.each([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "ECONNRESET",
  "PRIVATE_UNKNOWN",
])("maps network code %s without exposing raw errors", async (code) => {
  const f = fixture();
  f.fetch.mockRejectedValue(
    new TypeError("private URL and secret", { cause: { code, message: "private output" } }),
  );
  const expected = ["ENOTFOUND", "EAI_AGAIN"].includes(code)
    ? text.dns
    : code === "ECONNREFUSED"
      ? text.refused
      : ["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"].includes(code)
        ? text.timeout
        : ["ECONNRESET", "PRIVATE_UNKNOWN"].includes(code)
          ? text.network
          : text.certificate;
  expect(await f.send()).toBe(expected);
  expect(f.fetch).toHaveBeenCalledOnce();
});
it("times out after ten seconds even if fetch ignores abort and closes a late response", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const pending = deferred<Response>();
  f.fetch.mockReturnValue(pending.promise);
  const sending = f.send();
  await vi.advanceTimersByTimeAsync(WEBHOOK_TIMEOUT_MS - 1);
  expect(f.fetch.mock.calls[0][1]!.signal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await sending).toBe(text.timeout);
  expect(f.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
  const cancel = vi.fn(async () => {});
  pending.resolve({ status: 200, body: { cancel } } as unknown as Response);
  await vi.advanceTimersByTimeAsync(0);
  expect(cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it.each(["target", "agent"])(
  "bounds a stalled %s lookup and never sends after it resolves",
  async (dependency) => {
    vi.useFakeTimers();
    const f = fixture(dependency === "target");
    const key = deferred<{ url: string; secret: string }>();
    const agent = deferred<ReturnType<typeof savedAgent>>();
    if (dependency === "target") f.schedules.webhookTarget.mockReturnValue(key.promise);
    else f.agents.get.mockReturnValue(agent.promise);
    const sending = f.send();
    await vi.advanceTimersByTimeAsync(WEBHOOK_TIMEOUT_MS);
    expect(await sending).toBe(text.timeout);
    key.resolve({ url, secret: "private-secret" });
    agent.resolve(savedAgent());
    await vi.advanceTimersByTimeAsync(0);
    expect(f.fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  },
);
it.each([false, true])("returns Stopped for an abort, already stopped: %s", async (already) => {
  const f = fixture();
  const controller = new AbortController();
  f.fetch.mockReturnValue(new Promise(() => {}));
  if (already) controller.abort();
  const sending = sendScheduleWebhook(f.schedule, reply, { ...f, signal: controller.signal });
  if (!already) {
    await vi.waitFor(() => expect(f.fetch).toHaveBeenCalledOnce());
    controller.abort();
  }
  expect(await sending).toBe("Stopped");
  if (already) expect(f.fetch).not.toHaveBeenCalled();
  else expect(f.fetch.mock.calls[0][1]!.signal!.aborted).toBe(true);
});
it.each(["missing", "unavailable", "read", "invalid"])(
  "does not send with a %s keychain secret",
  async (kind) => {
    const f = fixture(true);
    f.schedules.webhookTarget.mockRejectedValue(
      new StorageError(
        kind === "missing" ? "invalid" : "keychain",
        kind === "missing" ? "output.webhook.secret" : undefined,
      ),
    );
    expect(await f.send()).toBe(kind === "missing" ? text.missing : text.keychainReadError);
    expect(f.fetch).not.toHaveBeenCalled();
  },
);
it.each(["http://127.0.0.1:1", "https://user@example.test", "bad URL"])(
  "rechecks %s before fetch",
  async (url) => {
    const f = fixture(true);
    f.schedules.webhookTarget.mockResolvedValue({ url });
    expect(await f.send()).toBe(text.invalid);
    expect(f.fetch).not.toHaveBeenCalled();
  },
);
it("does nothing with an empty or absent webhook", async () => {
  const f = fixture();
  f.schedules.webhookTarget.mockResolvedValue({ url: "" });
  expect(await f.send()).toBeUndefined();
  f.schedules.webhookTarget.mockResolvedValue(undefined);
  expect(await f.send()).toBeUndefined();
  expect(f.fetch).not.toHaveBeenCalled();
});
it("reads the current agent name at send time and falls back to its id on read failure", async () => {
  const f = fixture();
  f.agents.get.mockResolvedValue(
    savedAgent({ identity: identity({ name: "Renamed", role: "", color: "blue" }) }),
  );
  await f.send();
  expect(JSON.parse(f.fetch.mock.calls[0][1]!.body as string).agentName).toBe("Renamed");
  f.agents.get.mockRejectedValue(new Error("private path"));
  await f.send();
  expect(JSON.parse(f.fetch.mock.calls[1][1]!.body as string).agentName).toBe("ada");
});

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
    ),
  );
});
async function localServer(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback port");
  return `http://127.0.0.1:${address.port}`;
}
it("delivers JSON and the secret header to a loopback server", async () => {
  const received = deferred<{ body: string; secret?: string | string[]; contentType?: string }>();
  const url = await localServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.resolve({
        body,
        secret: req.headers["x-loom-secret"],
        contentType: req.headers["content-type"],
      });
      res.writeHead(201).end();
    });
  });
  expect(
    await requestScheduleWebhook(url, payload, { secret: "local-test-secret" }),
  ).toBeUndefined();
  expect(await received.promise).toEqual({
    body: JSON.stringify(payload),
    secret: "local-test-secret",
    contentType: "application/json",
  });
});
it("never follows a loopback redirect to a second server", async () => {
  const reached = vi.fn();
  const target = await localServer((_req, res) => {
    reached();
    res.end();
  });
  const source = await localServer((_req, res) => {
    res.writeHead(302, { Location: target }).end("ignored response");
  });
  expect(await requestScheduleWebhook(source, payload, { secret: "local-test-secret" })).toBe(
    text.redirect(302),
  );
  expect(reached).not.toHaveBeenCalled();
});
it("times out a slow loopback server using a short injected timeout", async () => {
  const reached = vi.fn();
  const source = await localServer(() => {
    reached();
  });
  expect(await requestScheduleWebhook(source, payload, { timeoutMs: 100 })).toBe(text.timeout);
  expect(reached).toHaveBeenCalledOnce();
});
