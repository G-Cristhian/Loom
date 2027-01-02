import { record } from "../record.js";
import { S } from "../strings.js";
import { traceText } from "./session-trace.js";
import { permissions } from "./permissions.js";
import type { CodexCli } from "../codex-cli.js";
import { usageEvents, type RunnerEvent, type SessionAdapter } from "./session-adapter.js";

const TOOL_ITEMS = new Set(["command_execution", "mcp_tool_call", "web_search", "file_change"]);

export function codexFailure(reason: string, model: string): string {
  const safe = traceText(reason.trim());
  let detail = safe;
  try {
    const message = record(record(JSON.parse(safe))?.error)?.message;
    if (typeof message === "string") detail = message;
  } catch {}
  if (
    /model_not_found|model_not_in_accessible_catalog|model.{0,100}(?:not supported|not found|does not exist|invalid)|(?:invalid|unknown) model/i.test(
      safe,
    )
  )
    return S.sessions.errors.codexBadModel(traceText(model));
  if (
    /not (?:logged|signed) in|login required|authentication required|unauthorized|missing (?:auth|credentials)/i.test(
      safe,
    )
  )
    return S.sessions.errors.codexNotSignedIn;
  return S.sessions.errors.codexStopped(traceText(detail));
}

export function tomlString(text: string): string {
  return JSON.stringify(text).replace(/\u007f/g, "\\u007f");
}

export function developerInstructions(value: string): string {
  return `developer_instructions=${tomlString(value)}`;
}

export function codexSession(cli: Pick<CodexCli, "status" | "resolve">): SessionAdapter {
  return {
    async status() {
      const status = await cli.status();
      return { installed: status.installed, ready: status.signedIn };
    },
    resolve: () => cli.resolve(),
    args: ({ prompt, model, cwd, cliSessionId, ...config }) =>
      cliSessionId
        ? [
            "exec",
            "resume",
            "--json",
            "--skip-git-repo-check",
            "--ignore-user-config",
            "-c",
            `sandbox_mode="${permissions(config).codexMode}"`,
            "-c",
            `sandbox_workspace_write.network_access=${permissions(config).codexNetwork}`,
            "-m",
            model,
            "-c",
            developerInstructions(prompt),
            cliSessionId,
            "-",
          ]
        : [
            "exec",
            "--json",
            "--sandbox",
            permissions(config).codexMode,
            "-c",
            `sandbox_workspace_write.network_access=${permissions(config).codexNetwork}`,
            "--skip-git-repo-check",
            "--ignore-user-config",
            "-C",
            cwd,
            "-m",
            model,
            "-c",
            developerInstructions(prompt),
            "-",
          ],
    input: (text) => text,
    parse(line) {
      const value = record(JSON.parse(line));
      if (!value) return [];
      const item = record(value.item);
      const completed = value.type === "item.completed";
      if (
        item &&
        (completed || value.type === "item.started") &&
        typeof item.type === "string" &&
        TOOL_ITEMS.has(item.type)
      ) {
        const start: RunnerEvent = {
          type: "toolStart",
          id: item.id,
          name: item.tool ?? item.type,
          input: item.command ?? item.arguments ?? item.query ?? item.changes,
        };
        return completed
          ? [
              start,
              {
                type: "toolEnd",
                id: item.id,
                output: item.aggregated_output ?? item.result ?? item.error ?? item.changes,
              },
            ]
          : [start];
      }
      if (value.type === "thread.started") return [{ type: "cliId", id: value.thread_id }];
      if (completed && item?.type === "agent_message" && typeof item.text === "string") {
        return [{ type: "delta", text: item.text, replace: true }];
      }
      if (value.type === "turn.completed" || value.type === "turn.failed") {
        const usage = record(value.usage);
        const reason = record(value.error)?.message;
        return [
          ...usageEvents(usage?.input_tokens, usage?.output_tokens),
          value.type === "turn.completed"
            ? { type: "done" }
            : { type: "failed", reason: typeof reason === "string" ? reason : undefined },
        ];
      }
      if (value.type === "error")
        return [
          { type: "failed", reason: typeof value.message === "string" ? value.message : undefined },
        ];
      return [];
    },
  };
}
