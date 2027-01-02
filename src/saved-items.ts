export function compareByCreatedAtThenName(
  a: { createdAt: string; name: string },
  b: { createdAt: string; name: string },
): number {
  return a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name);
}
