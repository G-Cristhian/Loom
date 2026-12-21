import { validSlugId } from "../text-validation.js";

export type CustomTool = { id: string; name: string; description: string } & (
  { type: "http"; url: string; method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; headers: { name: string; value: string }[] }
  | { type: "script"; path: string; args: string[] }
  | { type: "file"; path: string }
);
export const MAX_CUSTOM_TOOLS = 20;
export const MAX_TOOL_INPUT = 20_000;
export const MAX_TOOL_OUTPUT = 64 * 1024;
export const TOOL_TIMEOUT_MS = 10_000;
export const MAX_TOOL_CALLS = 5;
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type ToolStatus = "ok" | "failed" | "timeout" | "refused";
export interface ToolResult { status: ToolStatus; detail?: string; output: string; durationMs: number }
export type ToolErrors = Partial<Record<"id" | "name" | "description" | "type" | "url" | "method" | "headers" | "path" | "args" | "shape", true>>;

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
export function httpUrl(value: unknown): value is string {
  if (!text(value, 2000) || !/^https?:\/\//i.test(value)) return false;
  try { return ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; }
}

/** The main process supplies path.isAbsolute; the renderer supplies its platform equivalent. */
export function customToolErrors(value: unknown, existing: readonly CustomTool[], absolutePath: (path: string) => boolean): ToolErrors {
  const tool = record(value);
  const errors: ToolErrors = {};
  if (!validSlugId(tool.id) || existing.some(({ id }) => id === tool.id)) errors.id = true;
  if (!text(tool.name, 40) || !tool.name || /[^a-z0-9_-]/.test(tool.name) || existing.some(({ name }) => name === tool.name)) errors.name = true;
  if (typeof tool.description !== "string" || !tool.description.trim() || tool.description.trim().length > 500) errors.description = true;
  const keys = ["id", "name", "description", "type"];
  if (tool.type === "http") {
    keys.push("url", "method", "headers");
    if (!httpUrl(tool.url)) errors.url = true;
    if (!HTTP_METHODS.includes(tool.method as typeof HTTP_METHODS[number])) errors.method = true;
    if (!Array.isArray(tool.headers) || tool.headers.length > 20 || !Array.from(tool.headers).every((entry) => {
      const header = record(entry);
      return Object.keys(header).length === 2 && Object.hasOwn(header, "name") && Object.hasOwn(header, "value")
        && typeof header.name === "string" && /^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(header.name)
        && !/[\r\n]/.test(header.name) && text(header.value, 2000) && !/[\r\n]/.test(header.value);
    })) errors.headers = true;
  } else if (tool.type === "script" || tool.type === "file") {
    keys.push("path");
    if (!text(tool.path, 1000) || tool.path.includes("\0") || !absolutePath(tool.path)) errors.path = true;
    if (tool.type === "script") {
      keys.push("args");
      if (!Array.isArray(tool.args) || tool.args.length > 20 || !Array.from(tool.args).every((arg) => text(arg, 1000) && !arg.includes("\0"))) errors.args = true;
    }
  } else errors.type = true;
  if (Object.keys(tool).length !== keys.length || keys.some((key) => !Object.hasOwn(tool, key))) errors.shape = true;
  return errors;
}

export function recoverCustomTools(value: unknown, absolutePath: (path: string) => boolean): CustomTool[] {
  const tools: CustomTool[] = [];
  if (Array.isArray(value)) for (const entry of value) {
    if (tools.length === MAX_CUSTOM_TOOLS) break;
    if (!Object.keys(customToolErrors(entry, tools, absolutePath)).length) tools.push(entry as CustomTool);
  }
  return tools;
}
