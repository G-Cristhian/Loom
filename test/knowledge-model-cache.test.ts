import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createKnowledgeModelCache } from "../src/knowledge-model-cache.js";
import { KNOWLEDGE_MODEL } from "../src/agents/knowledge-vectors.js";
import { deferred } from "./agent-fixtures.js";

let root: string, cache: ReturnType<typeof createKnowledgeModelCache>;
const key = `https://huggingface.co/${KNOWLEDGE_MODEL}/resolve/main/onnx/model_quantized.onnx`;
const modelPath = () => join(root, "models", KNOWLEDGE_MODEL);
const filePath = () => join(modelPath(), "onnx", "model_quantized.onnx");
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-model-cache-"));
  cache = createKnowledgeModelCache(join(root, "models"));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

it("publishes a complete response by rename only after the stream finishes", async () => {
  const release = deferred();
  const response = new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode("complete "));
        await release.promise;
        controller.enqueue(new TextEncoder().encode("model"));
        controller.close();
      },
    }),
    { headers: { "Content-Length": "14" } },
  );
  const writing = cache.put(key, response);
  expect(await cache.match(key)).toBeUndefined();
  await expect(fs.stat(filePath())).rejects.toMatchObject({ code: "ENOENT" });
  release.resolve();
  await writing;
  const cached = await cache.match(key);
  expect(cached).toBeInstanceOf(Response);
  expect(await cached!.text()).toBe("complete model");
  expect(cached!.headers.get("Content-Length")).toBe("14");
  expect((await fs.stat(filePath())).mode & 0o777).toBe(0o600);
  expect(await fs.readdir(join(modelPath(), "onnx"))).toEqual(["model_quantized.onnx"]);
  expect(await cache.hasModel()).toBe(true);
});
it.each([false, true])(
  "does not publish a partial stream or damage a previous file (existing: %s)",
  async (existing) => {
    if (existing) await cache.put(key, new Response("previous"));
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]));
        },
        pull(controller) {
          controller.error(new Error("fake interrupted stream"));
        },
      }),
    );
    await expect(cache.put(key, response)).rejects.toThrow("fake interrupted stream");
    if (existing) expect(await (await cache.match(key))!.text()).toBe("previous");
    else expect(await cache.match(key)).toBeUndefined();
    expect(
      (await fs.readdir(join(modelPath(), "onnx"))).filter((name) => name.startsWith(".tmp-")),
    ).toEqual([]);
  },
);
it("rejects a short stream even when it ends without an error", async () => {
  await expect(
    cache.put(key, new Response("short", { headers: { "Content-Length": "100" } })),
  ).rejects.toThrow("Incomplete");
  expect(await cache.match(key)).toBeUndefined();
});
it.each(["../escape", "%2e%2e/escape", "onnx/%2e%2e/%2e%2e/escape", "%2fescape", "a%5cb", "a%00b"])(
  "refuses an escaping or invalid key: %s",
  async (suffix) => {
    const unsafe = `https://huggingface.co/${KNOWLEDGE_MODEL}/resolve/main/${suffix}`;
    await expect(cache.put(unsafe, new Response("fake"))).rejects.toThrow(
      "Invalid model cache key",
    );
    await expect(cache.match(unsafe)).rejects.toThrow("Invalid model cache key");
  },
);
it("treats the library's local lookup as a miss and refuses writes for foreign keys", async () => {
  expect(await cache.match("/local/models/config.json")).toBeUndefined();
  await expect(cache.put("https://example.invalid/model", new Response("fake"))).rejects.toThrow(
    "Invalid model cache key",
  );
  expect(() => createKnowledgeModelCache(join(root, "elsewhere"))).toThrow(
    "Invalid model cache directory",
  );
});
it.each(["models", `models/${KNOWLEDGE_MODEL}`, `models/${KNOWLEDGE_MODEL}/onnx`])(
  "refuses symlink traversal at %s",
  async (part) => {
    const outside = join(root, "outside"),
      link = join(root, part);
    await fs.mkdir(outside);
    await fs.writeFile(join(outside, "keep"), "untouched");
    await fs.mkdir(join(link, ".."), { recursive: true });
    await fs.symlink(outside, link);
    await expect(cache.put(key, new Response("fake"))).rejects.toThrow("Invalid model cache path");
    await expect(cache.match(key)).rejects.toThrow("Invalid model cache path");
    if (part !== `models/${KNOWLEDGE_MODEL}/onnx`)
      await expect(cache.repair()).rejects.toThrow("Invalid model cache path");
    expect(await fs.readdir(outside)).toEqual(["keep"]);
  },
);
it("repairs only this model folder", async () => {
  await cache.put(key, new Response("broken"));
  const other = join(root, "models", "other-model");
  await fs.mkdir(other);
  await fs.writeFile(join(other, "keep"), "fake");
  expect(await cache.repair()).toBe(true);
  expect(await cache.hasModel()).toBe(false);
  expect(await cache.repair()).toBe(false);
  expect(await fs.readFile(join(other, "keep"), "utf8")).toBe("fake");
});

it("accepts a decompressed response whose wire content length differs", async () => {
  const jsonKey = key.replace("onnx/model_quantized.onnx", "config.json");
  await cache.put(
    jsonKey,
    new Response('{"fake":true}', {
      headers: { "Content-Encoding": "gzip", "Content-Length": "42" },
    }),
  );
  const response = (await cache.match(jsonKey))!;
  expect(await response.json()).toEqual({ fake: true });
  expect(response.headers.has("Content-Encoding")).toBe(false);
});
