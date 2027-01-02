import { MAX_KNOWLEDGE_FILE_BYTES } from "../src/agents/knowledge-limits.js";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { extractKnowledgeText, normalizeKnowledgeText } from "../src/knowledge-extract.js";
let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "loom-extract-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const fixtures = fileURLToPath(new URL("./fixtures/knowledge/", import.meta.url));

it.each(["txt", "md"] as const)(
  "reads UTF-8 %s, strips a BOM and normalizes spacing",
  async (type) => {
    await fs.writeFile(
      join(root, `story.${type}`),
      "\uFEFFA   pretend\t\tstory.\r\n \r\n\r\n  Snow  🦉.  ",
    );
    expect(await extractKnowledgeText(root, `story.${type}`, type)).toEqual({
      status: "ok",
      text: "A pretend story.\n\nSnow 🦉.",
    });
  },
);
it("normalizes line endings and whitespace without removing paragraph breaks", () => {
  expect(normalizeKnowledgeText("\r\nFirst\t line.\r\n\r\n\r\nSecond.\rThird. ")).toBe(
    "First line.\n\nSecond.\nThird.",
  );
});
it.each([
  ["tiny.pdf", "pdf", "The imaginary moon orchard grows blue pears."],
  ["tiny.docx", "docx", "A fictional cloud librarian catalogs paper stars."],
] as const)("extracts made-up text from %s", async (file, type, text) => {
  expect(await extractKnowledgeText(fixtures, file, type)).toEqual({ status: "ok", text });
});
it("reports a PDF with graphics and no text as noText", async () => {
  expect(await extractKnowledgeText(fixtures, "no-text.pdf", "pdf")).toEqual({ status: "noText" });
});
it("reports empty normalized text as noText", async () => {
  await fs.writeFile(join(root, "empty.txt"), "\uFEFF \r\n\t");
  expect(await extractKnowledgeText(root, "empty.txt", "txt")).toEqual({ status: "noText" });
});
it.each(["pdf", "docx"] as const)("isolates corrupt %s parsing errors", async (type) => {
  await fs.writeFile(join(root, `broken.${type}`), "This is pretend, invalid document data.");
  expect(await extractKnowledgeText(root, `broken.${type}`, type)).toEqual({ status: "error" });
});
it("isolates read errors", async () => {
  expect(await extractKnowledgeText(root, "missing.txt", "txt")).toEqual({ status: "error" });
});
it("skips files over 20 MB before opening or reading them", async () => {
  const file = await fs.open(join(root, "large.txt"), "w");
  await file.truncate(MAX_KNOWLEDGE_FILE_BYTES + 1);
  await file.close();
  const open = vi.spyOn(fs, "open"),
    read = vi.spyOn(fs, "readFile");
  expect(await extractKnowledgeText(root, "large.txt", "txt")).toEqual({ status: "tooLarge" });
  expect(open).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});
it("rejects links and path traversal, including linked parents", async () => {
  await fs.writeFile(join(root, "real.txt"), "fiction");
  await fs.symlink(join(root, "real.txt"), join(root, "link.txt"));
  await fs.symlink(root, join(root, "linked"));
  for (const path of ["link.txt", "linked/real.txt", "../real.txt", "/real.txt"]) {
    expect(await extractKnowledgeText(root, path, "txt")).toEqual({ status: "error" });
  }
});
