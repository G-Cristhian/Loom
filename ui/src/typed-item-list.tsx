import { S } from "../../src/strings";
import type { ItemType } from "../../src/item-types.js";
import { Badge } from "./components/ui/badge";
import { Card } from "./components/ui/card";

type TypedItem = { id: string; name: string; type: ItemType };

export function TypedItemList<T extends TypedItem>({ items, href, activeId }: {
  items: T[]; href?: (item: T) => string; activeId?: string;
}) {
  return <ul className="library-list">
    {items.map((item) => {
      const card = <Card className="library-card">
        <h3>{item.name}</h3>
        <Badge>{S.types[item.type]}</Badge>
      </Card>;
      return <li key={item.id}>{href
        ? <a href={href(item)} className="library-link" aria-current={activeId === item.id ? "page" : undefined}>{card}</a>
        : card}</li>;
    })}
  </ul>;
}
