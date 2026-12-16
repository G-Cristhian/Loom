import { useEffect, useRef, useState, type ReactNode } from "react";
import { ToggleGroup } from "radix-ui";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent";
import type { SavedProject } from "../../src/projects/project";
import type { Profile, SavedProfile, StorageUsage } from "../../src/profile/profile";
import { isSessionBackend } from "../../src/sessions/session";
import { Card } from "./components/ui/card";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { useTheme } from "./lib/theme";
import { request } from "./lib/bridge-request";
import { exportData, getStorageUsage } from "./lib/profile-store";
import { formatBytes } from "./lib/format-bytes";
import { useFormSubmit } from "./lib/use-form-submit";
import { Field, Hint, NativeSelect, ProfileCard } from "./shared";
import { Avatar } from "./topbar-avatar";

const text = S.profile;
const errors = { invalid: text.saveError, storage: text.saveError };

function Disclosure({ title, onOpen, children }: { title: string; onOpen?: () => void; children: ReactNode }) {
  return <Card className="panel"><details onToggle={(event) => { if (event.currentTarget.open) onOpen?.(); }}>
    <summary className="profile-summary"><h2>{title}</h2></summary>
    <div className="form profile-disclosure-content">{children}</div>
  </details></Card>;
}

function Identity({ profile, onSave }: { profile?: SavedProfile; onSave: (changes: Profile) => Promise<void> }) {
  const [name, setName] = useState(profile?.displayName ?? "");
  useEffect(() => { setName(profile?.displayName ?? ""); }, [profile?.displayName]);
  const { submit, saving, error } = useFormSubmit(async () => {
    await onSave({ displayName: name });
    setName(name.trim());
  }, errors);
  return <ProfileCard title={text.identity}>
    <form className="form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="profile-name-row"><div className="profile-avatar"><Avatar name={name} /></div>
        <Field label={text.displayName}><Input maxLength={100} value={name} disabled={!profile || saving}
          onChange={(event) => setName(event.target.value)} /></Field>
      </div>
      <Button type="submit" className="self-start" disabled={!profile || saving}>{text.save}</Button>
      {error && <Hint error>{error}</Hint>}
    </form>
  </ProfileCard>;
}

function Defaults({ profile, agents, projects, loading, onSave }: {
  profile?: SavedProfile; agents: SavedAgent[]; projects: SavedProject[]; loading: boolean;
  onSave: (changes: Profile) => Promise<void>;
}) {
  const [agentId, setAgentId] = useState(profile?.defaultAgentId ?? "");
  const [projectId, setProjectId] = useState(profile?.defaultProjectId ?? "");
  useEffect(() => { setAgentId(profile?.defaultAgentId ?? ""); }, [profile?.defaultAgentId]);
  useEffect(() => { setProjectId(profile?.defaultProjectId ?? ""); }, [profile?.defaultProjectId]);
  const available = agents.filter((agent) => isSessionBackend(agent.backend.id));
  const agent = available.some((item) => item.id === agentId) ? agentId : "";
  const project = projects.some((item) => item.id === projectId) ? projectId : "";
  const { submit, saving, error } = useFormSubmit(() => onSave({ defaultAgentId: agent || undefined, defaultProjectId: project || undefined }), errors);
  const disabled = !profile || loading || saving;
  return <ProfileCard title={text.defaults}>
    <Hint>{text.defaultsHint}</Hint>
    <form className="form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Field label={text.defaultAgent}><NativeSelect value={agent} disabled={disabled} onChange={(event) => setAgentId(event.target.value)}>
        <option value="">{text.noDefault}</option>{available.map((item) => <option key={item.id} value={item.id}>{item.identity.name}</option>)}
      </NativeSelect></Field>
      <Field label={text.defaultProject}><NativeSelect value={project} disabled={disabled} onChange={(event) => setProjectId(event.target.value)}>
        <option value="">{text.noDefault}</option>{projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </NativeSelect></Field>
      <Button type="submit" className="self-start" disabled={disabled}>{text.save}</Button>
      {error && <Hint error>{error}</Hint>}
    </form>
  </ProfileCard>;
}

function Storage() {
  const started = useRef(false);
  const [usage, setUsage] = useState<StorageUsage>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  async function load() {
    setLoading(true); setError(false);
    try { setUsage(await getStorageUsage()); }
    catch { setError(true); }
    finally { setLoading(false); }
  }
  const rows = [["sessions", text.storageSessions], ["agents", text.storageAgents], ["projects", text.storageProjects],
    ["teams", text.storageTeams], ["templates", text.storageTemplates], ["total", text.storageTotal]] as const;
  return <Disclosure title={text.storage} onOpen={() => { if (!started.current) { started.current = true; void load(); } }}>
    <Hint>{text.storageHint}</Hint>
    {loading && <Hint aria-live="polite">{text.storageLoading}</Hint>}
    {error && <><Hint error>{text.storageError}</Hint><Button className="self-start" variant="outline" onClick={() => void load()}>{S.common.retry}</Button></>}
    {usage && <table className="profile-table" aria-label={text.storage}><tbody>
      {rows.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td>{formatBytes(usage[key])}</td></tr>)}
    </tbody></table>}
  </Disclosure>;
}

function Export() {
  const pending = useRef(false);
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  async function run() {
    if (pending.current) return;
    pending.current = true; setState("busy");
    try { setState((await exportData()).canceled ? "idle" : "done"); }
    catch { setState("error"); }
    finally { pending.current = false; }
  }
  return <ProfileCard title={text.export}>
    <Hint>{text.exportHint}</Hint>
    <Button className="self-start" disabled={state === "busy"} onClick={() => void run()}>{state === "busy" ? text.exporting : text.exportButton}</Button>
    {state === "done" && <Hint aria-live="polite">{text.exportDone}</Hint>}
    {state === "error" && <Hint error>{text.exportError}</Hint>}
  </ProfileCard>;
}

function Version() {
  const started = useRef(false);
  const [version, setVersion] = useState<string>();
  const [error, setError] = useState(false);
  const [releasesError, setReleasesError] = useState(false);
  async function load() {
    setError(false);
    try { setVersion((await request(() => window.loom.settings.info())).version); }
    catch { setError(true); }
  }
  return <Disclosure title={text.version} onOpen={() => { if (!started.current) { started.current = true; void load(); } }}>
    {version ? <p>{text.versionLabel}{" "}<span className="select-text">{version}</span></p>
      : error ? <><Hint error>{text.versionError}</Hint><Button className="self-start" variant="outline" onClick={() => void load()}>{S.common.retry}</Button></>
        : <Hint>{text.versionLoading}</Hint>}
    <Button variant="outline" className="self-start" onClick={() => {
      setReleasesError(false);
      void request(() => window.loom.settings.openReleases()).catch(() => setReleasesError(true));
    }}>{text.releasesLink}</Button>
    {releasesError && <Hint error>{text.releasesError}</Hint>}
  </Disclosure>;
}

export function ProfilePage({ profile, agents, projects, loadingResources, onSave }: {
  profile?: SavedProfile; agents: SavedAgent[]; projects: SavedProject[]; loadingResources: boolean;
  onSave: (changes: Profile) => Promise<void>;
}) {
  const [theme, setTheme, themeSaveFailed] = useTheme();
  return <div className="form">
    <h1>{text.open}</h1>
    {profile?.loadFailed && <Hint error>{text.loadError}</Hint>}
    <Identity profile={profile} onSave={onSave} />
    <Defaults profile={profile} agents={agents} projects={projects} loading={loadingResources} onSave={onSave} />
    <Card className="gap-4 p-5">
      <h2 id="profile-theme-title">{S.theme.label}</h2>
      <ToggleGroup.Root type="single" value={theme}
        onValueChange={(value) => {
          if (value === "auto" || value === "light" || value === "dark") setTheme(value);
        }}
        className="segmented-switch self-start" aria-labelledby="profile-theme-title">
        {(["auto", "light", "dark"] as const).map((value) => (
          <ToggleGroup.Item key={value} value={value}>{S.theme[value]}</ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
      {themeSaveFailed && <Hint error>{S.theme.saveError}</Hint>}
    </Card>
    <Storage />
    <Export />
    <Disclosure title={text.shortcuts}>
      <table className="profile-table"><thead><tr><th scope="col">{text.shortcutKey}</th><th scope="col">{text.shortcutAction}</th></tr></thead>
        <tbody><tr><td><kbd>{text.enterKey}</kbd></td><td>{text.shortcutSend}</td></tr>
          <tr><td><kbd>{text.shiftKey}</kbd>{text.keySeparator}<kbd>{text.enterKey}</kbd></td><td>{text.shortcutNewLine}</td></tr></tbody>
      </table><Hint>{text.shortcutsV1}</Hint>
    </Disclosure>
    <Version />
  </div>;
}
