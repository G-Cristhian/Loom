import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { DESKTOP_ONLY, WEB_CHANNELS } from "../src/web-channels.js";
import uiChannels from "../ui/src/lib/web-channels.json";

const allowed = Object.keys(WEB_CHANNELS);
const classified = new Set([...allowed, ...DESKTOP_ONLY]);

test("browser channel policies and UI channel map stay classified", () => {
  for (const policy of Object.values(WEB_CHANNELS)) {
    expect(("safe" in policy && policy.safe === true) || ("sanitize" in policy && typeof policy.sanitize === "function")).toBe(true);
  }
  expect(allowed.filter((channel) => (DESKTOP_ONLY as readonly string[]).includes(channel))).toEqual([]);
  const mapped = Object.entries(uiChannels).flatMap(([scope, methods]) => Object.entries(methods).map(([method, channel]) => {
    const aliases: Record<string, string> = { "workflows:continueRun": "continue", "workflows:stopRun": "stop" };
    expect(channel).toBe(`${scope}:${aliases[`${scope}:${method}`] ?? method}`);
    return channel;
  }));
  expect(mapped.length).toBe(new Set(mapped).size);
  expect([...mapped].sort()).toEqual([...classified].sort());
});

test("every storage handler is classified", () => {
  function files(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []);
  }
  const found = new Set<string>();
  for (const file of files("src")) {
    const text = readFileSync(file, "utf8");
    if (!/import(?: type)?\s*\{[^}]*\bstorageHandler\b/.test(text)) continue;
    const calls = text.matchAll(/(?:\bhandle|storageHandler\([^\n]*?\))\s*\(\s*(["'`][^"'`]*["'`])/g);
    for (const match of calls) {
      const arg = match[1];
      if (arg[0] !== "`") found.add(arg.slice(1, -1));
      else if (arg === '`${scope}:addContextFiles`' || arg === '`${scope}:removeContextFile`') {
        const method = arg.slice(arg.indexOf(":") + 1, -1);
        found.add(`agents:${method}`); found.add(`projects:${method}`);
      } else if (arg === '`agents:${action}`') {
        const loop = /for\s*\(const action of \[([^\]]+)\] as const\)/.exec(text);
        expect(loop).not.toBeNull();
        const methods = [...loop![1].matchAll(/"([^"]+)"/g)].map((item) => item[1]);
        expect(methods.length).toBeGreaterThan(0);
        for (const method of methods) found.add(`agents:${method}`);
      } else throw new Error(`Unrecognized storage channel in ${file}: ${arg}`);
    }
    // A registration must always use one of the literal forms recognized above.
    const count = [...text.matchAll(/(?:\bhandle|storageHandler\([^\n]*?\))\s*\(/g)].length;
    expect([...text.matchAll(/(?:\bhandle|storageHandler\([^\n]*?\))\s*\(\s*(["'`][^"'`]*["'`])/g)].length).toBe(count);
  }
  expect(found.size).toBeGreaterThan(0);
  expect([...found].filter((channel) => !classified.has(channel)).sort()).toEqual([]);
  expect([...classified].filter((channel) => !found.has(channel)).sort()).toEqual([]);
});

test("allows the Codex model catalog as a safe browser read", () => {
  expect(WEB_CHANNELS["codex:models"]).toBeDefined();
  expect(WEB_CHANNELS["codex:models"].browserAction).toBeUndefined();
});
