import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { S } from "../../../src/strings";
import { BACKENDS } from "../../../src/agents/agent-data";
import {
  MAX_TRANSFER_BYTES,
  type AgentImportResult,
  type ImportChoices,
  type ImportChoice,
  type ImportPreview,
} from "../../../src/agents/transfer-types";
import { importNames, skippedWorkflowNames } from "../../../src/agents/transfer-names";
import { request } from "../lib/bridge-request";
import { PinnedPaths } from "./imported-banner";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Field, Hint, NativeSelect } from "../shared";

const text = S.transfer;
function Errors({ errors }: { errors: string[] }) {
  return errors.length ? (
    <div role="alert">
      <ul className="list-disc pl-5 text-destructive">
        {errors.map((error, index) => (
          <li key={index}>{error}</li>
        ))}
      </ul>
    </div>
  ) : null;
}
function SkippedWorkflows({ names }: { names: string[] }) {
  return names.length ? (
    <div>
      <p>{text.skippedWorkflowsTitle}</p>
      <ul className="list-disc pl-5">
        {names.map((name, index) => (
          <li key={index}>{name}</li>
        ))}
      </ul>
    </div>
  ) : null;
}

export function ImportAgents({
  children,
  onImported,
}: {
  children: (button: ReactNode, status: ReactNode) => ReactNode;
  onImported: () => Promise<void>;
}) {
  const [dragging, setDragging] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportPreview>();
  const [source, setSource] = useState("");
  const [choices, setChoices] = useState<ImportChoices>({});
  const [result, setResult] = useState<AgentImportResult>();
  const [readError, setReadError] = useState("");
  const [refreshError, setRefreshError] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const opened = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  function show(value: ImportPreview, valueText: string) {
    if (!alive.current) return;
    setPreview(value);
    setSource(valueText);
    setChoices({});
    setResult(undefined);
    setReadError("");
    setRefreshError(false);
    opened.current = true;
    setOpen(true);
  }
  async function pick() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setReadError("");
    try {
      const value = await request(() => window.loom.agents.pickImport());
      if (!value.canceled) show(value.preview, value.text);
    } catch {
      if (alive.current) setReadError(text.fileError);
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const dropFile = useRef<(file: File) => Promise<void>>(async () => {});
  dropFile.current = async (file) => {
    if (pending.current || opened.current) return;
    if (file.size > MAX_TRANSFER_BYTES) {
      show({ ok: false, errors: [text.tooLarge], conflicts: {} }, "");
      return;
    }
    pending.current = true;
    setBusy(true);
    setReadError("");
    try {
      const value = await file.text();
      show(await request(() => window.loom.agents.previewImport(value)), value);
    } catch {
      if (alive.current) setReadError(text.fileError);
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };
  useEffect(() => {
    if (window.loom?.isWebBrowser) return;
    let depth = 0;
    const files = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    const enter = (event: DragEvent) => {
      if (files(event)) {
        event.preventDefault();
        depth++;
        if (!opened.current) setDragging(true);
      }
    };
    const over = (event: DragEvent) => {
      if (files(event)) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      }
    };
    const leave = (event: DragEvent) => {
      if (files(event) && --depth <= 0) {
        depth = 0;
        setDragging(false);
      }
    };
    const drop = (event: DragEvent) => {
      if (!files(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      if ((event.dataTransfer?.files.length ?? 0) > 1) {
        if (!pending.current) setReadError(text.multipleFiles);
        return;
      }
      const file = event.dataTransfer?.files[0];
      if (file) void dropFile.current(file);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  async function runImport() {
    if (pending.current || !preview?.ok) return;
    pending.current = true;
    setBusy(true);
    try {
      const value = await request(() => window.loom.agents.import(source, choices));
      if (!alive.current) return;
      setResult(value);
      opened.current = false;
      setOpen(false);
      try {
        await onImported();
      } catch {
        if (alive.current) setRefreshError(true);
      }
    } catch {
      if (alive.current) setReadError(text.importError);
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const names = preview?.ok ? importNames(preview.plan, preview.existingNames, choices) : {};
  const skipped = preview?.ok ? skippedWorkflowNames(preview.plan, choices) : [];
  const button = (
    <Button
      ref={trigger}
      variant="outline"
      disabled={busy || window.loom?.isWebBrowser}
      onClick={() => void pick()}
    >
      <Download aria-hidden="true" />
      {text.importButton}
    </Button>
  );
  const status = (
    <>
      {dragging && (
        <p className="hint" role="status">
          {text.dropHint}
        </p>
      )}
      {busy && !open && !result && (
        <p className="hint" role="status">
          {text.previewLoading}
        </p>
      )}
      {readError && !open && <Errors errors={[readError]} />}
      {result && (
        <div
          ref={summary}
          role="status"
          aria-live="polite"
          tabIndex={-1}
          className="rounded-md border p-3"
        >
          <p>
            {text.importedSummary(result.agents, result.schedules, result.workflows)}
            {result.skippedAgents ? " " + text.skippedAgents(result.skippedAgents) : ""}
          </p>
          <SkippedWorkflows names={result.skippedWorkflows} />
          <Errors errors={result.errors} />
          {!!result.errors.length && !!result.savedAgentNames.length && (
            <div>
              <p>{text.savedAgents}</p>
              <ul className="list-disc pl-5">
                {result.savedAgentNames.map((name, index) => (
                  <li key={index}>{name}</li>
                ))}
              </ul>
            </div>
          )}
          {refreshError && <Hint error>{text.refreshError}</Hint>}
        </div>
      )}
    </>
  );
  return (
    <div
      className={`form min-h-full rounded-lg ${dragging ? "outline-2 outline-dashed outline-primary outline-offset-4" : ""}`}
    >
      {children(button, status)}
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!pending.current) {
            opened.current = value;
            setOpen(value);
          }
        }}
      >
        <DialogContent
          className="max-h-[85vh] overflow-y-auto"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (result ? summary.current : trigger.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{text.previewTitle}</DialogTitle>
            <DialogDescription>{text.previewHint}</DialogDescription>
          </DialogHeader>
          <Button
            className="self-start"
            disabled={busy || !preview?.ok || !preview.plan.agents.length}
            onClick={() => void runImport()}
          >
            {busy ? text.importing : text.importConfirm}
          </Button>
          {readError && <Errors errors={[readError]} />}
          {preview && !preview.ok && <Errors errors={preview.errors} />}
          {preview?.ok && (
            <>
              {!preview.plan.agents.length && <Hint>{text.empty}</Hint>}
              <ul className="form">
                {preview.plan.agents.map(({ ref, agent, schedules, contextFiles }) => (
                  <li key={ref} className="form rounded-md border p-3">
                    <h3 className="font-medium">{agent.identity.name}</h3>
                    {names[ref] && <Hint>{text.finalName(names[ref])}</Hint>}
                    <PinnedPaths paths={contextFiles} />
                    {schedules.some(({ trigger }) => trigger.kind === "watch") && (
                      <div>
                        <p>{S.schedules.watch.title}</p>
                        <ul className="list-disc break-all pl-5">
                          {[
                            ...new Set(
                              schedules.flatMap(({ trigger }) =>
                                trigger.kind === "watch" ? [trigger.folder] : [],
                              ),
                            ),
                          ].map((folder) => (
                            <li key={folder}>{folder}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <p className="hint">
                      {text.backendModel(BACKENDS[agent.backend.id].label, agent.backend.model)}
                    </p>
                    <Hint>
                      {text.counts(
                        schedules.length,
                        preview.plan.workflows.filter((workflow) =>
                          workflow.steps.some((step) => step.agentId === ref),
                        ).length,
                      )}
                    </Hint>
                    {Object.hasOwn(preview.conflicts, ref) && (
                      <>
                        <Field
                          label={text.choice(agent.identity.name)}
                          hint={text.conflict(agent.identity.name)}
                        >
                          <NativeSelect
                            disabled={busy}
                            value={choices[ref] ?? "rename"}
                            onChange={(event) =>
                              setChoices((current) => ({
                                ...current,
                                [ref]: event.target.value as ImportChoice,
                              }))
                            }
                          >
                            <option value="rename">{text.rename}</option>
                            <option value="skip">{text.skip}</option>
                            {preview.conflicts[ref] && (
                              <option value="replace">{text.replace}</option>
                            )}
                          </NativeSelect>
                        </Field>
                        <p className="hint" role="status" aria-live="polite">
                          {choices[ref] === "replace" ? text.replaceHint : null}
                        </p>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              <SkippedWorkflows names={skipped} />
            </>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                opened.current = false;
                setOpen(false);
              }}
            >
              {text.cancel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
