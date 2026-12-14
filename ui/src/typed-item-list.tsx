import { S } from "../../src/strings";
import type { ItemType } from "../../src/item-types.js";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";
import { LibraryLink } from "./shared";

type TypedItem = { id: string; name: string; type: ItemType };

export function TypedItemList({ items, href, activeId }: {
  items: TypedItem[]; href?: (id: string) => string; activeId?: string;
}) {
  return <ul className="library-list">
    {items.map((item) => {
      const card = <Card className="library-card">
        <h3>{item.name}</h3>
        <Badge>{S.types[item.type]}</Badge>
      </Card>;
      return <li key={item.id}>{href
        ? <LibraryLink href={href(item.id)} active={activeId === item.id}>{card}</LibraryLink>
        : card}</li>;
    })}
  </ul>;
}
