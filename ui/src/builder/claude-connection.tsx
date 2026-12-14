import { useEffect, useRef, useState } from "react";
import { S } from "../../../src/strings";
import type { ClaudeStatus } from "../../../src/claude-bridge.js";
import { StorageError } from "../../../src/storage-result.js";
import { claudeCli } from "../lib/claude-cli";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Field, Hint } from "../shared";

const text = S.backend.claude;
type Action = "checking" | "login" | "token" | "remove" | "install";

export function ClaudeConnection() {
  const [status, setStatus] = useState<ClaudeStatus | null>(null);
  const [busy, setBusy] = useState<Action | null>("checking");
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const mounted = useRef(false);
  const loginRunning = useRef(false);
  const cancelled = useRef(false);

  async function refresh(isCurrent = () => mounted.current) {
    try {
      const next = await claudeCli.status();
      if (isCurrent()) setStatus(next);
    } catch {
      if (isCurrent()) setError((current) => current ?? text.statusError);
    }
  }

  useEffect(() => {
    let current = true;
    mounted.current = true;
    void refresh(() => current).finally(() => { if (current) setBusy(null); });
    return () => {
      current = false;
      mounted.current = false;
      if (loginRunning.current) void claudeCli.cancelLogin().catch(() => {});
    };
  }, []);

  async function run(action: Action) {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      if (action === "login") {
        cancelled.current = false;
        loginRunning.current = true;
        await claudeCli.login();
      } else if (action === "token") {
        await claudeCli.saveToken(token);
        if (mounted.current) setToken("");
      } else if (action === "remove") await claudeCli.removeToken();
      else if (action === "install") await claudeCli.openInstallGuide();
    } catch (failure) {
      if (mounted.current) setError(action === "login" ? (cancelled.current ? text.loginCancelled : text.loginError)
        : action === "install" ? text.installError
          : action === "token" && failure instanceof StorageError && failure.code === "invalid" ? text.invalidToken : text.storageError);
    } finally {
      if (action === "login") loginRunning.current = false;
      if (mounted.current) {
        if (action !== "install") await refresh();
        if (mounted.current) { setBusy(null); setCancelling(false); }
      }
    }
  }

  async function cancel() {
    setCancelling(true);
    cancelled.current = true;
    try { await claudeCli.cancelLogin(); }
    catch { if (mounted.current) { setError(text.loginError); setCancelling(false); } }
  }

  const disabled = busy !== null;
  const disconnected = status?.installed && !status.signedIn && !status.tokenSaved;
  return <section className="form" aria-label={text.connection}>
    <h3>{text.connection}</h3>
    <p role="status">{busy === "checking" ? text.checking
      : busy === "login" ? text.signingIn
        : !status ? text.statusError
          : !status.installed ? text.notInstalled
            : status.signedIn ? text.connected
              : status.tokenSaved ? text.tokenConnected : text.disconnected}</p>
    {error && <Hint error>{error}</Hint>}
    <div className="flex flex-wrap gap-2">
      {status && !status.installed && <Button type="button" disabled={disabled} onClick={() => void run("install")}>{text.install}</Button>}
      {disconnected && busy !== "login" && <Button type="button" disabled={disabled} onClick={() => void run("login")}>{text.login}</Button>}
      {busy === "login" && <Button type="button" variant="outline" disabled={cancelling} onClick={() => void cancel()}>{text.cancel}</Button>}
      {status?.installed && !status.signedIn && status.tokenSaved && <Button type="button" variant="outline" disabled={disabled} onClick={() => void run("remove")}>{text.removeToken}</Button>}
      <Button type="button" variant="outline" disabled={disabled} onClick={() => void run("checking")}>{text.recheck}</Button>
    </div>
    {status?.installed && !status.signedIn && status.tokenSaved && <Hint>{text.tokenUnchecked}</Hint>}
    {disconnected && <div className="form rounded-md border p-4">
      <h4>{text.useToken}</h4>
      <Field label={text.token} hint={text.tokenHint}>
        <Input type="password" autoComplete="off" value={token} disabled={disabled} onChange={(event) => setToken(event.target.value)} />
      </Field>
      <div><Button type="button" variant="outline" disabled={disabled || !token.trim()} onClick={() => void run("token")}>{text.connect}</Button></div>
    </div>}
  </section>;
}
