import { expect, it } from "vitest";
import { ipcFixture } from "./agent-fixtures.js";

it.each([
  ["http://example.com", "http://example.com/"],
  [
    "HTTPS://EXAMPLE.COM:443/docs?q=hello%20world#section",
    "https://example.com/docs?q=hello%20world#section",
  ],
  ["https://example.com/" + "x".repeat(2028), "https://example.com/" + "x".repeat(2028)],
])("opens a validated URL using its parsed href: %s", async (input, href) => {
  const f = ipcFixture({ links: true });
  expect([...f.handlers.keys()]).toEqual(["links:open"]);
  expect(await f.invoke("links:open", input)).toEqual({ ok: true, value: undefined });
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(href);
});

it.each([
  "javascript:alert(1)",
  "file:///tmp/fixture",
  "mailto:person@example.com",
  "loom:open",
  "ftp://example.com",
  "/relative",
  "relative",
  "//example.com",
  "",
  "https://",
  "not a URL",
  "https://user@example.com",
  "https://:password@example.com",
  "https://user:password@example.com",
  "https://example.com/" + "x".repeat(2029),
  undefined,
  null,
  1,
  true,
  {},
  [],
])("rejects an invalid link without opening it: %j", async (input) => {
  const f = ipcFixture({ links: true });
  expect(await f.invoke("links:open", input)).toEqual({ ok: false, code: "invalid" });
  expect(f.external.openExternal).not.toHaveBeenCalled();
});

it("rejects missing and extra arguments", async () => {
  const f = ipcFixture({ links: true });
  expect(await f.invoke("links:open")).toEqual({ ok: false, code: "invalid" });
  expect(await f.invoke("links:open", "https://example.com", "extra")).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(f.external.openExternal).not.toHaveBeenCalled();
});

it.each(["unknown", "subframe", "missing", "destroyed"])("rejects %s senders", async (kind) => {
  const f = ipcFixture({ links: true });
  if (kind === "unknown") Object.assign(f.event, { sender: {} });
  if (kind === "subframe") Object.assign(f.event, { senderFrame: { ...f.frame } });
  if (kind === "missing") Object.assign(f.event, { senderFrame: null });
  if (kind === "destroyed") f.contents.isDestroyed.mockReturnValue(true);
  expect(await f.invoke("links:open", "https://example.com")).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(f.external.openExternal).not.toHaveBeenCalled();
});

it("returns a safe error when opening fails", async () => {
  const f = ipcFixture({ links: true });
  f.external.openExternal.mockRejectedValueOnce(new Error("private failure"));
  expect(await f.invoke("links:open", "https://example.com")).toEqual({
    ok: false,
    code: "storage",
  });
});

it("opens the local session share URL through the existing policy", async () => {
  const f = ipcFixture({ links: true });
  const url = `http://127.0.0.1:8765/s/${"a".repeat(43)}`;
  expect(await f.invoke("links:open", url)).toEqual({ ok: true, value: undefined });
  expect(f.external.openExternal).toHaveBeenCalledExactlyOnceWith(url);
});
