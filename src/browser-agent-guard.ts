import { isDeepStrictEqual } from "node:util";
import { SECRET_MASK, maskUrlQuery } from "./secret-mask.js";
import { record } from "./record.js";
function protectedTools(agent: Record<string, unknown> | undefined) {
  const tools = record(agent?.tools),
    custom = tools?.custom;
  return {
    directory: record(tools?.files)?.directory ?? "",
    custom: Array.isArray(custom)
      ? custom.flatMap<Record<string, unknown>>((value) => {
          const tool = record(value);
          if (!tool) return [];
          if (tool.type === "script")
            return [{ id: tool.id, type: tool.type, path: tool.path, args: tool.args }];
          if (tool.type === "file" && tool.path)
            return [{ id: tool.id, type: tool.type, path: tool.path }];
          if (tool.type === "http" && Array.isArray(tool.headers) && tool.headers.length)
            return [
              {
                id: tool.id,
                type: tool.type,
                url: tool.url,
                method: tool.method,
                headers: tool.headers,
              },
            ];
          return [];
        })
      : [],
  };
}
export function prepareAgentSave(
  input: unknown,
  stored: Record<string, unknown> | undefined,
): unknown | undefined {
  const agent = record(input);
  if (!agent) return input;
  for (const key of ["contextFiles", "knowledgeBase"] as const) {
    if (
      Object.hasOwn(agent, key) &&
      !isDeepStrictEqual(agent[key], stored?.[key] ?? (key === "contextFiles" ? [] : undefined))
    )
      return undefined;
  }
  const copy = structuredClone(agent),
    tools = record(copy.tools),
    custom = tools?.custom;
  const oldCustom = record(stored?.tools)?.custom;
  if (Array.isArray(custom))
    for (const value of custom) {
      const tool = record(value);
      if (tool?.type !== "http") continue;
      const oldTool = Array.isArray(oldCustom)
        ? oldCustom.map(record).find((old) => old && old.id === tool.id && old.type === "http")
        : undefined;
      if (oldTool && typeof oldTool.url === "string" && tool.url === maskUrlQuery(oldTool.url))
        tool.url = oldTool.url;
      if (!Array.isArray(tool.headers)) continue;
      for (const [index, header] of tool.headers.entries()) {
        const h = record(header),
          old = Array.isArray(oldTool?.headers) ? record(oldTool.headers[index]) : undefined;
        if (h && h.value === SECRET_MASK && old && typeof old.value === "string")
          h.value = old.value;
      }
    }
  if (!isDeepStrictEqual(protectedTools(copy), protectedTools(stored))) return undefined;
  delete copy.contextFiles;
  delete copy.knowledgeBase;
  return copy;
}
