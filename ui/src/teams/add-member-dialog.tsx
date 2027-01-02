import { useRef, useState } from "react";
import type { SavedAgent } from "../../../src/agents/agent.js";
import type { TeamMember } from "../../../src/teams/team.js";
import { S } from "../../../src/strings";
import { AgentIconTile } from "../agent-card";
import { AgentPickerList } from "../agent-picker";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { useFormSubmit } from "../lib/use-form-submit";
import { Field, Hint } from "../shared";

const text = S.teams.addMember;

function AddMemberForm({
  teamName,
  agents,
  onAdd,
  onDone,
}: {
  teamName: string;
  agents: SavedAgent[];
  onAdd: (member: TeamMember) => Promise<void>;
  onDone: () => void;
}) {
  const [agent, setAgent] = useState<SavedAgent | null>(null);
  const [role, setRole] = useState("");
  const [attempted, setAttempted] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { submit, saving, error, setError } = useFormSubmit(
    async () => {
      await onAdd({ agentSlug: agent!.id, roleLabel: role.trim() });
      onDone();
    },
    { invalid: S.teams.invalidError, storage: S.teams.saveError },
  );

  if (!agent)
    return (
      <>
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>{text.chooseHint(teamName)}</DialogDescription>
        </DialogHeader>
        <AgentPickerList agents={agents} onAdd={setAgent} />
      </>
    );
  return (
    <form
      className="add-member-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        setAttempted(true);
        if (role.trim()) void submit();
        else input.current?.focus();
      }}
    >
      <DialogHeader>
        <DialogTitle>{text.title}</DialogTitle>
        <DialogDescription>{text.roleHint(agent.identity.name)}</DialogDescription>
      </DialogHeader>
      <div className="confirm-item">
        <AgentIconTile identity={agent.identity} />
        {agent.identity.name}
      </div>
      <Field label={S.teams.roleLabel} error={attempted && !role.trim() ? S.teams.roleError : null}>
        <Input
          ref={input}
          autoFocus
          value={role}
          placeholder={S.teams.rolePlaceholder}
          required
          aria-required
          maxLength={100}
          disabled={saving}
          onChange={(event) => setRole(event.target.value)}
        />
      </Field>
      {error && <Hint error>{error}</Hint>}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => {
            setAgent(null);
            setError(null);
            setAttempted(false);
          }}
        >
          {text.back}
        </Button>
        <Button type="submit" disabled={saving}>
          {text.save}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function AddMemberDialog({
  open,
  onOpenChange,
  ...form
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
} & Omit<Parameters<typeof AddMemberForm>[0], "onDone">) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="picker-dialog">
        <AddMemberForm {...form} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}
