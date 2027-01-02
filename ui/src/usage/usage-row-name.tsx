export type RowHref = (id: string) => string | undefined;

export function UsageRowName({ name, href }: { name: string; href?: string }) {
  return (
    <th scope="row" className="break-words">
      {href ? (
        <a href={href} className="underline">
          {name}
        </a>
      ) : (
        name
      )}
    </th>
  );
}
