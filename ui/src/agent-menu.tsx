import { useRef, useState } from "react";
import { DropdownMenu } from "radix-ui";
import { Download, Ellipsis, Pencil, SquarePlay, Trash2 } from "lucide-react";
import type { SavedAgent } from "../../src/agents/agent.js";
import { isSessionBackend } from "../../src/sessions/session";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { agentPath, newSessionPath } from "./lib/hash-router";
import { ExportAgentsDialog } from "./transfer/export-agents";

export function AgentMenu({
  agent,
  onDelete,
  onExported,
  className,
  variant = "ghost",
}: {
  agent: SavedAgent;
  onDelete: () => void;
  onExported?: (status: string) => void;
  className?: string;
  variant?: "ghost" | "outline";
}) {
  const [exporting, setExporting] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild>
          <Button
            ref={trigger}
            type="button"
            variant={variant}
            size={variant === "outline" ? "default" : "icon-sm"}
            className={className}
            aria-label={S.library.actions(agent.identity.name)}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="create-menu" align="end" sideOffset={6}>
            {onExported && (
              <>
                {isSessionBackend(agent.backend.id) && (
                  <DropdownMenu.Item asChild>
                    <a href={newSessionPath("agent", agent.id)}>
                      <SquarePlay aria-hidden="true" />
                      {S.sessions.startSession}
                    </a>
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item asChild>
                  <a href={agentPath(agent.id, true)}>
                    <Pencil aria-hidden="true" />
                    {S.common.editAgent}
                  </a>
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  disabled={window.loom?.isWebBrowser}
                  onSelect={() => setExporting(true)}
                >
                  <Download aria-hidden="true" />
                  {S.transfer.exportAgent}
                </DropdownMenu.Item>
              </>
            )}
            <DropdownMenu.Item className="menu-danger" onSelect={onDelete}>
              <Trash2 aria-hidden="true" />
              {S.common.deleteAgent}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {onExported && (
        <ExportAgentsDialog
          agentId={agent.id}
          open={exporting}
          onOpenChange={setExporting}
          onStatus={onExported}
          onReturnFocus={() => trigger.current?.focus()}
        />
      )}
    </>
  );
}
