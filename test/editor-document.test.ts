// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { EditorDocument, documentKey, pendingDocument } from "../ui/src/editor/editor-document";
import { writeEditorFile } from "../ui/src/lib/editor-store";
import type { EditorWrite } from "../src/projects/editor";
import { deferred } from "./agent-fixtures";

vi.mock("../ui/src/lib/editor-store", () => ({ writeEditorFile: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it.each(["saved", "conflict", "error"])(
  "queues Keep mine during an in-flight write that ends with %s",
  async (outcome) => {
    const pending = deferred<EditorWrite>();
    const write = vi
      .mocked(writeEditorFile)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ok: true, version: "v3" });
    const doc = new EditorDocument("fixture", "app", "file", {
      kind: "text",
      content: "old",
      version: "v1",
      writable: true,
    });
    doc.edit("mine");
    const saving = doc.flush();
    const retrying = doc.retry(true);
    doc.retry();
    expect(write).toHaveBeenCalledTimes(1);
    if (outcome === "error") pending.reject(new Error("fixture failure"));
    else
      pending.resolve(
        outcome === "conflict"
          ? { conflict: true, version: "external" }
          : { ok: true, version: "v2" },
      );
    expect(await saving).toBe(true);
    expect(await retrying).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith(
      "app",
      "file",
      "mine",
      outcome === "saved" ? "v2" : "v1",
      true,
    );
    expect(doc.getSnapshot()).toEqual({ content: "mine", status: "saved", dirty: false });
    doc.discard();
  },
);

it("resets unavailable at the start of a retry and when restoring a draft", async () => {
  const key = documentKey("app", "/fixture", "file");
  const doc = new EditorDocument(key, "app", "file", {
    kind: "text",
    content: "old",
    version: "v1",
    writable: true,
  });
  const write = vi.mocked(writeEditorFile).mockResolvedValue({ kind: "unavailable" });
  doc.edit("mine");
  await doc.flush();
  expect(doc.getSnapshot().status).toBe("unavailable");
  expect(pendingDocument(key)).toBe(doc);
  expect(doc.getSnapshot().status).toBe("error");
  await doc.retry();
  expect(doc.getSnapshot().status).toBe("unavailable");
  const pending = deferred<EditorWrite>();
  write.mockReturnValueOnce(pending.promise);
  const retrying = doc.retry();
  expect(doc.getSnapshot().status).toBe("saving");
  pending.resolve({ ok: true, version: "v2" });
  await retrying;
  expect(doc.getSnapshot().status).toBe("saved");
  expect(pendingDocument(key)).toBeUndefined();
});
