import { S } from "../../src/strings";
import type { AgentColor } from "../../src/agents/agent-data.js";
import type { ItemType } from "../../src/item-types.js";
import { LibraryLink } from "./shared";

export type SidebarItem = { id: string; name: string; detail: string; color?: AgentColor };

/** A project or team row shows its type as the detail line. */
export const typedItem = ({ id, name, type }: { id: string; name: string; type: ItemType }): SidebarItem => ({ id, name, detail: S.types[type] });

/** Compact one-row-per-item list for the sidebar: an optional agent dot, the name and one line of detail. */
export function SidebarList({ items, href, activeId }: { items: SidebarItem[]; href: (id: string) => string; activeId?: string }) {
  return <ul className="sidebar-list">
    {items.map((item) => <li key={item.id}>
      <LibraryLink href={href(item.id)} active={item.id === activeId}><span className="sidebar-row">
        {item.color && <span className="agent-dot" data-color={item.color} aria-hidden="true" />}
        <span className="sidebar-row-text"><h3>{item.name}</h3><span className="sidebar-row-detail">{item.detail}</span></span>
      </span></LibraryLink>
    </li>)}
  </ul>;
}
