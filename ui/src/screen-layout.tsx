import type { ReactNode } from "react";
import { Search, type LucideIcon } from "lucide-react";
import { Input } from "./components/ui/input";

export function ScreenHeading({
  icon: Icon,
  title,
  description,
  actions,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="screen-heading">
      <span className="screen-heading-icon">
        <Icon aria-hidden="true" />
      </span>
      <div className="screen-heading-copy">
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions && <div className="screen-heading-actions">{actions}</div>}
    </header>
  );
}

export function CollectionSearch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="collection-search">
      <Search aria-hidden="true" />
      <Input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onChange("");
          }
        }}
      />
    </div>
  );
}

export function ScreenMetrics({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="screen-metrics">
      {items.map(({ label, value }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SectionNav({ items }: { items: { id: string; label: string }[] }) {
  return (
    <nav className="section-nav" aria-label="Page sections">
      {items.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          onClick={() => {
            const target = document.getElementById(id);
            target?.scrollIntoView({ block: "start" });
            target?.focus({ preventScroll: true });
          }}
        >
          {label}
        </button>
      ))}
    </nav>
  );
}
