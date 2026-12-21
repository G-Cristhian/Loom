import type { GeminiCli } from "../gemini-cli.js";
import { usageEvents, type SessionAdapter } from "./session-adapter.js";
import { singleUsageModel } from "./session-usage.js";

export function geminiSession(cli: Pick<GeminiCli, "status" | "resolve">): SessionAdapter {
  return {
    status: () => cli.status(),
    resolve: () => cli.resolve(),
    args: ({ model, cliSessionId }) => ["--output-format", "stream-json", "--approval-mode", "plan", "--extensions", "none", "--model", model,
      ...(cliSessionId ? ["--resume", cliSessionId] : [])],
    // Gemini retains first-turn instructions. Repeat only continuation background on resume.
    input: (text, { prompt, cliSessionId, continuationPrompt }) => {
      const instructions = cliSessionId ? continuationPrompt : prompt;
      return !cliSessionId || instructions ? `<agent_instructions>\n${instructions}\n</agent_instructions>\n\n${text}` : text;
    },
    parse(line) {
      const value = JSON.parse(line);
      if (!value || typeof value !== "object") return [];
      if (value.type === "init") return [{ type: "cliId", id: value.session_id }];
      if (value.type === "message" && value.role === "assistant" && typeof value.content === "string") {
        return [{ type: "delta", text: value.content, ...(value.delta === true ? {} : { replace: true }) }];
      }
      if (value.type === "result" && (value.status === "success" || value.status === "error")) {
        const stats = value.stats;
        return [...usageEvents(stats?.input_tokens, stats?.output_tokens, singleUsageModel(stats?.models)),
        { type: value.status === "success" ? "done" : "failed" }];
      }
      return [];
    },
  };
}
