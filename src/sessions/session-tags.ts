import { StorageError } from "../storage-result.js";

export const MAX_SESSION_TAGS = 20;
export const MAX_SESSION_TAG_LENGTH = 32;
export class SessionTagError extends StorageError {
  constructor(readonly reason: "empty" | "characters" | "tooLong" | "limit") { super("invalid"); }
}

export function tagKey(tag: string): string { return tag.toLowerCase(); }

export function normalizeSessionTag(input: unknown): string {
  if (typeof input !== "string") throw new StorageError("invalid");
  if (input.length > 256) throw new SessionTagError("tooLong");
  // Reject controls and format characters before whitespace normalization.
  if (/[,\u0000-\u001f\u007f-\u009f\p{Cf}]/u.test(input)) throw new SessionTagError("characters");
  const tag = input.trim().replace(/\s+/gu, " ");
  if (!tag) throw new SessionTagError("empty");
  // Like session titles and messages, length is measured in UTF-16 code units.
  if (tag.length > MAX_SESSION_TAG_LENGTH) throw new SessionTagError("tooLong");
  return tag;
}

export function normalizeSessionTags(input: unknown): string[] {
  if (!Array.isArray(input)) throw new StorageError("invalid");
  if (input.length > MAX_SESSION_TAGS) throw new SessionTagError("limit");
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const value of input) {
    const tag = normalizeSessionTag(value);
    const key = tagKey(tag);
    if (!seen.has(key)) { seen.add(key); tags.push(tag); }
  }
  return tags;
}
