import { useEffect, useRef, useState } from "react";
import { S } from "../../../src/strings";
import { StorageError } from "../../../src/storage-result.js";

export interface CliConnectionProps {
  refreshKey?: number;
  onBusyChange?: (busy: boolean) => void;
}

type ExtraAction = "token" | "remove" | "logout";
export type CliAction<Extra extends ExtraAction = ExtraAction> =
  "checking" | "login" | "install" | Extra;

export function useCliConnection<
  Status extends { signedIn: boolean },
  Extra extends ExtraAction = never,
>({
  status: checkStatus,
  cancelLogin,
  calls,
  messages,
  invalidToken,
  refreshKey,
  onBusyChange,
}: CliConnectionProps & {
  status: () => Promise<Status>;
  cancelLogin: () => Promise<void>;
  calls: Record<"login" | "install" | Extra, () => Promise<void>>;
  messages: Record<"login" | Extra, string>;
  invalidToken?: string;
}) {
  type Action = CliAction<Extra>;
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<Action | null>("checking");
  const [error, setError] = useState<Action | "invalid" | "cancelled" | null>(null);
  const mounted = useRef<symbol | null>(null);
  const running = useRef<{ action: Action } | null>({ action: "checking" });

  async function refresh(mount: symbol) {
    try {
      const next = await checkStatus();
      if (mounted.current === mount) {
        setStatus(next);
        if (next.signedIn) setError((current) => (current === "cancelled" ? null : current));
      }
    } catch {
      if (mounted.current === mount) setError((current) => current ?? "checking");
    }
  }

  useEffect(() => {
    const mount = Symbol();
    mounted.current = mount;
    running.current = { action: "checking" };
    void refresh(mount).finally(() => {
      if (mounted.current === mount) {
        running.current = null;
        setBusy(null);
      }
    });
    return () => {
      mounted.current = null;
      if (running.current?.action === "login") void cancelLogin().catch(() => {});
    };
  }, []);

  const refreshedKey = useRef(refreshKey);
  useEffect(() => {
    if (refreshedKey.current === refreshKey || running.current) return;
    refreshedKey.current = refreshKey;
    void run("checking");
  }, [refreshKey, busy]);
  useEffect(() => {
    onBusyChange?.(busy !== null);
  }, [busy, onBusyChange]);

  async function run(action: Action) {
    const mount = mounted.current;
    if (!mount || running.current) return;
    const attempt = { action };
    running.current = attempt;
    setBusy(action);
    setError(null);
    let invalid = false;
    let succeeded = false;
    const actions = { ...calls, checking: () => refresh(mount) };
    try {
      await actions[action]();
      if (mounted.current === mount)
        setError((current) => (current === "cancelled" ? null : current));
      succeeded = true;
    } catch (failure) {
      invalid = action === "token" && failure instanceof StorageError && failure.code === "invalid";
      if (mounted.current === mount)
        setError((current) => (invalid ? "invalid" : current === "cancelled" ? current : action));
    } finally {
      if (mounted.current === mount) {
        attempt.action = "checking";
        if (action !== "checking" && action !== "install" && !invalid) await refresh(mount);
        if (mounted.current === mount) {
          running.current = null;
          setBusy(null);
        }
      }
    }
    return succeeded && mounted.current === mount;
  }

  async function cancel() {
    const mount = mounted.current;
    const attempt = running.current;
    if (!mount || attempt?.action !== "login") return;
    setError("cancelled");
    try {
      await cancelLogin();
    } catch {
      if (mounted.current === mount && running.current === attempt) setError("login");
    }
  }

  const errorMessages: Partial<Record<CliAction | "invalid" | "cancelled", string>> = {
    ...messages,
    checking: S.backend.cli.statusError,
    install: S.backend.cli.installError,
    invalid: invalidToken,
    cancelled: S.backend.cli.loginCancelled,
  };
  return {
    status,
    busy,
    run,
    cancel,
    cancelDisabled: error === "cancelled",
    error:
      error && !(error === "cancelled" && busy === "login") ? (errorMessages[error] ?? null) : null,
  };
}
