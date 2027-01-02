import { useRef, useState } from "react";
import { StorageError } from "../../../src/storage-result.js";
import { S } from "../../../src/strings.js";

export function useFormSubmit<Args extends unknown[]>(
  onSave: (...args: Args) => Promise<void>,
  messages: { invalid: string; storage: string },
) {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(...args: Args) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSave(...args);
    } catch (error) {
      if (error instanceof StorageError && error.code === "desktopOnly") {
        setError(error.message);
      } else if (
        error instanceof StorageError &&
        (error.code === "invalid" || error.code === "storage")
      ) {
        setError(messages[error.code]);
      } else {
        setError(S.common.error);
        console.error(error);
      }
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return { submit, saving, error, setError };
}
