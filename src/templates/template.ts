import { MAX_MESSAGE_TEXT, sessionText } from "../sessions/session.js";
import { fieldText, hasControlCharacters, object } from "../text-validation.js";

export const MAX_TEMPLATE_NAME = 100;
export const MAX_TEMPLATE_TEXT = MAX_MESSAGE_TEXT;
export interface TemplateInput {
  name: string;
  text: string;
}
export interface SavedTemplate extends TemplateInput {
  id: string;
  updatedAt: string;
}

export function validTemplateFile(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length >= 4 &&
    id.length <= 255 &&
    /\.md$/i.test(id) &&
    !/[/\\]/.test(id) &&
    !hasControlCharacters(id) &&
    !id.startsWith(".") &&
    !/[ .]$/.test(id.slice(0, -3))
  );
}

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
  const header = /^---\r?\nname: ([^\r\n]*)\r?\n---\r?\n/.exec(source);
  let name: string | undefined;
  if (header) {
    try {
      name = fieldText(header[1].startsWith('"') ? JSON.parse(header[1]) : header[1], {
        kind: "text",
        maxLength: MAX_TEMPLATE_NAME,
        required: true,
      });
    } catch {}
  }
  if (header && name !== undefined)
    return normalizeTemplate({ name, text: source.slice(header[0].length) });
  return { name: fallbackName, text: sessionText(source) };
}

export function compareTemplates(a: SavedTemplate, b: SavedTemplate): number {
  return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id);
}
