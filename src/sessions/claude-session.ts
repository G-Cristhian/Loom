import { permissions } from "./permissions.js";
import type { ClaudeCli } from "../claude-cli.js";
import { usageEvents, type RunnerEvent, type SessionAdapter } from "./session-adapter.js";
import { singleUsageModel, validTokenCount } from "./session-usage.js";
import { mergeClaudeSettings } from "./folder-lock.js";

export function claudeGuardrailArgs(args: string[], cwd: string, command: string): string[] {
  // Safe mode disables even explicitly supplied hooks. Restricted mode still
  // excludes external settings; disabling slash commands also excludes skills.
  return mergeClaudeSettings(args.filter((arg) => arg !== "--safe-mode").concat("--disable-slash-commands"), cwd, (settings) => {
    const hooks = settings.hooks as Record<string, unknown> | undefined;
    return { ...settings, hooks: { ...hooks, PreToolUse: [
      ...(Array.isArray(hooks?.PreToolUse) ? hooks.PreToolUse : []),
      { matcher: "*", hooks: [{ type: "command", command, timeout: 10 }] },
    ] } };
  });
}

export function claudeSession(cli: Pick<ClaudeCli, "status" | "resolve">): SessionAdapter {
  return {
    async status() {
      const status = await cli.status();
      return { installed: status.installed, ready: status.signedIn || status.tokenSaved };
    },
    resolve: () => cli.resolve(),
    args: ({ prompt, model, cliSessionId, ...config }) => ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--system-prompt", prompt, "--model", model, "--restricted", "--safe-mode", "--strict-mcp-config", ...permissions(config).claude,
      ...(cliSessionId ? ["--resume", cliSessionId] : [])],
    input: (text, { images }) => JSON.stringify({ type: "user", message: { role: "user", content: images?.length
      ? [...images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.type, data: image.data } })), { type: "text", text }]
      : text } }) + "\n",
    parse(line) {
      const value = JSON.parse(line);
      const events: RunnerEvent[] = [];
      if (!value || typeof value !== "object") return events;
      if (value.type === "assistant" && Array.isArray(value.message?.content)) {
        for (const block of value.message.content) if (block?.type === "tool_use") events.push({ type: "toolStart", id: block.id, name: block.name, input: block.input });
      }
      if (value.type === "user" && Array.isArray(value.message?.content)) {
        for (const block of value.message.content) if (block?.type === "tool_result") events.push({ type: "toolEnd", id: block.tool_use_id, output: block.content });
      }
      if ((value.type === "system" && value.subtype === "init") || value.type === "result") events.push({ type: "cliId", id: value.session_id });
      if (value.type === "stream_event" && value.event?.type === "content_block_delta" && value.event.delta?.type === "text_delta"
        && typeof value.event.delta.text === "string") events.push({ type: "delta", text: value.event.delta.text });
      if (value.type === "result") {
        const input = value.usage?.input_tokens;
        const creation = value.usage?.cache_creation_input_tokens === undefined ? 0 : value.usage.cache_creation_input_tokens;
        const read = value.usage?.cache_read_input_tokens === undefined ? 0 : value.usage.cache_read_input_tokens;
        if (validTokenCount(input) && validTokenCount(creation) && validTokenCount(read)) {
          events.push(...usageEvents(input + creation + read, value.usage?.output_tokens, singleUsageModel(value.modelUsage)));
        }
        events.push(value.is_error === true || value.subtype !== "success"
          ? { type: "failed" } : { type: "done", text: typeof value.result === "string" ? value.result : undefined });
      }
      return events;
    },
  };
}
