import { useState } from "react";
import { ChevronDown, ChevronRight, File, Folder, MapPin } from "lucide-react";
import type { EditorDirectory } from "../../../src/projects/editor";
import { S } from "../../../src/strings";
import { listEditorFiles } from "../lib/editor-store";
import { LoadingSkeleton, RetryHint } from "../shared";
import { useLoadOnce } from "../lib/use-load-once";

type TreeProps = {
  projectId: string;
  selected?: string;
  showHidden: boolean;
  onSelect: (path: string) => void;
  onUnavailable: () => void;
};
function Directory({ path, name, ...props }: TreeProps & { path: string; name: string }) {
  const [expanded, setExpanded] = useState(false);
  const {
    value: listing,
    loading,
    error,
    load,
    loadOnce,
  } = useLoadOnce(async () => {
    const result = await listEditorFiles(props.projectId, path);
    if (result.kind === "unavailable") {
      props.onUnavailable();
      return undefined;
    }
    return result;
  });
  return (
    <li>
      <button
        className="filetree-row"
        aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
          if (!expanded) loadOnce();
        }}
      >
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <Folder size={14} />
        <span>{name}</span>
      </button>
      <div className="filetree-children" hidden={!expanded}>
        {loading && <LoadingSkeleton />}
        {error && (
          <div className="editor-notice">
            <RetryHint size="sm" onRetry={load}>
              {S.editor.treeError}
            </RetryHint>
          </div>
        )}
        {listing && <FileTree {...props} path={path} listing={listing} />}
      </div>
    </li>
  );
}
export function FileTree({
  listing,
  path = "",
  ...props
}: TreeProps & { listing: EditorDirectory; path?: string }) {
  return (
    <ul className="filetree-list">
      {listing.entries
        .filter((entry) => props.showHidden || !entry.name.startsWith("."))
        .map((entry) => {
          const child = path ? `${path}/${entry.name}` : entry.name;
          if (entry.kind === "dir")
            return <Directory key={child} {...props} path={child} name={entry.name} />;
          const selected = props.selected === child;
          return (
            <li key={child}>
              <button
                className={`filetree-row${selected ? " filetree-selected" : ""}`}
                aria-current={selected ? "true" : undefined}
                onClick={() => props.onSelect(child)}
              >
                <File size={14} />
                <span>{entry.name}</span>
                {entry.pinned && (
                  <MapPin
                    size={10}
                    className="filetree-pin"
                    role="img"
                    aria-label={S.editor.pinned}
                  />
                )}
              </button>
            </li>
          );
        })}
      {listing.truncated && <li className="editor-notice">{S.editor.moreFiles}</li>}
    </ul>
  );
}
