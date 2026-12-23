import { S } from "../strings.js";
import { traceText } from "./session-trace.js";
import { permissions } from "./permissions.js";
import type { CodexCli } from "../codex-cli.js";
import { usageEvents, type SessionAdapter } from "./session-adapter.js";

export function codexFailure(reason: string, model: string): string {
  const safe = traceText(reason.trim());
  let detail = safe;
  try { const parsed = JSON.parse(safe); detail = typeof parsed?.error?.message === "string" ? parsed.error.message : safe; } catch { /* Plain CLI text. */ }
  if (/model_not_found|model_not_in_accessible_catalog|model.{0,100}(?:not supported|not found|does not exist|invalid)|(?:invalid|unknown) model/i.test(safe)) return S.sessions.errors.codexBadModel(traceText(model));
  if (/not (?:logged|signed) in|login required|authentication required|unauthorized|missing (?:auth|credentials)/i.test(safe)) return S.sessions.errors.codexNotSignedIn;
  return S.sessions.errors.codexStopped(traceText(detail));
}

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
          value.type === "turn.completed" ? { type: "done" } : { type: "failed", reason: typeof value.error?.message === "string" ? value.error.message : undefined }];
      }
      if (value.type === "error") return [{ type: "failed", reason: typeof value.message === "string" ? value.message : undefined }];
      return [];
    },
  };
}
