import type { StorageResult } from "../storage-result.js";
import type { SavedTemplate, TemplateInput } from "./template.js";

export interface TemplateBridge {
  list(): Promise<StorageResult<SavedTemplate[]>>;
  save(input: TemplateInput, id?: string): Promise<StorageResult<SavedTemplate>>;
  delete(id: string): Promise<StorageResult<void>>;
}
