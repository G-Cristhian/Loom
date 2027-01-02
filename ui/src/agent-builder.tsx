import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Field, Hint } from "./shared";
import { createAgentDraft, type AgentDraft } from "../../src/agents/agent.js";
import type { AgentTemplate } from "../../src/agents/agent-templates.js";
import { StorageError } from "../../src/storage-result.js";
import {
  isSessionBackend,
  MAX_MESSAGE_TEXT,
  type SessionTestResult,
} from "../../src/sessions/session.js";
import { stopAgentTest, testAgent } from "./lib/session-store";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import { AgentFormPage, useFormSections } from "./builder/agent-form-page";
import { useAgentForm, type AgentFormProps } from "./builder/use-agent-form";

const MarkdownReply = lazy(() =>
  import("./sessions/markdown-reply").then((module) => ({ default: module.MarkdownReply })),
);

export function AgentBuilder({
  onExit,
  preset,
  template,
  onChangeTemplate,
  roles,
  ...actions
}: AgentFormProps & {
  preset?: AgentDraft;
  template?: AgentTemplate;
  onChangeTemplate?: () => void;
}) {
  const [confirmChange, setConfirmChange] = useState(false);
  const templateTrigger = useRef<HTMLButtonElement>(null);
  const sections = useFormSections(preset ?? createAgentDraft());
  const form = useAgentForm({ ...actions, preset, onExit, onInvalid: sections.show });
  const text = S.builder.templatePicker;

  return (
    <>
      <AgentFormPage
        form={form}
        sections={sections}
        title={S.builder.title}
        crumb={S.home.newAgent}
        saveLabel={S.builder.save}
        roles={roles}
        onExit={onExit}
        actions={
          onChangeTemplate && (
            <Button
              ref={templateTrigger}
              type="button"
              variant="outline"
              disabled={form.saving}
              onClick={() => {
                if (form.dirty) setConfirmChange(true);
                else onChangeTemplate();
              }}
            >
              {text.change}
            </Button>
          )
        }
        notice={
          template && <Hint>{text.startedHint(template.name, template.contextFileTypes)}</Hint>
        }
        preview={<PreviewPanel draft={form.draft} invalid={!!form.rawError} />}
      />
      <Dialog open={confirmChange} onOpenChange={setConfirmChange}>
        <DialogContent
          className="confirm-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            templateTrigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{text.changeTitle}</DialogTitle>
            <DialogDescription>{text.changeDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {S.builder.stay}
              </Button>
            </DialogClose>
            <Button type="button" onClick={onChangeTemplate}>
              {text.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

type TestState =
  | { status: "idle" }
  | { status: "running" | "stopped"; prompt: string }
  | { status: "failed"; prompt: string; error: string }
  | { status: "done"; prompt: string; result: SessionTestResult };

function PreviewPanel({ draft, invalid }: { draft: AgentDraft; invalid: boolean }) {
  const [prompt, setPrompt] = useState("");
  const [state, setState] = useState<TestState>({ status: "idle" });
  const run = useRef<{ stopped: boolean } | null>(null);
  const sendButton = useRef<HTMLButtonElement>(null);
  const text = S.preview;
  const unsupported = !isSessionBackend(draft.backend.id);
  const running = state.status === "running";
  const blocked = !prompt.trim() || invalid || unsupported;

  useEffect(
    () => () => {
      if (run.current) {
        run.current = null;
        void stopAgentTest().catch(() => {});
      }
    },
    [],
  );

  async function send() {
    if (blocked || run.current) return;
    const current = (run.current = { stopped: false });
    setState({ status: "running", prompt });
    const agent = {
      ...draft,
      identity: { ...draft.identity, name: draft.identity.name.trim() || S.identity.previewName },
      tools: createAgentDraft().tools,
    };
    let next: TestState;
    try {
      next = { status: "done", prompt, result: await testAgent(agent, prompt) };
    } catch (error) {
      const code =
        error instanceof StorageError && Object.hasOwn(text.errors, error.code)
          ? (error.code as keyof typeof text.errors)
          : "failed";
      next = current.stopped
        ? { status: "stopped", prompt }
        : { status: "failed", prompt, error: text.errors[code] };
    }
    if (run.current !== current) return;
    run.current = null;
    setState(next);
  }
  function stop() {
    if (run.current) run.current.stopped = true;
    sendButton.current?.focus();
    void stopAgentTest().catch(() => {});
  }

  return (
    <>
      <Hint>{text.hint}</Hint>
      {invalid && <Hint error>{text.invalid}</Hint>}
      {unsupported && <Hint error>{text.unsupported}</Hint>}
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Field label={text.prompt}>
          <Input
            value={prompt}
            maxLength={MAX_MESSAGE_TEXT}
            placeholder={text.placeholder}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </Field>
        <div className="preview-actions">
          <Button
            ref={sendButton}
            type="submit"
            disabled={blocked}
            aria-disabled={running}
            className="aria-disabled:opacity-50"
          >
            {text.send}
          </Button>
          {running && (
            <Button type="button" variant="outline" onClick={stop}>
              {text.stop}
            </Button>
          )}
        </div>
      </form>
      <div
        className="preview-response"
        role="status"
        aria-label={text.response}
        aria-busy={running}
      >
        <h3>{text.response}</h3>
        {state.status === "idle" ? (
          <Hint>{text.empty}</Hint>
        ) : (
          <>
            <h4>{text.promptHeading}</h4>
            <pre>{state.prompt}</pre>
            <h4>{text.replyHeading}</h4>
            {state.status === "running" && <Hint>{text.waiting}</Hint>}
            {state.status === "stopped" && <Hint>{text.stopped}</Hint>}
            {state.status === "failed" && <Hint error>{state.error}</Hint>}
            {state.status === "done" && (
              <>
                <Suspense fallback={<p className="profile-text">{state.result.text}</p>}>
                  <MarkdownReply text={state.result.text} />
                </Suspense>
                <details>
                  <summary>{text.instructionsHeading}</summary>
                  <pre>{state.result.prompt}</pre>
                </details>
              </>
            )}
          </>
        )}
      </div>
    </>
  );
}
