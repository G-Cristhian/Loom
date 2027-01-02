import { Settings } from "lucide-react";
import { ScreenHeading, SectionNav } from "./screen-layout";
import { screenCopy } from "./screen-copy";
import { BrowserAccessSettings } from "./browser-access-settings";
import { RuleEditor } from "./guardrails/rule-editor";
import { validGuardrailRules, type GuardrailRule } from "../../src/guardrails/guardrails";
import { useEffect, useState } from "react";
import { S } from "../../src/strings";
import { StorageError } from "../../src/storage-result";
import type {
  CliBackend,
  CliPathInfo,
  SavedSettings,
  SettingsInfo,
} from "../../src/settings/settings";
import { ClaudeConnection } from "./builder/claude-connection";
import { CodexConnection } from "./builder/codex-connection";
import { GeminiConnection } from "./builder/gemini-connection";
import { Button } from "./components/ui/button";
import { ConfirmDialog } from "./delete-confirmation";
import { Hint, ProfileCard } from "./shared";
import { request, requestError } from "./lib/bridge-request";
import { clearSessions } from "./lib/session-store";
import { useFormSubmit } from "./lib/use-form-submit";

const text = S.settings;

function CliPath({
  backend,
  override,
  info,
  busy,
  loadFailed,
  onSaved,
}: {
  backend: CliBackend;
  override?: string;
  info: CliPathInfo;
  busy: boolean;
  loadFailed?: boolean;
  onSaved: (settings: SavedSettings) => Promise<void>;
}) {
  const { submit, saving, error } = useFormSubmit(
    async (action: "choose" | "reset") => {
      if (busy || loadFailed) return;
      const settings = await request(() =>
        action === "choose"
          ? window.loom.settings.chooseCliPath(backend)
          : window.loom.settings.resetCliPath(backend),
      );
      await onSaved(settings);
    },
    { invalid: text.invalidPath, storage: text.pathError },
  );
  const label = text[`${backend}Path`];
  return (
    <section className="form" aria-label={label}>
      <h3>{label}</h3>
      <p className="select-text break-all">{override ?? text.autoDetect}</p>
      {!loadFailed &&
        (override !== undefined ? (
          info.override === override && (
            <Hint error={!info.overrideValid}>
              {info.overrideValid ? text.usingOverride : text.brokenOverride}
            </Hint>
          )
        ) : (
          <Hint>{info.detected ? text.detected(info.detected) : text.notFound}</Hint>
        ))}
      <div className="button-row">
        <Button
          type="button"
          disabled={saving || busy || loadFailed}
          onClick={() => void submit("choose")}
        >
          {text.choose}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={saving || busy || loadFailed || !override}
          onClick={() => void submit("reset")}
        >
          {text.reset}
        </Button>
      </div>
      {error && <Hint error>{error}</Hint>}
    </section>
  );
}

export function SettingsScreen({ sessionBusy }: { sessionBusy: boolean }) {
  const [data, setData] = useState<{ settings: SavedSettings; info: SettingsInfo }>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [infoError, setInfoError] = useState(false);
  const [folderError, setFolderError] = useState(false);
  const [connections, setConnections] = useState({ claude: 0, codex: 0 });
  const [claudeBusy, setClaudeBusy] = useState(true);
  const [codexBusy, setCodexBusy] = useState(true);
  const [rules, setRules] = useState<GuardrailRule[]>();
  const [rulesMessage, setRulesMessage] = useState("");
  const [rulesBusy, setRulesBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string>();
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void Promise.all([
      request(() => window.loom.settings.get()),
      request(() => window.loom.settings.info()),
    ])
      .then(([settings, info]) => {
        if (!cancelled) setData({ settings, info });
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [retry]);

  async function refresh(backend: CliBackend, settings: SavedSettings) {
    setData((current) => current && { ...current, settings });
    if (backend !== "gemini")
      setConnections((current) => ({ ...current, [backend]: current[backend] + 1 }));
    setInfoError(false);
    try {
      const info = await request(() => window.loom.settings.info());
      setData((current) => current && { ...current, info });
    } catch {
      setInfoError(true);
    }
  }
  async function saveRules() {
    if (!rules || rulesBusy) return;
    setRulesBusy(true);
    setRulesMessage("");
    try {
      const saved = await request(() => window.loom.settings.setGuardrails(rules));
      setData((current) => current && { ...current, settings: saved });
      setRules(undefined);
      setRulesMessage(S.guardrails.saved);
    } catch (error) {
      setRulesMessage(requestError(error, S.guardrails.saveError));
    } finally {
      setRulesBusy(false);
    }
  }
  async function clear() {
    if (sessionBusy || clearing) return;
    setClearing(true);
    setClearError(undefined);
    setCleared(false);
    try {
      await clearSessions();
      setConfirm(false);
      setCleared(true);
    } catch (failure) {
      setClearError(
        requestError(
          failure,
          failure instanceof StorageError && failure.code === "busy"
            ? text.running
            : text.clearError,
        ),
      );
    } finally {
      setClearing(false);
    }
  }

  if (!data)
    return (
      <div className="screen-page settings-workspace">
        <ScreenHeading icon={Settings} title={text.title} description={screenCopy.settings} />
        <Hint error={loadError}>{loadError ? text.loadError : text.loading}</Hint>
        {loadError && (
          <Button className="self-start" onClick={() => setRetry((value) => value + 1)}>
            {text.retry}
          </Button>
        )}
      </div>
    );
  const { info, settings } = data;
  return (
    <div className="screen-page settings-workspace">
      <ScreenHeading icon={Settings} title={text.title} description={screenCopy.settings} />
      <SectionNav
        items={[
          ...(!window.loom?.isWebBrowser && window.loom.browserAccess
            ? [{ id: "settings-browser", label: screenCopy.browserAccess }]
            : []),
          ...(!window.loom?.isWebBrowser
            ? [{ id: "settings-connections", label: screenCopy.connections }]
            : []),
          { id: "settings-protection", label: screenCopy.protection },
          { id: "settings-data", label: screenCopy.localData },
        ]}
      />
      {settings.loadFailed && <Hint error>{text.readError}</Hint>}
      {!window.loom?.isWebBrowser && window.loom.browserAccess && (
        <section id="settings-browser" tabIndex={-1} className="settings-section">
          <BrowserAccessSettings />
        </section>
      )}
      <section id="settings-protection" tabIndex={-1} className="settings-section">
        <h2 className="settings-section-title">{screenCopy.protection}</h2>
        <ProfileCard title={S.guardrails.title}>
          <Hint>{S.guardrails.globalHint}</Hint>
          <RuleEditor
            rules={rules ?? settings.guardrails ?? []}
            onChange={(next) => {
              setRules(next);
              setRulesMessage("");
            }}
          />
          <Button
            className="self-start"
            disabled={!rules || rulesBusy || !validGuardrailRules(rules)}
            onClick={() => {
              void saveRules();
            }}
          >
            {S.guardrails.save}
          </Button>
          {rulesMessage && <Hint>{rulesMessage}</Hint>}
        </ProfileCard>
      </section>
      <section id="settings-data" tabIndex={-1} className="settings-section">
        <h2 className="settings-section-title">{screenCopy.localData}</h2>
        <ProfileCard title={text.storage}>
          <div>
            <h3>{text.dataFolder}</h3>
            <p className="select-text break-all">{info.dataFolder}</p>
          </div>
          {!window.loom?.isWebBrowser && (
            <Button
              variant="outline"
              className="self-start"
              onClick={() => {
                setFolderError(false);
                void request(() => window.loom.settings.openDataFolder()).catch(() =>
                  setFolderError(true),
                );
              }}
            >
              {info.platform === "darwin"
                ? text.finder
                : info.platform === "win32"
                  ? text.explorer
                  : text.openFolder}
            </Button>
          )}
          {folderError && <Hint error>{text.folderError}</Hint>}
          <Hint>{text.clearDescription}</Hint>
          <Button
            variant="destructive"
            className="self-start"
            disabled={sessionBusy || clearing}
            onClick={() => {
              setConfirm(true);
              setClearError(undefined);
              setCleared(false);
            }}
          >
            {text.clear}
          </Button>
          {sessionBusy && <Hint>{text.running}</Hint>}
          {cleared && <Hint aria-live="polite">{text.cleared}</Hint>}
          {!confirm && clearError && <Hint error>{clearError}</Hint>}
        </ProfileCard>
      </section>
      {!window.loom?.isWebBrowser && (
        <section id="settings-connections" tabIndex={-1} className="settings-section">
          <h2 className="settings-section-title">{screenCopy.connections}</h2>
          <ProfileCard title={text.providers}>
            <section aria-label={text.claude} className="form">
              <h3>{text.claude}</h3>
              <ClaudeConnection refreshKey={connections.claude} onBusyChange={setClaudeBusy} />
            </section>
            <section aria-label={text.chatgpt} className="form">
              <h3>{text.chatgpt}</h3>
              <CodexConnection refreshKey={connections.codex} onBusyChange={setCodexBusy} />
            </section>
            <section aria-label={text.gemini} className="form">
              <h3>{text.gemini}</h3>
              <GeminiConnection />
            </section>
          </ProfileCard>
          <ProfileCard title={text.advanced}>
            <CliPath
              backend="claude"
              override={settings.claudePath}
              info={info.cli.claude}
              busy={claudeBusy}
              loadFailed={settings.loadFailed}
              onSaved={(settings) => refresh("claude", settings)}
            />
            <CliPath
              backend="codex"
              override={settings.codexPath}
              info={info.cli.codex}
              busy={codexBusy}
              loadFailed={settings.loadFailed}
              onSaved={(settings) => refresh("codex", settings)}
            />
            <CliPath
              backend="gemini"
              override={settings.geminiPath}
              info={info.cli.gemini}
              busy={sessionBusy}
              loadFailed={settings.loadFailed}
              onSaved={(settings) => refresh("gemini", settings)}
            />
            {infoError && <Hint error>{text.infoError}</Hint>}
          </ProfileCard>
        </section>
      )}
      <ConfirmDialog
        open={confirm}
        title={text.clearTitle}
        description={text.clearDescription}
        confirmLabel={text.clear}
        cancelLabel={text.cancel}
        busy={clearing}
        confirmDisabled={sessionBusy}
        error={sessionBusy ? text.running : clearError}
        onClose={() => setConfirm(false)}
        onConfirm={() => void clear()}
      />
    </div>
  );
}
