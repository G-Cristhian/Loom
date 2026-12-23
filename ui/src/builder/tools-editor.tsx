import type { ReactNode, Ref } from "react";
import { S } from "../../../src/strings";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import type { Agent } from "../../../src/agents/agent.js";
import { CheckRow, Field, Hint, NativeSelect } from "../shared";
import { CustomToolsEditor } from "./custom-tools-editor";

function ToolRow({ children }: { children: ReactNode }) {
  return <div className="tool-row">{children}</div>;
}

export function ToolsEditor({ tools, onChange, directoryError, directoryRef, isCodex }: {
  tools: Agent["tools"];
  isCodex: boolean;
  onChange: (tools: Partial<Agent["tools"]>) => void;
  directoryError: boolean;
  directoryRef: Ref<HTMLInputElement>;
}) {
  function update<K extends Exclude<keyof Agent["tools"], "custom">>(key: K, patch: Partial<Agent["tools"][K]>) {
    onChange({ [key]: { ...tools[key], ...patch } });
  }
  return (
    <div className="form">
      <Hint>{S.tools.hint}</Hint>
      <ToolRow>
        <CheckRow label={S.tools.names.github} checked={tools.github.enabled} onCheckedChange={(enabled) => update("github", { enabled })} />
        <Field label={S.tools.githubPermission}>
          <NativeSelect disabled={!tools.github.enabled} value={tools.github.permission}
            onChange={(event) => update("github", { permission: event.target.value as "read" | "write" })}>
            {(["read", "write"] as const).map((value) => <option key={value} value={value}>{S.tools.permissions[value]}</option>)}
          </NativeSelect>
        </Field>
      </ToolRow>
      <ToolRow>
        <CheckRow label={S.tools.names.canvas} checked={tools.canvas.enabled} onCheckedChange={(enabled) => update("canvas", { enabled })} />
        <Hint>{S.tools.permissions.read}</Hint>
      </ToolRow>
      <ToolRow>
        <CheckRow label={S.tools.names.files} checked={tools.files.enabled} onCheckedChange={(enabled) => update("files", { enabled })} />
        <Field label={S.tools.directory} error={directoryError ? S.tools.directoryError : null}>
          <Input ref={directoryRef} disabled={!tools.files.enabled} value={tools.files.directory} placeholder={S.tools.directoryPlaceholder}
            onChange={(event) => update("files", { directory: event.target.value })} />
        </Field>
      </ToolRow>
      <ToolRow>
        <CheckRow label={S.tools.names.web} checked={tools.web.enabled} onCheckedChange={(enabled) => update("web", { enabled })} />
      </ToolRow>
      <ToolRow>
        <h3>{S.tools.names.terminal}</h3>
        {isCodex && <Hint>{S.tools.codexTerminalHint}</Hint>}
        <Field label={S.tools.terminalPermission}>
          <NativeSelect value={tools.terminal.permission}
            onChange={(event) => update("terminal", { permission: event.target.value as "allowed" | "full" | "none" })}>
            {(["none", "allowed", "full"] as const).map((value) => <option key={value} value={value}>{S.tools.permissions[value]}</option>)}
          </NativeSelect>
        </Field>
        <Hint>{S.tools.terminalHints[tools.terminal.permission]}</Hint>
        {tools.terminal.permission === "allowed" && <Field label={S.tools.allowedCommands}>
          <Textarea rows={3} value={tools.terminal.allowedCommands} placeholder={S.tools.commandsPlaceholder}
            onChange={(event) => update("terminal", { allowedCommands: event.target.value })} />
        </Field>}
      </ToolRow>
      <CustomToolsEditor tools={tools.custom} onChange={(custom) => onChange({ custom })} />
    </div>
  );
}
