import { useCallback, useEffect, useState } from "react";

export function mergeById<T extends { id: string }>(current: T[], incoming: T[], compare: (a: T, b: T) => number): T[] {
  return [...new Map([...current, ...incoming].map((item) => [item.id, item])).values()].sort(compare);
}

export function useSavedList<T extends { id: string }>(list: () => Promise<T[]>, compare: (a: T, b: T) => number) {
  const [items, setItems] = useState<T[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const add = useCallback((incoming: T[]) => {
    setItems((current) => mergeById(current, incoming, compare));
  }, [compare]);
  const replace = useCallback((item: T) => {
    setItems((current) => current.map((saved) => saved.id === item.id ? item : saved).sort(compare));
  }, [compare]);
  const remove = useCallback((id: string) => {
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void list().then((saved) => {
      if (!cancelled) add(saved);
    }).catch(() => {
      if (!cancelled) setLoadError(true);
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [list, add]);

  return { items, add, replace, remove, loading, loadError };
}
