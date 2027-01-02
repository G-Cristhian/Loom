import type { ReactNode, Ref } from "react";
import { DropdownMenu } from "radix-ui";
import { Ellipsis } from "lucide-react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";

export function RowMenu({
  name,
  children,
  disabled,
  className,
  triggerRef,
  variant = "ghost",
}: {
  name: string;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
  triggerRef?: Ref<HTMLButtonElement>;
  variant?: "ghost" | "outline";
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        <Button
          ref={triggerRef}
          type="button"
          variant={variant}
          size={variant === "outline" ? "default" : "icon-sm"}
          className={className}
          aria-label={S.library.actions(name)}
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="create-menu" align="end" sideOffset={6}>
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function RowMenuItem({
  href,
  onSelect,
  danger = false,
  children,
}: {
  href?: string;
  onSelect?: () => void;
  danger?: boolean;
  children: ReactNode;
}) {
  return href ? (
    <DropdownMenu.Item asChild>
      <a href={href}>{children}</a>
    </DropdownMenu.Item>
  ) : (
    <DropdownMenu.Item className={danger ? "menu-danger" : undefined} onSelect={onSelect}>
      {children}
    </DropdownMenu.Item>
  );
}
