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

function statusText(status: ClaudeStatus | null, busy: Action | null) {
  if (busy === "checking") return text.checking;
  if (busy === "login") return text.signingIn;
  if (!status) return null;
  if (!status.installed) return text.notInstalled;
  if (status.signedIn) return text.connected;
  if (status.tokenSaved) return text.tokenConnected;
  return text.disconnected;
}

export function ClaudeConnection() {
  const [status, setStatus] = useState<ClaudeStatus | null>(null);
  const [busy, setBusy] = useState<Action | null>("checking");
  const [error, setError] = useState<Action | "invalid" | null>(null);
  const [token, setToken] = useState("");
  const [cancelled, setCancelled] = useState(false);
  // A mount identity also rejects stale responses from Strict Mode's earlier effect.
  const mounted = useRef<symbol | null>(null);
  const errorMessages = {
    checking: text.statusError, login: cancelled ? text.loginCancelled : text.loginError,
    token: text.storageError, remove: text.storageError, install: text.installError, invalid: text.invalidToken,
  };

  async function refresh() {
    const mount = mounted.current;
    if (!mount) return;
    try {
      const next = await claudeCli.status();
      if (mounted.current === mount) setStatus(next);
    } catch {
      if (mounted.current === mount) setError((current) => current ?? "checking");
    }
  }

  useEffect(() => {
    const mount = Symbol();
    mounted.current = mount;
    void refresh().finally(() => { if (mounted.current === mount) setBusy(null); });
    return () => {
      mounted.current = null;
      void claudeCli.cancelLogin().catch(() => {});
    };
  }, []);

  async function run(action: Action) {
    if (busy) return;
    setBusy(action);
    setError(null);
    setCancelled(false);
    let invalid = false;
    const calls = {
      checking: refresh, login: claudeCli.login, token: () => claudeCli.saveToken(token),
      remove: claudeCli.removeToken, install: claudeCli.openInstallGuide,
    };
    try {
      await calls[action]();
      if (action === "token" && mounted.current) setToken("");
    } catch (failure) {
      invalid = action === "token" && failure instanceof StorageError && failure.code === "invalid";
      if (mounted.current) setError(invalid ? "invalid" : action);
    } finally {
      if (action !== "install" && action !== "checking" && !invalid) await refresh();
      if (mounted.current) setBusy(null);
    }
  }

  async function cancel() {
    setCancelled(true);
    try { await claudeCli.cancelLogin(); }
    catch { if (mounted.current) { setError("login"); setCancelled(false); } }
  }

  const disabled = busy !== null;
  const disconnected = status?.installed && !status.signedIn && !status.tokenSaved;
  const tokenOnly = status?.installed && !status.signedIn && status.tokenSaved;
  return <section className="form" aria-label={text.connection}>
    <h3>{text.connection}</h3>
    <p role="status">{statusText(status, busy)}</p>
    {error && <Hint error>{errorMessages[error]}</Hint>}
    <div className="flex flex-wrap gap-2">
      {status && !status.installed && <Button type="button" disabled={disabled} onClick={() => void run("install")}>{text.install}</Button>}
      {disconnected && busy !== "login" && <Button type="button" disabled={disabled} onClick={() => void run("login")}>{text.login}</Button>}
      {busy === "login" && <Button type="button" variant="outline" disabled={cancelled} onClick={() => void cancel()}>{text.cancel}</Button>}
      {status?.tokenSaved && <Button type="button" variant="outline" disabled={disabled} onClick={() => void run("remove")}>{text.removeToken}</Button>}
      <Button type="button" variant="outline" disabled={disabled} onClick={() => void run("checking")}>{text.recheck}</Button>
    </div>
    {tokenOnly && <Hint>{text.tokenUnchecked}</Hint>}
    {disconnected && <div className="form rounded-md border p-4">
      <h4>{text.useToken}</h4>
      <Field label={text.token} hint={text.tokenHint}>
        <Input type="password" autoComplete="off" value={token} disabled={disabled} onChange={(event) => setToken(event.target.value)} />
      </Field>
      <div><Button type="button" variant="outline" disabled={disabled || !token.trim()} onClick={() => void run("token")}>{text.connect}</Button></div>
    </div>}
  </section>;
}
