import { StorageError } from "../storage-result.js";
import { hasControlCharacters } from "../text-validation.js";

export const MAX_WATCH_PATH = 4096;
export const MAX_WATCH_PATTERN = 200;
export const MAX_SEEN_FILES = 10_000;

// Shared with the renderer. Accept POSIX, drive-rooted and UNC absolute paths.
export function validWatchPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_WATCH_PATH && !hasControlCharacters(value)
    && /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(value);
}
export function watchFolder(value: unknown): string {
  if (typeof value !== "string" || hasControlCharacters(value)) throw new StorageError("invalid", "trigger.folder");
  const path = value.trim();
  if (!validWatchPath(path)) {
    throw new StorageError("invalid", "trigger.folder");
  }
  return path;
}
export function watchPattern(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || hasControlCharacters(value) || /[\\/]/.test(value)) throw new StorageError("invalid", "trigger.pattern");
  const pattern = value.trim();
  if (pattern.length > MAX_WATCH_PATTERN) throw new StorageError("invalid", "trigger.pattern");
  return pattern || undefined;
}
export function pathName(path: string): string {
  const separator = path.startsWith("/") ? /\// : /[\\/]/;
  return path.split(separator).filter(Boolean).at(-1) || path;
}
export function validSeenName(value: unknown): value is string {
  return typeof value === "string" && !!value && value !== "." && value !== ".."
    && value.length <= MAX_WATCH_PATH && !value.includes("/") && !hasControlCharacters(value);
}
export function ignoredFileName(name: string): boolean {
  return name.startsWith(".") || name.startsWith("~$") || /\.(?:part|crdownload|tmp)$/i.test(name);
}

type Token = "*" | ((character: string) => boolean);
/** A bounded dynamic-programming glob, with no regex backtracking or shell syntax. */
export function compileFilePattern(pattern: string | undefined, platform: string): (name: string) => boolean {
  const fold = (text: string) => platform === "win32" || platform === "darwin" ? text.toLowerCase() : text;
  const chars = Array.from(fold(pattern || "*"));
  const tokens: Token[] = [];
  for (let i = 0; i < chars.length; i++) {
    const character = chars[i];
    if (character === "*") { if (tokens.at(-1) !== "*") tokens.push("*"); }
    else if (character === "?") tokens.push(() => true);
    else if (character === "[" && chars.indexOf("]", i + 2) !== -1) {
      const end = chars.indexOf("]", i + 2);
      const members = chars.slice(i + 1, end);
      const ranges: [string, string][] = [];
      for (let j = 0; j < members.length; j++) {
        if (j + 2 < members.length && members[j + 1] === "-" && members[j] <= members[j + 2]) {
          ranges.push([members[j], members[j + 2]]); j += 2;
        } else ranges.push([members[j], members[j]]);
      }
      tokens.push((value) => ranges.some(([from, through]) => value >= from && value <= through));
      i = end;
    } else tokens.push((value) => value === character);
  }
  return (name) => {
    let previous = new Array<boolean>(tokens.length + 1).fill(false);
    previous[0] = true;
    for (let i = 0; i < tokens.length; i++) if (tokens[i] === "*") previous[i + 1] = previous[i];
    for (const character of Array.from(fold(name))) {
      const next = new Array<boolean>(tokens.length + 1).fill(false);
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        next[i + 1] = token === "*" ? next[i] || previous[i + 1] : previous[i] && token(character);
      }
      previous = next;
    }
    return previous[tokens.length];
  };
}
