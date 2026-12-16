import type { SavedTemplate, TemplateInput } from "../../../src/templates/template.js";
import { request } from "./bridge-request";

export function listTemplates(): Promise<SavedTemplate[]> {
  return request(() => window.loom.templates.list());
}
export function saveTemplate(input: TemplateInput, id?: string): Promise<SavedTemplate> {
  return request(() => window.loom.templates.save(input, id));
}
export function deleteTemplate(id: string): Promise<void> {
  return request(() => window.loom.templates.delete(id));
}
