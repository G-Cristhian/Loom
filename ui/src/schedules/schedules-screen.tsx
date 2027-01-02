import { ScreenHeading, ScreenMetrics, CollectionSearch } from "../screen-layout";
import { screenCopy } from "../screen-copy";
import { useMemo, useRef, useState } from "react";
import { Calendar } from "lucide-react";
import { S } from "../../../src/strings.js";
import type { ScheduleSaveInput } from "../../../src/schedules/schedule.js";
import { triggerSummary } from "../../../src/schedules/trigger-summary.js";
import { compareByCreatedAtThenName } from "../../../src/saved-items.js";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { EmptyState, Hint, RetryHint } from "../shared";
import { useSavedList } from "../lib/use-saved-list";
import {
  createSchedule,
  deleteSchedule,
  listSchedules,
  setScheduleEnabled,
  updateSchedule,
} from "../lib/schedule-store";
import { NEW_SCHEDULE_ROUTE, schedulePath } from "../lib/hash-router";
import { cronPreview } from "./cron-preview";
import { ScheduleForm, type ScheduleResources } from "./schedule-form";
import { ScheduleControls } from "./schedule-controls";
import { RunHistory } from "./run-history";

const text = S.schedules;
export function SchedulesScreen({
  id,
  resources,
  navigate,
  onDirtyChange,
}: {
  id: string;
  resources: ScheduleResources;
  navigate: (path: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const { items, add, remove, reload, loading, loadError } = useSavedList(
    listSchedules,
    compareByCreatedAtThenName,
  );
  const [pending, setPending] = useState<Record<string, boolean | undefined>>({});
  const [toggleErrors, setToggleErrors] = useState<Record<string, boolean>>({});
  const inFlight = useRef(new Set<string>());
  const [formBusy, setFormBusy] = useState(false);
  const [query, setQuery] = useState("");
  const selected = items.find((item) => item.id === id);
  const isNew = id === "new";
  const { agents, agentsLoading, agentsError } = resources;
  const rows = useMemo(() => {
    const agentNames = new Map(agents.map((agent) => [agent.id, agent.identity.name]));
    return items.map((item) => {
      const agentName =
        agentNames.get(item.agentId) ??
        (agentsLoading ? text.agentLoading : agentsError ? text.agentUnknown : text.agentDeleted);
      const summary = triggerSummary(item.trigger, cronPreview);
      return {
        item,
        meta: `${agentName} · ${summary.length > 30 ? summary.slice(0, 29) + "…" : summary}`,
      };
    });
  }, [items, agents, agentsLoading, agentsError]);
  const matches = rows.filter(({ item, meta }) =>
    `${item.name} ${meta}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  async function toggle(id: string, enabled: boolean) {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    setPending((current) => ({ ...current, [id]: enabled }));
    setToggleErrors((current) => ({ ...current, [id]: false }));
    try {
      add([await setScheduleEnabled(id, enabled)]);
    } catch {
      setToggleErrors((current) => ({ ...current, [id]: true }));
    } finally {
      inFlight.current.delete(id);
      setPending((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  }
  async function save(input: ScheduleSaveInput) {
    const saved = isNew ? await createSchedule(input) : await updateSchedule(id, input);
    add([saved]);
    if (isNew) navigate(schedulePath(saved.id));
  }
  const newButton = (
    <Button asChild size="sm">
      <a href={NEW_SCHEDULE_ROUTE}>{text.new}</a>
    </Button>
  );
  return (
    <div className="schedules-page schedules-workspace" data-detail={!!id}>
      <aside className="schedules-list" aria-label={text.title}>
        <div className="schedules-list-header">
          <h2>{text.title}</h2>
          {newButton}
        </div>
        <CollectionSearch label={screenCopy.searchSchedules} value={query} onChange={setQuery} />
        {!loading && !loadError && query && !matches.length && <Hint>{screenCopy.noMatches}</Hint>}
        {loading && <Hint>{text.loading}</Hint>}
        {loadError && <RetryHint onRetry={reload}>{text.loadError}</RetryHint>}
        {matches.map(({ item, meta }) => {
          return (
            <div key={item.id}>
              <div
                className={`schedule-row${item.id === id ? " schedule-row-active" : ""}`}
                aria-current={item.id === id ? "page" : undefined}
              >
                <a href={schedulePath(item.id)} className="schedule-row-name">
                  {item.name}
                </a>
                <Switch
                  aria-label={text.toggleLabel(item.name)}
                  checked={pending[item.id] ?? item.enabled}
                  disabled={pending[item.id] !== undefined || (formBusy && item.id === id)}
                  onChange={(event) => {
                    void toggle(item.id, event.target.checked);
                  }}
                />
                <span className="schedule-row-meta" title={meta}>
                  {meta}
                </span>
              </div>
              {toggleErrors[item.id] && <Hint error>{text.toggleError}</Hint>}
            </div>
          );
        })}
      </aside>
      <section className="schedules-pane">
        <ScreenHeading
          icon={Calendar}
          title={isNew ? text.new : (selected?.name ?? text.title)}
          description={screenCopy.schedules}
        />
        {!id && !loading && !loadError && (
          <>
            <ScreenMetrics
              items={[
                { label: screenCopy.allSchedules, value: items.length },
                { label: screenCopy.enabled, value: items.filter((item) => item.enabled).length },
                { label: screenCopy.paused, value: items.filter((item) => !item.enabled).length },
              ]}
            />
            <div className="overview-cards">
              {matches.map(({ item }) => (
                <a className="overview-card" href={schedulePath(item.id)} key={item.id}>
                  <Calendar aria-hidden="true" />
                  <span className="overview-status">
                    {item.enabled ? screenCopy.enabled : screenCopy.paused}
                  </span>
                  <h2>{item.name}</h2>
                  <Hint>{triggerSummary(item.trigger, cronPreview)}</Hint>
                  <p className="line-clamp-2">{item.prompt}</p>
                </a>
              ))}
            </div>
          </>
        )}
        {isNew || selected ? (
          <>
            <ScheduleForm
              key={`form-${id}`}
              initial={isNew ? undefined : selected}
              resources={resources}
              toggling={pending[id] !== undefined}
              onSave={save}
              onBusyChange={setFormBusy}
              onDirtyChange={onDirtyChange}
              onDelete={async () => {
                if (selected) {
                  await deleteSchedule(selected.id);
                  remove(selected.id);
                  navigate("#/schedules");
                }
              }}
            />
            {!isNew && selected?.output && (
              <div className="form">
                {selected.output.file && <Hint>{text.output.writesTo(selected.output.file)}</Hint>}
                {selected.output.notify && <Hint>{text.output.notifies}</Hint>}
                {selected.output.webhook && (
                  <Hint>{text.webhook.sendsTo(new URL(selected.output.webhook.url).host)}</Hint>
                )}
              </div>
            )}
            {!isNew && selected && (
              <ScheduleControls key={`controls-${selected.id}`} schedule={selected} />
            )}
            {!isNew && selected && <RunHistory key={`history-${selected.id}`} id={selected.id} />}
          </>
        ) : (
          <EmptyState className="schedules-center">
            {!loading && !loadError && !items.length && !id ? (
              <>
                <Calendar aria-hidden="true" className="empty-icon" />
                <h2>{text.empty}</h2>
                <Hint>{text.emptyHint}</Hint>
                {newButton}
              </>
            ) : (
              !loading && !loadError && !!id && <p>{text.select}</p>
            )}
          </EmptyState>
        )}
      </section>
    </div>
  );
}
