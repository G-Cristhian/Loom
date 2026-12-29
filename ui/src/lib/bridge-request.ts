import { S } from "../../../src/strings.js";
import { StorageError, type StorageResult } from "../../../src/storage-result.js";

export async function request<T>(invoke: () => Promise<StorageResult<T>>): Promise<T> {
  let result: StorageResult<T>;
  try { result = await invoke(); }
  catch { throw new Error(S.common.error); }
  // Workflow condition messages come from local shared validation in the form.
  if (!result.ok) throw new StorageError(result.code, result.field, result.code === "desktopOnly" ? S.browserAccess.desktopOnly : result.code);
  return result.value;
}

export function requestError(error: unknown, fallback: string): string {
  return error instanceof StorageError && error.code === "desktopOnly" ? S.browserAccess.desktopOnly : fallback;
}
