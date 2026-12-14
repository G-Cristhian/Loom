import { useId, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { cn } from "./lib/utils";
import { Slot } from "radix-ui";
import { Checkbox } from "./components/ui/checkbox";
import { Label } from "./components/ui/label";
import { Card } from "./components/ui/card";

export function ProfileCard({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return <section aria-label={title} className={wide ? "profile-wide" : undefined}>
    <Card className="panel h-full"><h2>{title}</h2>{children}</Card>
  </section>;
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="empty-state">{children}</div>;
}

export function Hint({ children, error = false, className, ...props }: ComponentProps<"p"> & { error?: boolean }) {
  return <p {...props} className={cn(error ? "error" : "hint", className)} role={error ? "alert" : undefined}>{children}</p>;
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactElement }) {
  const id = useId();
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return <div className="field">
    <Label htmlFor={id}>{label}</Label>
    <Slot.Root id={id} aria-describedby={describedBy} aria-invalid={!!error}>{children}</Slot.Root>
    {hint && <Hint id={`${id}-hint`}>{hint}</Hint>}
    {error && <Hint id={`${id}-error`} error>{error}</Hint>}
  </div>;
}

export function NativeSelect(props: ComponentProps<"select">) {
  return <select {...props} className="native-select" />;
}

export function CheckRow({ label, checked, onCheckedChange, disabled = false }: { label: string; checked: boolean; onCheckedChange?: (checked: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return <Label htmlFor={id} className="check-row">
    <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(value) => onCheckedChange?.(value === true)} />
    <span>{label}</span>
  </Label>;
}
