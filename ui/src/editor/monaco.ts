/// <reference types="vite/client" />
import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";

self.MonacoEnvironment = {
  getWorker(_moduleId, label) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};
loader.config({ monaco });

/** A file:// model URI the TypeScript worker can resolve back to the same model. */
export const editorUri = (root: string, path: string) => monaco.Uri.file(`${root.replace(/[\\/]+$/, "")}/${path}`).toString();

export function languageForFile(path: string): string {
  const name = path.split("/").at(-1)!.toLowerCase();
  const languages = monaco.languages.getLanguages();
  const filename = languages.find((language) => language.filenames?.some((file) => file.toLowerCase() === name));
  if (filename) return filename.id;
  const matches = languages.flatMap((language) => (language.extensions ?? [])
    .filter((extension) => name.endsWith(extension.toLowerCase())).map((extension) => ({ id: language.id, length: extension.length })));
  return matches.sort((a, b) => b.length - a.length)[0]?.id ?? "plaintext";
}
