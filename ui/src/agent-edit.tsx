import { useRef } from "react";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { AgentFormSection, EDIT_SECTIONS, type EditSection } from "./builder/agent-form-section";
import { useAgentForm, type AgentFormProps } from "./builder/use-agent-form";
import { FormHeader } from "./builder/form-header";
import { Card } from "./components/ui/card";
import { ImportedBanner } from "./transfer/imported-banner";

export function AgentEdit({ agent, onExit, ...actions }: AgentFormProps & { agent: SavedAgent }) {
  const sections = useRef<Partial<Record<EditSection, HTMLElement>>>({});
  const form = useAgentForm({ ...actions, onExit, initial: agent, onInvalid: (id) => {
    const section = sections.current[id];
    section?.scrollIntoView({ block: "start" });
    section?.focus({ preventScroll: true });
  } });
  return <div className="builder">
    <ImportedBanner imported={agent.imported} contextFiles={agent.contextFiles} />
    <FormHeader title={S.common.editAgent} description={S.edit.description} saveLabel={S.edit.save}
      saving={form.saving} error={form.saveError || form.rawError} onSave={form.save} onCancel={onExit} />
    <Card className="panel edit-sections">
      {EDIT_SECTIONS.map((id) => <section key={id} ref={(element) => { if (element) sections.current[id] = element; }}
        className="form" aria-labelledby={`edit-${id}`} tabIndex={-1}>
        <h2 id={`edit-${id}`}>{S.builder.sections[id]}</h2>
        <AgentFormSection id={id} form={form} />
      </section>)}
      {agent.knowledgeBase && <section className="form" aria-labelledby="edit-knowledge" tabIndex={-1}>
        <h2 id="edit-knowledge">{S.knowledgeBase.title}</h2><AgentFormSection id="knowledge" form={form} />
      </section>}
    </Card>
  </div>;
}
