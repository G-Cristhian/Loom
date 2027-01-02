// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { sessionShareParts, SESSION_SHARE_CSP } from "../src/sessions/session-export.js";
import { sharedSessionHtml, sessionHtml } from "../ui/src/sessions/session-export-html";
import { exportNow, exportSession, privateExportValues } from "./session-export-fixtures.js";

afterEach(() => vi.unstubAllEnvs());
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");

it("includes only the agent, local created date and ordered conversation turns", () => {
  const session = exportSession();
  expect(sessionShareParts(session)).toEqual({
    agentName: "Ada",
    date: "2026-01-02",
    messages: [
      { role: "user", heading: "You", text: session.messages[0].text },
      { role: "agent", heading: "Ada", text: session.messages[1].text },
      { role: "agent", heading: "Ada (failed)", text: session.messages[4].text },
    ],
  });
});
it.each([
  ["America/Los_Angeles", "2025-12-31"],
  ["Asia/Tokyo", "2026-01-01"],
])("uses the created date in %s", (timezone, date) => {
  vi.stubEnv("TZ", timezone);
  const session = exportSession();
  session.createdAt = "2026-01-01T01:30:00.000Z";
  expect(sessionShareParts(session).date).toBe(date);
  expect(parse(sharedSessionHtml(session)).title).toBe(`Ada - ${date}`);
});
it("renders the minimal document with a plain hyphen title and the existing styles", () => {
  const html = sharedSessionHtml(exportSession());
  const doc = parse(html);
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(doc.title).toBe("Ada - 2026-01-02");
  expect([...doc.body.children].map((node) => node.tagName)).toEqual([
    "H1",
    "P",
    "HR",
    "SECTION",
    "SECTION",
    "SECTION",
  ]);
  expect(doc.querySelector("h1")?.textContent).toBe("Ada");
  expect(doc.querySelector("body > p")?.textContent).toBe("2026-01-02");
  expect([...doc.querySelectorAll("section > h2")].map((node) => node.textContent)).toEqual([
    "You",
    "Ada",
    "Ada (failed)",
  ]);
  expect(doc.querySelector("style")?.textContent).toBe(
    parse(sessionHtml(exportSession(), exportNow)).querySelector("style")?.textContent,
  );
  expect(doc.querySelector("section p")?.textContent).toBe("Hello\n  keep this spacing");
  expect(doc.querySelector("h3")?.textContent).toBe("Answer");
  expect(doc.querySelector(".hljs-keyword")?.textContent).toBe("const");
  expect(doc.querySelector("section:last-child strong")?.textContent).toBe("reply");
  for (const value of [
    ...privateExportValues,
    "A conversation",
    "Memory updated.",
    "Read file",
    "Exported",
    "2026-12-21",
    "03:04:05",
  ])
    expect(html).not.toContain(value);
});
it("has the server CSP, escaped text, no scripts and no external resources", () => {
  const session = exportSession();
  const unsafe = '<script>alert("prompt")</script><img src="file:///tmp/private">';
  session.agentName = unsafe;
  session.messages[0].text = unsafe;
  session.messages[1].text +=
    "\n\n![Pixel](https://example.test/pixel)\n\n<script>alert(1)</script>\n\n[bad](javascript:alert%281%29)";
  const html = sharedSessionHtml(session);
  const doc = parse(html);
  expect(
    doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"),
  ).toBe(SESSION_SHARE_CSP);
  expect(doc.querySelector("h1")?.textContent).toBe(unsafe);
  expect(doc.querySelector("section p")?.textContent).toBe(unsafe);
  expect(
    doc.querySelector("script, link, img, iframe, object, embed, [src], [onclick], [onerror]"),
  ).toBeNull();
  expect(html).not.toContain("<script>");
  expect(doc.querySelector("style")?.textContent).not.toMatch(/url\(|@import/);
});
it("handles an empty conversation without adding metadata", () => {
  const session = exportSession();
  session.messages = [];
  expect(sessionShareParts(session).messages).toEqual([]);
  expect(parse(sharedSessionHtml(session)).body.textContent).toBe("Ada2026-01-02");
});
