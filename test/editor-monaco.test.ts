// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { editorUri, languageForFile } from "../ui/src/editor/monaco";

const { config, languages, worker } = vi.hoisted(() => ({
  config: vi.fn(),
  languages: vi.fn(() => [
    { id: "typescript", extensions: [".ts", ".tsx"] },
    { id: "plaintext", extensions: [".txt"] },
    { id: "dockerfile", filenames: ["Dockerfile"] },
    { id: "special", extensions: [".special.ts"] },
  ]),
  worker: vi.fn(),
}));
vi.mock("@monaco-editor/react", () => ({ loader: { config } }));
vi.mock("monaco-editor", () => ({
  languages: { getLanguages: languages },
  Uri: { file: (path: string) => ({ toString: () => `file://${path}` }) },
}));
vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({
  default: class {
    constructor() {
      worker("editor");
    }
  },
}));
vi.mock("monaco-editor/language/json/json.worker.js?worker", () => ({
  default: class {
    constructor() {
      worker("json");
    }
  },
}));
vi.mock("monaco-editor/language/css/css.worker.js?worker", () => ({
  default: class {
    constructor() {
      worker("css");
    }
  },
}));
vi.mock("monaco-editor/language/html/html.worker.js?worker", () => ({
  default: class {
    constructor() {
      worker("html");
    }
  },
}));
vi.mock("monaco-editor/language/typescript/ts.worker.js?worker", () => ({
  default: class {
    constructor() {
      worker("typescript");
    }
  },
}));

it("configures the loader with the local Monaco module", async () => {
  vi.resetModules();
  await import("../ui/src/editor/monaco");
  expect(config).toHaveBeenCalledExactlyOnceWith({
    monaco: expect.objectContaining({ languages: { getLanguages: languages } }),
  });
});
it.each([
  ["/work/app", "src/a.ts"],
  ["/work/app/", "src/a.ts"],
  ["/work/app//", "src/a.ts"],
])("builds one file URI for %s + %s", (root, path) => {
  expect(editorUri(root, path)).toBe("file:///work/app/src/a.ts");
});
it.each([
  ["src/a.TS", "typescript"],
  ["Dockerfile", "dockerfile"],
  ["path/to/a.special.ts", "special"],
  ["unknown.ext", "plaintext"],
  ["README", "plaintext"],
])("maps %s through the language registry", (path, language) => {
  expect(languageForFile(path)).toBe(language);
});
it.each([
  ["json", "json"],
  ["css", "css"],
  ["scss", "css"],
  ["less", "css"],
  ["html", "html"],
  ["handlebars", "html"],
  ["razor", "html"],
  ["javascript", "typescript"],
  ["typescript", "typescript"],
  ["editorWorkerService", "editor"],
])("uses a bundled worker for %s", (label, expected) => {
  self.MonacoEnvironment!.getWorker!("", label);
  expect(worker).toHaveBeenLastCalledWith(expected);
});
