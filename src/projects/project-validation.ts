import { StorageError } from "../storage-result.js";
import { validateContextFiles } from "../context-files.js";
import { fieldText, object, savedDates, validSlugId } from "../text-validation.js";
import { isItemType } from "../item-types.js";
import { MAX_PROJECT_AGENTS, projectFields, type NormalizedProject, type Project } from "./project.js";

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
  const { agents, contextFiles } = object(raw);
  return { type, name, ...savedDates(raw), ...rest,
    contextFiles: validateContextFiles(contextFiles === undefined ? [] : contextFiles),
    agents: Array.isArray(agents) ? [...new Set(agents.filter(validSlugId))].slice(0, MAX_PROJECT_AGENTS) : [],
  };
}

export function validateProjectAgents(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > MAX_PROJECT_AGENTS) throw new StorageError("invalid");
  const ids = Array.from(input);
  if (!ids.every(validSlugId) || new Set(ids).size !== ids.length) throw new StorageError("invalid");
  return ids;
}
