import type { ClaudeCli } from "../claude-cli.js";
import type { RunnerEvent, SessionAdapter } from "./session-adapter.js";

export function claudeSession(cli: Pick<ClaudeCli, "status" | "resolve">): SessionAdapter {
  return {
    async status() {
      const status = await cli.status();
      return { installed: status.installed, ready: status.signedIn || status.tokenSaved };
    },
    resolve: () => cli.resolve(),
    args: ({ prompt, model, cliSessionId }) => ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--system-prompt", prompt, "--model", model, "--restricted", "--safe-mode", "--strict-mcp-config", "--tools", "Read,Glob,Grep",
      ...(cliSessionId ? ["--resume", cliSessionId] : [])],
    input: (text, _config) => JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n",
    parse(line) {
      const value = JSON.parse(line);
      const events: RunnerEvent[] = [];
      if (!value || typeof value !== "object") return events;
      if ((value.type === "system" && value.subtype === "init") || value.type === "result") events.push({ type: "cliId", id: value.session_id });
      if (value.type === "stream_event" && value.event?.type === "content_block_delta" && value.event.delta?.type === "text_delta"
        && typeof value.event.delta.text === "string") events.push({ type: "delta", text: value.event.delta.text });
      if (value.type === "result") events.push(value.is_error === true || value.subtype !== "success"
        ? { type: "failed" } : { type: "done", text: typeof value.result === "string" ? value.result : undefined });
      return events;
    },
  };
}
