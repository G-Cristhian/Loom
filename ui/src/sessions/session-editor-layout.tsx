import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import type { SavedProject } from "../../../src/projects/project";
import type { EditorListing } from "../../../src/projects/editor";
import { S } from "../../../src/strings";
import { listEditorFiles } from "../lib/editor-store";
import { LoadingSkeleton, RetryHint } from "../shared";

const EditorPane = lazy(() => import("../editor/editor-pane"));

export function SessionEditorLayout({
  project,
  children,
}: {
  project: SavedProject;
  children: ReactNode;
}) {
  const [listing, setListing] = useState<EditorListing>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const unavailable = useCallback(() => setListing({ kind: "unavailable" }), []);
  useEffect(() => {
    let cancelled = false;
    setError(false);
    void listEditorFiles(project.id, "")
      .then((result) => {
        if (!cancelled) setListing(result);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [project.id, project.localPath, retry]);
  const available = listing?.kind === "directory";
  return (
    <>
      {error && (
        <div className="editor-notice">
          <RetryHint size="sm" onRetry={() => setRetry((value) => value + 1)}>
            {S.editor.treeError}
          </RetryHint>
        </div>
      )}
      <Group orientation="horizontal" className="session-editor-layout">
        <Panel defaultSize={available ? "45%" : "100%"} minSize="28%">
          {children}
        </Panel>
        {available && (
          <>
            <Separator className="editor-resize" aria-label={S.editor.resize} />
            <Panel defaultSize="55%" minSize="30%">
              <Suspense fallback={<LoadingSkeleton />}>
                <EditorPane project={project} root={listing} onUnavailable={unavailable} />
              </Suspense>
            </Panel>
          </>
        )}
      </Group>
    </>
  );
}
