import { requestError } from "../lib/bridge-request";
import { useEffect, useId, useRef, useState } from "react";
import type { ScheduleView, ScheduleStatus } from "../../../src/schedules/schedule.js";
import { S } from "../../../src/strings.js";
import { Button } from "../components/ui/button";
import { Hint, RetryHint } from "../shared";
import {
  onScheduleRunsChanged,
  onScheduleStatusChanged,
  runScheduleNow,
  scheduleStatus,
  skipNextScheduleRun,
} from "../lib/schedule-store";

const text = S.schedules.controls;
export function ScheduleControls({ schedule }: { schedule: ScheduleView }) {
  const { id, updatedAt, enabled } = schedule;
  const watchHintId = useId();
  const [status, setStatus] = useState<ScheduleStatus>();
  const [statusError, setStatusError] = useState(false);
  const [error, setError] = useState("");
  const [runningCall, setRunningCall] = useState(false);
  const [skippingCall, setSkippingCall] = useState(false);
  const reload = useRef(() => {});
  const request = useRef(0);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const version = ++request.current;
      setStatusError(false);
      void scheduleStatus(id)
        .then((saved) => {
          if (!cancelled && version === request.current) setStatus(saved);
        })
        .catch(() => {
          if (!cancelled && version === request.current) setStatusError(true);
        });
    };
    reload.current = load;
    const changed = (changedId: string) => {
      if (changedId === id) load();
    };
    const offStatus = onScheduleStatusChanged(changed);
    const offRuns = onScheduleRunsChanged(changed);
    load();
    return () => {
      cancelled = true;
      reload.current = () => {};
      offStatus();
      offRuns();
    };
  }, [id, updatedAt, enabled]);
  async function runNow() {
    setError("");
    setRunningCall(true);
    try {
      const result = await runScheduleNow(id);
      if (result.ok) {
        setStatus((current) => ({ ...current, running: true }));
      } else setError(text[result.reason]);
      reload.current();
    } catch (error) {
      setError(requestError(error, text.runError));
    } finally {
      setRunningCall(false);
    }
  }
  async function skip(expectedSlot: string) {
    setError("");
    setSkippingCall(true);
    try {
      const result = await skipNextScheduleRun(id, expectedSlot);
      if (result.ok) {
        setStatus((current) => ({ running: false, ...current, skippedRun: result.slot }));
      } else setError(result.reason === "notRunning" ? text.skipError : text[result.reason]);
      reload.current();
    } catch (error) {
      setError(requestError(error, text.skipError));
    } finally {
      setSkippingCall(false);
    }
  }
  const watch = schedule.trigger.kind === "watch";
  const nextRun = status?.nextRun;
  return (
    <div className="button-row flex-wrap">
      <Button
        type="button"
        aria-describedby={watch ? watchHintId : undefined}
        disabled={watch || runningCall || status === undefined || status.running}
        onClick={() => {
          void runNow();
        }}
      >
        {status?.running ? text.running : text.runNow}
      </Button>
      {watch && <Hint id={watchHintId}>{text.watch}</Hint>}
      {schedule.trigger.kind === "watch" && status?.watchError && (
        <Hint error>
          {S.schedules.watch.detailError(status.watchError, schedule.trigger.folder)}
        </Hint>
      )}
      {!watch &&
        enabled &&
        (status?.skippedRun ? (
          <Hint>{text.skipped(status.skippedRun)}</Hint>
        ) : (
          nextRun && (
            <Button
              type="button"
              variant="outline"
              disabled={skippingCall}
              onClick={() => {
                void skip(nextRun);
              }}
            >
              {text.skip(nextRun)}
            </Button>
          )
        ))}
      {error && <Hint error>{error}</Hint>}
      {statusError && <RetryHint onRetry={() => reload.current()}>{text.statusError}</RetryHint>}
    </div>
  );
}
