import { StorageError } from "../storage-result.js";
import { fieldText, normalizeCreatedAt, object } from "../text-validation.js";
import { isItemType } from "../item-types.js";
import { projectFields, type NormalizedProject, type Project } from "./project.js";

export function validDueDate(value: string): boolean {
  if (!value) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Normalize only fields belonging to this type, including empty optional fields. */
export function normalizeProject(input: unknown): NormalizedProject {
  const value = object(input);
  if (!isItemType(value.type)) throw new StorageError("invalid");
  const fields = projectFields(value.type).map((field) => {
    const raw = value[field.key] === undefined ? "" : value[field.key];
    const text = fieldText(raw, field);
    if ((field.kind === "date" && !validDueDate(text))
      || (field.options && text !== "" && !Object.hasOwn(field.options, text))) {
      throw new StorageError("invalid");
    }
    return [field.key, text];
  });
  return { type: value.type, ...Object.fromEntries(fields) } as NormalizedProject;
}

export function normalizeSavedProject(raw: unknown): Project {
  const { type, name, ...rest } = normalizeProject(raw);
  const createdAt = normalizeCreatedAt((raw as Record<string, unknown>).createdAt);
  const updatedAt = (raw as Record<string, unknown>).updatedAt;
  return { type, name, createdAt, ...(updatedAt === undefined ? {} : { updatedAt: normalizeCreatedAt(updatedAt) }), ...rest };
}
