import { UserRound } from "lucide-react";
import { ScreenHeading, SectionNav } from "./screen-layout";
import { screenCopy } from "./screen-copy";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ToggleGroup } from "radix-ui";
import { S } from "../../src/strings";
import type { SavedAgent } from "../../src/agents/agent";
import type { SavedProject } from "../../src/projects/project";
import type { Profile, SavedProfile } from "../../src/profile/profile";
import { isSessionBackend } from "../../src/sessions/session";
import { isTheme } from "../../src/settings/settings";
import { Card } from "./components/ui/card";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { useTheme } from "./lib/theme";
import { request } from "./lib/bridge-request";
import { exportData, getStorageUsage } from "./lib/profile-store";
import { formatBytes } from "./lib/format-bytes";
import { useFormSubmit } from "./lib/use-form-submit";
import { useLoadOnce } from "./lib/use-load-once";
import { sessionAgent } from "./lib/session-agent";
import { Field, Hint, NativeSelect, ProfileCard, RetryHint } from "./shared";
import { Avatar } from "./topbar-avatar";
import { ExportAgents } from "./transfer/export-agents";

const text = S.profile;
const errors = { invalid: text.saveError, storage: text.saveError };

function Disclosure({
  title,
  onOpen,
  children,
}: {
  title: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <Card className="panel">
      <details
        onToggle={(event) => {
          if (event.currentTarget.open) onOpen?.();
        }}
      >
        <summary className="profile-summary">
          <h2>{title}</h2>
        </summary>
        <div className="form profile-disclosure-content">{children}</div>
      </details>
    </Card>
  );
}

function SaveForm({
  submit,
  disabled,
  error,
  children,
}: {
  submit: () => Promise<void>;
  disabled: boolean;
  error: string | null;
  children: ReactNode;
}) {
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {children}
      <Button type="submit" className="self-start" disabled={disabled}>
        {text.save}
      </Button>
      {error && <Hint error>{error}</Hint>}
    </form>
  );
}

function Identity({
  profile,
  onSave,
}: {
  profile?: SavedProfile;
  onSave: (changes: Profile) => Promise<void>;
}) {
  const [name, setName] = useState(profile?.displayName ?? "");
  useEffect(() => {
    setName(profile?.displayName ?? "");
  }, [profile?.displayName]);
  const { submit, saving, error } = useFormSubmit(async () => {
    await onSave({ displayName: name });
    setName(name.trim());
  }, errors);
  return (
    <ProfileCard title={text.identity}>
      <SaveForm submit={submit} disabled={!profile || saving} error={error}>
        <div className="profile-name-row">
          <div className="profile-avatar">
            <Avatar name={name} />
          </div>
          <Field label={text.displayName}>
            <Input
              maxLength={100}
              value={name}
              disabled={!profile || saving}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        </div>
      </SaveForm>
    </ProfileCard>
  );
}

function Defaults({
  profile,
  agents,
  projects,
  loading,
  onSave,
}: {
  profile?: SavedProfile;
  agents: SavedAgent[];
  projects: SavedProject[];
  loading: boolean;
  onSave: (changes: Profile) => Promise<void>;
}) {
  const [agentId, setAgentId] = useState(profile?.defaultAgentId ?? "");
  const [projectId, setProjectId] = useState(profile?.defaultProjectId ?? "");
  useEffect(() => {
    setAgentId(profile?.defaultAgentId ?? "");
    setProjectId(profile?.defaultProjectId ?? "");
  }, [profile?.defaultAgentId, profile?.defaultProjectId]);
  const available = agents.filter((agent) => isSessionBackend(agent.backend.id));
  const agent = sessionAgent(agents, agentId)?.id ?? "";
  const project = projects.some((item) => item.id === projectId) ? projectId : "";
  const { submit, saving, error } = useFormSubmit(
    () =>
      onSave({
        defaultAgentId: agent || undefined,
        defaultProjectId: project || undefined,
      }),
    errors,
  );
  const disabled = !profile || loading || saving;
  return (
    <ProfileCard title={text.defaults}>
      <Hint>{text.defaultsHint}</Hint>
      <SaveForm submit={submit} disabled={disabled} error={error}>
        <Field label={text.defaultAgent}>
          <NativeSelect
            value={agent}
            disabled={disabled}
            onChange={(event) => setAgentId(event.target.value)}
          >
            <option value="">{text.noDefault}</option>
            {available.map((item) => (
              <option key={item.id} value={item.id}>
                {item.identity.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        <Field label={text.defaultProject}>
          <NativeSelect
            value={project}
            disabled={disabled}
            onChange={(event) => setProjectId(event.target.value)}
          >
            <option value="">{text.noDefault}</option>
            {projects.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
      </SaveForm>
    </ProfileCard>
  );
}

function Storage() {
  const { value: usage, loading, error, load, loadOnce } = useLoadOnce(getStorageUsage);
  const rows = [
    ["sessions", text.storageSessions],
    ["agents", text.storageAgents],
    ["projects", text.storageProjects],
    ["teams", text.storageTeams],
    ["templates", text.storageTemplates],
    ["schedules", S.schedules.title],
    ["workflows", S.workflows.title],
    ["total", text.storageTotal],
  ] as const;
  return (
    <Disclosure title={text.storage} onOpen={loadOnce}>
      <Hint>{text.storageHint}</Hint>
      <Hint aria-live="polite">{loading ? text.storageLoading : ""}</Hint>
      {error && <RetryHint onRetry={load}>{text.storageError}</RetryHint>}
      {usage && (
        <table className="profile-table" aria-label={text.storage}>
          <tbody>
            {rows.map(([key, label]) => (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{formatBytes(usage[key])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Disclosure>
  );
}

function Export() {
  const pending = useRef(false);
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  async function run() {
    if (pending.current) return;
    pending.current = true;
    setState("busy");
    try {
      setState((await exportData()).canceled ? "idle" : "done");
    } catch {
      setState("error");
    } finally {
      pending.current = false;
    }
  }
  return (
    <ProfileCard title={text.export}>
      <Hint>{text.exportHint}</Hint>
      <Button
        className="self-start"
        disabled={state === "busy" || window.loom?.isWebBrowser}
        onClick={() => void run()}
      >
        {state === "busy" ? text.exporting : text.exportButton}
      </Button>
      <Hint aria-live="polite">{state === "done" ? text.exportDone : ""}</Hint>
      {state === "error" && <Hint error>{text.exportError}</Hint>}
      <ExportAgents />
    </ProfileCard>
  );
}

function Version() {
  const {
    value: version,
    loading,
    error,
    load,
    loadOnce,
  } = useLoadOnce(async () => (await request(() => window.loom.settings.info())).version);
  const [releasesError, setReleasesError] = useState(false);
  return (
    <Disclosure title={text.version} onOpen={loadOnce}>
      {version && (
        <p>
          {text.versionLabel} <span className="select-text">{version}</span>
        </p>
      )}
      {loading && <Hint>{text.versionLoading}</Hint>}
      {error && <RetryHint onRetry={load}>{text.versionError}</RetryHint>}
      {!window.loom?.isWebBrowser && (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => {
            setReleasesError(false);
            void request(() => window.loom.settings.openReleases()).catch(() =>
              setReleasesError(true),
            );
          }}
        >
          {text.releasesLink}
        </Button>
      )}
      {releasesError && <Hint error>{text.releasesError}</Hint>}
    </Disclosure>
  );
}

export function ProfilePage({
  profile,
  agents,
  projects,
  resourcesUnavailable,
  onSave,
}: {
  profile?: SavedProfile;
  agents: SavedAgent[];
  projects: SavedProject[];
  resourcesUnavailable: boolean;
  onSave: (changes: Profile) => Promise<void>;
}) {
  const [theme, setTheme, themeSaveFailed] = useTheme();
  return (
    <div className="screen-page profile-workspace">
      <ScreenHeading icon={UserRound} title={text.open} description={screenCopy.profile} />
      <SectionNav
        items={[
          { id: "profile-preferences", label: screenCopy.preferences },
          { id: "profile-data", label: screenCopy.data },
          { id: "profile-help", label: screenCopy.help },
        ]}
      />
      {profile?.loadFailed && <Hint error>{text.loadError}</Hint>}
      <section id="profile-preferences" tabIndex={-1} className="settings-section">
        <h2 className="settings-section-title">{screenCopy.preferences}</h2>
        <div className="preferences-grid">
          <Identity profile={profile} onSave={onSave} />
          <Defaults
            profile={profile}
            agents={agents}
            projects={projects}
            loading={resourcesUnavailable}
            onSave={onSave}
          />
          <Card className="gap-4 p-5">
            <h2 id="profile-theme-title">{S.theme.label}</h2>
            <ToggleGroup.Root
              type="single"
              value={theme}
              onValueChange={(value) => {
                if (isTheme(value)) setTheme(value);
              }}
              className="segmented-switch self-start"
              aria-labelledby="profile-theme-title"
            >
              {(["auto", "light", "dark"] as const).map((value) => (
                <ToggleGroup.Item key={value} value={value}>
                  {S.theme[value]}
                </ToggleGroup.Item>
              ))}
            </ToggleGroup.Root>
            {themeSaveFailed && <Hint error>{S.theme.saveError}</Hint>}
          </Card>
        </div>
      </section>
      <section id="profile-data" tabIndex={-1} className="settings-section">
        <h2 className="settings-section-title">{screenCopy.data}</h2>
        <div className="preferences-grid">
          <Storage />
          <Export />
        </div>
      </section>
      <section id="profile-help" tabIndex={-1} className="settings-section">
        <h2 className="settings-section-title">{screenCopy.help}</h2>
        <div className="preferences-grid">
          <Disclosure title={text.shortcuts}>
            <table className="profile-table">
              <thead>
                <tr>
                  <th scope="col">{text.shortcutKey}</th>
                  <th scope="col">{text.shortcutAction}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>
                    <kbd>{text.enterKey}</kbd>
                  </td>
                  <td>{text.shortcutSend}</td>
                </tr>
                <tr>
                  <td>
                    <kbd>{text.shiftKey}</kbd>
                    {text.keySeparator}
                    <kbd>{text.enterKey}</kbd>
                  </td>
                  <td>{text.shortcutNewLine}</td>
                </tr>
              </tbody>
            </table>
            <Hint>{text.shortcutsV1}</Hint>
          </Disclosure>
          <Version />
        </div>
      </section>
    </div>
  );
}
