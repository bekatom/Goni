import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { errorMessage } from "@/lib/utils";

/** Asks before deleting (or removing) something; stays open with the reason when it could not be. */
export function ConfirmDialog({
  title,
  description,
  action = "Delete",
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  /** What the button says. */
  action?: string;
  /** Deletes it; throws why it could not. */
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()} title={title} description={description}>
      {error && (
        <p role="alert" className="mb-3 text-[13px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={() => void confirm()} disabled={busy}>
          {action}
        </Button>
      </div>
    </Dialog>
  );
}
