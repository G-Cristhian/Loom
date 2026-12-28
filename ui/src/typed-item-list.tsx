import { S } from "../../src/strings";
import type { ItemType } from "../../src/item-types.js";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { LibraryLink } from "./shared";

type TypedItem = { id: string; name: string; type: ItemType };

export function TypedItemList({ items, href }: { items: TypedItem[]; href: (id: string) => string }) {
  return <ul className="library-list library-grid">
    {items.map((item) => <li key={item.id}>
      <LibraryLink href={href(item.id)}><Card className="library-card">
        <h3>{item.name}</h3>
        <Badge>{S.types[item.type]}</Badge>
      </Card></LibraryLink>
    </li>)}
  </ul>;
}
