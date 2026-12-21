import { StorageError } from "../storage-result.js";
import { hasControlCharacters } from "../text-validation.js";

export const MAX_WEBHOOK_URL = 2_000;
export const MAX_WEBHOOK_SECRET = 512;
export const scheduleWebhookAccount = (id: string): string => `schedule-webhook:${id}`;

/** Shared by the form, main-process saves and delivery. Empty disables delivery. */
export function webhookUrl(value: unknown): string | undefined {
  if (value === "") return undefined;
  try {
    if (typeof value !== "string" || value.length > MAX_WEBHOOK_URL || /\s/u.test(value) || hasControlCharacters(value)) throw new Error();
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error();
    return value;
  } catch { throw new StorageError("invalid", "output.webhook.url"); }
}

export function webhookSecret(value: unknown): string {
  try {
    if (typeof value !== "string" || hasControlCharacters(value) || /[\u2028\u2029]/u.test(value)) throw new Error();
    const secret = value.trim();
    if (!secret || secret.length > MAX_WEBHOOK_SECRET) throw new Error();
    new Headers({ "X-Loom-Secret": secret });
    return secret;
  } catch { throw new StorageError("invalid", "output.webhook.secret"); }
}
