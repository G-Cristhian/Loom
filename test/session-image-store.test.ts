import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionFileStore } from "../src/session-files.js";
import { MAX_IMAGE_BYTES } from "../src/sessions/session-images.js";
import type { Session } from "../src/sessions/session.js";
import { fakeSessionRunner, ipcFixture } from "./agent-fixtures.js";
import { imageInput } from "./image-fixtures.js";

class CountingStore extends SessionFileStore {
  operations = 0;
  protected override queued<T>(operation: () => Promise<T>): Promise<T> {
    this.operations++;
    return super.queued(operation);
  }
}
let root: string;
let store: CountingStore;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-image-store-"));
  store = new CountingStore(root);
  await store.initialize();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const input = {
  agentId: "ada",
  agentName: "Ada",
  agentBackend: "claude" as const,
  text: "Describe",
};
function attachment(session: Session) {
  const message = session.messages.at(-1)!;
  if (message.role !== "user" || !message.attachments?.[0]) throw new Error("Missing attachment");
  return message.attachments[0];
}
it("saves images and the user message in one queue operation, publishing metadata last", async () => {
  const rename = fs.rename.bind(fs);
  const commits: string[] = [];
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (String(to).endsWith("session.json")) {
      const session = JSON.parse(await fs.readFile(from, "utf8")) as Session;
      for (const message of session.messages)
        if (message.role === "user")
          for (const image of message.attachments ?? []) {
            expect(
              await fs.readFile(join(root, "sessions", session.id, "attachments", image.file)),
            ).toEqual(Buffer.from(imageInput().data, "base64"));
          }
      commits.push(session.id);
    }
    return rename(from, to);
  });
  const saved = await store.create({ ...input, images: [imageInput()] });
  expect(store.operations).toBe(1);
  expect(attachment(saved)).toEqual({
    file: `${saved.messages[0].id}-1.png`,
    name: "picture.png",
    type: "image/png",
    bytes: 8,
  });
  expect(
    (await fs.stat(join(root, "sessions", saved.id, "attachments", attachment(saved).file))).mode &
      0o777,
  ).toBe(0o600);
  const next = await store.appendUserMessage(saved.id, "More", [], [imageInput()]);
  expect(store.operations).toBe(2);
  expect(commits).toEqual([saved.id, saved.id]);
  expect(next.messages).toHaveLength(2);
  expect(await store.get(saved.id)).toEqual(next);
  expect(await fs.readdir(join(root, "sessions"))).toEqual([saved.id]);
  expect(await store.attachment(saved.id, attachment(saved).file)).toBe(
    `data:image/png;base64,${imageInput().data}`,
  );
});
it("serializes concurrent image appends without losing metadata or files", async () => {
  const saved = await store.create(input);
  await Promise.all([
    store.appendUserMessage(saved.id, "First", [], [imageInput()]),
    store.appendUserMessage(saved.id, "Second", [], [imageInput("image/gif")]),
  ]);
  const loaded = await store.get(saved.id);
  expect(loaded.messages.map((message) => message.text)).toEqual(["Describe", "First", "Second"]);
  expect(await fs.readdir(join(root, "sessions", saved.id, "attachments"))).toHaveLength(2);
});
it("preserves attachments and continuation while tag edits overlap image appends", async () => {
  const continuedFrom = { sessionId: "earlier", title: "Earlier", context: "Earlier text" };
  const saved = await store.create({ ...input, continuedFrom, images: [imageInput()] });
  await Promise.all([
    store.setTags(saved.id, [" Draft "]),
    store.appendUserMessage(saved.id, "Next", [], [imageInput("image/gif")]),
  ]);
  const updated = await store.get(saved.id);
  expect(updated).toMatchObject({ tags: ["Draft"], continuedFrom });
  expect(updated.messages[0]).toEqual(saved.messages[0]);
  expect(attachment(updated).type).toBe("image/gif");
  await store.setTags(saved.id, []);
  const cleared = await store.get(saved.id);
  expect(cleared).not.toHaveProperty("tags");
  expect(cleared.messages).toEqual(updated.messages);
  expect(cleared.continuedFrom).toEqual(continuedFrom);
  expect(await store.attachment(saved.id, attachment(saved).file)).toBe(
    `data:image/png;base64,${imageInput().data}`,
  );
  expect(await store.attachment(saved.id, attachment(updated).file)).toBe(
    `data:image/gif;base64,${imageInput("image/gif").data}`,
  );
});
it.each(["create", "append"])(
  "removes staged images when %s cannot publish its message",
  async (kind) => {
    const saved = await store.create(input);
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("session.json")) throw new Error("fixture write failure");
      return rename(from, to);
    });
    await expect(
      kind === "create"
        ? store.create({ ...input, images: [imageInput()] })
        : store.appendUserMessage(saved.id, "Fail", [], [imageInput()]),
    ).rejects.toThrow();
    expect(await store.get(saved.id)).toEqual(saved);
    expect(await fs.readdir(join(root, "sessions"))).toEqual([saved.id]);
    if (kind === "append")
      expect(await fs.readdir(join(root, "sessions", saved.id, "attachments"))).toEqual([]);
  },
);
it("rejects a type mismatch before creating or changing a session", async () => {
  const images = [{ ...imageInput(), type: "image/gif" }];
  await expect(async () => store.create({ ...input, images })).rejects.toMatchObject({
    code: "invalid",
  });
  expect(await store.list()).toEqual([]);
  const saved = await store.create(input);
  await expect(async () =>
    store.appendUserMessage(saved.id, "Fail", [], images),
  ).rejects.toMatchObject({ code: "invalid" });
  expect(await store.get(saved.id)).toEqual(saved);
});
it("removes attachments with sessions when clearing the store", async () => {
  const saved = await store.create({ ...input, images: [imageInput()] });
  await store.clear();
  expect(await store.list()).toEqual([]);
  await expect(fs.stat(join(root, "sessions", saved.id))).rejects.toMatchObject({ code: "ENOENT" });
});
it("serves only attachments belonging to the requested session through IPC", async () => {
  const one = await store.create({ ...input, images: [imageInput()] });
  const two = await store.create(input);
  const f = ipcFixture({ sessions: store, sessionRunner: fakeSessionRunner() });
  const file = attachment(one).file;
  expect(await f.invoke("sessions:attachment", one.id, file)).toEqual({
    ok: true,
    value: `data:image/png;base64,${imageInput().data}`,
  });
  for (const unsafe of [
    "../" + file,
    "/" + file,
    "folder/" + file,
    "folder\\" + file,
    `${one.id}/attachments/${file}`,
    "other-1.png",
    "session.json",
  ]) {
    expect(await f.invoke("sessions:attachment", one.id, unsafe)).toEqual({
      ok: false,
      code: "invalid",
    });
  }
  await fs.mkdir(join(root, "sessions", two.id, "attachments"));
  await fs.copyFile(
    join(root, "sessions", one.id, "attachments", file),
    join(root, "sessions", two.id, "attachments", file),
  );
  expect(await f.invoke("sessions:attachment", two.id, file)).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(await f.invoke("sessions:attachment", "../" + one.id, file)).toEqual({
    ok: false,
    code: "invalid",
  });
  expect(await f.invoke("sessions:attachment", one.id)).toEqual({ ok: false, code: "invalid" });
  expect(await f.invoke("sessions:attachment", one.id, file, "extra")).toEqual({
    ok: false,
    code: "invalid",
  });
  Object.assign(f.event, { sender: {} });
  expect(await f.invoke("sessions:attachment", one.id, file)).toEqual({
    ok: false,
    code: "invalid",
  });
});
it.each(["file", "folder", "session"])("refuses a symlinked attachment %s", async (kind) => {
  const saved = await store.create({ ...input, images: [imageInput()] });
  const file = attachment(saved).file;
  const path = join(
    root,
    "sessions",
    saved.id,
    ...(kind === "session" ? [] : kind === "folder" ? ["attachments"] : ["attachments", file]),
  );
  const moved = join(root, "moved");
  await fs.rename(path, moved);
  await fs.symlink(moved, path);
  await expect(store.attachment(saved.id, file)).rejects.toMatchObject({ code: "storage" });
});
it.each(["large", "wrong magic", "short"])("refuses %s saved attachment contents", async (kind) => {
  const saved = await store.create({ ...input, images: [imageInput()] });
  const file = attachment(saved).file;
  await fs.writeFile(
    join(root, "sessions", saved.id, "attachments", file),
    Buffer.alloc(kind === "large" ? MAX_IMAGE_BYTES + 1 : kind === "short" ? 1 : 8),
  );
  await expect(store.attachment(saved.id, file)).rejects.toMatchObject({ code: "invalid" });
});

it("requires readable session metadata before serving attachments", async () => {
  const saved = await store.create({ ...input, images: [imageInput()] });
  await fs.writeFile(join(root, "sessions", saved.id, "session.json"), "unreadable history");
  await expect(store.attachment(saved.id, attachment(saved).file)).rejects.toMatchObject({
    code: "invalid",
  });
});
it("returns invalid when an attachment disappears between stat and open", async () => {
  const saved = await store.create({ ...input, images: [imageInput()] });
  vi.spyOn(fs, "open").mockRejectedValueOnce(
    Object.assign(new Error("fixture missing"), { code: "ENOENT" }),
  );
  await expect(store.attachment(saved.id, attachment(saved).file)).rejects.toMatchObject({
    code: "invalid",
  });
});
