import type { IpcMain, WebContents } from "electron";
import type { AgentFileStore } from "../agent-files.js";
import { storageHandler } from "../storage-ipc.js";
import { validateRegex } from "./guardrails.js";
import type { HeldStore, HeldDelivery } from "./held-store.js";

export function registerGuardrailHandlers(
  ipc: Pick<IpcMain, "handle">,
  contents: WebContents,
  agents: Pick<AgentFileStore, "updateGuardrails">,
  held: HeldStore,
  deliver: HeldDelivery,
): void {
  const handle = storageHandler(ipc, contents);
  handle("guardrails:validateRegex", 1, async (pattern) =>
    typeof pattern === "string" ? validateRegex(pattern) : validateRegex(""),
  );
  handle("guardrails:saveAgentRules", 2, (id, rules) => agents.updateGuardrails(id, rules));
  handle("guardrails:listHeld", 0, () => held.list());
  handle("guardrails:approve", 1, (id) => held.approve(id, deliver));
  handle("guardrails:discard", 1, (id) => held.discard(id));
}
