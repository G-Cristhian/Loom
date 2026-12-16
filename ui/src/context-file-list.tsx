import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { MAX_CONTEXT_BYTES, type ContextFileStatus } from "../../src/context-files";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Badge } from "./components/ui/badge";
import { Hint } from "./shared";
import { request } from "./lib/bridge-request";

interface Props { scope: "agent" | "project"; id: string }
export function ContextFileList(props: Props) {
  return <FileList key={`${props.scope}:${props.id}`} {...props} />;
}

function FileList({ scope, id }: Props) {
  const [paths, setPaths] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<ContextFileStatus[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const pending = useRef(false);
  const bridge = window.loom[scope === "agent" ? "agents" : "projects"];
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const items = await request<{ id: string; contextFiles: string[] }[]>(() => bridge.list());
        const saved = items.find((item) => item.id === id);
        if (!saved) throw new Error();
        if (!cancelled) setPaths(saved.contextFiles);
        const status = await request(() => window.loom.contextFiles.status(saved.contextFiles));
        if (!cancelled) setStatuses(status);
      } catch { if (!cancelled) setError(S.contextFiles.loadError); }
      finally { if (!cancelled) setBusy(false); }
    })();
    return () => { cancelled = true; };
  }, [bridge, id]);

  async function change(path?: string) {
    if (pending.current || busy) return;
    pending.current = true;
    setBusy(true); setError(undefined);
    try {
      const saved = await request<{ contextFiles: string[] }>(() => path === undefined
        ? bridge.addContextFiles(id) : bridge.removeContextFile(id, path));
      setPaths(saved.contextFiles); setStatuses([]);
      try { setStatuses(await request(() => window.loom.contextFiles.status(saved.contextFiles))); }
      catch { setError(S.contextFiles.loadError); }
    } catch { setError(path === undefined ? S.contextFiles.addError : S.contextFiles.removeError); }
    finally { pending.current = false; setBusy(false); }
  }

  return <>
    <Button type="button" variant="outline" size="sm" className="self-start" disabled={busy}
      onClick={() => void change()}>{S.contextFiles.add}</Button>
    {paths.length ? <ul className="min-w-0">{paths.map((path) => {
      const status = statuses.find((item) => item.path === path);
      return <li key={path} className="flex min-w-0 items-center gap-2 py-1">
        <span className="mono min-w-0 flex-1 truncate" title={path}>{path}</span>
        {status && !status.found && <Badge className="shrink-0 text-amber-700 dark:text-amber-400">{S.contextFiles.notFound}</Badge>}
        {status?.size !== undefined && status.size > MAX_CONTEXT_BYTES && <Badge className="shrink-0 text-amber-700 dark:text-amber-400">{S.contextFiles.large}</Badge>}
        <Button type="button" variant="ghost" size="icon-sm" className="shrink-0" aria-label={S.contextFiles.remove}
          disabled={busy} onClick={() => void change(path)}><X aria-hidden="true" /></Button>
      </li>;
    })}</ul> : !busy && !error && <Hint>{S.contextFiles.empty}</Hint>}
    {error && <Hint error>{error}</Hint>}
  </>;
}
