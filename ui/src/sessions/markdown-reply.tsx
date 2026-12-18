import { memo, useState, type ComponentProps, type SyntheticEvent } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type { Element, Root } from "hast";
import { S } from "../../../src/strings";
import { openLink } from "../lib/links";

function MarkdownLink({ href, title, children }: ComponentProps<"a">) {
  const [failed, setFailed] = useState(false);
  let url: URL;
  try { url = new URL(href ?? ""); }
  catch { return <>{children}</>; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return <>{children}</>;
  function open(event: SyntheticEvent) {
    event.preventDefault();
    setFailed(false);
    void openLink(href!).catch(() => setFailed(true));
  }
  return <><a href={href} title={title} rel="noreferrer" onClick={open}
    onAuxClick={(event) => { event.preventDefault(); if (event.button === 1) open(event); }}
    onKeyDown={(event) => { if (event.key === "Enter") open(event); }}>{children}</a>
    {failed && <span className="error" role="status">{S.sessions.linkError}</span>}</>;
}

// Convert images before URL filtering so a missing alt still displays the original URL as text.
function imagesAsText() {
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      for (const [index, node] of parent.children.entries()) {
        if (node.type !== "element") continue;
        if (node.tagName === "img") parent.children[index] = { type: "text", value: String(node.properties.alt || node.properties.src || "") };
        else visit(node);
      }
    }
    visit(tree);
  };
}

const components: Components = {
  a: MarkdownLink,
  table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
};
const remarkPlugins = [remarkGfm];
const rehypePlugins: ComponentProps<typeof Markdown>["rehypePlugins"] = [imagesAsText, [rehypeHighlight, { detect: false }]];

export const MarkdownReply = memo(function MarkdownReply({ text }: { text: string }) {
  return <div className="markdown-reply"><Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins}
    components={components} skipHtml>{text}</Markdown></div>;
});
