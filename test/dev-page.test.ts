import { expect, it } from "vitest";
import { devPageUrl, isSamePage } from "../src/dev-page.js";
import { allowAudioPermission } from "../src/media-permission.js";

const dev = "http://127.0.0.1:5189/index.html";

it("uses the live-reload page only in an unpackaged app on loopback", () => {
  expect(devPageUrl(false, dev)?.href).toBe(dev);
  expect(devPageUrl(true, dev)).toBeUndefined();
  for (const value of [
    undefined,
    "",
    "nope",
    "http://example.com/",
    "http://127.0.0.1.example.com/",
    "https://127.0.0.1/",
    "file:///tmp/index.html",
  ]) {
    expect(devPageUrl(false, value)).toBeUndefined();
  }
});

it("allows reloading the live-reload page but not leaving it", () => {
  const page = new URL(dev);
  expect(isSamePage(page, `${dev}?theme=dark#/agents`)).toBe(true);
  for (const target of [
    "http://127.0.0.1:5189/other.html",
    "http://127.0.0.1:5190/index.html",
    "https://example.com/index.html",
    "nope",
  ]) {
    expect(isSamePage(page, target)).toBe(false);
  }
});

it("allows audio for the exact live-reload page only", () => {
  const contents = {};
  const ask = (requestingUrl: string, requestingOrigin?: string) =>
    allowAudioPermission({
      mainContents: contents,
      contents,
      permission: "media",
      pageUrl: dev,
      mediaTypes: ["audio"],
      requestingUrl,
      requestingOrigin,
    });
  expect(ask(`${dev}?theme=light`, "http://127.0.0.1:5189/")).toBe(true);
  expect(ask("http://127.0.0.1:5190/index.html")).toBe(false);
  expect(ask(dev, "https://example.com")).toBe(false);
});
