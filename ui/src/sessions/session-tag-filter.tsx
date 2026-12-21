import { useEffect, useId, useMemo, useState } from "react";
import type { SessionSummary } from "../../../src/sessions/session";
import { S } from "../../../src/strings";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";

export function SessionTagBadges({ tags = [] }: { tags?: string[] }) {
  return tags.length ? <div className="flex flex-wrap gap-1">
    {tags.slice(0, 3).map((tag) => <Badge key={tag} className="break-all">{tag}</Badge>)}
    {tags.length > 3 && <Badge>{S.sessions.tags.more(tags.length - 3)}</Badge>}
  </div> : null;
}

export function useSessionTagFilter(items: SessionSummary[]) {
  const [selected, setSelected] = useState<string[]>([]);
  const [changed, setChanged] = useState(false);
  const tags = useMemo(() => {
    const names = new Map<string, string>();
    for (const item of items) for (const tag of item.tags ?? []) {
      const key = tag.toLowerCase();
      if (!names.has(key)) names.set(key, tag);
    }
    return [...names].sort(([a], [b]) => a.localeCompare(b));
  }, [items]);
  useEffect(() => {
    const used = new Set(tags.map(([key]) => key));
    setSelected((current) => current.every((key) => used.has(key)) ? current : current.filter((key) => used.has(key)));
  }, [tags]);
  return {
    tags, selected, changed,
    matches: (item?: SessionSummary) => selected.every((key) => item?.tags?.some((tag) => tag.toLowerCase() === key)),
    toggle: (key: string) => { setChanged(true); setSelected((current) => current.includes(key) ? current.filter((tag) => tag !== key) : [...current, key]); },
    clear: () => { setChanged(true); setSelected([]); },
  };
}

export function SessionTagFilter({ filter }: { filter: ReturnType<typeof useSessionTagFilter> }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  if (!filter.tags.length) return null;
  return <div role="group" aria-labelledby={id} className="flex flex-col gap-2">
    <span id={id} className="text-sm">{S.sessions.tags.filter}</span>
    <div className="flex flex-wrap gap-1">
      {(expanded ? filter.tags : filter.tags.slice(0, 15)).map(([key, name]) => <Button key={key} size="sm"
        variant={filter.selected.includes(key) ? "default" : "outline"} className="h-auto whitespace-normal break-all"
        aria-pressed={filter.selected.includes(key)} onClick={() => filter.toggle(key)}>{name}</Button>)}
    </div>
    {filter.tags.length > 15 && <Button size="sm" variant="ghost" aria-expanded={expanded}
      onClick={() => setExpanded((value) => !value)}>{expanded ? S.sessions.tags.showLess : S.sessions.tags.showAll}</Button>}
    {!!filter.selected.length && <Button size="sm" variant="ghost" onClick={filter.clear}>{S.sessions.tags.clear}</Button>}
  </div>;
}
