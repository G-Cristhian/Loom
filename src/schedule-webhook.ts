import type { AgentFileStore } from "./agent-files.js";
import type { Keychain } from "./keychain.js";
import type { ScheduleReply } from "./schedule-output.js";
import { MAX_OUTPUT_ERROR, type SavedSchedule } from "./schedules/schedule.js";
import { scheduleWebhookAccount, webhookSecret, webhookUrl } from "./schedules/webhook.js";
import { S } from "./strings.js";

export const WEBHOOK_TIMEOUT_MS = 10_000;
const text = S.schedules.webhook;
export interface WebhookPayload {
  scheduleName: string; agentName: string; prompt: string; response: string; timestamp: string;
}
interface RequestOptions {
  fetch?: typeof fetch; signal?: AbortSignal; timeoutMs?: number;
  setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout;
}

function networkError(error: unknown): string {
  const failure = error as { code?: string; cause?: { code?: string } } | undefined;
  const code = failure?.cause?.code ?? failure?.code;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return text.dns;
  if (code === "ECONNREFUSED") return text.refused;
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT") return text.timeout;
  if (code && ["CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID"].includes(code)) return text.certificate;
  return text.network;
}

/** Bound preparation as well as fetch, even if an injected dependency ignores abort. */
async function withDeadline(options: RequestOptions, work: (signal: AbortSignal) => Promise<string | undefined>): Promise<string | undefined> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  let timedOut = false;
  let interrupted!: (error: string) => void;
  const interruption = new Promise<string>((resolve) => { interrupted = resolve; });
  const abort = () => interrupted(timedOut ? text.timeout : text.stopped);
  controller.signal.addEventListener("abort", abort, { once: true });
  options.signal?.addEventListener("abort", stop, { once: true });
  const timer = (options.setTimer ?? setTimeout)(() => { timedOut = true; stop(); }, options.timeoutMs ?? WEBHOOK_TIMEOUT_MS);
  if (options.signal?.aborted) stop();
  try {
    const operation = async () => {
      try { controller.signal.throwIfAborted(); return await work(controller.signal); }
      catch (error) { return controller.signal.aborted ? timedOut ? text.timeout : text.stopped : networkError(error); }
    };
    const error = await Promise.race([interruption, operation()]);
    return error?.slice(0, MAX_OUTPUT_ERROR);
  } finally {
    (options.clearTimer ?? clearTimeout)(timer);
    options.signal?.removeEventListener("abort", stop);
    controller.signal.removeEventListener("abort", abort);
  }
}

async function post(url: string, payload: WebhookPayload, secret: string | undefined, signal: AbortSignal, request: typeof fetch) {
  signal.throwIfAborted();
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(secret === undefined ? {} : { "X-Loom-Secret": secret }) };
  const response = await request(url, { method: "POST", headers, body: JSON.stringify(payload), signal, redirect: "manual" });
  // Ignore response content, including redirects and failures. Cancel instead of buffering it.
  try { void response.body?.cancel().catch(() => {}); } catch { /* Closing a body cannot change the delivery result. */ }
  signal.throwIfAborted();
  if (response.status >= 200 && response.status < 300) return undefined;
  return response.status >= 300 && response.status < 400 ? text.redirect(response.status) : text.http(response.status);
}

/** Request layer for an already checked URL, also exercised against loopback HTTP servers. */
export function requestScheduleWebhook(url: string, payload: WebhookPayload, options: RequestOptions & { secret?: string } = {}): Promise<string | undefined> {
  return withDeadline(options, (signal) => post(url, payload, options.secret, signal, options.fetch ?? fetch));
}

/** Production entry: always validate HTTPS before reading a secret or making a request. */
export async function sendScheduleWebhook(schedule: SavedSchedule, reply: ScheduleReply, options: RequestOptions & {
  keychain?: Keychain; agents: Pick<AgentFileStore, "get">;
}): Promise<string | undefined> {
  let url: string | undefined;
  try { url = webhookUrl(schedule.output?.webhook?.url ?? ""); }
  catch { return text.invalid; }
  if (!url) return undefined;
  return withDeadline(options, async (signal) => {
    let secret: string | undefined;
    if (schedule.output?.webhook?.secret === "keychain") {
      try {
        if (!options.keychain || !await options.keychain.available()) return text.keychainReadError;
        signal.throwIfAborted();
        const saved = await options.keychain.get(scheduleWebhookAccount(schedule.id));
        signal.throwIfAborted();
        if (!saved) return text.missing;
        secret = webhookSecret(saved);
      } catch { return signal.aborted ? text.stopped : text.keychainReadError; }
    }
    let agentName = schedule.agentId;
    try { agentName = (await options.agents.get(schedule.agentId))?.identity.name ?? schedule.agentId; }
    catch { /* A deleted or unreadable agent still has its saved id. */ }
    signal.throwIfAborted();
    return post(url, { scheduleName: schedule.name, agentName, prompt: schedule.prompt,
      response: reply.response, timestamp: reply.finishedAt }, secret, signal, options.fetch ?? fetch);
  });
}
