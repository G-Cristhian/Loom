// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarkdownReply } from "../ui/src/sessions/markdown-reply";
import type { LinksBridge } from "../src/links-bridge.js";
import { S } from "../src/strings.js";

const open = vi.fn<LinksBridge["open"]>(async () => ({ ok: true, value: undefined }));
beforeEach(() => {
  open.mockReset();
  vi.stubGlobal("loom", { links: { open } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const reply = (text: string) => render(createElement(MarkdownReply, { text }));

it("renders headings, emphasis, lists, a GFM table and inline code", () => {
  const { container } = reply(
    [
      "# Heading one",
      "## Heading two",
      "### Heading three",
      "#### Heading four",
      "##### Heading five",
      "###### Heading six",
      "**Bold** and *italic* with `inline` and ~~removed~~.",
      "- First item\n- Second item",
      "1. First step\n2. Second step",
      "| Name | Value |\n| --- | --- |\n| Entry | 42 |",
      "- [x] Done\n- [ ] Pending",
    ].join("\n\n"),
  );
  for (let level = 1; level <= 6; level++)
    expect(screen.getByRole("heading", { level })).toBeTruthy();
  expect(screen.getByText("Bold").tagName).toBe("STRONG");
  expect(screen.getByText("italic").tagName).toBe("EM");
  expect(screen.getByText("inline").tagName).toBe("CODE");
  expect(screen.getByText("removed").tagName).toBe("DEL");
  expect(screen.getByText("First item").closest("ul")).toBeTruthy();
  expect(screen.getByText("First step").closest("ol")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(6);
  const table = screen.getByRole("table");
  expect(within(table).getByRole("columnheader", { name: "Name" })).toBeTruthy();
  expect(within(table).getByRole("cell", { name: "42" })).toBeTruthy();
  expect(table.parentElement?.className).toBe("markdown-table");
  const checks = screen.getAllByRole("checkbox") as HTMLInputElement[];
  expect(checks.map((input) => [input.checked, input.disabled])).toEqual([
    [true, true],
    [false, true],
  ]);
  expect(container.querySelector("pre")).toBeNull();
});

it("highlights an explicitly named ts fence with token spans", () => {
  const { container } = reply('```ts\nconst answer: string = "yes";\n```');
  const code = container.querySelector("pre > code")!;
  expect(code.classList.contains("hljs")).toBe(true);
  expect(code.querySelector("span.hljs-keyword")?.textContent).toBe("const");
  expect(code.querySelector("span.hljs-string")?.textContent).toBe('"yes"');
});

it.each(["unknown-language", ""])("leaves %j fences as plain code", (language) => {
  const { container } = reply("```" + language + '\nconst answer = "yes";\n```');
  const code = container.querySelector("pre > code")!;
  expect(code.textContent).toBe('const answer = "yes";\n');
  expect(code.querySelector("span")).toBeNull();
});

it("renders an unfinished fence and updates it without throwing", () => {
  const view = reply("```ts\nconst answer =");
  expect(view.container.querySelector("pre > code")?.textContent).toBe("const answer =\n");
  view.rerender(createElement(MarkdownReply, { text: '```ts\nconst answer = "yes";\n```' }));
  expect(view.container.querySelector(".hljs-string")?.textContent).toBe('"yes"');
});

it("keeps raw HTML literal without creating elements or image resources", () => {
  const create = vi.spyOn(document, "createElement");
  const text =
    'Return a Vec<String> or use <br> here.\n\n<script>alert(1)</script>\n\n<img src="https://example.com/pixel" onerror="alert(1)">\n\n<iframe src="https://example.com"></iframe>\n\n<details>\n<summary>Title</summary>\nHidden text\n</details>';
  const { container } = reply(text);
  for (const literal of [
    "<String>",
    "<br>",
    "<script>alert(1)</script>",
    "<details>\n<summary>Title</summary>\nHidden text\n</details>",
  ]) {
    expect(container.textContent).toContain(literal);
  }
  expect(container.querySelector("script, img, iframe, details, br")).toBeNull();
  expect(document.querySelector('link[rel="preload"][as="image"]')).toBeNull();
  expect(
    create.mock.calls.some(([tag]) => ["script", "img", "iframe", "details", "br"].includes(tag)),
  ).toBe(false);
});

it.each([
  ["![Description](https://example.com/pixel.png)", "Description"],
  ["![](https://example.com/pixel.png)", "https://example.com/pixel.png"],
  ["![](file:///tmp/pixel.png)", "file:///tmp/pixel.png"],
  ["![](javascript:alert%281%29)", "javascript:alert%281%29"],
  ["![Description][image]\n\n[image]: https://example.com/pixel.png", "Description"],
])("renders an image as text without creating an image: %s", (markdown, text) => {
  const create = vi.spyOn(document, "createElement");
  const { container } = reply(markdown);
  expect(screen.getByText(text)).toBeTruthy();
  expect(container.querySelector("img, a")).toBeNull();
  expect(document.querySelector('link[rel="preload"][as="image"]')).toBeNull();
  expect(create.mock.calls.some(([tag]) => String(tag) === "img")).toBe(false);
});

it.each([
  "javascript:alert%281%29",
  "file:///tmp/fixture",
  "mailto:person@example.com",
  "custom:open",
  "/relative",
  "relative",
  "//example.com",
  "#section",
  "https://user:pw@host",
  "https://user@host",
  "https://:pw@host",
  "https://example.com/" + "x".repeat(2030),
])("renders %s as text, never as a clickable link", (url) => {
  reply(`[Label](${url})`);
  expect(screen.getByText("Label")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(open).not.toHaveBeenCalled();
});

it.each(["http://example.com/docs", "https://example.com/docs?q=one#section"])(
  "shows the real href and opens %s through preload",
  (url) => {
    reply(`[Documentation](${url})`);
    const link = screen.getByRole("link", { name: "Documentation" });
    expect(link.getAttribute("href")).toBe(url);
    expect(link.getAttribute("rel")).toBe("noreferrer");
    const event = createEvent.click(link, { bubbles: true, cancelable: true });
    fireEvent(link, event);
    expect(event.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith(url);
  },
);

it("routes a middle click through preload and prevents auxiliary navigation", () => {
  reply("[Documentation](https://example.com/docs)");
  const link = screen.getByRole("link");
  const event = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  fireEvent(link, event);
  expect(event.defaultPrevented).toBe(true);
  expect(open).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
  fireEvent(link, new MouseEvent("auxclick", { button: 2, bubbles: true, cancelable: true }));
  expect(open).toHaveBeenCalledOnce();
});

it("prevents Enter navigation and opens once for a keyboard activation", async () => {
  reply("[Documentation](https://example.com/docs)");
  const link = screen.getByRole("link");
  link.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(open).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
});

it("renders GFM autolinks through the same safe link component", () => {
  reply("https://example.com/docs");
  fireEvent.click(screen.getByRole("link"));
  expect(open).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
});

it.each(["rejected", "error"])("catches a %s open and allows retry", async (failure) => {
  if (failure === "rejected") open.mockRejectedValueOnce(new Error("private failure"));
  else open.mockResolvedValueOnce({ ok: false, code: "storage" });
  reply("[Documentation](https://example.com/docs)");
  fireEvent.click(screen.getByRole("link"));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", S.sessions.linkError);
  fireEvent.click(screen.getByRole("link"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(open).toHaveBeenCalledTimes(2);
});

it("opens browser links in a new tab without the desktop bridge", () => {
  vi.stubGlobal("loom", { isWebBrowser: true, links: { open } });
  const browserOpen = vi.spyOn(window, "open").mockImplementation(() => null);
  reply("[Documentation](https://example.com/docs)");
  fireEvent.click(screen.getByRole("link"));
  expect(browserOpen).toHaveBeenCalledWith(
    "https://example.com/docs",
    "_blank",
    "noopener,noreferrer",
  );
  expect(open).not.toHaveBeenCalled();
});
