import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Editor from "@monaco-editor/react";
import { Eye, EyeOff, FileCode } from "lucide-react";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { SavedProject } from "../../../src/projects/project";
import type { EditorDirectory, EditorRead } from "../../../src/projects/editor";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { readEditorFile } from "../lib/editor-store";
import { documentKey, EditorDocument, pendingDocument } from "./editor-document";
import { FileTree, TreeLoading } from "./file-tree";
import { useEditorTheme } from "./use-editor-theme";
import { languageForFile } from "./monaco";

const emptySnapshot = { content: "", status: "saved", dirty: false } as const;
const emptySubscribe = () => () => {};
const getEmptySnapshot = () => emptySnapshot;
type OpenFile = { path: string; loading?: boolean; error?: boolean; notice?: "binary" | "tooLarge"; document?: EditorDocument };

export default function EditorPane({ project, root, onUnavailable }: {
  project: SavedProject; root: EditorDirectory; onUnavailable: () => void;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const [file, setFile] = useState<OpenFile>();
  const current = useRef<OpenFile>(undefined);
  const sequence = useRef(0);
  const mounted = useRef(true);
  const theme = useEditorTheme();
  const doc = file?.document;
  const snapshot = useSyncExternalStore(doc?.subscribe ?? emptySubscribe, doc?.getSnapshot ?? getEmptySnapshot);
  const unavailable = doc?.unavailable;
  useEffect(() => { if (unavailable) onUnavailable(); }, [unavailable, onUnavailable]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; sequence.current++; void current.current?.document?.flush(); };
  }, []);
  function display(next: OpenFile) { current.current = next; setFile(next); }
  async function open(path: string, reload = false) {
    if (current.current?.path === path && !reload && !current.current.error) return;
    const request = ++sequence.current;
    const previous = current.current?.document;
    if (previous && !reload && !await previous.flush()) return;
    if (!mounted.current || request !== sequence.current) return;
    // The old document is removed before changing the path, including while a read is pending.
    display({ path, loading: true });
    const key = documentKey(project.id, project.localPath!, path);
    try {
      const pending = !reload && pendingDocument(key);
      const result: EditorRead | EditorDocument = pending || await readEditorFile(project.id, path);
      if (!mounted.current || request !== sequence.current) return;
      if (result instanceof EditorDocument) { display({ path, document: result }); return; }
      if (result.kind === "unavailable") { onUnavailable(); return; }
      if (reload) previous?.discard();
      if (result.kind === "text") display({ path, document: new EditorDocument(key, project.id, path, result) });
      else display({ path, notice: result.kind });
    } catch {
      if (mounted.current && request === sequence.current) {
        // A failed Reload keeps the local draft available for another attempt.
        display({ path, error: true, ...(reload ? { document: previous } : {}) });
      }
    }
  }
  return <Group orientation="horizontal" className="editor-layout">
    <Panel defaultSize="28%" minSize="18%" className="filetree-pane">
      <header className="filetree-header">
        <strong title={root.name}>{root.name}</strong>
        <Button size="icon-sm" variant="ghost" aria-label={showHidden ? S.editor.hideHidden : S.editor.showHidden} onClick={() => setShowHidden(!showHidden)}>
          {showHidden ? <EyeOff size={16} /> : <Eye size={16} />}
        </Button>
        <span className="filetree-status" aria-live="polite">{doc ? snapshot.status === "saving" ? S.editor.saving
          : snapshot.status === "error" ? S.editor.saveError : snapshot.status === "conflict" ? S.editor.conflict : S.editor.saved : ""}</span>
      </header>
      <div className="filetree-scroll"><FileTree projectId={project.id} listing={root} showHidden={showHidden}
        selected={file?.path} onSelect={(path) => void open(path)} onUnavailable={onUnavailable} /></div>
    </Panel>
    <Separator className="editor-resize" aria-label={S.editor.resize} />
    <Panel defaultSize="72%" minSize="40%" className="editor-content">
      {file && <div className="editor-filename" title={file.path}>{file.path}</div>}
      {file?.error && <div className="editor-notice" role="alert"><p>{S.editor.fileError}</p>
        <Button size="sm" variant="outline" onClick={() => void open(file.path, !!doc)}>{S.common.retry}</Button></div>}
      {doc && snapshot.status === "conflict" && <div className="editor-notice" role="alert"><p>{S.editor.conflict}</p>
        <Button size="sm" variant="outline" onClick={() => void open(doc.path, true)}>{S.editor.reload}</Button>
        <Button size="sm" onClick={() => void doc.retry(true)}>{S.editor.keepMine}</Button></div>}
      {doc && snapshot.status === "error" && <div className="editor-notice" role="alert"><p>{S.editor.saveError}</p>
        <Button size="sm" variant="outline" onClick={() => void doc.retry()}>{S.common.retry}</Button></div>}
      {!file && <div className="monaco-empty"><FileCode size={32} /><strong>{S.editor.noFile}</strong><p>{S.editor.noFileHint}</p></div>}
      {file?.loading && <TreeLoading />}
      {file?.notice && <div className="monaco-empty">{file.notice === "binary" ? S.editor.binaryFile : S.editor.tooLarge}</div>}
      {doc && <div className="monaco-editor-fill"><Editor key={doc.path}
        path={`loom-editor://${project.id}/${encodeURIComponent(project.localPath!)}/${doc.path.split("/").map(encodeURIComponent).join("/")}`}
        value={snapshot.content} language={languageForFile(doc.path)} theme={theme} loading={<TreeLoading />}
        onChange={(value) => doc.edit(value ?? "")} options={{ readOnly: false, minimap: { enabled: false }, fontSize: 13,
          lineNumbers: "on", scrollBeyondLastLine: false, wordWrap: "off", renderLineHighlight: "line", folding: true, automaticLayout: true }} /></div>}
    </Panel>
  </Group>;
}
