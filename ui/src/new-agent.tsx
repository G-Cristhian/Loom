import { useId, useState } from "react";
import { S } from "../../src/strings";
import { createAgentDraft, type AgentDraft } from "../../src/agents/agent.js";
import {
  AGENT_TEMPLATES,
  createAgentTemplateDraft,
  type AgentTemplate,
  type AgentTemplateId,
} from "../../src/agents/agent-templates.js";
import { BACKENDS } from "../../src/agents/agent-data.js";
import { AgentBuilder } from "./agent-builder";
import type { AgentFormProps } from "./builder/use-agent-form";
import { FormHeader } from "./builder/form-header";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { AgentIconTile } from "./agent-card";
import { Breadcrumb } from "./shared";

const text = S.builder.templatePicker;

export function NewAgent(props: AgentFormProps) {
  const [selection, setSelection] = useState<{
    draft: AgentDraft;
    template?: AgentTemplate;
  } | null>(null);
  const [previousTemplateId, setPreviousTemplateId] = useState<AgentTemplateId | null>(null);
  const titleId = useId();

  if (selection)
    return (
      <AgentBuilder
        {...props}
        preset={selection.draft}
        template={selection.template}
        onChangeTemplate={() => {
          setPreviousTemplateId(selection.template?.id ?? null);
          setSelection(null);
        }}
      />
    );

  return (
    <div className="builder">
      <Breadcrumb name={S.home.newAgent} href="#/agents" label={S.profile.agents} />
      <FormHeader
        title={text.title}
        titleId={titleId}
        description={text.description}
        saveLabel={S.builder.save}
        saving={false}
        error={null}
        showSave={false}
        onCancel={props.onExit}
      />
      <div
        role="group"
        aria-labelledby={titleId}
        className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
      >
        <Card className="gap-0 p-0">
          <Button
            type="button"
            variant="ghost"
            autoFocus={previousTemplateId === null}
            className="h-full w-full flex-col items-stretch justify-start gap-3 whitespace-normal rounded-xl p-5 text-left"
            aria-labelledby="template-blank-name"
            aria-describedby="template-blank-description"
            onClick={() => setSelection({ draft: createAgentDraft() })}
          >
            <span className="library-name text-base font-semibold">
              <AgentIconTile />
              <span id="template-blank-name">{text.blank}</span>
            </span>
            <span
              id="template-blank-description"
              className="text-sm font-normal text-muted-foreground"
            >
              {text.blankDescription}
            </span>
          </Button>
        </Card>
        {AGENT_TEMPLATES.map((template) => (
          <Card key={template.id} className="gap-0 p-0">
            <Button
              type="button"
              variant="ghost"
              autoFocus={previousTemplateId === template.id}
              className="h-full w-full flex-col items-stretch justify-start gap-3 whitespace-normal rounded-xl p-5 text-left"
              aria-labelledby={`template-${template.id}-name`}
              aria-describedby={`template-${template.id}-description`}
              onClick={() =>
                setSelection({ draft: createAgentTemplateDraft(template.id), template })
              }
            >
              <span className="library-name text-base font-semibold">
                <AgentIconTile identity={template} />
                <span id={`template-${template.id}-name`}>{template.name}</span>
              </span>
              <span
                id={`template-${template.id}-description`}
                className="flex flex-col gap-2 text-sm font-normal text-muted-foreground"
              >
                <span>{template.description}</span>
                <span>{text.recommended(BACKENDS[template.provider].label)}</span>
                <span>{text.contextFiles(template.contextFileTypes)}</span>
              </span>
            </Button>
          </Card>
        ))}
      </div>
    </div>
  );
}
