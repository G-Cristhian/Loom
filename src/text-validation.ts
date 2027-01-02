import { StorageError } from "./storage-result.js";

export const hasControlCharacters = (value: string): boolean =>
  /[\u0000-\u001f\u007f-\u009f]/u.test(value);

export function validSlugId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !/[^a-z0-9-]|--|^-|-$/.test(value) &&
    value.length > 0 &&
    value.replace(/-(?:[2-9]|[1-9][0-9]+)$/, "").length <= 64
  );
}

export function slugId(value: unknown): string {
  if (!validSlugId(value)) throw new StorageError("invalid");
  return value;
}

export function onlyKeys(raw: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(raw).some((key) => !keys.includes(key))) throw new StorageError("invalid");
}

export function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new StorageError("invalid");
  return input as Record<string, unknown>;
}

export function fieldText(
  raw: unknown,
  field: { kind: string; maxLength: number; required?: boolean },
): string {
  if (
    typeof raw !== "string" ||
    (field.kind === "multiline"
      ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(raw)
      : hasControlCharacters(raw))
  ) {
    throw new StorageError("invalid");
  }
  const text = raw.trim();
  if (text.length > field.maxLength || (field.required && !text)) throw new StorageError("invalid");
  return text;
}

export function canonicalDate(value: unknown): string | undefined {
  if (
    typeof value !== "string" ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    return undefined;
  return value;
}

export function normalizeCreatedAt(value: unknown): string {
  const date = canonicalDate(value);
  if (date === undefined) throw new StorageError("invalid");
  return date;
}

export function savedDates(raw: unknown): { createdAt: string; updatedAt?: string } {
  const value = object(raw);
  const createdAt = normalizeCreatedAt(value.createdAt);
  const updatedAt = canonicalDate(value.updatedAt);
  return { createdAt, ...(updatedAt === undefined ? {} : { updatedAt }) };
}

export function nameSlug(name: string, fallback: string): string {
  const slug =
    name
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "")
      .replace(/-+/g, "-")
      .replace(/^-/, "")
      .slice(0, 64)
      .replace(/-$/, "") || fallback;
  return slug === "new" ? `new-${fallback}` : slug;
}
