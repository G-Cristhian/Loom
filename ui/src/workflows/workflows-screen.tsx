import { Workflow } from "lucide-react";
import { S } from "../../../src/strings.js";
import type { WorkflowInput } from "../../../src/workflows/workflow.js";
import { compareByCreatedAtThenName } from "../../../src/saved-items.js";
import { Button } from "../components/ui/button";
import { EmptyState, Hint, RetryHint } from "../shared";
import { useSavedList } from "../lib/use-saved-list";
import { createWorkflow, deleteWorkflow, listWorkflowRuns, listWorkflows, updateWorkflow } from "../lib/workflow-store";
import { NEW_WORKFLOW_ROUTE, workflowPath } from "../lib/hash-router";
import { WorkflowDetail } from "./workflow-detail";
import type { WorkflowResources } from "./workflow-form";

const text = S.workflows;
export function WorkflowsScreen({ id, resources, navigate, onDirtyChange, onDelete }: {
  id: string; resources: WorkflowResources; navigate: (path: string) => void; onDirtyChange: (dirty: boolean) => void;
  onDelete: (name: string, run: () => Promise<void>, busyMessage: () => Promise<string>) => void;
}) {
  const { items, add, remove, reload, loading, loadError } = useSavedList(listWorkflows, compareByCreatedAtThenName);
  const selected = items.find((item) => item.id === id);
  const isNew = id === "new";
  async function save(input: WorkflowInput) {
    const saved = isNew ? await createWorkflow(input) : await updateWorkflow(id, input);
    add([saved]);
    if (isNew) navigate(workflowPath(saved.id));
  }
  const newButton = <Button asChild variant="ghost" size="sm"><a href={NEW_WORKFLOW_ROUTE}>{text.new}</a></Button>;
  return <div className="schedules-page">
    <aside className="schedules-list" aria-label={text.title}>
      <div className="schedules-list-header"><h1>{text.title}</h1>{newButton}</div>
      {loading && <Hint>{text.loading}</Hint>}
      {loadError && <RetryHint onRetry={reload}>{text.loadError}</RetryHint>}
      {items.map((item) => <div key={item.id} className={`schedule-row${item.id === id ? " schedule-row-active" : ""}`}>
        <a href={workflowPath(item.id)} className="schedule-row-name" aria-current={item.id === id ? "page" : undefined}>{item.name}</a>
        <span className="schedule-row-meta">{text.stepCount(item.steps.length)} · <time dateTime={item.updatedAt}>{text.updated(item.updatedAt)}</time></span>
      </div>)}
    </aside>
    <section className="schedules-pane">
      {isNew || selected ? <WorkflowDetail key={id} initial={isNew ? undefined : selected} resources={resources}
        onSave={save} onDirtyChange={onDirtyChange} onDelete={() => {
          if (selected) onDelete(selected.name, async () => { await deleteWorkflow(selected.id); remove(selected.id); }, async () => {
            const runs = await listWorkflowRuns(selected.id);
            return runs[0]?.status === "paused" ? text.deletePaused : text.deleteRunning;
          });
        }} /> : <EmptyState className="schedules-center">
        {!loading && !loadError && (!items.length && !id ? <><Workflow aria-hidden="true" className="empty-icon" />
          <h2>{text.empty}</h2><Hint>{text.emptyHint}</Hint>{newButton}</> : <p>{id ? text.notFound : text.select}</p>)}
      </EmptyState>}
    </section>
  </div>;
}
