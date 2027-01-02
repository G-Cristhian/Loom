import type { ReactNode } from "react";
import { Button } from "./components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import { Hint } from "./shared";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  name?: string;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  confirmDisabled?: boolean;
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
  onCloseAutoFocus?: () => void;
  media?: ReactNode;
}

export function DeleteConfirmation({
  deleting,
  ...props
}: Omit<ConfirmDialogProps, "busy"> & { deleting: boolean }) {
  return <ConfirmDialog {...props} busy={deleting} />;
}

export function ConfirmDialog({
  open,
  title,
  description,
  name,
  confirmLabel,
  cancelLabel,
  busy = false,
  confirmDisabled = false,
  error,
  onClose,
  onConfirm,
  onCloseAutoFocus,
  media,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="confirm-dialog"
        onCloseAutoFocus={
          onCloseAutoFocus
            ? (event) => {
                event.preventDefault();
                onCloseAutoFocus();
              }
            : undefined
        }
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {name !== undefined &&
          (media ? (
            <div className="confirm-item">
              {media}
              <p>{name}</p>
            </div>
          ) : (
            <p>{name}</p>
          ))}
        {error && <Hint error>{error}</Hint>}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline" disabled={busy}>
              {cancelLabel}
            </Button>
          </DialogClose>
          <Button
            type="button"
            variant="destructive"
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
