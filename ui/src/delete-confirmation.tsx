import { Button } from "./components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { Hint } from "./shared";

export function DeleteConfirmation({ open, title, description, name, confirmLabel, cancelLabel, deleting, error, onClose, onConfirm }: {
  open: boolean; title: string; description: string; name?: string; confirmLabel: string; cancelLabel: string;
  deleting: boolean; error: string | null; onClose: () => void; onConfirm: () => void;
}) {
  return <Dialog open={open} onOpenChange={(open) => { if (!open && !deleting) onClose(); }}>
    <DialogContent className="confirm-dialog">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <p>{name}</p>
      {error && <Hint error>{error}</Hint>}
      <DialogFooter>
        <DialogClose asChild><Button type="button" variant="outline" disabled={deleting}>{cancelLabel}</Button></DialogClose>
        <Button type="button" variant="destructive" disabled={deleting} onClick={onConfirm}>{confirmLabel}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
