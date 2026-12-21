export type LineDiffRow =
  | { kind: "same" | "changed"; left: string; right: string }
  | { kind: "removed"; left: string; right?: never }
  | { kind: "added"; left?: never; right: string };
export type LineDiff = LineDiffRow[] | { tooLarge: true };

const MAX_LINES = 5_000;
const MAX_CELLS = 4_000_000;

function lines(text: string): string[] {
  // Empty text has no lines; a trailing newline still contributes an empty line.
  return text === "" ? [] : text.replace(/\r\n/g, "\n").split("\n", MAX_LINES + 1);
}

/** Exact line LCS, bounded to about 8 MB of DP storage and four million cells. */
export function lineDiff(left: string, right: string): LineDiff {
  const a = lines(left), b = lines(right);
  if (a.length > MAX_LINES || b.length > MAX_LINES || a.length * b.length > MAX_CELLS) return { tooLarge: true };
  const width = b.length + 1;
  const lcs = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i * width + j] = a[i] === b[j] ? 1 + lcs[(i + 1) * width + j + 1]
        : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
    }
  }
  const rows: LineDiffRow[] = [];
  let removed: string[] = [], added: string[] = [];
  function flush() {
    // Pair replacements in order within this hunk, never across a shared line.
    for (let n = 0; n < Math.max(removed.length, added.length); n++) {
      if (n < removed.length && n < added.length) rows.push({ kind: "changed", left: removed[n], right: added[n] });
      else if (n < removed.length) rows.push({ kind: "removed", left: removed[n] });
      else rows.push({ kind: "added", right: added[n] });
    }
    removed = []; added = [];
  }
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush(); rows.push({ kind: "same", left: a[i++], right: b[j++] });
    } else if (i < a.length && (j === b.length || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) {
      removed.push(a[i++]);
    } else added.push(b[j++]);
  }
  flush();
  return rows;
}
