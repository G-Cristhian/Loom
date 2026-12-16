import { User } from "lucide-react";
import { S } from "../../src/strings";

export function initials(name?: string): string {
  const words = name?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!words.length) return "";
  const letters = words[0][0] + (words.length > 1 ? words[words.length - 1][0] : "");
  return letters.toUpperCase().slice(0, 2);
}

export function TopbarAvatar({ name, active }: { name?: string; active: boolean }) {
  const label = initials(name);
  return <a href="#/profile" className="topbar-avatar" aria-label={S.profile.open}
    title={S.profile.open} aria-current={active ? "page" : undefined}>
    <span className="avatar" aria-hidden="true">
      {label || <User size={16} />}
    </span>
  </a>;
}
