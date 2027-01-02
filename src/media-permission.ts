type MediaPermission = {
  mainContents: object;
  contents: object | null;
  permission: string;
  pageUrl: string;
  requestingUrl?: string;
  requestingOrigin?: string;
  mediaTypes?: readonly string[];
  isMainFrame?: boolean;
};

// File origins alone identify every local file. Require the actual Loom document too.
export function allowAudioPermission({ mainContents, contents, permission, pageUrl, requestingUrl, requestingOrigin, mediaTypes, isMainFrame }: MediaPermission): boolean {
  if (isMainFrame === false || contents !== mainContents || permission !== "media" || !Array.isArray(mediaTypes) || mediaTypes.length !== 1 || mediaTypes[0] !== "audio" || !requestingUrl) return false;
  try {
    const page = new URL(pageUrl);
    const request = new URL(requestingUrl);
    const origin = new URL(requestingOrigin ?? requestingUrl);
    // Only `npm run dev` loads Loom over HTTP. Its origin is exact, unlike a file origin.
    if (page.protocol === "http:") return request.origin === page.origin && request.pathname === page.pathname && origin.origin === page.origin;
    return page.protocol === "file:" && request.protocol === "file:" && request.host === page.host && request.pathname === page.pathname
      && origin.protocol === "file:" && origin.host === page.host
      && (origin.pathname === "/" || origin.pathname === "" || origin.pathname === page.pathname);
  } catch { return false; }
}
