import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Editor from "@monaco-editor/react";
import { Eye, EyeOff, FileCode } from "lucide-react";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { SavedProject } from "../../../src/projects/project";
import type { EditorDirectory, EditorRead } from "../../../src/projects/editor";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { readEditorFile } from "../lib/editor-store";
import { documentKey, EditorDocument, pendingDocument } from "./editor-document";
import { EmptyState, Hint, LoadingSkeleton, RetryHint } from "../shared";
import { FileTree } from "./file-tree";
import { defineEditorThemes, useEditorTheme } from "./use-editor-theme";
import { editorUri, languageForFile } from "./monaco";

const editorOptions = {
  minimap: { enabled: false },
  fontSize: 13,
  scrollBeyondLastLine: false,
  automaticLayout: true,
};
const statusText: Record<ReturnType<EditorDocument["getSnapshot"]>["status"], string> = {
  saved: S.editor.saved,
  saving: S.editor.saving,
  error: S.editor.saveError,
  conflict: S.editor.conflict,
  notEditable: S.editor.notEditable,
  unavailable: S.editor.saveError,
};
const emptySnapshot = { content: "", status: "saved", dirty: false } as const;
const emptySubscribe = () => () => {};
const getEmptySnapshot = () => emptySnapshot;
type OpenFile = {
  path: string;
  loading?: boolean;
  error?: boolean;
  notice?: "binary" | "tooLarge";
  document?: EditorDocument;
};

export default function EditorPane({
  project,
  root,
  onUnavailable,
}: {
  project: SavedProject;
  root: EditorDirectory;
  onUnavailable: () => void;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const [file, setFile] = useState<OpenFile>();
  const current = useRef<OpenFile>(undefined);
  const sequence = useRef(0);
  const theme = useEditorTheme();
  const doc = file?.document;
  const snapshot = useSyncExternalStore(
    doc?.subscribe ?? emptySubscribe,
    doc?.getSnapshot ?? getEmptySnapshot,
  );
  const language = useMemo(() => (doc ? languageForFile(doc.path) : undefined), [doc]);
  const options = useMemo(
    () => ({ ...editorOptions, readOnly: doc ? !doc.writable : true }),
    [doc],
  );
  const unavailable = snapshot.status === "unavailable";
  useEffect(() => {
    if (unavailable) onUnavailable();
  }, [unavailable, onUnavailable]);
  useEffect(() => {
    return () => {
      sequence.current++;
      void current.current?.document?.flush();
    };
  }, []);
  function display(next: OpenFile) {
    current.current = next;
    setFile(next);
  }
  async function open(path: string, reload = false) {
    if (current.current?.path === path && !reload && !current.current.error) return;
    const request = ++sequence.current;
    const previous = current.current?.document;
    if (previous && !reload) await previous.flush();
    if (request !== sequence.current) return;
    display({ path, loading: true });
    const key = documentKey(project.id, project.localPath!, path);
    try {
      const pending = !reload && pendingDocument(key);
      const result: EditorRead | EditorDocument =
        pending || (await readEditorFile(project.id, path));
      if (request !== sequence.current) return;
      if (result instanceof EditorDocument) {
        display({ path, document: result });
        return;
      }
      if (result.kind === "unavailable") {
        onUnavailable();
        return;
      }
      if (reload) previous?.discard();
      if (result.kind === "text")
        display({ path, document: new EditorDocument(key, project.id, path, result) });
      else display({ path, notice: result.kind });
    } catch {
      if (request === sequence.current) {
        display({ path, error: true, ...(reload ? { document: previous } : {}) });
      }
    }
  }
  return (
    <Group orientation="horizontal" className="editor-layout">
      <Panel defaultSize="28%" minSize="18%" className="filetree-pane">
        <header className="filetree-header">
          <strong title={root.name}>{root.name}</strong>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={showHidden ? S.editor.hideHidden : S.editor.showHidden}
            onClick={() => setShowHidden(!showHidden)}
          >
            {showHidden ? <EyeOff size={16} /> : <Eye size={16} />}
          </Button>
          <span className="filetree-status" aria-live="polite">
            {doc ? statusText[snapshot.status] : ""}
          </span>
        </header>
        <div className="filetree-scroll">
          <FileTree
            projectId={project.id}
            listing={root}
            showHidden={showHidden}
            selected={file?.path}
            onSelect={(path) => void open(path)}
            onUnavailable={onUnavailable}
          />
        </div>
      </Panel>
      <Separator className="editor-resize" aria-label={S.editor.resize} />
      <Panel defaultSize="72%" minSize="40%" className="editor-content">
        {file && (
          <div className="editor-filename" title={file.path}>
            {file.path}
          </div>
        )}
        {file?.error && (
          <div className="editor-notice">
            <RetryHint size="sm" onRetry={() => open(file.path, !!doc)}>
              {S.editor.fileError}
            </RetryHint>
          </div>
        )}
        {doc && snapshot.status === "conflict" && (
          <div className="editor-notice" role="alert">
            <p>{S.editor.conflict}</p>
            <Button size="sm" variant="outline" onClick={() => void open(doc.path, true)}>
              {S.editor.reload}
            </Button>
            <Button size="sm" onClick={() => void doc.retry(true)}>
              {S.editor.keepMine}
            </Button>
          </div>
        )}
        {doc && snapshot.status === "error" && (
          <div className="editor-notice">
            <RetryHint size="sm" onRetry={() => doc.retry()}>
              {S.editor.saveError}
            </RetryHint>
            <Button size="sm" variant="outline" onClick={() => void open(doc.path, true)}>
              {S.editor.reload}
            </Button>
          </div>
        )}
        {doc && snapshot.status === "notEditable" && (
          <div className="editor-notice" role="alert">
            <p>{S.editor.notEditable}</p>
            <Button size="sm" variant="outline" onClick={() => void open(doc.path, true)}>
              {S.editor.reload}
            </Button>
          </div>
        )}
        {doc && !doc.writable && <Hint className="editor-notice">{S.editor.readOnly}</Hint>}
        {!file && (
          <EmptyState className="empty-state-fill">
            <FileCode className="empty-icon" />
            <strong>{S.editor.noFile}</strong>
            <Hint>{S.editor.noFileHint}</Hint>
          </EmptyState>
        )}
        {file?.loading && <LoadingSkeleton />}
        {file?.notice && (
          <EmptyState className="empty-state-fill">
            <Hint>{file.notice === "binary" ? S.editor.binaryFile : S.editor.tooLarge}</Hint>
          </EmptyState>
        )}
        {doc && (
          <div className="monaco-editor-fill">
            <Editor
              key={doc.path}
              path={editorUri(project.localPath!, doc.path)}
              value={snapshot.content}
              language={language}
              theme={theme}
              beforeMount={defineEditorThemes}
              loading={<LoadingSkeleton />}
              onChange={(value) => doc.edit(value ?? "")}
              options={options}
            />
          </div>
        )}
      </Panel>
    </Group>
  );
}
