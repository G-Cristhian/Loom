import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, File, Folder, MapPin } from "lucide-react";
import type { EditorDirectory } from "../../../src/projects/editor";
import { S } from "../../../src/strings";
import { listEditorFiles } from "../lib/editor-store";
import { Button } from "../components/ui/button";

type TreeProps = { projectId: string; selected?: string; showHidden: boolean; onSelect: (path: string) => void; onUnavailable: () => void };
export function TreeLoading() { return <div className="filetree-loading" aria-label={S.editor.loadingEditor}>
  <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
</div>; }
function Directory({ path, name, ...props }: TreeProps & { path: string; name: string }) {
  const [expanded, setExpanded] = useState(false);
  const [listing, setListing] = useState<EditorDirectory>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function load() {
    setLoading(true); setError(false);
    try {
      const result = await listEditorFiles(props.projectId, path);
      if (!mounted.current) return;
      if (result.kind === "unavailable") props.onUnavailable();
      else setListing(result);
    } catch { if (mounted.current) setError(true); }
    finally { if (mounted.current) setLoading(false); }
  }
  return <li>
    <button className="filetree-row" aria-expanded={expanded} onClick={() => {
      setExpanded(!expanded);
      if (!expanded && !listing && !loading) void load();
    }}>{expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<Folder size={14} /><span>{name}</span></button>
    <div className="filetree-children" hidden={!expanded}>
      {loading && <TreeLoading />}
      {error && <div className="editor-notice"><p>{S.editor.treeError}</p><Button size="sm" variant="outline" onClick={() => void load()}>{S.common.retry}</Button></div>}
      {listing && <FileTree {...props} path={path} listing={listing} />}
    </div>
  </li>;
}
export function FileTree({ listing, path = "", ...props }: TreeProps & { listing: EditorDirectory; path?: string }) {
  return <ul className="filetree-list">{listing.entries.filter((entry) => props.showHidden || !entry.name.startsWith(".")).map((entry) => {
    const child = path ? `${path}/${entry.name}` : entry.name;
    if (entry.kind === "dir") return <Directory key={child} {...props} path={child} name={entry.name} />;
    const selected = props.selected === child;
    return <li key={child}><button className={`filetree-row${selected ? " filetree-selected" : ""}`} aria-label={entry.name}
      aria-current={selected ? "true" : undefined} onClick={() => props.onSelect(child)}>
      <File size={14} /><span>{entry.name}</span>{entry.pinned && <MapPin size={10} className="filetree-pin" role="img" aria-label={S.editor.pinned} />}
    </button></li>;
  })}{listing.truncated && <li className="editor-notice">{S.editor.moreFiles}</li>}</ul>;
}
