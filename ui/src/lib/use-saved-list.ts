import { useCallback, useEffect, useState } from "react";

export function mergeById<T extends { id: string }>(
  current: T[],
  incoming: T[],
  compare: (a: T, b: T) => number,
): T[] {
  return [...new Map([...current, ...incoming].map((item) => [item.id, item])).values()].sort(
    compare,
  );
}

export function useSavedList<T extends { id: string }>(
  list: () => Promise<T[]>,
  compare: (a: T, b: T) => number,
) {
  const [items, setItems] = useState<T[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reloadCount, setReloadCount] = useState(0);
  const reload = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    setReloadCount((count) => count + 1);
  }, []);
  const add = useCallback(
    (incoming: T[]) => {
      setItems((current) => mergeById(current, incoming, compare));
    },
    [compare],
  );
  const remove = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);
    void list()
      .then((saved) => {
        if (!cancelled) {
          if (reloadCount === 0) add(saved);
          else setItems(mergeById([], saved, compare));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
          if (reloadCount > 0) setItems([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [list, add, compare, reloadCount]);

  return { items, add, remove, reload, loading, loadError };
}
