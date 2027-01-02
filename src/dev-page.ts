export function devPageUrl(isPackaged: boolean, value: string | undefined): URL | undefined {
  if (isPackaged !== false || !value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "http:" && url.hostname === "127.0.0.1" ? url : undefined;
}

export function isSamePage(page: URL, target: string): boolean {
  if (!URL.canParse(target)) return false;
  const url = new URL(target);
  return url.origin === page.origin && url.pathname === page.pathname;
}
