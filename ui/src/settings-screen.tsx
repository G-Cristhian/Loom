import { useEffect, useState } from "react";
import { S } from "../../src/strings";
import { StorageError } from "../../src/storage-result";
import { isTheme, type CliBackend, type SavedSettings, type SettingsInfo } from "../../src/settings/settings";
import { ClaudeConnection } from "./builder/claude-connection";
import { CodexConnection } from "./builder/codex-connection";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { ConfirmDialog } from "./delete-confirmation";
import { Field, Hint, NativeSelect, ProfileCard } from "./shared";
import { request } from "./lib/bridge-request";
import { clearSessions, listSessions } from "./lib/session-store";
import { useTheme } from "./lib/theme";

const text = S.settings;

function CliPath({ backend, initial, detected, onSaved }: {
  backend: CliBackend; initial?: string; detected?: string; onSaved: () => Promise<void>;
}) {
  const [path, setPath] = useState(initial ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  async function save(value: string) {
    if (saving) return;
    setSaving(true); setError(undefined); setSaved(false);
    try {
      await request(() => window.loom.settings.setCliPath(backend, value));
      setPath(value); setSaved(true);
      await onSaved();
    } catch (failure) {
      setError(failure instanceof StorageError && failure.code === "invalid" ? text.invalidPath : text.pathError);
    } finally { setSaving(false); }
  }
  return <form className="form" aria-label={backend === "claude" ? text.claudePath : text.codexPath}
    onSubmit={(event) => { event.preventDefault(); void save(path); }}>
    <Field label={backend === "claude" ? text.claudePath : text.codexPath}
      hint={detected ? `${text.detected} ${detected}` : text.notFound} error={error}>
      <Input value={path} maxLength={4096} placeholder={text.autoDetect} disabled={saving} autoComplete="off" spellCheck={false}
        onChange={(event) => { setPath(event.target.value); setSaved(false); setError(undefined); }} />
    </Field>
    <div className="button-row">
      <Button type="submit" disabled={saving}>{text.save}</Button>
      <Button type="button" variant="outline" disabled={saving} onClick={() => void save("")}>{text.reset}</Button>
    </div>
    {saved && <Hint aria-live="polite">{text.pathSaved}</Hint>}
  </form>;
}

export function SettingsScreen({ sessionBusy }: { sessionBusy: boolean }) {
  const [theme, setTheme] = useTheme();
  const [data, setData] = useState<{ settings: SavedSettings; info: SettingsInfo }>();
  const [loadError, setLoadError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [infoError, setInfoError] = useState(false);
  const [folderError, setFolderError] = useState(false);
  const [releasesError, setReleasesError] = useState(false);
  const [connections, setConnections] = useState({ claude: 0, codex: 0 });
  const [confirm, setConfirm] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string>();
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setLoadError(false);
    void Promise.all([request(() => window.loom.settings.get()), request(() => window.loom.settings.info())])
      .then(([settings, info]) => { if (!cancelled) setData({ settings, info }); })
      .catch(() => { if (!cancelled) setLoadError(true); });
    return () => { cancelled = true; };
  }, [retry]);

  async function refresh(backend: CliBackend) {
    setConnections((current) => ({ ...current, [backend]: current[backend] + 1 }));
    setInfoError(false);
    try {
      const info = await request(() => window.loom.settings.info());
      setData((current) => current && { ...current, info });
    } catch { setInfoError(true); }
  }
  async function clear() {
    if (sessionBusy || clearing) return;
    setClearing(true); setClearError(undefined); setCleared(false);
    try {
      await clearSessions();
      // The sessions route loads from this same store when opened again.
      await listSessions();
      setConfirm(false); setCleared(true);
    } catch (failure) {
      setClearError(failure instanceof StorageError && failure.code === "busy" ? text.running : text.clearError);
    } finally { setClearing(false); }
  }

  if (!data) return <div className="form"><h1>{text.title}</h1>
    <Hint error={loadError}>{loadError ? text.loadError : text.loading}</Hint>
    {loadError && <Button className="self-start" onClick={() => setRetry((value) => value + 1)}>{text.retry}</Button>}
  </div>;
  const { info, settings } = data;
  return <div className="form">
    <h1>{text.title}</h1>
    <ProfileCard title={text.general}>
      <Field label={text.theme}><NativeSelect value={theme} onChange={(event) => {
        if (isTheme(event.target.value)) setTheme(event.target.value);
      }}>
        {(["auto", "light", "dark"] as const).map((value) => <option key={value} value={value}>{text[value]}</option>)}
      </NativeSelect></Field>
      <p>{text.version}: {info.version}</p>
      <Button variant="outline" className="self-start" onClick={() => {
        setReleasesError(false);
        void request(() => window.loom.settings.openReleases()).catch(() => setReleasesError(true));
      }}>{text.releases}</Button>
      {releasesError && <Hint error>{text.releasesError}</Hint>}
    </ProfileCard>
    <ProfileCard title={text.storage}>
      <div><h3>{text.dataFolder}</h3><p className="select-text break-all">{info.dataFolder}</p></div>
      <Button variant="outline" className="self-start" onClick={() => {
        setFolderError(false);
        void request(() => window.loom.settings.openDataFolder()).catch(() => setFolderError(true));
      }}>{info.platform === "darwin" ? text.finder : info.platform === "win32" ? text.explorer : text.openFolder}</Button>
      {folderError && <Hint error>{text.folderError}</Hint>}
      <Hint>{text.clearDescription}</Hint>
      <Button variant="destructive" className="self-start" disabled={sessionBusy || clearing} onClick={() => {
        setConfirm(true); setClearError(undefined); setCleared(false);
      }}>{text.clear}</Button>
      {sessionBusy && <Hint>{text.running}</Hint>}
      {cleared && <Hint aria-live="polite">{text.cleared}</Hint>}
      {!confirm && clearError && <Hint error>{clearError}</Hint>}
    </ProfileCard>
    <ProfileCard title={text.providers}>
      <section aria-label={text.claude} className="form"><h3>{text.claude}</h3><ClaudeConnection key={connections.claude} /></section>
      <section aria-label={text.chatgpt} className="form"><h3>{text.chatgpt}</h3><CodexConnection key={connections.codex} /></section>
      <section aria-label={text.gemini}><h3>{text.gemini}</h3><Hint>{text.comingSoon}</Hint></section>
    </ProfileCard>
    <ProfileCard title={text.advanced}>
      <CliPath backend="claude" initial={settings.claudePath} detected={info.detected.claude} onSaved={() => refresh("claude")} />
      <CliPath backend="codex" initial={settings.codexPath} detected={info.detected.codex} onSaved={() => refresh("codex")} />
      {infoError && <Hint error>{text.infoError}</Hint>}
    </ProfileCard>
    <ConfirmDialog open={confirm} title={text.clearTitle} description={text.clearDescription}
      confirmLabel={text.clear} cancelLabel={text.cancel} busy={clearing} confirmDisabled={sessionBusy}
      error={sessionBusy ? text.running : clearError} onClose={() => setConfirm(false)} onConfirm={() => void clear()} />
  </div>;
}
