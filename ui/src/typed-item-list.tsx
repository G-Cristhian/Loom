import { S } from "../../src/strings";
import type { ItemType } from "../../src/item-types.js";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { LibraryLink } from "./shared";

type TypedItem = { id: string; name: string; type: ItemType };

export function TypedItemList({ items, href, activeId }: { items: TypedItem[]; href: (id: string) => string; activeId?: string }) {
  return <ul className="library-list library-grid">
    {items.map((item) => <li key={item.id}>
      <LibraryLink href={href(item.id)} active={item.id === activeId}><Card className="library-card">
        <h3>{item.name}</h3>
        <Badge>{S.types[item.type]}</Badge>
      </Card></LibraryLink>
    </li>)}
  </ul>;
}
