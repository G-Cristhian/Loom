import { useId, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { cn } from "./lib/utils";
import { Slot } from "radix-ui";
import type { LucideIcon } from "lucide-react";
import { Checkbox } from "./components/ui/checkbox";
import { Label } from "./components/ui/label";
import { Card } from "./components/ui/card";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent.js";
import { agentPath } from "./lib/hash-router";

export const mediumDateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function formatMediumDate(value: string): string {
  return mediumDateFormat.format(new Date(value));
}

export function AgentLabel({ agent, linked = false }: { agent: SavedAgent; linked?: boolean }) {
  return <>
    <span className="agent-dot" data-color={agent.identity.color} aria-hidden="true" />
    {linked ? <a href={agentPath(agent.id)} className="profile-text underline">{agent.identity.name}</a>
      : <span className="profile-text">{agent.identity.name}</span>}
  </>;
}

export function Breadcrumb({ name, href, label, parent }: { name: string; href: string; label: string; parent?: { name: string; href: string } }) {
  const separator = <span aria-hidden="true">{S.profile.breadcrumbSeparator}</span>;
  return <nav aria-label={S.profile.breadcrumb} className="breadcrumb">
    <a href={href}>{label}</a>{separator}{parent && <><a href={parent.href}>{parent.name}</a>{separator}</>}<span>{name}</span>
  </nav>;
}

export function ProfileHeader({ title, badge, createdAt, startHref, editHref, onDelete }: {
  title: string; badge: string; createdAt?: string; startHref?: string; editHref: string;
  onDelete: () => void;
}) {
  return <header className="page-head">
    <div className="profile-identity">
      <div className="profile-title"><h1>{title}</h1><Badge>{badge}</Badge></div>
      {createdAt && <Hint>{S.common.created}{" "}<time dateTime={createdAt}>
        {mediumDateFormat.format(new Date(createdAt))}
      </time></Hint>}
    </div>
    <div className="button-row">
      {startHref && <Button asChild><a href={startHref}>{S.sessions.startSession}</a></Button>}
      <Button asChild variant="outline"><a href={editHref}>{S.common.edit}</a></Button>
      <Button type="button" variant="destructive" onClick={onDelete}>{S.common.delete}</Button>
    </div>
  </header>;
}

export function NotFoundCard({ loading, error = false, message }: { loading: boolean; error?: boolean; message: string }) {
  return <Card className="panel"><EmptyState>
    <Hint error={error}>{message}</Hint>
    {!loading && <Button asChild variant="outline"><a href="#/">{S.common.home}</a></Button>}
  </EmptyState></Card>;
}

export function LibraryLink({ href, active = false, children }: { href: string; active?: boolean; children: ReactNode }) {
  return <a href={href} className="library-link" aria-current={active ? "page" : undefined}>{children}</a>;
}

export function ProfileCard({ title, children, wide = false, icon: Icon, badge }: {
  title: string; children: ReactNode; wide?: boolean; icon?: LucideIcon; badge?: string;
}) {
  return <section aria-label={title} className={wide ? "profile-wide" : undefined}>
    <Card className="panel h-full">
      <div className="section-head">{Icon && <Icon aria-hidden="true" />}<h2>{title}</h2>{badge && <Badge>{badge}</Badge>}</div>
      {children}
    </Card>
  </section>;
}

export function EmptyState({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("empty-state", className)}>{children}</div>;
}

export function Hint({ children, error = false, className, ...props }: ComponentProps<"p"> & { error?: boolean }) {
  return <p {...props} className={cn(error ? "error" : "hint", className)} role={error ? "alert" : undefined}>{children}</p>;
}

export function RetryHint({ children, onRetry, size, disabled }: {
  children: ReactNode; onRetry: () => unknown; size?: ComponentProps<typeof Button>["size"]; disabled?: boolean;
}) {
  return <><Hint error>{children}</Hint>
    <Button className="self-start" variant="outline" size={size} disabled={disabled} onClick={() => void onRetry()}>{S.common.retry}</Button>
  </>;
}

export function LoadingSkeleton() {
  return <div className="filetree-loading" role="status" aria-label={S.editor.loadingEditor}>
    <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
  </div>;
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

export function CheckRow({ label, checked, onCheckedChange, disabled = false, describedBy }: {
  label: string; checked: boolean; onCheckedChange?: (checked: boolean) => void; disabled?: boolean; describedBy?: string;
}) {
  const id = useId();
  return <Label htmlFor={id} className="check-row">
    <Checkbox id={id} checked={checked} disabled={disabled} aria-describedby={describedBy} onCheckedChange={(value) => onCheckedChange?.(value === true)} />
    <span>{label}</span>
  </Label>;
}
