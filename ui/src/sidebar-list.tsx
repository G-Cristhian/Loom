import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import type { AgentColor } from "../../src/agents/agent-data.js";
import type { ItemType } from "../../src/item-types.js";
import { LibraryLink } from "./shared";

type SidebarItem = { id: string; name: string; detail: string; color?: AgentColor };

export const agentItem = ({ id, identity, imported }: SavedAgent): SidebarItem => ({
  id,
  name: identity.name,
  detail: (identity.role || S.library.noRole) + (imported ? ` · ${S.transfer.imported}` : ""),
  color: identity.color,
});

export const typedItem = ({
  id,
  name,
  type,
}: {
  id: string;
  name: string;
  type: ItemType;
}): SidebarItem => ({ id, name, detail: S.types[type] });

export function SidebarList({
  items,
  href,
  activeId,
}: {
  items: SidebarItem[];
  href: (id: string) => string;
  activeId?: string;
}) {
  return (
    <ul className="library-list sidebar-list">
      {items.map((item) => (
        <li key={item.id}>
          <LibraryLink href={href(item.id)} active={item.id === activeId}>
            <div className="sidebar-row">
              {item.color && (
                <span className="agent-dot" data-color={item.color} aria-hidden="true" />
              )}
              <div className="sidebar-row-text">
                <h3 className="truncate">{item.name}</h3>
                <span className="sidebar-row-detail truncate">{item.detail}</span>
              </div>
            </div>
          </LibraryLink>
        </li>
      ))}
    </ul>
  );
}
