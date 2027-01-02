import { afterEach, expect, it, vi } from "vitest";
import { exportFilename, sessionMarkdown } from "../src/sessions/session-export.js";
import { exportNow, exportSession, privateExportValues } from "./session-export-fixtures.js";

afterEach(() => {
  vi.unstubAllEnvs();
});
const createdAt = new Date(2026, 0, 2, 3, 4, 5).toISOString();

it("replaces invalid path characters and control characters", () => {
  expect(exportFilename('Ada<>:"/\\|?*\x00\x1f\x7f\x9f', createdAt, "md")).toBe(
    "Ada" + "-".repeat(13) + " - 2026-01-02.md",
  );
});
it("collapses whitespace and trims trailing dots and spaces", () => {
  expect(exportFilename("  Ada   Lovelace ...  ", createdAt, "html")).toBe(
    "Ada Lovelace - 2026-01-02.html",
  );
});
it("caps the base name at 100 characters while retaining the session date", () => {
  const name = exportFilename("a".repeat(200), createdAt, "pdf");
  expect(name).toBe("a".repeat(87) + " - 2026-01-02.pdf");
  expect(name.slice(0, -4)).toHaveLength(100);
});
it.each(["", "   ", "...  "])("falls back to Session for %j", (name) => {
  expect(exportFilename(name, createdAt, "md")).toBe("Session - 2026-01-02.md");
});
it.each([
  ["America/Los_Angeles", "2025-12-31"],
  ["Asia/Tokyo", "2026-01-01"],
])("uses createdAt in the local timezone %s", (timezone, date) => {
  vi.stubEnv("TZ", timezone);
  expect(exportFilename("Ada", "2026-01-01T01:30:00.000Z", "md")).toBe(`Ada - ${date}.md`);
});
it("includes the title, agent, local start and local export time in its header", () => {
  expect(sessionMarkdown(exportSession(), exportNow)).toMatch(
    /^# A conversation\n\n- Agent: Ada\n- Started: 2026-01-02 03:04:05\n- Exported: 2026-12-21 15:04:05\n\n---\n\n/,
  );
});
it("keeps every role in order, preserves reply Markdown and marks failed replies", () => {
  const session = exportSession();
  expect(sessionMarkdown(session, exportNow).split("\n\n---\n\n")[1]).toBe(
    [
      "## You\n\n" + session.messages[0].text,
      "## Ada\n\n" + session.messages[1].text,
      "*Memory updated.*",
      "Tool Read file: ok",
      "## Ada (failed)\n\nPartial **reply**\n",
    ].join("\n\n"),
  );
});
it("omits ids, usage, per-message times and tool input, detail and output", () => {
  const markdown = sessionMarkdown(exportSession(), exportNow);
  for (const value of privateExportValues) expect(markdown).not.toContain(value);
});
it("cuts long names by code points without splitting the last emoji", () => {
  const name = exportFilename("a".repeat(86) + "😀extra", createdAt, "md");
  expect(name).toBe("a".repeat(86) + "😀 - 2026-01-02.md");
  expect(Array.from(name.slice(0, -3))).toHaveLength(100);
});
it("keeps tool names with control characters on one line", () => {
  const session = exportSession();
  const tool = session.messages.find((message) => message.role === "tool")!;
  tool.tool!.name = "Read\n\n## You\r\t\0\x7f\x9f";
  expect(sessionMarkdown(session, exportNow)).toContain("\n\nTool Read  ## You     : ok\n\n");
});
