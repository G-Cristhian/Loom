type MediaPermission = {
  mainContents: object;
  contents: object | null;
  permission: string;
  pageUrl: string;
  requestingUrl?: string;
  requestingOrigin?: string;
  mediaTypes?: readonly string[];
};

// File origins alone identify every local file. Require the actual Loom document too.
export function allowAudioPermission({ mainContents, contents, permission, pageUrl, requestingUrl, requestingOrigin, mediaTypes }: MediaPermission): boolean {
  if (contents !== mainContents || permission !== "media" || !Array.isArray(mediaTypes) || mediaTypes.length !== 1 || mediaTypes[0] !== "audio" || !requestingUrl) return false;
  try {
    const page = new URL(pageUrl);
    const request = new URL(requestingUrl);
    const origin = new URL(requestingOrigin ?? requestingUrl);
    if (page.protocol === "file:") {
      return request.protocol === "file:" && request.host === page.host && request.pathname === page.pathname
        && origin.protocol === "file:" && origin.host === page.host
        && (origin.pathname === "/" || origin.pathname === "" || origin.pathname === page.pathname);
    }
    return (page.protocol === "http:" || page.protocol === "https:")
      && request.origin === page.origin && origin.origin === page.origin;
  } catch { return false; }
}
