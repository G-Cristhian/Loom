import type { ReactNode } from "react";
import { NotFoundCard } from "./shared";

export function SavedItemPage<T>({
  item,
  loading,
  loadError,
  editing,
  messages,
  edit,
  detail,
}: {
  item: T | undefined;
  loading: boolean;
  loadError: boolean;
  editing: boolean;
  messages: { loading: string; loadError: string; notFound: string };
  edit: (item: T) => ReactNode;
  detail: (item: T) => ReactNode;
}) {
  if (loading || loadError || !item) {
    return (
      <NotFoundCard
        loading={loading}
        error={loadError}
        message={loading ? messages.loading : loadError ? messages.loadError : messages.notFound}
      />
    );
  }
  return editing ? edit(item) : detail(item);
}
