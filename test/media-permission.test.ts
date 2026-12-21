import { expect, it } from "vitest";
import { allowAudioPermission } from "../src/media-permission.js";

const mainContents = {};
const base = {
  mainContents, contents: mainContents, permission: "media", pageUrl: "file:///opt/loom/ui/index.html",
  requestingUrl: "file:///opt/loom/ui/index.html?theme=light#/sessions/new", requestingOrigin: "file://", mediaTypes: ["audio"],
};

it("allows only audio from the main Loom file page, including its theme and route", () => {
  expect(allowAudioPermission(base)).toBe(true);
  expect(allowAudioPermission({ ...base, requestingOrigin: undefined })).toBe(true);
  expect(allowAudioPermission({ ...base, requestingOrigin: base.pageUrl })).toBe(true);
});
it.each([
  { name: "video", mediaTypes: ["video"] },
  { name: "audio and video", mediaTypes: ["audio", "video"] },
  { name: "duplicate audio", mediaTypes: ["audio", "audio"] },
  { name: "empty media", mediaTypes: [] },
  { name: "missing media", mediaTypes: undefined },
  { name: "unknown media", mediaTypes: ["unknown"] },
  { name: "other contents", contents: {} },
  { name: "missing contents", contents: null },
  { name: "notifications", permission: "notifications" },
  { name: "display capture", permission: "display-capture" },
  { name: "geolocation", permission: "geolocation" },
  { name: "different file", requestingUrl: "file:///tmp/other.html" },
  { name: "remote file host", requestingUrl: "file://example.com/opt/loom/ui/index.html" },
  { name: "different origin", requestingOrigin: "https://example.com" },
  { name: "different file origin", requestingOrigin: "file:///tmp/other.html" },
  { name: "opaque origin", requestingOrigin: "null" },
  { name: "missing document", requestingUrl: undefined },
  { name: "file origin without document", requestingUrl: "file://" },
  { name: "invalid URL", requestingUrl: "broken" },
  { name: "invalid origin", requestingOrigin: "broken" },
  { name: "invalid page", pageUrl: "broken" },
])("denies $name", (overrides) => {
  expect(allowAudioPermission({ ...base, ...overrides })).toBe(false);
});
it("matches a configured HTTP dev server by origin without granting any other host or port", () => {
  const dev = { ...base, pageUrl: "http://localhost:5173/", requestingUrl: "http://localhost:5173/?theme=dark#/sessions/new", requestingOrigin: "http://localhost:5173" };
  expect(allowAudioPermission(dev)).toBe(true);
  for (const origin of ["http://localhost:5174", "https://localhost:5173", "http://127.0.0.1:5173", "http://localhost:5173.example.com", "https://example.com"]) {
    expect(allowAudioPermission({ ...dev, requestingOrigin: origin })).toBe(false);
    expect(allowAudioPermission({ ...dev, requestingUrl: origin })).toBe(false);
  }
  expect(allowAudioPermission({ ...dev, contents: {} })).toBe(false);
  expect(allowAudioPermission({ ...dev, mediaTypes: ["audio", "video"] })).toBe(false);
});
it("denies non-page protocols even when their opaque origins match", () => {
  const url = "data:text/html,hello";
  expect(allowAudioPermission({ ...base, pageUrl: url, requestingUrl: url, requestingOrigin: url })).toBe(false);
});
