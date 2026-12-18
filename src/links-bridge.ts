import type { StorageResult } from "./storage-result.js";

export interface LinksBridge {
  open(url: string): Promise<StorageResult<void>>;
}
