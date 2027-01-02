// @vitest-environment jsdom
import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { sessionHtml } from "../ui/src/sessions/session-export-html";
import { exportNow, exportSession, privateExportValues } from "./session-export-fixtures.js";

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

it("preserves the exact HTML bytes for a fixed session and export time", () => {
  expect(createHash("sha256").update(sessionHtml(exportSession(), exportNow)).digest("hex")).toBe(
    "c9789c9dbf41b3e5cc5bfd0cba3d8b38bd22e3e00afc9ebf0722dad3c41a03b9",
  );
});

it("creates a complete self-contained document with inline print styles and CSP", () => {
  const html = sessionHtml(exportSession(), exportNow);
  const doc = parse(html);
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(doc.querySelector('meta[charset="utf-8"]')).toBeTruthy();
  expect(
    doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"),
  ).toBe("default-src 'none'; style-src 'unsafe-inline'");
  expect(doc.title).toBe("A conversation");
  expect(doc.querySelector('meta[name="viewport"]')?.getAttribute("content")).toBe(
    "width=device-width, initial-scale=1",
  );
  expect(doc.querySelectorAll("style")).toHaveLength(1);
  expect(doc.querySelector("style")?.textContent).toContain("@media print");
  expect(doc.querySelector("style")?.textContent).toContain("white-space: pre-wrap");
  expect(doc.querySelector("style")?.textContent).not.toMatch(/url\(|@import/);
  expect(doc.querySelector("script, link, img, iframe, object, embed")).toBeNull();
});
it("shares the metadata and message order, and omits internal and tool details", () => {
  const html = sessionHtml(exportSession(), exportNow);
  const doc = parse(html);
  expect(doc.querySelector(".metadata")?.textContent).toBe(
    "Agent: AdaStarted: 2026-01-02 03:04:05Exported: 2026-12-21 15:04:05",
  );
  expect([...doc.querySelectorAll("body > section > h2")].map((node) => node.textContent)).toEqual([
    "You",
    "Ada",
    "Ada (failed)",
  ]);
  expect([...doc.body.children].slice(3).map((node) => node.tagName)).toEqual([
    "SECTION",
    "SECTION",
    "P",
    "P",
    "SECTION",
  ]);
  expect(doc.querySelector("em")?.textContent).toBe("Memory updated.");
  expect(doc.body.textContent).toContain("Tool Read file: ok");
  for (const value of privateExportValues) expect(html).not.toContain(value);
});
it("escapes titles, names, prompts, notices and tool names as text", () => {
  const session = exportSession();
  const unsafe = '<script>alert("prompt")</script>&<img src="file:///tmp/private">';
  session.title = unsafe;
  session.agentName = unsafe;
  session.messages[0].text = unsafe;
  session.messages[2].text = unsafe;
  if (session.messages[3].role === "tool") session.messages[3].tool.name = unsafe;
  const html = sessionHtml(session, exportNow);
  const doc = parse(html);
  expect(doc.title).toBe(unsafe);
  expect(doc.querySelector("section p")?.textContent).toBe(unsafe);
  expect(doc.querySelector("em")?.textContent).toBe(unsafe);
  expect(html).toContain("&lt;script&gt;");
  expect(doc.querySelector("script, img, [src]")).toBeNull();
});
it("renders Markdown headings, lists, highlighted code, tables and failed replies", () => {
  const session = exportSession();
  session.messages[1].text += "\n\n| Key | Value |\n| --- | --- |\n| A | B |";
  const doc = parse(sessionHtml(session, exportNow));
  expect(doc.querySelector("h3")?.textContent).toBe("Answer");
  expect([...doc.querySelectorAll("li")].map((node) => node.textContent)).toEqual([
    "First",
    "Second",
  ]);
  expect(doc.querySelector("pre code")?.textContent).toBe("const n = 1;\n");
  expect(doc.querySelector(".hljs-keyword")?.textContent).toBe("const");
  expect(doc.querySelector("table td")?.textContent).toBe("A");
  expect(doc.querySelector("section:last-child strong")?.textContent).toBe("reply");
});
it("retains only http/https anchors with no scripts, handlers or external resources", () => {
  const session = exportSession();
  session.messages[1].text = [
    "[HTTP](http://example.test)",
    "[HTTPS](https://example.test/docs)",
    ...[
      "javascript:alert%281%29",
      "file:///tmp/private",
      "data:text/html,unsafe",
      "mailto:x@example.test",
      "/relative",
      "//example.test",
    ].map((url) => `[Unsafe](${url})`),
    "![Alt](https://example.test/image.png)",
    "![](file:///tmp/image)",
    '<script>alert(1)</script>\n\n<img src="https://example.test/pixel" onerror="alert(1)">',
  ].join("\n\n");
  const doc = parse(sessionHtml(session, exportNow));
  const links = [...doc.querySelectorAll("[href], [src]")];
  expect(links.map((link) => [link.tagName, link.getAttribute("href")])).toEqual([
    ["A", "http://example.test"],
    ["A", "https://example.test/docs"],
  ]);
  expect(doc.body.textContent).toContain("Alt");
  expect(doc.body.textContent).toContain("file:///tmp/image");
  expect(doc.body.textContent).toContain("<script>alert(1)</script>");
  expect(doc.querySelector("script, img, [onclick], [onerror], [src]")).toBeNull();
});
