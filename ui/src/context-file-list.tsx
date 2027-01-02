import { useEffect, useRef, useState, type ReactNode } from "react";
import { FileText, X } from "lucide-react";
import {
  MAX_CONTEXT_BYTES,
  type ContextFileScope,
  type ContextFileStatus,
} from "../../src/context-files";
import { StorageError } from "../../src/storage-result";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Badge } from "./components/ui/badge";
import { Hint, formatMediumDate } from "./shared";
import { formatBytes } from "./lib/format-bytes";
import { request, requestError } from "./lib/bridge-request";

function WarnBadge({ children }: { children: ReactNode }) {
  return <Badge className="shrink-0 text-amber-700 dark:text-amber-400">{children}</Badge>;
}

export const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function useContextFileStatus(scope: ContextFileScope, id: string, paths: string[]) {
  const [statuses, setStatuses] = useState<ContextFileStatus[]>([]);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setStatuses([]);
    setLoadError(false);
    void request(() => window.loom.contextFiles.status(scope, id))
      .then((status) => {
        if (!cancelled) setStatuses(status);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, id, paths]);
  return { statuses, loadError };
}

export function ContextFileList({
  scope,
  id,
  paths,
  onAdd,
  onRemove,
}: {
  scope: ContextFileScope;
  id: string;
  paths: string[];
  onAdd: () => Promise<void>;
  onRemove: (path: string) => Promise<void>;
}) {
  const { statuses, loadError } = useContextFileStatus(scope, id, paths);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const pending = useRef(false);

  async function change(path?: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await (path === undefined ? onAdd() : onRemove(path));
    } catch (error) {
      setError(
        requestError(
          error,
          path !== undefined
            ? S.contextFiles.removeError
            : error instanceof StorageError && error.code === "invalid"
              ? S.contextFiles.limitError
              : S.contextFiles.addError,
        ),
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start card-action"
        disabled={busy || window.loom?.isWebBrowser}
        onClick={() => void change()}
      >
        {S.contextFiles.add}
      </Button>
      {window.loom?.isWebBrowser && <Hint>{S.browserAccess.desktopOnly}</Hint>}
      {paths.length ? (
        <ul className="min-w-0">
          {paths.map((path) => {
            const status = statuses.find((item) => item.path === path);
            return (
              <li key={path} className="flex min-w-0 items-center gap-2 py-1">
                <FileText aria-hidden="true" className="size-5 shrink-0" />
                <span className="context-file">
                  <span>{fileName(path)}</span>
                  <span className="mono hint" title={path}>
                    {path}
                  </span>
                </span>
                {status?.state === "ok" && (
                  <span className="context-file-facts hint">
                    <span>{formatBytes(status.size)}</span>
                    <time dateTime={status.modifiedAt}>{formatMediumDate(status.modifiedAt)}</time>
                  </span>
                )}
                {status?.state === "missing" && <WarnBadge>{S.contextFiles.notFound}</WarnBadge>}
                {status?.state === "unreadable" && (
                  <WarnBadge>{S.contextFiles.unreadable}</WarnBadge>
                )}
                {status?.state === "ok" && status.size > MAX_CONTEXT_BYTES && (
                  <WarnBadge>{S.contextFiles.large}</WarnBadge>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0"
                  aria-label={S.contextFiles.remove}
                  disabled={busy || window.loom?.isWebBrowser}
                  onClick={() => void change(path)}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <Hint>{S.contextFiles.empty}</Hint>
      )}
      {(error || loadError) && <Hint error>{error ?? S.contextFiles.loadError}</Hint>}
    </>
  );
}
