import { useState } from "react";
import { S } from "../../src/strings";
import { createAgentDraft, type AgentDraft } from "../../src/agents/agent.js";
import { AGENT_TEMPLATES, createAgentTemplateDraft, type AgentTemplate } from "../../src/agents/agent-templates.js";
import { BACKENDS } from "../../src/agents/agent-data.js";
import { AgentBuilder } from "./agent-builder";
import type { AgentFormProps } from "./builder/use-agent-form";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";

const text = S.builder.templatePicker;

export function NewAgent(props: AgentFormProps) {
  const [selection, setSelection] = useState<{ draft: AgentDraft; template?: AgentTemplate } | null>(null);

  if (selection) return <AgentBuilder {...props} preset={selection.draft} template={selection.template}
    onChangeTemplate={() => setSelection(null)} />;

  return <div className="builder">
    <header className="page-head">
      <div><h1>{text.title}</h1><p className="description">{text.description}</p></div>
      <Button type="button" variant="outline" onClick={props.onExit}>{S.builder.cancel}</Button>
    </header>
    <div role="group" aria-label={text.title} className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      <Card className="gap-0 p-0">
        <Button type="button" variant="ghost" autoFocus className="h-full w-full flex-col items-stretch gap-3 whitespace-normal rounded-xl p-5 text-left"
          aria-labelledby="template-blank-name" aria-describedby="template-blank-description"
          onClick={() => setSelection({ draft: createAgentDraft() })}>
          <span id="template-blank-name" className="text-base font-semibold">{text.blank}</span>
          <span id="template-blank-description" className="text-sm font-normal text-muted-foreground">{text.blankDescription}</span>
        </Button>
      </Card>
      {AGENT_TEMPLATES.map((template) => <Card key={template.id} className="gap-0 p-0">
        <Button type="button" variant="ghost"
          className="h-full w-full flex-col items-stretch gap-3 whitespace-normal rounded-xl p-5 text-left"
          aria-labelledby={`template-${template.id}-name`} aria-describedby={`template-${template.id}-description`}
          onClick={() => setSelection({ draft: createAgentTemplateDraft(template.id), template })}>
          <span id={`template-${template.id}-name`} className="library-name text-base font-semibold">
            <span className="agent-dot" data-color={template.color} aria-hidden="true" />{template.name}
          </span>
          <span id={`template-${template.id}-description`} className="flex flex-col gap-2 text-sm font-normal text-muted-foreground">
            <span>{template.description}</span>
            <span>{text.recommended(BACKENDS[template.provider].label)}</span>
            <span>{text.contextFiles(template.contextFileTypes)}</span>
          </span>
        </Button>
      </Card>)}
    </div>
  </div>;
}
