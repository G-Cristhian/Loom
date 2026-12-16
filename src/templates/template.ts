import { MAX_MESSAGE_TEXT, sessionText } from "../sessions/session.js";
import { fieldText, object } from "../text-validation.js";
import { StorageError } from "../storage-result.js";

export const MAX_TEMPLATE_NAME = 100;
export const MAX_TEMPLATE_TEXT = MAX_MESSAGE_TEXT;
export interface TemplateInput { name: string; text: string }
export interface SavedTemplate extends TemplateInput { id: string; updatedAt: string }

export function normalizeTemplate(input: unknown): TemplateInput {
  const raw = object(input);
  return {
    name: fieldText(raw.name, { kind: "text", maxLength: MAX_TEMPLATE_NAME, required: true }),
    text: sessionText(raw.text),
  };
}

export function formatTemplate({ name, text }: TemplateInput): string {
  return `---\nname: ${JSON.stringify(name)}\n---\n${text}`;
}

export function parseTemplate(source: string, fallbackName: string): TemplateInput {
  let name = fallbackName;
  let text = source;
  if (/^---(?:\r?\n|$)/.test(source)) {
    const header = /^---\r?\nname: ([^\r\n]*)\r?\n---\r?\n/.exec(source);
    if (!header) throw new StorageError("invalid");
    try { name = header[1].startsWith('"') ? JSON.parse(header[1]) : header[1]; }
    catch { throw new StorageError("invalid"); }
    text = source.slice(header[0].length);
  }
  normalizeTemplate({ name, text });
  return { name, text };
}

export function compareTemplates(a: SavedTemplate, b: SavedTemplate): number {
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id);
}
