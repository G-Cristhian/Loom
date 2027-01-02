import { StorageError } from "./storage-result.js";

export const DISALLOWED_NAME = /[\\\0:]/;

export function relativePath(input: unknown, rootAllowed = false): string {
  if (rootAllowed && input === "") return "";
  if (
    typeof input !== "string" ||
    !input ||
    input.length > 4096 ||
    DISALLOWED_NAME.test(input) ||
    input.startsWith("/") ||
    input.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new StorageError("invalid");
  }
  return input;
}
