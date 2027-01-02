import { useEffect, useState, type ReactNode, type Ref } from "react";
import { S } from "../../../src/strings";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import type { Agent } from "../../../src/agents/agent.js";
import { CheckRow, Field, Hint, NativeSelect } from "../shared";
import { CustomToolsEditor } from "./custom-tools-editor";

function ToolRow({
  heading,
  active,
  children,
}: {
  heading: ReactNode;
  active?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="tool-row">
      <div className="profile-tool-heading">
        {heading}
        {!active && <Badge>{S.tools.inactive}</Badge>}
      </div>
      {children}
    </div>
  );
}

export function ToolsEditor({
  tools,
  onChange,
  directoryError,
  directoryRef,
  isCodex,
  isClaude,
}: {
  tools: Agent["tools"];
  isCodex: boolean;
  isClaude: boolean;
  onChange: (tools: Partial<Agent["tools"]>) => void;
  directoryError: boolean;
  directoryRef: Ref<HTMLInputElement>;
}) {
  const [locked, setLocked] = useState(false);
  useEffect(() => {
    let live = true;
    window.loom.claude
      .folderLock()
      .then((result) => {
        if (live) setLocked(result.ok && result.value.locked);
      })
      .catch(() => {
        if (live) setLocked(false);
      });
    return () => {
      live = false;
    };
  }, []);
  function update<K extends Exclude<keyof Agent["tools"], "custom">>(
    key: K,
    patch: Partial<Agent["tools"][K]>,
  ) {
    onChange({ [key]: { ...tools[key], ...patch } });
  }
  return (
    <div className="form">
      <Hint>{S.tools.hint}</Hint>
      <ToolRow
        heading={
          <CheckRow
            label={S.tools.names.github}
            checked={tools.github.enabled}
            onCheckedChange={(enabled) => update("github", { enabled })}
          />
        }
      >
        <Field label={S.tools.githubPermission}>
          <NativeSelect
            disabled={!tools.github.enabled}
            value={tools.github.permission}
            onChange={(event) =>
              update("github", { permission: event.target.value as "read" | "write" })
            }
          >
            {(["read", "write"] as const).map((value) => (
              <option key={value} value={value}>
                {S.tools.permissions[value]}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </ToolRow>
      <ToolRow
        heading={
          <CheckRow
            label={S.tools.names.canvas}
            checked={tools.canvas.enabled}
            onCheckedChange={(enabled) => update("canvas", { enabled })}
          />
        }
      >
        <Hint>{S.tools.permissions.read}</Hint>
      </ToolRow>
      <ToolRow
        heading={
          <CheckRow
            label={S.tools.names.files}
            checked={tools.files.enabled}
            onCheckedChange={(enabled) => update("files", { enabled })}
          />
        }
      >
        <Field label={S.tools.directory} error={directoryError ? S.tools.directoryError : null}>
          <Input
            ref={directoryRef}
            disabled={!tools.files.enabled}
            value={tools.files.directory}
            placeholder={S.tools.directoryPlaceholder}
            onChange={(event) => update("files", { directory: event.target.value })}
          />
        </Field>
      </ToolRow>
      <ToolRow
        heading={
          <CheckRow
            label={S.tools.names.web}
            checked={tools.web.enabled}
            onCheckedChange={(enabled) => update("web", { enabled })}
          />
        }
      />
      <ToolRow active heading={<h3>{S.tools.names.terminal}</h3>}>
        {isCodex && <Hint>{S.tools.codexTerminalHint}</Hint>}
        <Field label={S.tools.terminalPermission}>
          <NativeSelect
            value={tools.terminal.permission}
            onChange={(event) =>
              update("terminal", { permission: event.target.value as "allowed" | "full" | "none" })
            }
          >
            {(["none", "allowed", "full"] as const).map((value) => (
              <option key={value} value={value}>
                {S.tools.permissions[value]}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {!(isCodex && tools.terminal.permission === "allowed") && (
          <Hint>{S.tools.terminalHints[tools.terminal.permission]}</Hint>
        )}
        {isClaude && tools.terminal.permission === "full" && (
          <Hint>
            {locked
              ? "Full is locked to the project folder on this computer."
              : "Full is not locked to the project folder on this computer: commands can change files anywhere you can."}
          </Hint>
        )}
        {!isCodex && tools.terminal.permission === "allowed" && (
          <Field label={S.tools.allowedCommands}>
            <Textarea
              rows={3}
              value={tools.terminal.allowedCommands}
              placeholder={S.tools.commandsPlaceholder}
              onChange={(event) => update("terminal", { allowedCommands: event.target.value })}
            />
          </Field>
        )}
      </ToolRow>
      <CustomToolsEditor tools={tools.custom} onChange={(custom) => onChange({ custom })} />
    </div>
  );
}
