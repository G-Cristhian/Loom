import { useState } from "react";
import { S } from "../../../src/strings";
import type { CodexStatus } from "../../../src/codex-bridge.js";
import { codexCli } from "../lib/codex-cli";
import { Button } from "../components/ui/button";
import { ConfirmDialog } from "../delete-confirmation";
import { CliConnectionPanel } from "./cli-connection-panel";
import { useCliConnection, type CliConnectionProps } from "./use-cli-connection";

const text = S.backend.codex;

function statusText(status: CodexStatus | null) {
  if (!status) return null;
  if (!status.installed) return text.notInstalled;
  if (!status.signedIn) return S.backend.cli.disconnected;
  if (status.method === "chatgpt") return text.chatgptConnected;
  if (status.method === "apiKey") return text.apiKeyConnected;
  return S.backend.cli.disconnected;
}

export function CodexConnection(props: CliConnectionProps = {}) {
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { status, busy, error, cancelDisabled, run, cancel } = useCliConnection<
    CodexStatus,
    "logout"
  >({
    ...props,
    status: codexCli.status,
    cancelLogin: codexCli.cancelLogin,
    calls: { login: codexCli.login, install: codexCli.openInstallGuide, logout: codexCli.logout },
    messages: { login: text.loginError, logout: text.logoutError },
  });

  const disabled = busy !== null || !!window.loom?.isWebBrowser;
  return (
    <CliConnectionPanel
      checking={text.checking}
      busy={busy}
      status={statusText(status)}
      error={error}
      cancelDisabled={cancelDisabled}
      onCancel={() => void cancel()}
      onRecheck={() => void run("checking")}
      actions={
        <>
          {status && !status.installed && (
            <Button type="button" disabled={disabled} onClick={() => void run("install")}>
              {S.backend.cli.install}
            </Button>
          )}
          {status?.installed && !status.signedIn && busy !== "login" && (
            <Button type="button" disabled={disabled} onClick={() => void run("login")}>
              {text.login}
            </Button>
          )}
          {status?.signedIn && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => setConfirmDisconnect(true)}
            >
              {text.disconnect}
            </Button>
          )}
        </>
      }
    >
      <ConfirmDialog
        open={confirmDisconnect}
        title={text.disconnectTitle}
        description={text.disconnectDescription}
        confirmLabel={text.disconnect}
        cancelLabel={S.backend.cli.cancel}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={() => {
          setConfirmDisconnect(false);
          void run("logout");
        }}
      />
    </CliConnectionPanel>
  );
}
