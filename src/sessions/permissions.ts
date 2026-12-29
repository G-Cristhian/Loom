import type { TurnConfig } from "./session-adapter.js";

// Terminal permission controls native provider file writes and shell access;
// the files toggle configures a separate tool.
export function permissions({ terminal, noTools }: Pick<TurnConfig, "terminal" | "noTools">) {
  const commands = (terminal?.allowedCommands ?? "").split(/[\s,]+/).filter((command) => /^[a-zA-Z0-9_./-]+$/.test(command));
  const bash = terminal?.permission === "full" ? ["Bash"] : terminal?.permission === "allowed" ? commands.map((command) => `Bash(${command}:*)`) : [];
  const readOnly = noTools || !terminal || terminal.permission === "none";
  const tools = ["Read", "Glob", "Grep", ...(readOnly ? [] : ["Write", "Edit"])];
  return {
    claude: noTools ? ["--tools", ""] : ["--tools", [...tools, ...(bash.length ? ["Bash"] : [])].join(","), "--allowedTools", [...tools, ...bash].join(","), "--permission-prompts", "none"],
    codexMode: readOnly ? "read-only" : "workspace-write",
    codexNetwork: !noTools && terminal?.permission === "full",
  };
}
