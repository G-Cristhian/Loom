import { useRef, useState } from "react";
import { Brain, Braces, FlaskConical, ListChecks, Plug, User, Wrench } from "lucide-react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Input } from "./components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Field, Hint } from "./shared";
import type { AgentDraft, Harness } from "../../src/agents/agent.js";
import type { AgentTemplate } from "../../src/agents/agent-templates.js";
import { harnessToConfig } from "../../src/agents/harness-config.js";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";

import { FormHeader } from "./builder/form-header";
import { AgentFormSection, EDIT_SECTIONS } from "./builder/agent-form-section";
import { useAgentForm, type AgentFormProps } from "./builder/use-agent-form";

const ICONS = { identity: User, backend: Plug, harness: Braces, skills: ListChecks, memory: Brain, tools: Wrench, preview: FlaskConical };
const SECTIONS = [...EDIT_SECTIONS, "preview" as const].map((id) => ({ id, icon: ICONS[id] }));

export function AgentBuilder({ onExit, preset, template, onChangeTemplate, ...actions }: AgentFormProps & {
  preset?: AgentDraft; template?: AgentTemplate; onChangeTemplate?: () => void;
}) {
  const [section, setSection] = useState("identity");
  const [confirmChange, setConfirmChange] = useState(false);
  const templateTrigger = useRef<HTMLButtonElement>(null);
  const form = useAgentForm({ ...actions, preset, onExit, onInvalid: setSection });
  const { draft, rawError } = form;
  const text = S.builder.templatePicker;

  return (
    <div className="builder">
      <FormHeader title={S.builder.title} description={S.builder.description} saveLabel={S.builder.save}
        saving={form.saving} error={form.saveError || form.rawError} onSave={form.save} onCancel={onExit}>
        {onChangeTemplate && <Button ref={templateTrigger} type="button" variant="outline" disabled={form.saving}
          onClick={() => { if (form.dirty) setConfirmChange(true); else onChangeTemplate(); }}>{text.change}</Button>}
      </FormHeader>
      {template && <Hint>
        {text.startedFrom(template.name)}{" "}{text.contextFiles(template.contextFileTypes)}{" "}{text.contextHint}
      </Hint>}
      <Tabs orientation="vertical" value={section} onValueChange={setSection} className="builder-layout">
        <TabsList aria-label={S.builder.navigation} className="sticky top-[calc(var(--topbar-h)+24px)] w-full self-start gap-2">
          {SECTIONS.map(({ id, icon: Icon }) => <TabsTrigger key={id} value={id} className="gap-2 p-2">
            <Icon aria-hidden="true" />{S.builder.sections[id]}
          </TabsTrigger>)}
        </TabsList>
        <Card className="panel">
          {EDIT_SECTIONS.map((id) => <TabsContent key={id} value={id} className="form">
            <h2>{S.builder.sections[id]}</h2>
            <AgentFormSection id={id} form={form} />
          </TabsContent>)}
          <TabsContent value="preview" forceMount hidden={section !== "preview"} className="form">
            <h2>{S.builder.sections.preview}</h2>
            <PreviewPanel harness={draft.harness} invalid={!!rawError} />
          </TabsContent>
        </Card>
      </Tabs>
      <Dialog open={confirmChange} onOpenChange={setConfirmChange}>
        <DialogContent className="confirm-dialog"
          onCloseAutoFocus={(event) => { event.preventDefault(); templateTrigger.current?.focus(); }}>
          <DialogHeader>
            <DialogTitle>{text.changeTitle}</DialogTitle>
            <DialogDescription>{text.changeDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline">{text.keep}</Button></DialogClose>
            <Button type="button" onClick={onChangeTemplate}>{text.confirm}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PreviewPanel({ harness, invalid }: { harness: Harness; invalid: boolean }) {
  const [prompt, setPrompt] = useState("");
  const [response, setResponse] = useState<{ prompt: string; config: string } | null>(null);
  return <>
    <Hint>{S.preview.hint}</Hint>
    {invalid && <Hint error>{S.preview.invalid}</Hint>}
    <form className="form" onSubmit={(event) => {
      event.preventDefault();
      if (prompt.trim() && !invalid) setResponse({ prompt, config: harnessToConfig(harness) });
    }}>
      <Field label={S.preview.prompt}>
        <Input value={prompt} placeholder={S.preview.placeholder} onChange={(event) => setPrompt(event.target.value)} />
      </Field>
      <div><Button type="submit" disabled={!prompt.trim() || invalid}>{S.preview.send}</Button></div>
    </form>
    <div className="preview-response" role="status" aria-label={S.preview.response}>
      <h3>{S.preview.response}</h3>
      {response ? <>
        <h4>{S.preview.promptHeading}</h4><pre>{response.prompt}</pre>
        <h4>{S.preview.harnessHeading}</h4><pre>{response.config}</pre>
      </> : <Hint>{S.preview.empty}</Hint>}
    </div>
  </>;
}
