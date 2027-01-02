import type { KnowledgeBaseEvent, KnowledgeBaseStatus } from "./knowledge-index.js";
import type { SavedAgent, AgentInput } from "./agent.js";
import type { StorageResult } from "../storage-result.js";
import type { AgentMemory } from "./agent-memory.js";
import type {
  AgentExportResult,
  AgentImportResult,
  ImportChoices,
  ImportPreview,
  PickImportResult,
} from "./transfer-types.js";
import type { VersionDetail, VersionList } from "./agent-versions.js";
import type { KnowledgeBaseListing } from "./knowledge-base.js";

export interface AgentBridge {
  knowledgeBaseStatus(id: string): Promise<StorageResult<KnowledgeBaseStatus>>;
  checkKnowledgeBase(id: string): Promise<StorageResult<KnowledgeBaseStatus>>;
  reindexKnowledgeBase(id: string): Promise<StorageResult<KnowledgeBaseStatus>>;
  onKnowledgeBaseChanged(callback: (event: KnowledgeBaseEvent) => void): () => void;
  chooseKnowledgeBase(id: string): Promise<StorageResult<SavedAgent>>;
  removeKnowledgeBase(id: string): Promise<StorageResult<SavedAgent>>;
  knowledgeBaseFiles(id: string): Promise<StorageResult<KnowledgeBaseListing>>;
  versions(id: string): Promise<StorageResult<VersionList>>;
  version(id: string, file: string): Promise<StorageResult<VersionDetail>>;
  restore(id: string, file: string): Promise<StorageResult<SavedAgent>>;
  export(id: string | null): Promise<StorageResult<AgentExportResult>>;
  pickImport(): Promise<StorageResult<PickImportResult>>;
  previewImport(text: string): Promise<StorageResult<ImportPreview>>;
  import(text: string, choices: ImportChoices): Promise<StorageResult<AgentImportResult>>;
  list(): Promise<StorageResult<SavedAgent[]>>;
  save(agent: AgentInput, apiKey?: string): Promise<StorageResult<SavedAgent>>;
  delete(id: string): Promise<StorageResult<void>>;
  readMemory(id: string): Promise<StorageResult<AgentMemory>>;
  saveMemory(id: string, text: string): Promise<StorageResult<void>>;
  addContextFiles(id: string): Promise<StorageResult<SavedAgent>>;
  removeContextFile(id: string, path: string): Promise<StorageResult<SavedAgent>>;
}
