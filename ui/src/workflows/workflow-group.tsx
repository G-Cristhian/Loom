import type { ReactNode } from "react";
import { S } from "../../../src/strings.js";

export function WorkflowGroup({ start, end, list = false, children }: {
  start: number; end: number; list?: boolean; children: ReactNode;
}) {
  if (start === end) return <>{children}</>;
  const label = S.workflows.parallel.label(start + 1, end + 1);
  const content = <div role="group" aria-label={label} className="form border-l-4 border-primary pl-4">
    <p className="text-sm font-semibold text-primary">{label}</p>
    {list ? <ol className="form">{children}</ol> : children}
  </div>;
  return list ? <li>{content}</li> : content;
}
