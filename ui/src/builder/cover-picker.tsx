import { useRef, useState } from "react";
import { Image } from "lucide-react";
import { COVER_TOPICS, coverFor, coverLabel, type AgentCover, type CoverId, type CoverTopic } from "../../../src/agents/agent-covers.js";
import type { AgentDraft } from "../../../src/agents/agent.js";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "../components/ui/dialog";
import { coverThumbUrl } from "../lib/covers";
import { Field, NativeSelect } from "../shared";

const text = S.identity;
const TOPICS = Object.keys(COVER_TOPICS) as CoverTopic[];

export function CoverPicker({ identity, onChange }: { identity: AgentDraft["identity"]; onChange: (cover: AgentCover) => void }) {
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState<CoverTopic | "">("");
  const selected = useRef<HTMLButtonElement>(null);
  const covers: readonly CoverId[] = topic ? COVER_TOPICS[topic] : TOPICS.flatMap((id) => COVER_TOPICS[id]);
  function option(cover: AgentCover, label: string) {
    const active = identity.cover === cover;
    return <button key={cover} ref={active ? selected : undefined} type="button" className="cover-option" aria-pressed={active}
      onClick={() => { onChange(cover); setOpen(false); }}>
      <img src={coverThumbUrl(coverFor({ color: identity.color, cover }))} alt="" loading="lazy" /><span>{label}</span>
    </button>;
  }
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button type="button" variant="outline" className="self-start"><Image aria-hidden="true" />{text.changeCover}</Button></DialogTrigger>
    <DialogContent className="cover-dialog sm:max-w-4xl" onOpenAutoFocus={(event) => {
      if (!selected.current) return;
      event.preventDefault(); selected.current.focus();
    }}>
      <DialogHeader><DialogTitle>{text.changeCover}</DialogTitle><DialogDescription>{text.coverHint}</DialogDescription></DialogHeader>
      <Field label={text.topic}><NativeSelect value={topic} onChange={(event) => setTopic(event.target.value as CoverTopic | "")}>
        <option value="">{text.allTopics}</option>{TOPICS.map((id) => <option key={id} value={id}>{text.topics[id]}</option>)}
      </NativeSelect></Field>
      <div className="cover-options" role="group" aria-label={text.cover}>
        {option("", text.autoCover)}
        {covers.map((id) => option(id, coverLabel(id)))}
      </div>
    </DialogContent>
  </Dialog>;
}
