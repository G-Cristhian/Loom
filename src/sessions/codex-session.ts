import { permissions } from "./permissions.js";
import type { CodexCli } from "../codex-cli.js";
import { usageEvents, type SessionAdapter } from "./session-adapter.js";

// JSON string escaping is also valid TOML basic-string escaping, except for DEL.
export function tomlString(text: string): string { return JSON.stringify(text).replace(/\u007f/g, "\\u007f"); }

export function developerInstructions(value: string): string { return `developer_instructions=${tomlString(value)}`; }

export function codexSession(cli: Pick<CodexCli, "status" | "resolve">): SessionAdapter {
  return {
    async status() {
      const status = await cli.status();
      return { installed: status.installed, ready: status.signedIn };
    },
    resolve: () => cli.resolve(),
    args: ({ prompt, model, cwd, cliSessionId, ...config }) => cliSessionId
      ? ["exec", "resume", "--json", "--skip-git-repo-check", "--ignore-user-config", "-c", `sandbox_mode="${permissions(config).codexMode}"`, "-c", `sandbox_workspace_write.network_access=${permissions(config).codexNetwork}`, "-m", model,
        "-c", developerInstructions(prompt), cliSessionId, "-"]
      : ["exec", "--json", "--sandbox", permissions(config).codexMode, "-c", `sandbox_workspace_write.network_access=${permissions(config).codexNetwork}`, "--skip-git-repo-check", "--ignore-user-config", "-C", cwd, "-m", model,
        "-c", developerInstructions(prompt), "-"],
    input: (text) => text,
    parse(line) {
      const value = JSON.parse(line);
      if (!value || typeof value !== "object") return [];
      if ((value.type === "item.started" || value.type === "item.completed") && ["command_execution", "mcp_tool_call", "web_search", "file_change"].includes(value.item?.type)) {
        const item = value.item;
        const start = { type: "toolStart" as const, id: item.id, name: item.tool ?? item.type, input: item.command ?? item.arguments ?? item.query ?? item.changes };
        return value.type === "item.completed" ? [start, { type: "toolEnd", id: item.id, output: item.aggregated_output ?? item.result ?? item.error ?? item.changes }] : [start];
      }
      if (value.type === "thread.started") return [{ type: "cliId", id: value.thread_id }];
      if (value.type === "item.completed" && value.item?.type === "agent_message" && typeof value.item.text === "string") {
        return [{ type: "delta", text: value.item.text, replace: true }];
      }
      if (value.type === "turn.completed" || value.type === "turn.failed") {
        // cached_input_tokens is already included in input_tokens.
        return [...usageEvents(value.usage?.input_tokens, value.usage?.output_tokens),
          { type: value.type === "turn.completed" ? "done" : "failed" }];
      }
      if (value.type === "error") return [{ type: "failed" }];
      return [];
    },
  };
}
