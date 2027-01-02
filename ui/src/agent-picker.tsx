import { useState } from "react";
import { Plus, Search } from "lucide-react";
import type { SavedAgent } from "../../src/agents/agent.js";
import { S } from "../../src/strings";
import { AgentIconTile } from "./agent-card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import { Hint } from "./shared";

const text = S.agentPicker;

export function AgentPickerList({
  agents,
  onAdd,
  disabled,
}: {
  agents: SavedAgent[];
  onAdd: (agent: SavedAgent) => void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = agents.filter(({ identity }) => {
    const content = `${identity.name}\n${identity.role}`.toLowerCase();
    return words.every((word) => content.includes(word));
  });
  return (
    <>
      <div className="library-search">
        <Search aria-hidden="true" />
        <input
          type="search"
          value={query}
          aria-label={S.library.search}
          placeholder={S.library.searchPlaceholder}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      </div>
      {shown.length ? (
        <ul className="agent-picker">
          {shown.map((agent) => (
            <li key={agent.id}>
              <button
                type="button"
                disabled={disabled}
                aria-label={text.add(agent.identity.name)}
                onClick={() => onAdd(agent)}
              >
                <AgentIconTile identity={agent.identity} />
                <span>
                  <strong>{agent.identity.name}</strong>
                  <small>{agent.identity.role || S.library.noRole}</small>
                </span>
                <Plus aria-hidden="true" className="agent-picker-add" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Hint role="status">{S.library.noMatches}</Hint>
      )}
    </>
  );
}

export function AgentPickerDialog({
  open,
  onOpenChange,
  title,
  description,
  ...list
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
} & Parameters<typeof AgentPickerList>[0]) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="picker-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <AgentPickerList {...list} />
      </DialogContent>
    </Dialog>
  );
}
