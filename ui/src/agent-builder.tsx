import { useRef, useState } from "react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Field, Hint } from "./shared";
import { createAgentDraft, type AgentDraft, type Harness } from "../../src/agents/agent.js";
import type { AgentTemplate } from "../../src/agents/agent-templates.js";
import { harnessToConfig } from "../../src/agents/harness-config.js";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { AgentFormPage, useFormSections } from "./builder/agent-form-page";
import { useAgentForm, type AgentFormProps } from "./builder/use-agent-form";

export function AgentBuilder({ onExit, preset, template, onChangeTemplate, roles, ...actions }: AgentFormProps & {
  preset?: AgentDraft; template?: AgentTemplate; onChangeTemplate?: () => void;
}) {
  const [confirmChange, setConfirmChange] = useState(false);
  const templateTrigger = useRef<HTMLButtonElement>(null);
  const sections = useFormSections(preset ?? createAgentDraft());
  const form = useAgentForm({ ...actions, preset, onExit, onInvalid: sections.show });
  const text = S.builder.templatePicker;

  return <>
    <AgentFormPage form={form} sections={sections} title={S.builder.title} crumb={S.home.newAgent} saveLabel={S.builder.save} roles={roles} onExit={onExit}
      actions={onChangeTemplate && <Button ref={templateTrigger} type="button" variant="outline" disabled={form.saving}
        onClick={() => { if (form.dirty) setConfirmChange(true); else onChangeTemplate(); }}>{text.change}</Button>}
      notice={template && <Hint>{text.startedHint(template.name, template.contextFileTypes)}</Hint>}
      preview={<PreviewPanel harness={form.draft.harness} invalid={!!form.rawError} />} />
    <Dialog open={confirmChange} onOpenChange={setConfirmChange}>
      <DialogContent className="confirm-dialog"
        onCloseAutoFocus={(event) => { event.preventDefault(); templateTrigger.current?.focus(); }}>
        <DialogHeader>
          <DialogTitle>{text.changeTitle}</DialogTitle>
          <DialogDescription>{text.changeDescription}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline">{S.builder.stay}</Button></DialogClose>
          <Button type="button" onClick={onChangeTemplate}>{text.confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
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
