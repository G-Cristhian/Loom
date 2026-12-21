import { StorageError } from "../storage-result.js";
import type { Session } from "./session.js";

export const MAX_SESSION_SEARCH_QUERY = 200;
export const SESSION_SEARCH_LIMIT = 50;
const CONTEXT_CHARACTERS = 60;

export interface SessionSearchSnippet {
  before: string; match: string; after: string; cutBefore: boolean; cutAfter: boolean;
}
export interface SessionSearchText { original: string; folded: string }
export type SessionSearchDocument = Pick<Session, "id" | "title" | "agentName" | "updatedAt"> & { texts: SessionSearchText[] };
export type SessionSearchResult = Omit<SessionSearchDocument, "texts"> & { snippet: SessionSearchSnippet };
export interface SessionSearchResponse { results: SessionSearchResult[]; more: boolean }

export function sessionSearchQuery(value: unknown): string {
  if (typeof value !== "string") throw new StorageError("invalid");
  const query = value.trim();
  if (query.length < 2 || query.length > MAX_SESSION_SEARCH_QUERY) throw new StorageError("invalid");
  return query;
}

export function sessionSearchDocument(session: Session): SessionSearchDocument {
  const { id, title, agentName, updatedAt } = session;
  return { id, title, agentName, updatedAt, texts: [title, ...session.messages.filter((message) => message.role === "user" || message.role === "agent").map((message) => message.text)]
    .map((original) => ({ original, folded: foldSessionSearchText(original) })) };
}

// Combining marks match by code unit; "istanbul" does not match "İSTANBUL".
export function foldSessionSearchText(text: string): string {
  return text.replace(/\s+/gu, " ").toLowerCase().replace(/ς/gu, "σ");
}

export function sessionSearchSnippet(text: string, query: string): SessionSearchSnippet | undefined {
  const needle = foldSessionSearchText(query.trim());
  if (!needle) return undefined;
  const index = foldSessionSearchText(text).indexOf(needle);
  return index < 0 ? undefined : snippetAt(text, index, needle.length);
}

function snippetAt(text: string, index: number, length: number): SessionSearchSnippet {
  const source = text.replace(/\s+/gu, " ");
  // Lowercasing can expand a code point (İ becomes i plus a combining dot).
  // Walk only as far as the match to map folded UTF-16 offsets back to source
  // boundaries, without keeping an offset array for every cached transcript.
  let folded = 0; let offset = 0; let start = 0; let end = 0;
  for (const character of source) {
    const next = folded + character.toLowerCase().length;
    if (folded <= index && index < next) start = offset;
    offset += character.length;
    if (next >= index + length) { end = offset; break; }
    folded = next;
  }

  let left = Math.max(0, start - CONTEXT_CHARACTERS);
  let right = Math.min(source.length, end + CONTEXT_CHARACTERS);
  // Prefer a nearby word boundary, but bound context even for unbroken text.
  if (left > 0) {
    const space = source.indexOf(" ", left);
    if (source[left - 1] !== " " && space >= left && space < start && space - left <= 20) left = space + 1;
    else if (/[\uDC00-\uDFFF]/u.test(source[left])) left++;
  }
  if (right < source.length) {
    const space = source.lastIndexOf(" ", right);
    if (space >= end && right - space <= 20) right = space;
    else if (/[\uDC00-\uDFFF]/u.test(source[right])) right--;
  }
  return { before: source.slice(left, start), match: source.slice(start, end), after: source.slice(end, right),
    cutBefore: left > 0, cutAfter: right < source.length };
}

export function matchSessionSearch(document: SessionSearchDocument, foldedQuery: string): SessionSearchResult | undefined {
  const { id, title, agentName, updatedAt, texts } = document;
  if (!foldedQuery) return undefined;
  for (const text of texts) {
    const index = text.folded.indexOf(foldedQuery);
    if (index >= 0) return { id, title, agentName, updatedAt, snippet: snippetAt(text.original, index, foldedQuery.length) };
  }
  return undefined;
}
