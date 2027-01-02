import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ChildProcess, type execFile } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  capToolOutput,
  executeTool,
  killToolTree,
  MAX_TOOL_OUTPUT,
  TOOL_TIMEOUT_MS,
} from "../src/tools/tool-executor.js";
import type { CustomTool, ToolResult } from "../src/tools/custom-tool.js";
import { S } from "../src/strings.js";
import { deferred } from "./agent-fixtures.js";

let root: string;
const controllers: AbortController[] = [];
const work: Promise<ToolResult>[] = [];
const servers: ReturnType<typeof createServer>[] = [];
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-executor-"));
});
afterEach(async () => {
  controllers.splice(0).forEach((controller) => controller.abort());
  await Promise.allSettled(work.splice(0));
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await fs.rm(root, { recursive: true, force: true });
});
const base = { id: "fixture", name: "fixture", description: "Fixture tool" };
const controller = () => {
  const value = new AbortController();
  controllers.push(value);
  return value;
};
function run(
  tool: CustomTool | undefined,
  input?: string,
  signal = controller().signal,
  projectPath?: string,
) {
  const result = executeTool(tool, input, signal, { projectPath });
  work.push(result);
  return result;
}
async function server(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const instance = createServer(handler);
  servers.push(instance);
  await new Promise<void>((resolve) => instance.listen(0, "127.0.0.1", resolve));
  const address = instance.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  return `http://127.0.0.1:${address.port}/fixture`;
}
async function script(code: string, args: string[] = []): Promise<CustomTool> {
  const path = join(root, "fixture.cjs");
  await fs.writeFile(path, code);
  return { ...base, type: "script", path: process.execPath, args: [path, ...args] };
}

it.each(["GET", "POST", "PUT", "PATCH", "DELETE"] as const)(
  "HTTP %s uses configured headers and body rules without adding a content type",
  async (method) => {
    let received: unknown;
    const url = await server((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        received = {
          method: request.method,
          body,
          header: request.headers["x-fixture"],
          contentType: request.headers["content-type"],
        };
        response.writeHead(418);
        response.end("response body");
      });
    });
    const result = await run(
      { ...base, type: "http", url, method, headers: [{ name: "X-Fixture", value: "value" }] },
      "hello 世界",
    );
    expect(received).toEqual({
      method,
      body: ["POST", "PUT", "PATCH"].includes(method) ? "hello 世界" : "",
      header: "value",
      contentType: undefined,
    });
    expect(result).toMatchObject({ status: "ok", detail: "HTTP 418", output: "response body" });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  },
);
it("preserves a configured content type and handles empty responses", async () => {
  let contentType: unknown;
  const url = await server((request, response) => {
    contentType = request.headers["content-type"];
    response.writeHead(204);
    response.end();
  });
  expect(
    await run(
      {
        ...base,
        type: "http",
        url,
        method: "POST",
        headers: [{ name: "Content-Type", value: "application/json" }],
      },
      "{}",
    ),
  ).toMatchObject({ status: "ok", detail: "HTTP 204", output: "" });
  expect(contentType).toBe("application/json");
});
it("caps HTTP streaming at a UTF-8 boundary and cancels a continuing response", async () => {
  const closed = deferred();
  const url = await server((_request, response) => {
    response.on("close", () => closed.resolve());
    response.write("😀".repeat(MAX_TOOL_OUTPUT));
  });
  const result = await run({ ...base, type: "http", url, method: "GET", headers: [] });
  await closed.promise;
  expect(result.status).toBe("ok");
  expect(result.output.endsWith(S.tools.custom.truncated)).toBe(true);
  expect(result.output).not.toContain("�");
  expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(MAX_TOOL_OUTPUT);
});
it.each(["file:///fixture", "ftp://127.0.0.1", "data:text/plain,hello", "relative"])(
  "refuses a non-HTTP URL %s before fetching",
  async (url) => {
    const fetch = vi.spyOn(globalThis, "fetch");
    expect(await run({ ...base, type: "http", url, method: "GET", headers: [] })).toMatchObject({
      status: "refused",
      detail: S.tools.custom.details.nonHttp,
    });
    expect(fetch).not.toHaveBeenCalled();
  },
);
it("turns a network failure into a result instead of throwing", async () => {
  const url = await server((request) => request.socket.destroy());
  expect(await run({ ...base, type: "http", url, method: "GET", headers: [] })).toMatchObject({
    status: "failed",
    detail: S.tools.custom.details.network,
  });
});
it.each([false, true])(
  "aborts an HTTP request while waiting for its body, timeout=%s",
  async (timeout) => {
    const reached = deferred();
    const closed = deferred();
    const url = await server((_request, response) => {
      response.on("close", () => closed.resolve());
      response.write("partial");
      reached.resolve();
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const abort = controller();
    const result = run(
      { ...base, type: "http", url, method: "GET", headers: [] },
      undefined,
      abort.signal,
    );
    await reached.promise;
    if (timeout) await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
    else abort.abort();
    expect(await result).toMatchObject({
      status: timeout ? "timeout" : "failed",
      detail: timeout ? S.tools.custom.details.timeout : "Stopped",
    });
    vi.useRealTimers();
    await closed.promise;
  },
);

it("spawns directly with literal args, sends stdin, labels stderr and returns nonzero exit codes as ok", async () => {
  const tool = await script(
    'let input=""; process.stdin.on("data", c => input += c); process.stdin.on("end", () => { process.stdout.write(JSON.stringify({args: process.argv.slice(2), input, env: process.env.PATH})); process.stderr.write("diagnostic"); process.exitCode=7; });',
    ["space value", "$(echo unsafe)", "; literal"],
  );
  const result = await run(tool, "stdin value");
  expect(result).toMatchObject({ status: "ok", detail: "Exit code 7" });
  const [out, error] = result.output.split(S.tools.custom.stderr);
  expect(JSON.parse(out)).toEqual({
    args: ["space value", "$(echo unsafe)", "; literal"],
    input: "stdin value",
    env: process.env.PATH,
  });
  expect(error).toBe("diagnostic");
});
it("closes stdin immediately without input and tolerates a script that closes stdin itself", async () => {
  let tool = await script(
    'process.stdin.on("end", () => process.stdout.write("closed")); process.stdin.resume();',
  );
  expect(await run(tool)).toMatchObject({ status: "ok", detail: "Exit code 0", output: "closed" });
  tool = await script('process.stdin.destroy(); process.stdout.write("done");');
  expect((await run(tool, "input".repeat(4000))).status).toBe("ok");
});
it("caps combined stdout and stderr with one truncation note", async () => {
  const tool = await script(
    `process.stdout.write("界".repeat(${MAX_TOOL_OUTPUT})); process.stderr.write("stderr".repeat(${MAX_TOOL_OUTPUT}));`,
  );
  const result = await run(tool);
  expect(result.status).toBe("ok");
  expect(result.output.endsWith(S.tools.custom.truncated)).toBe(true);
  expect(result.output.split(S.tools.custom.truncated)).toHaveLength(2);
  expect(result.output).not.toContain("�");
  expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(MAX_TOOL_OUTPUT);
});
it.each(["sudo", "sudoedit", "doas", "pkexec", "su", "runas"])(
  "refuses %s as an executable base name or argument",
  async (name) => {
    for (const path of [join(root, name), join(root, name.toUpperCase() + ".EXE")]) {
      await fs.writeFile(path, "fixture");
      expect(await run({ ...base, type: "script", path, args: [] })).toMatchObject({
        status: "refused",
        detail: S.tools.custom.details.elevation,
      });
    }
    for (const arg of [name, name.toUpperCase()])
      expect(
        await run({ ...base, type: "script", path: process.execPath, args: [arg] }),
      ).toMatchObject({ status: "refused", detail: S.tools.custom.details.elevation });
  },
);
it("reports a missing executable clearly", async () => {
  expect(
    await run({ ...base, type: "script", path: join(root, "missing"), args: [] }),
  ).toMatchObject({ status: "failed", detail: "File not found" });
});
it.skipIf(process.platform === "win32")(
  "reports a non-executable file (POSIX execute bits are unavailable on Windows)",
  async () => {
    const path = join(root, "not-executable");
    await fs.writeFile(path, "#!/bin/sh\nexit 0\n", { mode: 0o600 });
    expect(await run({ ...base, type: "script", path, args: [] })).toMatchObject({
      status: "failed",
      detail: "File is not executable",
    });
  },
);
it("chooses an existing project folder, otherwise the executable's folder", async () => {
  const tool = await script("process.stdout.write(process.cwd());");
  expect((await run(tool)).output).toBe(dirname(process.execPath));
  expect((await run(tool, undefined, controller().signal, root)).output).toBe(root);
  for (const path of [join(root, "missing"), join(root, "fixture.cjs"), "relative"])
    expect((await run(tool, undefined, controller().signal, path)).output).toBe(
      dirname(process.execPath),
    );
});
it.skipIf(process.platform === "win32")(
  "runs an executable shebang script from its own folder (POSIX shebang execution)",
  async () => {
    const path = join(root, "fixture.sh");
    await fs.writeFile(path, "#!/bin/sh\npwd\n", { mode: 0o700 });
    expect((await run({ ...base, type: "script", path, args: [] })).output.trim()).toBe(root);
  },
);
it.each([false, true])("kills a script on stop or timeout, timeout=%s", async (timeout) => {
  const ready = join(root, "ready");
  const tool = await script(
    `require("node:fs").writeFileSync(${JSON.stringify(ready)}, "ready"); setInterval(() => {}, 1000);`,
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const abort = controller();
  const result = run(tool, undefined, abort.signal);
  await vi.waitFor(async () => expect(await fs.readFile(ready, "utf8")).toBe("ready"));
  if (timeout) await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
  else abort.abort();
  expect(await result).toMatchObject({
    status: timeout ? "timeout" : "failed",
    detail: timeout ? S.tools.custom.details.timeout : "Stopped",
  });
});
it.skipIf(process.platform === "win32")(
  "timeout kills descendants in the POSIX process group (Windows tree kill is checked separately)",
  async () => {
    const marker = join(root, "ticks");
    const descendant = `const fs=require("node:fs"); setInterval(() => fs.appendFileSync(${JSON.stringify(marker)}, "."), 20);`;
    const tool = await script(
      `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(descendant)}], {stdio:"ignore"}); setInterval(() => {}, 1000);`,
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const result = run(tool);
    await vi.waitFor(async () => expect((await fs.stat(marker)).size).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
    expect((await result).status).toBe("timeout");
    vi.useRealTimers();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const size = (await fs.stat(marker)).size;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await fs.stat(marker)).size).toBe(size);
  },
);
it("uses taskkill /T /F on Windows without a shell and falls back if it fails", async () => {
  const child = { pid: 1234, kill: vi.fn(() => true) };
  const execute = vi.fn((...args: unknown[]) => {
    (args.at(-1) as (error: Error | null) => void)(null);
    return new ChildProcess();
  }) as unknown as typeof execFile;
  await killToolTree(child, "win32", vi.fn(), execute);
  expect(execute).toHaveBeenCalledWith(
    "taskkill",
    ["/PID", "1234", "/T", "/F"],
    expect.objectContaining({ shell: false, windowsHide: true }),
    expect.any(Function),
  );
  expect(child.kill).not.toHaveBeenCalled();
  vi.mocked(execute).mockImplementationOnce((...args: unknown[]) => {
    (args.at(-1) as (error: Error | null) => void)(new Error("gone"));
    return new ChildProcess();
  });
  await killToolTree(child, "win32", vi.fn(), execute);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
});
it("falls back to child.kill when the POSIX group is gone", async () => {
  const child = { pid: 1234, kill: vi.fn(() => true) };
  const kill = vi.fn(() => {
    throw new Error("gone");
  });
  await killToolTree(child, "linux", kill);
  expect(kill).toHaveBeenCalledWith(-1234, "SIGKILL");
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
});

it.each(["hello 世界", "", "a".repeat(MAX_TOOL_OUTPUT), "😀".repeat(MAX_TOOL_OUTPUT)])(
  "reads a bounded text file %#",
  async (text) => {
    const path = join(root, "text.txt");
    await fs.writeFile(path, text);
    const result = await run({ ...base, type: "file", path }, "ignored input");
    expect(result.status).toBe("ok");
    if (Buffer.byteLength(text) <= MAX_TOOL_OUTPUT) expect(result.output).toBe(text);
    else {
      expect(result.output.endsWith(S.tools.custom.truncated)).toBe(true);
      expect(result.output).not.toContain("�");
    }
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(MAX_TOOL_OUTPUT);
  },
);
it("reports missing files and refuses directories and binary content within the first 8 KiB", async () => {
  expect(await run({ ...base, type: "file", path: join(root, "missing") })).toMatchObject({
    status: "failed",
    detail: "File not found",
  });
  expect(await run({ ...base, type: "file", path: root })).toMatchObject({
    status: "refused",
    detail: S.tools.custom.details.unreadable,
  });
  const path = join(root, "binary");
  await fs.writeFile(path, Buffer.concat([Buffer.alloc(8191, 65), Buffer.from([0])]));
  expect(await run({ ...base, type: "file", path })).toMatchObject({
    status: "refused",
    detail: "Not a text file",
  });
  await fs.writeFile(path, Buffer.concat([Buffer.alloc(8192, 65), Buffer.from([0])]));
  expect((await run({ ...base, type: "file", path })).status).toBe("ok");
});
it("refuses unknown names and does no work with an already aborted signal", async () => {
  expect(await run(undefined)).toMatchObject({
    status: "refused",
    detail: "Unknown tool",
    output: "",
  });
  const abort = controller();
  abort.abort();
  expect(
    await run(await script('process.stdout.write("never");'), undefined, abort.signal),
  ).toMatchObject({ status: "failed", detail: "Stopped", output: "" });
});
it("keeps replacement text for invalid UTF-8 within the byte cap", () => {
  const output = capToolOutput(Buffer.alloc(MAX_TOOL_OUTPUT, 255));
  expect(Buffer.byteLength(output)).toBeLessThanOrEqual(MAX_TOOL_OUTPUT);
  expect(output.endsWith(S.tools.custom.truncated)).toBe(true);
});

it("stops HTTP reading once bytes exceed the cap even when the server leaves the stream open", async () => {
  const closed = deferred();
  const url = await server((_request, response) => {
    response.on("close", () => closed.resolve());
    response.write("x".repeat(MAX_TOOL_OUTPUT + 1));
  });
  expect(await run({ ...base, type: "http", url, method: "GET", headers: [] })).toMatchObject({
    status: "ok",
    detail: "HTTP 200",
  });
  await closed.promise;
});
it("stops an HTTP request before any response headers arrive", async () => {
  const reached = deferred();
  const url = await server(() => reached.resolve());
  const abort = controller();
  const result = run(
    { ...base, type: "http", url, method: "GET", headers: [] },
    undefined,
    abort.signal,
  );
  await reached.promise;
  abort.abort();
  expect(await result).toMatchObject({ status: "failed", detail: "Stopped", output: "" });
});
it("preserves a declared HTTP body that fits exactly at the output cap", async () => {
  const text = "x".repeat(MAX_TOOL_OUTPUT);
  const url = await server((_request, response) => {
    response.setHeader("Content-Length", Buffer.byteLength(text));
    response.end(text);
  });
  expect((await run({ ...base, type: "http", url, method: "GET", headers: [] })).output).toBe(text);
});
it("times out a stalled file stat and does not open the file if the stat completes later", async () => {
  const path = join(root, "late-file");
  await fs.writeFile(path, "late");
  const info = await fs.stat(path);
  const pending = deferred<typeof info>();
  vi.spyOn(fs, "stat").mockImplementationOnce(() => pending.promise);
  const open = vi.spyOn(fs, "open");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const result = run({ ...base, type: "file", path });
  await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT_MS);
  expect(await result).toMatchObject({ status: "timeout", detail: S.tools.custom.details.timeout });
  pending.resolve(info);
  await Promise.resolve();
  await Promise.resolve();
  expect(open).not.toHaveBeenCalled();
});

it("returns redirect location without forwarding custom headers to a second local server", async () => {
  const received = vi.fn((_request: IncomingMessage, response: ServerResponse) =>
    response.end("leaked"),
  );
  const destination = await server(received);
  const url = await server((_request, response) => {
    response.writeHead(302, { Location: destination });
    response.end("Redirect body");
  });
  expect(
    await run({
      ...base,
      type: "http",
      url,
      method: "GET",
      headers: [{ name: "X-Private", value: "fixture-only" }],
    }),
  ).toMatchObject({
    status: "ok",
    detail: "HTTP 302",
    output: S.tools.custom.location(destination) + "Redirect body",
  });
  expect(received).not.toHaveBeenCalled();
});
it.each([MAX_TOOL_OUTPUT, MAX_TOOL_OUTPUT + 1])(
  "tracks chunked HTTP bytes without Content-Length at %i bytes",
  async (length) => {
    const url = await server((_request, response) => {
      response.write("x".repeat(MAX_TOOL_OUTPUT));
      response.end("x".repeat(length - MAX_TOOL_OUTPUT));
    });
    const result = await run({ ...base, type: "http", url, method: "GET", headers: [] });
    expect(result.status).toBe("ok");
    expect(result.output.endsWith(S.tools.custom.truncated)).toBe(length > MAX_TOOL_OUTPUT);
    if (length === MAX_TOOL_OUTPUT) expect(result.output).toBe("x".repeat(length));
  },
);
it.each([MAX_TOOL_OUTPUT, MAX_TOOL_OUTPUT + 1])(
  "tracks script output at %i bytes without false truncation",
  async (length) => {
    const result = await run(await script(`process.stdout.write("x".repeat(${length}));`));
    expect(result.status).toBe("ok");
    expect(result.output.endsWith(S.tools.custom.truncated)).toBe(length > MAX_TOOL_OUTPUT);
    if (length === MAX_TOOL_OUTPUT) expect(result.output).toBe("x".repeat(length));
  },
);
it.each(["sudo", "sudoedit"])(
  "refuses a symlink resolving to %s without spawning it",
  async (name) => {
    const target = join(root, name);
    const path = join(root, "innocent");
    const marker = join(root, "spawned");
    await fs.writeFile(target, `#!/bin/sh\ntouch '${marker}'\n`, { mode: 0o700 });
    await fs.symlink(target, path);
    expect(await run({ ...base, type: "script", path, args: [] })).toMatchObject({
      status: "refused",
      detail: S.tools.custom.details.elevation,
    });
    expect(await fs.stat(marker).catch(() => undefined)).toBeUndefined();
  },
);
it.each([".bat", ".cmd", ".BAT", ".CMD"])(
  "refuses Windows %s files before resolving or spawning",
  async (extension) => {
    const realpath = vi.spyOn(fs, "realpath");
    expect(
      await executeTool(
        { ...base, type: "script", path: join(root, "fixture" + extension), args: [] },
        undefined,
        controller().signal,
        { platform: "win32" },
      ),
    ).toMatchObject({ status: "refused", detail: S.tools.custom.details.batch });
    expect(realpath).not.toHaveBeenCalled();
  },
);
it("preserves an exactly 64 KiB decoded HTTP body with Content-Encoding", async () => {
  const text = "x".repeat(MAX_TOOL_OUTPUT);
  const body = gzipSync(text);
  const url = await server((_request, response) => {
    response.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": body.length });
    response.end(body);
  });
  expect((await run({ ...base, type: "http", url, method: "GET", headers: [] })).output).toBe(text);
});
it("refuses a Windows script symlink resolving to a batch file", async () => {
  const target = join(root, "fixture.cmd");
  const path = join(root, "alias");
  await fs.writeFile(target, "fixture");
  await fs.symlink(target, path);
  expect(
    await executeTool({ ...base, type: "script", path, args: [] }, undefined, controller().signal, {
      platform: "win32",
    }),
  ).toMatchObject({ status: "refused", detail: S.tools.custom.details.batch });
});
