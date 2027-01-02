import { StorageError } from "./storage-result.js";

export async function assertAgentsExist(
  ids: string[],
  agentExists: (id: string) => Promise<boolean>,
  kept = new Set<string>(),
): Promise<void> {
  const agents = await Promise.all(ids.map((id) => kept.has(id) || agentExists(id)));
  if (agents.some((exists) => !exists)) throw new StorageError("invalid");
}
