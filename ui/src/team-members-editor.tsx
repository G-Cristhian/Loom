import { useEffect, useMemo, useRef } from "react";
import { X } from "lucide-react";
import type { SavedAgent } from "../../src/agents/agent.js";
import { MAX_TEAM_MEMBERS, type TeamMember } from "../../src/teams/team.js";
import { S } from "../../src/strings";
import { AgentIconTile } from "./agent-card";
import { AgentPickerList } from "./agent-picker";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { NEW_AGENT_ROUTE } from "./lib/hash-router";
import { MemberName, useAgentNames } from "./member-name";
import { Field, Hint, NativeSelect } from "./shared";

export function TeamMembersEditor({
  members,
  onChange,
  lead,
  onLeadChange,
  attempted,
  agents,
  loading,
  loadError,
  roleInputs,
}: {
  members: TeamMember[];
  onChange: (change: (members: TeamMember[]) => TeamMember[]) => void;
  lead?: string;
  onLeadChange: (id: string) => void;
  attempted: boolean;
  agents: SavedAgent[];
  loading: boolean;
  loadError: boolean;
  roleInputs: Map<string, HTMLInputElement>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const added = useRef<string | null>(null);
  const agentNames = useAgentNames(agents);
  const agentsById = useMemo(() => new Map(agents.map((agent) => [agent.id, agent])), [agents]);
  const memberIds = new Set(members.map((member) => member.agentSlug));
  const available = agents.filter((agent) => !memberIds.has(agent.id));
  const full = members.length >= MAX_TEAM_MEMBERS;
  useEffect(() => {
    if (added.current) roleInputs.get(added.current)?.focus();
    added.current = null;
  }, [members, roleInputs]);

  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        {S.teams.memberCount(members.length)}
      </h2>
      {members.length > 0 && (
        <div>
          <div className="member-columns" aria-hidden="true">
            <span>{S.teams.agent}</span>
            <span>{S.teams.roleLabel}</span>
          </div>
          <ul className="member-rows">
            {members.map((member) => {
              const agent = agentsById.get(member.agentSlug);
              const name =
                agent?.identity.name ??
                (loading || loadError ? member.agentSlug : S.teams.detail.deleted);
              return (
                <li key={member.agentSlug}>
                  <AgentIconTile identity={agent?.identity} />
                  <div className="member-row-name">
                    <MemberName
                      as="h3"
                      slug={member.agentSlug}
                      agentNames={agentNames}
                      loading={loading}
                      loadError={loadError}
                    />
                    {agent && <Hint>{agent.identity.role || S.library.noRole}</Hint>}
                  </div>
                  <Field
                    label={S.teams.roleLabel}
                    error={attempted && !member.roleLabel.trim() ? S.teams.roleError : null}
                  >
                    <Input
                      value={member.roleLabel}
                      placeholder={S.teams.rolePlaceholder}
                      required
                      aria-required
                      maxLength={100}
                      ref={(input) => {
                        if (input) roleInputs.set(member.agentSlug, input);
                        else roleInputs.delete(member.agentSlug);
                      }}
                      onChange={(event) => {
                        const roleLabel = event.target.value;
                        onChange((current) =>
                          current.map((item) =>
                            item.agentSlug === member.agentSlug ? { ...item, roleLabel } : item,
                          ),
                        );
                      }}
                    />
                  </Field>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={S.teams.removeMember(name)}
                    title={S.common.remove}
                    onClick={() => {
                      onChange((current) =>
                        current.filter((item) => item.agentSlug !== member.agentSlug),
                      );
                      heading.current?.focus();
                    }}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {members.length > 0 && !loading && !loadError && (
        <Field label={S.teams.lead}>
          <NativeSelect value={lead ?? ""} onChange={(event) => onLeadChange(event.target.value)}>
            {members.map((member) => (
              <option key={member.agentSlug} value={member.agentSlug}>
                {agentNames.get(member.agentSlug) ?? member.agentSlug}
              </option>
            ))}
          </NativeSelect>
        </Field>
      )}
      {loading ? (
        <Hint>{S.library.loading}</Hint>
      ) : loadError ? (
        <Hint error>{S.library.loadError}</Hint>
      ) : !agents.length ? (
        <Hint>
          {S.teams.noAgents}{" "}
          <a className="underline" href={NEW_AGENT_ROUTE}>
            {S.home.newAgent}
          </a>
        </Hint>
      ) : full ? (
        <Hint>{S.teams.memberLimit}</Hint>
      ) : !available.length ? (
        <Hint>{S.teams.allAdded}</Hint>
      ) : (
        <div className="available-agents" role="group" aria-label={S.teams.availableAgents}>
          <h3>{S.teams.availableAgents}</h3>
          <AgentPickerList
            agents={available}
            onAdd={(agent) => {
              added.current = agent.id;
              onChange((current) =>
                current.some((item) => item.agentSlug === agent.id)
                  ? current
                  : [...current, { agentSlug: agent.id, roleLabel: "" }],
              );
            }}
          />
        </div>
      )}
    </>
  );
}
