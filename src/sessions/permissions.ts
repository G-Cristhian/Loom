import type { TurnConfig } from "./session-adapter.js";

// The existing files toggle configures a separate tool, not native provider access;
// it is not a read-only setting. Normal sessions therefore have workspace writes.
export function permissions({ terminal, noTools }: Pick<TurnConfig, "terminal" | "noTools">) {
  const commands = (terminal?.allowedCommands ?? "").split(/[\s,]+/).filter((command) => /^[a-zA-Z0-9_./-]+$/.test(command));
  const bash = terminal?.permission === "full" ? ["Bash"] : terminal?.permission === "allowed" ? commands.map((command) => `Bash(${command}:*)`) : [];
  const tools = ["Read", "Glob", "Grep", "Write", "Edit"];
  return {
    claude: noTools ? ["--tools", ""] : ["--tools", [...tools, ...(bash.length ? ["Bash"] : [])].join(","), "--allowedTools", [...tools, ...bash].join(","), "--permission-prompts", "none"],
    codexMode: noTools ? "read-only" : "workspace-write",
    codexNetwork: !noTools && terminal?.permission === "full",
  };
}
