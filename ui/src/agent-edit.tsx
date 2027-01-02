import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { AgentFormPage, useFormSections } from "./builder/agent-form-page";
import { useAgentForm, type AgentFormProps } from "./builder/use-agent-form";
import { ImportedBanner } from "./transfer/imported-banner";

export function AgentEdit({
  agent,
  roles,
  onExit,
  ...actions
}: AgentFormProps & { agent: SavedAgent }) {
  const sections = useFormSections(agent);
  const form = useAgentForm({ ...actions, onExit, initial: agent, onInvalid: sections.show });
  return (
    <AgentFormPage
      form={form}
      sections={sections}
      title={S.common.editAgent}
      crumb={agent.identity.name}
      saveLabel={S.edit.save}
      roles={roles}
      knowledge={!!agent.knowledgeBase}
      onExit={onExit}
      notice={<ImportedBanner imported={agent.imported} contextFiles={agent.contextFiles} />}
    />
  );
}
