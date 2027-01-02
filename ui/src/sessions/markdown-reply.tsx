import { memo, useState, type ComponentProps, type SyntheticEvent } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import type { Element, Root } from "hast";
import { S } from "../../../src/strings";
import { openableUrl } from "../../../src/openable-url";
import { openLink } from "../lib/links";

function MarkdownLink({ href, title, children }: ComponentProps<"a">) {
  const [failed, setFailed] = useState(false);
  if (!openableUrl(href)) return <>{children}</>;
  function open(event: SyntheticEvent) {
    event.preventDefault();
    setFailed(false);
    if (window.loom?.isWebBrowser) {
      window.open(href, "_blank", "noopener,noreferrer");
      return;
    }
    void openLink(href!).catch(() => setFailed(true));
  }
  return (
    <>
      <a
        href={href}
        title={title}
        rel="noreferrer"
        onClick={open}
        onAuxClick={(event) => {
          event.preventDefault();
          if (event.button === 1) open(event);
        }}
      >
        {children}
      </a>
      {failed && (
        <span className="error" role="alert">
          {S.sessions.linkError}
        </span>
      )}
    </>
  );
}

function imagesAsText() {
  return (tree: Root) => {
    function visit(parent: Root | Element) {
      for (const [index, node] of parent.children.entries()) {
        if (node.type !== "element") continue;
        if (node.tagName === "img")
          parent.children[index] = {
            type: "text",
            value: String(node.properties.alt || node.properties.src || ""),
          };
        else visit(node);
      }
    }
    visit(tree);
  };
}

const components: Components = {
  a: MarkdownLink,
  table: ({ children }) => (
    <div className="markdown-table">
      <table>{children}</table>
    </div>
  ),
};
const remarkPlugins = [remarkGfm];
const rehypePlugins: ComponentProps<typeof Markdown>["rehypePlugins"] = [
  imagesAsText,
  [rehypeHighlight, { detect: false }],
];

export const MarkdownReply = memo(function MarkdownReply({ text }: { text: string }) {
  return (
    <div className="markdown-reply">
      <Markdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </Markdown>
    </div>
  );
});
