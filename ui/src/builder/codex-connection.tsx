import { useEffect, useRef, useState } from "react";
import { S } from "../../../src/strings";
import type { CodexStatus } from "../../../src/codex-bridge.js";
import { codexCli } from "../lib/codex-cli";
import { Button } from "../components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { CliConnectionPanel } from "./cli-connection-panel";

const text = S.backend.codex;
type Action = "checking" | "login" | "logout" | "install";

function statusText(status: CodexStatus | null) {
  if (!status) return null;
  if (!status.installed) return text.notInstalled;
  if (!status.signedIn) return text.disconnected;
  if (status.method === "chatgpt") return text.chatgptConnected;
  if (status.method === "apiKey") return text.apiKeyConnected;
  return text.connected;
}

export function CodexConnection() {
  const [status, setStatus] = useState<CodexStatus | null>(null);
  const [busy, setBusy] = useState<Action | null>("checking");
  const [error, setError] = useState<Action | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const mounted = useRef<symbol | null>(null);
  const running = useRef<Action | null>("checking");
  const errorMessages = {
    checking: text.statusError, login: cancelled ? text.loginCancelled : text.loginError,
    logout: text.logoutError, install: text.installError,
  };

  async function refresh(mount: symbol) {
    try {
      const next = await codexCli.status();
      if (mounted.current === mount) setStatus(next);
    } catch {
      if (mounted.current === mount) setError((current) => current ?? "checking");
    }
  }

  useEffect(() => {
    const mount = Symbol();
    mounted.current = mount;
    void refresh(mount).finally(() => {
      if (mounted.current === mount) { running.current = null; setBusy(null); }
    });
    return () => {
      mounted.current = null;
      if (running.current === "login") void codexCli.cancelLogin().catch(() => {});
    };
  }, []);

  async function run(action: Action) {
    const mount = mounted.current;
    if (!mount || running.current) return;
    running.current = action;
    setBusy(action);
    setError(null);
    setCancelled(false);
    const calls = {
      checking: () => refresh(mount), login: codexCli.login,
      logout: codexCli.logout, install: codexCli.openInstallGuide,
    };
    try { await calls[action](); }
    catch { if (mounted.current === mount) setError(action); }
    finally {
      if (mounted.current === mount && action !== "checking") await refresh(mount);
      if (mounted.current === mount) { running.current = null; setBusy(null); }
    }
  }

  async function cancel() {
    const mount = mounted.current;
    if (!mount) return;
    setCancelled(true);
    try { await codexCli.cancelLogin(); }
    catch {
      if (mounted.current === mount) {
        setError("login");
        setCancelled(false);
        await refresh(mount);
      }
    }
  }

  const disabled = busy !== null;
  return <CliConnectionPanel text={text} busy={busy} status={statusText(status)}
    error={error ? errorMessages[error] : null} cancelled={cancelled}
    onCancel={() => void cancel()} onRecheck={() => void run("checking")}
    actions={<>
      {status && !status.installed && <Button type="button" disabled={disabled} onClick={() => void run("install")}>{text.install}</Button>}
      {status?.installed && !status.signedIn && busy !== "login" && <Button type="button" disabled={disabled} onClick={() => void run("login")}>{text.login}</Button>}
      {status?.signedIn && <Button type="button" variant="outline" disabled={disabled} onClick={() => setConfirmDisconnect(true)}>{text.disconnect}</Button>}
    </>}>
    <Dialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
      <DialogContent className="confirm-dialog">
        <DialogHeader>
          <DialogTitle>{text.disconnectTitle}</DialogTitle>
          <DialogDescription>{text.disconnectDescription}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild><Button type="button" variant="outline">{text.cancel}</Button></DialogClose>
          <Button type="button" onClick={() => { setConfirmDisconnect(false); void run("logout"); }}>{text.disconnect}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </CliConnectionPanel>;
}
