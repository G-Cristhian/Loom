import { useState } from "react";
import { S } from "../../../src/strings";
import type { ClaudeStatus } from "../../../src/claude-bridge.js";
import { claudeCli } from "../lib/claude-cli";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Field, Hint } from "../shared";
import { CliConnectionPanel } from "./cli-connection-panel";
import { useCliConnection, type CliConnectionProps } from "./use-cli-connection";

const text = S.backend.claude;

function statusText(status: ClaudeStatus | null) {
  if (!status) return null;
  if (!status.installed) return text.notInstalled;
  if (status.signedIn) return text.connected;
  if (status.tokenSaved) return text.tokenConnected;
  return S.backend.cli.disconnected;
}

export function ClaudeConnection(props: CliConnectionProps = {}) {
  const [token, setToken] = useState("");
  const { status, busy, error, cancelDisabled, run, cancel } = useCliConnection<
    ClaudeStatus,
    "token" | "remove"
  >({
    ...props,
    status: claudeCli.status,
    cancelLogin: claudeCli.cancelLogin,
    calls: {
      login: claudeCli.login,
      install: claudeCli.openInstallGuide,
      token: () => claudeCli.saveToken(token),
      remove: claudeCli.removeToken,
    },
    messages: { login: text.loginError, token: text.storageError, remove: text.storageError },
    invalidToken: text.invalidToken,
  });

  const disabled = busy !== null || !!window.loom?.isWebBrowser;
  const disconnected = status?.installed && !status.signedIn && !status.tokenSaved;
  const tokenOnly = status?.installed && !status.signedIn && status.tokenSaved;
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
          {disconnected && busy !== "login" && (
            <Button type="button" disabled={disabled} onClick={() => void run("login")}>
              {text.login}
            </Button>
          )}
          {status?.tokenSaved && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => void run("remove")}
            >
              {text.removeToken}
            </Button>
          )}
        </>
      }
    >
      {tokenOnly && <Hint>{text.tokenUnchecked}</Hint>}
      {disconnected && (
        <div className="form rounded-md border p-4">
          <h4>{text.useToken}</h4>
          <Field label={text.token} hint={text.tokenHint}>
            <Input
              type="password"
              autoComplete="off"
              value={token}
              disabled={disabled}
              onChange={(event) => setToken(event.target.value)}
            />
          </Field>
          <div>
            <Button
              type="button"
              variant="outline"
              disabled={disabled || !token.trim()}
              onClick={() =>
                void run("token").then((saved) => {
                  if (saved) setToken("");
                })
              }
            >
              {text.connect}
            </Button>
          </div>
        </div>
      )}
    </CliConnectionPanel>
  );
}
