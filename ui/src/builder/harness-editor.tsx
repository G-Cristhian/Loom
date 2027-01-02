import { useRef, useState } from "react";
import { S } from "../../../src/strings";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Textarea } from "../components/ui/textarea";
import { HARNESS_BLOCKS, TEMPLATES, type TemplateId } from "../../../src/agents/agent-data.js";
import type { Harness } from "../../../src/agents/agent.js";
import { CheckRow, Field, Hint } from "../shared";

interface HarnessEditorProps {
  harness: Harness;
  onHarnessChange: (harness: Harness) => void;
  raw: string;
  onRawChange: (raw: string) => void;
  rawMode: boolean;
  onRawModeChange: (rawMode: boolean) => void;
  error: string | null;
}

export function HarnessEditor({
  harness,
  onHarnessChange,
  raw,
  onRawChange,
  rawMode,
  onRawModeChange,
  error,
}: HarnessEditorProps) {
  const [pendingTemplate, setPendingTemplate] = useState<TemplateId | null>(null);
  const templateTrigger = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="form">
      <Hint>{S.harness.hint}</Hint>
      <fieldset className="field">
        <legend>{S.harness.template}</legend>
        <div className="button-row">
          {TEMPLATES.map((id) => (
            <Button
              key={id}
              type="button"
              variant="outline"
              size="sm"
              onClick={(event) => {
                if (error || Object.values(harness).some((text) => text.length > 0)) {
                  templateTrigger.current = event.currentTarget;
                  setPendingTemplate(id);
                } else onHarnessChange({ ...S.harness.templateText[id] });
              }}
            >
              {S.harness.templates[id]}
            </Button>
          ))}
        </div>
      </fieldset>
      <CheckRow
        label={S.harness.raw}
        checked={rawMode}
        onCheckedChange={(checked) => {
          if (checked || !error) onRawModeChange(checked);
        }}
      />
      {rawMode ? (
        <Field label={S.harness.rawLabel} hint={S.harness.rawHint} error={error}>
          <Textarea
            className="mono raw-config"
            rows={18}
            value={raw}
            onChange={(event) => onRawChange(event.target.value)}
            spellCheck={false}
          />
        </Field>
      ) : (
        HARNESS_BLOCKS.map((key) => (
          <Field key={key} label={S.harness.blocks[key]}>
            <Textarea
              rows={3}
              value={harness[key]}
              placeholder={S.harness.placeholder}
              onChange={(event) => onHarnessChange({ ...harness, [key]: event.target.value })}
            />
          </Field>
        ))
      )}
      <Dialog
        open={pendingTemplate !== null}
        onOpenChange={(open) => {
          if (!open) setPendingTemplate(null);
        }}
      >
        <DialogContent
          className="confirm-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            templateTrigger.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{S.harness.replaceTitle}</DialogTitle>
            <DialogDescription>{S.harness.replaceDescription}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                {S.harness.keep}
              </Button>
            </DialogClose>
            <Button
              type="button"
              onClick={() => {
                if (pendingTemplate)
                  onHarnessChange({ ...S.harness.templateText[pendingTemplate] });
                setPendingTemplate(null);
              }}
            >
              {S.harness.replace}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
