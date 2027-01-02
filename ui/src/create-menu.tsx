import { DropdownMenu } from "radix-ui";
import { Bot, Calendar, Folder, Plus, SquarePlay, Users, Workflow } from "lucide-react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import {
  NEW_AGENT_ROUTE,
  NEW_PROJECT_ROUTE,
  NEW_SCHEDULE_ROUTE,
  NEW_SESSION_ROUTE,
  NEW_TEAM_ROUTE,
  NEW_WORKFLOW_ROUTE,
} from "./lib/hash-router";

const items = [
  { href: NEW_AGENT_ROUTE, label: S.home.newAgent, icon: Bot },
  { href: NEW_PROJECT_ROUTE, label: S.home.newProject, icon: Folder },
  { href: NEW_TEAM_ROUTE, label: S.home.newTeam, icon: Users },
  { href: NEW_SESSION_ROUTE, label: S.home.newSession, icon: SquarePlay },
  { href: NEW_SCHEDULE_ROUTE, label: S.home.newSchedule, icon: Calendar },
  { href: NEW_WORKFLOW_ROUTE, label: S.home.newWorkflow, icon: Workflow },
];

export function CreateMenu() {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <Button type="button" className="topbar-create">
          <Plus aria-hidden="true" />
          {S.nav.create}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="create-menu" align="end" sideOffset={6}>
          {items.map(({ href, label, icon: Icon }) => (
            <DropdownMenu.Item key={href} asChild>
              <a href={href}>
                <Icon aria-hidden="true" />
                {label}
              </a>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
