import { expect, it } from "vitest";
import { formatBytes } from "../ui/src/lib/format-bytes";

it.each([
  [0, "0 B"],
  [512, "512 B"],
  [1023, "1023 B"],
  [1024, "1.0 KB"],
  [1229, "1.2 KB"],
  [9.9 * 1024, "9.9 KB"],
  [9.99 * 1024, "10 KB"],
  [10 * 1024, "10 KB"],
  [1048575, "1.0 MB"],
  [1023 * 1024 + 1023, "1.0 MB"],
  [1024 ** 3 - 1, "1.0 GB"],
  [1023.4 * 1024, "1023 KB"],
  [1023.5 * 1024, "1.0 MB"],
  [340 * 1024 ** 2, "340 MB"],
  [1.2 * 1024 ** 3, "1.2 GB"],
  [12.4 * 1024 ** 3, "12 GB"],
])("formats %s bytes as %s", (bytes, expected) => {
  expect(formatBytes(bytes)).toBe(expected);
});
