import type { StorageResult } from "../storage-result.js";
import type { AgentTestCase, TestRun } from "./agent-tests.js";
export interface AgentTestsBridge {
  list(id: string): Promise<StorageResult<AgentTestCase[]>>;
  save(id: string, cases: AgentTestCase[]): Promise<StorageResult<void>>;
  history(id: string): Promise<StorageResult<TestRun[]>>;
  run(id: string, caseIds: string[] | null): Promise<StorageResult<TestRun>>;
  status(id: string): Promise<StorageResult<{ run: TestRun; total: number } | null>>;
  cancel(id: string): Promise<StorageResult<void>>;
  onProgress(
    callback: (event: { agentId: string; run: TestRun; running: boolean; total: number }) => void,
  ): () => void;
}
