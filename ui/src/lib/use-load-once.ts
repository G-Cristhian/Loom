import { useRef, useState } from "react";

export function useLoadOnce<T>(loader: () => Promise<T>) {
  const started = useRef(false);
  const pending = useRef(false);
  const [value, setValue] = useState<T>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);

  async function load() {
    if (pending.current) return;
    started.current = true;
    pending.current = true;
    setLoading(true);
    setError(false);
    try {
      setValue(await loader());
    } catch {
      setError(true);
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }

  function loadOnce() {
    if (!started.current) void load();
  }

  return { value, loading, error, load, loadOnce };
}
