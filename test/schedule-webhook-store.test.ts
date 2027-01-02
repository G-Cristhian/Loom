import fs from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScheduleFileStore } from "../src/schedule-files.js";
import {
  MAX_OUTPUT_ERROR,
  scheduleView,
  type ScheduleSaveInput,
} from "../src/schedules/schedule.js";
import {
  normalizeSavedSchedule,
  normalizeSchedule,
  normalizeScheduleRun,
} from "../src/schedules/schedule-validation.js";
import { deferred, fakeKeychain, ipcFixture } from "./agent-fixtures.js";
import { scheduleDate, scheduleInput, scheduleRun } from "./schedule-fixtures.js";

const url = "https://example.test/hook";
const secret = "private-webhook-test-secret";
const input = (value?: string | null, webhookUrl = url): ScheduleSaveInput => ({
  ...scheduleInput(),
  output: { webhook: { url: webhookUrl, ...(value === undefined ? {} : { secret: value }) } },
});
const account = "schedule-webhook:daily-review";
let root: string;
let store: ScheduleFileStore;
let keychain: ReturnType<typeof fakeKeychain>;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-webhook-store-"));
  keychain = fakeKeychain();
  store = new ScheduleFileStore(root, { keychain });
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const path = () => join(root, "schedules", "daily-review", "schedule.json");

it("preserves older schedules and runs, plus valid webhook references", () => {
  const old = { ...scheduleInput(), createdAt: scheduleDate, updatedAt: scheduleDate };
  expect(normalizeSavedSchedule(old)).toEqual(old);
  expect(normalizeScheduleRun(scheduleRun())).toEqual(scheduleRun());
  for (const webhook of [{ url }, { url, secret: "keychain" }]) {
    const saved = { ...old, output: { notify: true, webhook } };
    expect(normalizeSavedSchedule(saved)).toEqual(saved);
  }
});
it.each([
  null,
  [],
  "url",
  1,
  {},
  { url: "" },
  { url: "http://example.test" },
  { url: "https://user:pass@example.test" },
  { url, secret: "leaked-value" },
  { url, secret: null },
  { url, hasSecret: true },
  { url, extra: true },
])("drops malformed saved webhook %j while retaining other output settings", async (webhook) => {
  const saved = await store.create(scheduleInput({ output: { notify: true } }));
  const { id: _id, ...fields } = saved;
  await fs.writeFile(path(), JSON.stringify({ ...fields, output: { notify: true, webhook } }));
  expect(await store.get(saved.id)).toEqual(saved);
  expect(await store.list()).toEqual([saved]);
  expect(normalizeSavedSchedule({ ...fields, output: { webhook } })).not.toHaveProperty("output");
});
it("validates webhookError exactly like outputError with both errors on one run", () => {
  const run = scheduleRun({ outputError: "File failed", webhookError: "HTTP 500" });
  expect(normalizeScheduleRun(run)).toEqual(run);
  expect(
    normalizeScheduleRun({ ...run, webhookError: "w".repeat(MAX_OUTPUT_ERROR) }).webhookError,
  ).toHaveLength(MAX_OUTPUT_ERROR);
  for (const value of [null, false, {}, "", "\n", "error\0", "w".repeat(MAX_OUTPUT_ERROR + 1)]) {
    expect(() => normalizeScheduleRun({ ...run, webhookError: value })).toThrow();
  }
});
it("writes only a marker on disk and only a boolean in every renderer response", async () => {
  const f = ipcFixture({ schedules: store });
  const created = await f.invoke("schedules:create", input(secret));
  expect(created).toMatchObject({
    ok: true,
    value: { output: { webhook: { url, hasSecret: true } } },
  });
  expect(JSON.parse(await fs.readFile(path(), "utf8")).output).toEqual({
    webhook: { url, secret: "keychain" },
  });
  await store.writeRun(
    "daily-review",
    scheduleRun({ webhookError: "HTTP 500" }),
    (await store.get("daily-review"))!.createdAt,
  );
  const values = [
    created,
    await f.invoke("schedules:list"),
    await f.invoke("schedules:update", "daily-review", input()),
    await f.invoke("schedules:setEnabled", "daily-review", false),
    await f.invoke("schedules:listRuns", "daily-review"),
  ];
  expect(JSON.stringify(values)).not.toContain(secret);
  expect(JSON.stringify(values)).not.toContain('"secret"');
  expect(JSON.stringify(values)).not.toContain('"keychain"');
  const files = [
    path(),
    ...(await fs.readdir(join(root, "schedules", "daily-review", "runs"))).map((name) =>
      join(root, "schedules", "daily-review", "runs", name),
    ),
  ];
  for (const file of files) expect(await fs.readFile(file, "utf8")).not.toContain(secret);
});
it("sets a trimmed secret before writing, keeps undefined without reading, and removes null", async () => {
  const write = vi.spyOn(fs, "writeFile");
  const saved = await store.create(input(`  ${secret}  `));
  expect(keychain.set).toHaveBeenCalledExactlyOnceWith(account, secret);
  expect(keychain.set.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]);
  keychain.get.mockClear();
  expect((await store.update(saved.id, input())).output).toEqual({
    webhook: { url, secret: "keychain" },
  });
  expect(keychain.get).not.toHaveBeenCalled();
  expect(keychain.set).toHaveBeenCalledOnce();
  await store.update(saved.id, input("replacement"));
  expect(await keychain.get(account)).toBe("replacement");
  const removed = await store.update(saved.id, input(null));
  expect(removed.output).toEqual({ webhook: { url } });
  expect(await keychain.get(account)).toBeUndefined();
  expect(scheduleView(removed).output).toEqual({ webhook: { url, hasSecret: false } });
});
it.each(["empty URL", "omitted webhook", "omitted output"])(
  "removes the keychain entry when saving %s",
  async (kind) => {
    const saved = await store.create(input(secret));
    await store.update(
      saved.id,
      kind === "empty URL"
        ? input(undefined, "")
        : kind === "omitted webhook"
          ? { ...scheduleInput(), output: { notify: true } }
          : scheduleInput(),
    );
    expect(keychain.delete).toHaveBeenCalledWith(account);
    expect(await keychain.get(account)).toBeUndefined();
    expect((await store.get(saved.id))?.output?.webhook).toBeUndefined();
  },
);
it("honors explicit null even if a keychain entry has no file marker", async () => {
  const saved = await store.create(input());
  await keychain.set(account, secret);
  await store.update(saved.id, input(null));
  expect(await keychain.get(account)).toBeUndefined();
  expect((await store.get(saved.id))?.output).toEqual({ webhook: { url } });
});
it.each([false, true])(
  "deletes the schedule before best-effort keychain deletion, failure: %s",
  async (fail) => {
    const saved = await store.create(input(secret));
    const remove = keychain.delete.getMockImplementation()!;
    keychain.delete.mockImplementation(async (account) => {
      await expect(fs.stat(path())).rejects.toMatchObject({ code: "ENOENT" });
      if (fail) throw new Error("private tool output");
      await remove(account);
    });
    await expect(store.delete(saved.id)).resolves.toBeUndefined();
    expect(await store.list()).toEqual([]);
    expect(keychain.delete).toHaveBeenCalledExactlyOnceWith(account);
  },
);
it.each(["create", "set", "remove", "clear"])(
  "rolls back the previous secret after a failed file write during %s",
  async (kind) => {
    if (kind !== "create") await store.create(input(secret));
    const before = kind === "create" ? undefined : await fs.readFile(path(), "utf8");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("file write failed"));
    const saving =
      kind === "create"
        ? store.create(input("new-secret"))
        : store.update(
            "daily-review",
            input(kind === "remove" ? null : "new-secret", kind === "clear" ? "" : url),
          );
    await expect(saving).rejects.toThrow("file write failed");
    expect(await keychain.get(account)).toBe(kind === "create" ? undefined : secret);
    if (before) expect(await fs.readFile(path(), "utf8")).toBe(before);
    else expect(await store.list()).toEqual([]);
  },
);
it("rolls back a newly added key on an existing schedule and masks a rollback failure", async () => {
  const saved = await store.create(input());
  vi.spyOn(fs, "rename").mockRejectedValueOnce(new Error("file write failed"));
  keychain.delete.mockRejectedValueOnce(new Error(secret));
  await expect(store.update(saved.id, input(secret))).rejects.toThrow("file write failed");
  expect(keychain.delete).toHaveBeenCalledWith(account);
  expect((await store.get(saved.id))?.output).toEqual({ webhook: { url } });
});
it.each(["available", "get", "set", "delete"] as const)(
  "maps keychain %s failures to a safe StorageError without writing",
  async (method) => {
    const saved = await store.create(input(secret));
    const before = await fs.readFile(path(), "utf8");
    keychain[method].mockRejectedValueOnce(new Error(`private output: ${secret}`));
    const f = ipcFixture({ schedules: store });
    expect(
      await f.invoke(
        "schedules:update",
        saved.id,
        input(method === "delete" ? null : "replacement"),
      ),
    ).toEqual({ ok: false, code: "keychain" });
    expect(await fs.readFile(path(), "utf8")).toBe(before);
  },
);
it("reports unavailable and refuses a new secret, while saving a URL without a secret", async () => {
  keychain.available.mockResolvedValue(false);
  const f = ipcFixture({ schedules: store });
  expect(await f.invoke("schedules:keychainAvailable")).toEqual({ ok: true, value: false });
  expect(await f.invoke("schedules:create", input(secret))).toEqual({
    ok: false,
    code: "keychain",
  });
  expect(await f.invoke("schedules:create", input())).toMatchObject({
    ok: true,
    value: { output: { webhook: { url, hasSecret: false } } },
  });
  expect(keychain.get).not.toHaveBeenCalled();
  expect(keychain.set).not.toHaveBeenCalled();
  keychain.available.mockRejectedValue(new Error(secret));
  expect(await f.invoke("schedules:keychainAvailable")).toEqual({ ok: true, value: false });
});
it("retains an imported marker without inventing or reading a secret on an unrelated save", async () => {
  const saved = await store.create(input());
  const raw = JSON.parse(await fs.readFile(path(), "utf8"));
  raw.output.webhook.secret = "keychain";
  await fs.writeFile(path(), JSON.stringify(raw));
  expect((await store.update(saved.id, input())).output?.webhook?.secret).toBe("keychain");
  expect(keychain.get).not.toHaveBeenCalled();
  expect(keychain.set).not.toHaveBeenCalled();
});
it("creates a second schedule with the same URL but no secret or shared account", async () => {
  await store.create(input(secret));
  const copy = await store.create(input());
  expect(copy.id).toBe("daily-review-2");
  expect(copy.output).toEqual({ webhook: { url } });
  expect(await keychain.get("schedule-webhook:daily-review-2")).toBeUndefined();
  expect(await keychain.get(account)).toBe(secret);
});
it.each([
  { url: "http://example.test", secret },
  { url, secret: "bad\nvalue" },
  { url, secret: "s".repeat(513) },
  { url, secret: 5 },
  { url, secret: "" },
  { url, hasSecret: true },
])("refuses an invalid webhook input before touching disk or keychain: %j", async (webhook) => {
  expect(() => normalizeSchedule({ ...scheduleInput(), output: { webhook } })).toThrow();
  await expect(store.create({ ...scheduleInput(), output: { webhook } })).rejects.toMatchObject({
    code: "invalid",
  });
  expect(keychain.get).not.toHaveBeenCalled();
  expect(keychain.set).not.toHaveBeenCalled();
  expect(await store.list()).toEqual([]);
});

it.each(["clear URL", "remove secret"])(
  "drops the marker without keychain access when unavailable: %s",
  async (kind) => {
    const saved = await store.create(input(secret));
    keychain.available.mockResolvedValue(false);
    keychain.get.mockClear();
    keychain.delete.mockClear();
    keychain.set.mockClear();
    const updated = await store.update(
      saved.id,
      kind === "clear URL" ? input(undefined, "") : input(null),
    );
    expect(updated.output).toEqual(kind === "clear URL" ? undefined : { webhook: { url } });
    expect((await store.get(saved.id))?.output).toEqual(updated.output);
    expect(keychain.get).not.toHaveBeenCalled();
    expect(keychain.delete).not.toHaveBeenCalled();
    expect(keychain.set).not.toHaveBeenCalled();
  },
);
it("deletes a schedule without a secret without calling the keychain", async () => {
  const saved = await store.create(input());
  await store.delete(saved.id);
  expect(await store.get(saved.id)).toBeUndefined();
  expect(keychain.available).not.toHaveBeenCalled();
  expect(keychain.delete).not.toHaveBeenCalled();
});
it.each(["missing", "unavailable", "read", "invalid"])(
  "rejects a %s secret when resolving the current target",
  async (kind) => {
    const saved = await store.create(input(secret));
    if (kind === "missing") await keychain.delete(account);
    if (kind === "unavailable") keychain.available.mockResolvedValue(false);
    if (kind === "read") keychain.get.mockRejectedValue(new Error("private tool output"));
    if (kind === "invalid") keychain.get.mockResolvedValue("bad\nsecret");
    await expect(store.webhookTarget(saved.id, saved.createdAt)).rejects.toMatchObject(
      kind === "missing"
        ? { code: "invalid", field: "output.webhook.secret" }
        : { code: "keychain" },
    );
  },
);
it("does not resolve a target for a different schedule creation date", async () => {
  const saved = await store.create(input(secret));
  keychain.get.mockClear();
  expect(await store.webhookTarget(saved.id, "2000-01-01T00:00:00.000Z")).toBeUndefined();
  expect(keychain.get).not.toHaveBeenCalled();
});
it.each([false, true])(
  "queues target reads behind the entire save including rollback: %s",
  async (fail) => {
    const saved = await store.create(input(secret));
    const writing = deferred<void>();
    const release = deferred<void>();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementationOnce(async (...args) => {
      writing.resolve();
      await release.promise;
      if (fail) throw new Error("file write failed");
      return rename(...args);
    });
    const saving = store.update(saved.id, input("replacement", "https://new.example.test/hook"));
    const outcome = saving.catch(() => undefined);
    await writing.promise;
    expect(await keychain.get(account)).toBe("replacement");
    keychain.get.mockClear();
    const resolved = vi.fn();
    const target = store.webhookTarget(saved.id, saved.createdAt).then((value) => {
      resolved();
      return value;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    expect(keychain.get).not.toHaveBeenCalled();
    release.resolve();
    await outcome;
    expect(await target).toEqual(
      fail ? { url, secret } : { url: "https://new.example.test/hook", secret: "replacement" },
    );
  },
);

it("still deletes a schedule with invalid saved data without calling the keychain", async () => {
  const saved = await store.create(input());
  await fs.writeFile(path(), "invalid JSON");
  await store.delete(saved.id);
  expect(await store.get(saved.id)).toBeUndefined();
  expect(keychain.delete).not.toHaveBeenCalled();
});
