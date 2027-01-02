import fs from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { geminiFixture } from "./cli-fixtures.js";
import { GEMINI_KEY_ACCOUNT } from "../src/gemini-key.js";

const fakeKey = "test-key-123";
afterEach(() => vi.restoreAllMocks());

it("detects Gemini through the shared lookup without executing it", async () => {
  const f = geminiFixture();
  expect(f.cli.detected()).toBe("/fake/bin/gemini");
  expect(f.onPath).toHaveBeenCalledWith("gemini", f.env);
  expect(await f.cli.status()).toEqual({ installed: true, ready: false });
  await f.key.save(fakeKey);
  expect(await f.cli.status()).toEqual({ installed: true, ready: true });
  f.onPath.mockReturnValue(undefined);
  expect(await f.cli.status()).toEqual({ installed: false, ready: true });
  expect(await f.cli.resolve()).toBeUndefined();
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

it("uses a live override and refuses invalid or blocked overrides without falling back", async () => {
  let override: string | null | undefined;
  const f = geminiFixture(() => override);
  await f.key.save(fakeKey);
  const command = join(f.home, "fixture.exe");
  await fs.writeFile(command, "fake", { mode: 0o700 });
  override = command;
  expect(await f.cli.resolve()).toMatchObject({ command });
  expect(f.onPath).not.toHaveBeenCalled();
  for (override of [join(f.home, "missing"), f.home, "relative", "", null]) {
    expect(await f.cli.status()).toEqual({ installed: false, ready: true });
    expect(await f.cli.resolve()).toBeUndefined();
  }
  expect(f.onPath).not.toHaveBeenCalled();
  override = undefined;
  expect(await f.cli.resolve()).toMatchObject({ command: "/fake/bin/gemini" });
});

it("strips inherited provider settings and foreign tokens before injecting only Loom's Gemini environment", async () => {
  const f = geminiFixture();
  const names = [
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_GEMINI_BASE_URL",
    "GOOGLE_VERTEX_BASE_URL",
    "GEMINI_SYSTEM_MD",
    "GEMINI_MODEL",
    "GEMINI_CLI_HOME",
    "GEMINI_CLI_SYSTEM_SETTINGS_PATH",
    "GEMINI_CLI_TRUST_WORKSPACE",
    "GEMINI_TELEMETRY_ENABLED",
    "GOOGLE_UNKNOWN",
    "GEMINI_UNKNOWN",
    "gemini_api_key",
    "google_api_key",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
  ];
  for (const name of names) f.env[name] = "test-inherited-value";
  f.env.GEMINI_CLI_TRUST_WORKSPACE = "true";
  const inherited = { ...f.env };
  await f.key.save(fakeKey);
  const resolved = await f.cli.resolve();
  expect(resolved && "env" in resolved).toBe(true);
  if (!resolved || !("env" in resolved)) throw new Error("Expected a resolved CLI");
  const added = {
    GEMINI_API_KEY: fakeKey,
    GEMINI_CLI_HOME: f.cliHome,
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(f.cliHome, "loom-system-settings.json"),
    GEMINI_CLI_TRUST_WORKSPACE: "false",
  };
  expect(resolved.env).toMatchObject({
    ...added,
    KEEP: "kept",
    PATH: expect.stringContaining("/fake/bin"),
  });
  for (const name of names.filter((name) => !(name in added)))
    expect(resolved.env).not.toHaveProperty(name);
  expect(f.env).toEqual(inherited);
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.start).not.toHaveBeenCalled();
});

it("atomically pins the exact read-only settings before every resolve, without a key in the file", async () => {
  const f = geminiFixture();
  await f.key.save(fakeKey);
  const path = join(f.cliHome, "loom-system-settings.json");
  await fs.mkdir(f.cliHome, { mode: 0o755 });
  await fs.writeFile(path, "previous settings", { mode: 0o644 });
  const rename = fs.rename.bind(fs);
  const spy = vi.spyOn(fs, "rename").mockImplementationOnce(async (temporary, destination) => {
    expect(destination).toBe(path);
    expect(await fs.readFile(path, "utf8")).toBe("previous settings");
    expect(String(temporary)).toContain(join(f.cliHome, ".tmp-loom-system-settings-"));
    expect(await fs.readFile(temporary, "utf8")).not.toContain(fakeKey);
    if (process.platform !== "win32") expect((await fs.stat(temporary)).mode & 0o777).toBe(0o600);
    await rename(temporary, destination);
  });
  await f.cli.resolve();
  const content = await fs.readFile(path, "utf8");
  expect(JSON.parse(content)).toEqual({
    general: { plan: { enabled: true }, checkpointing: { enabled: false } },
    security: {
      auth: { selectedType: "gemini-api-key", enforcedType: "gemini-api-key" },
      folderTrust: { enabled: true },
    },
    admin: {
      secureModeEnabled: true,
      extensions: { enabled: false },
      mcp: { enabled: false },
      skills: { enabled: false },
    },
    tools: {
      core: ["read_file", "read_many_files", "glob", "grep_search", "list_directory"],
      exclude: [
        "run_shell_command",
        "write_file",
        "replace",
        "web_fetch",
        "google_web_search",
        "save_memory",
        "invoke_agent",
        "exit_plan_mode",
      ],
    },
    advanced: {
      excludedEnvVars: [
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_GEMINI_BASE_URL",
        "GOOGLE_VERTEX_BASE_URL",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_CLOUD_PROJECT_ID",
        "GOOGLE_CLOUD_LOCATION",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "GEMINI_CLI_TRUST_WORKSPACE",
        "GEMINI_CLI_SYSTEM_SETTINGS_PATH",
        "GEMINI_CLI_HOME",
        "GEMINI_SYSTEM_MD",
        "DEBUG",
        "DEBUG_MODE",
      ],
    },
  });
  expect(content).not.toContain(fakeKey);
  if (process.platform !== "win32") {
    expect((await fs.stat(f.cliHome)).mode & 0o777).toBe(0o700);
    expect((await fs.stat(path)).mode & 0o777).toBe(0o600);
  }
  await fs.writeFile(path, "changed settings");
  await f.cli.resolve();
  expect(await fs.readFile(path, "utf8")).toBe(content);
  expect(spy).toHaveBeenCalledTimes(2);
  expect(await fs.readdir(f.cliHome)).toEqual(["loom-system-settings.json"]);
});

it.each(["mkdir", "writeFile", "rename"] as const)(
  "sanitizes a %s failure and cleans up temporary settings",
  async (method) => {
    const f = geminiFixture();
    await f.key.save(fakeKey);
    await fs.mkdir(f.cliHome);
    vi.spyOn(fs, method).mockRejectedValueOnce(new Error(`private file content ${fakeKey}`));
    await expect(f.cli.resolve()).rejects.toMatchObject({ code: "storage", message: "storage" });
    expect(await fs.readdir(f.cliHome)).toEqual([]);
  },
);

it("returns a distinct no-key result when the saved key disappears, without writing settings", async () => {
  const f = geminiFixture();
  await f.key.save(fakeKey);
  expect(await f.cli.status()).toEqual({ installed: true, ready: true });
  await f.key.remove();
  expect(await f.cli.resolve()).toEqual({ error: "notConnected" });
  expect(f.keychain.get).toHaveBeenLastCalledWith(GEMINI_KEY_ACCOUNT);
  expect(await fs.readdir(f.home)).toEqual([]);
});

it.each(["get", "available"] as const)("does not leak a keychain %s failure", async (method) => {
  const f = geminiFixture();
  f.keychain[method].mockRejectedValue(new Error(`private keychain output ${fakeKey}`));
  const error = await f.cli.resolve().catch((error: unknown) => error);
  expect(error).toMatchObject({ code: "storage", message: "storage" });
  expect(String(error)).not.toContain(fakeKey);
  expect(error).not.toHaveProperty("cause");
  if (method === "available") expect(f.keychain.get).not.toHaveBeenCalled();
});

it("pins a tool-free settings file for grading", async () => {
  const f = geminiFixture();
  await f.key.save(fakeKey);
  const resolved = await f.cli.resolve(true);
  expect(resolved && "env" in resolved).toBe(true);
  if (!resolved || !("env" in resolved)) throw new Error("missing CLI");
  const settings = JSON.parse(
    await fs.readFile(resolved.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH!, "utf8"),
  );
  expect(settings.tools.core).toEqual([]);
  expect(settings.tools.exclude).toEqual(
    expect.arrayContaining([
      "glob",
      "grep_search",
      "search_file_content",
      "list_directory",
      "read_file",
      "read_many_files",
      "run_shell_command",
      "write_file",
      "replace",
      "google_web_search",
      "web_fetch",
      "save_memory",
      "write_todos",
      "get_internal_docs",
      "activate_skill",
      "ask_user",
      "enter_plan_mode",
      "exit_plan_mode",
      "update_topic",
      "complete_task",
      "invoke_agent",
      "read_mcp_resource",
      "list_mcp_resources",
      "tracker_create_task",
      "tracker_update_task",
      "tracker_get_task",
      "tracker_list_tasks",
      "tracker_add_dependency",
      "tracker_visualize",
    ]),
  );
  expect(settings.admin).toMatchObject({ extensions: { enabled: false }, mcp: { enabled: false } });
});
