import { spawn } from "node:child_process";
import { record } from "./record.js";

export { fallbackCodexModels } from "./codex-models-fallback.js";
import type { CodexModels } from "./codex-models-fallback.js";
export type { CodexModels } from "./codex-models-fallback.js";

export function parseCodexModels(data: unknown): CodexModels | undefined {
  if (!Array.isArray(data) || !data.length) return undefined;
  const models: CodexModels["models"] = [];
  let cliDefault: string | undefined;
  for (const item of data) {
    if (!item || typeof item !== "object") return undefined;
    const row = item as Record<string, unknown>;
    if (
      typeof row.model !== "string" ||
      !row.model ||
      typeof row.displayName !== "string" ||
      typeof row.isDefault !== "boolean" ||
      typeof row.hidden !== "boolean"
    )
      return undefined;
    if (row.hidden) continue;
    if (models.some((model) => model.id === row.model)) return undefined;
    models.push({ id: row.model, label: row.displayName || row.model });
    if (row.isDefault) cliDefault = row.model;
  }
  if (!models.length) return undefined;
  return {
    models,
    defaultModel: models.find((m) => m.id === "gpt-6-astra")?.id ?? cliDefault ?? models[0].id,
  };
}

export function queryCodexModels(
  command: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 3000,
): Promise<CodexModels | undefined> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, ["app-server", "--listen", "stdio://"], {
        env,
        stdio: ["pipe", "pipe", "ignore"],
      });
    } catch {
      resolve(undefined);
      return;
    }
    let buffer = "",
      done = false,
      pages: unknown[] = [];
    const finish = (value?: CodexModels) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve(value);
    };
    const send = (value: unknown) => child.stdin!.write(JSON.stringify(value) + "\n");
    const timer = setTimeout(() => finish(), timeoutMs);
    child.on("error", () => finish());
    child.on("close", () => finish());
    child.stdin!.on("error", () => finish());
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      if (buffer.length > 2_000_000) {
        finish();
        return;
      }
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let value: Record<string, unknown> | undefined;
        try {
          value = record(JSON.parse(line));
        } catch {
          finish();
          return;
        }
        if (!value) {
          finish();
          return;
        }
        const result = record(value.result);
        if (value.id === 1) {
          if (value.error || !result) {
            finish();
            return;
          }
          send({ method: "initialized", params: {} });
          send({ id: 2, method: "model/list", params: { limit: 100 } });
        } else if (value.id === 2) {
          if (value.error || !Array.isArray(result?.data)) {
            finish();
            return;
          }
          pages.push(...result.data);
          const cursor = result.nextCursor;
          if (typeof cursor === "string" && cursor && pages.length < 1000)
            send({ id: 2, method: "model/list", params: { limit: 100, cursor } });
          else if (cursor == null) finish(parseCodexModels(pages));
          else finish();
        }
      }
    });
    send({
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "loom", title: "Loom", version: "1.0.0" }, capabilities: null },
    });
  });
}

export function effectiveCodexModel(model: string, list: CodexModels): string {
  return model !== "auto" && list.models.some((item) => item.id === model)
    ? model
    : list.defaultModel;
}
