import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, Calendar, ShieldCheck, ChartColumn, Folder, Files, MessageSquare, Plus, Settings, Users, Workflow, type LucideIcon } from "lucide-react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Badge } from "./components/ui/badge";
import { ReviewPage } from "./guardrails/review-page";
import { request } from "./lib/bridge-request";
import type { HeldItem } from "../../src/guardrails/held-store";
import { NewAgent } from "./new-agent";
import { AgentEdit } from "./agent-edit";
import { AgentProfile } from "./agent-profile";
import { ImportAgents } from "./transfer/import-agents";
import { ProjectCreator } from "./project-creator";
import { ProjectDetail } from "./project-detail";
import { DeleteConfirmation } from "./delete-confirmation";
import { TeamCreator } from "./team-creator";
import { TeamDetail } from "./team-detail";
import { FilesScreen } from "./files-screen";
import { SettingsScreen } from "./settings-screen";
import { getProfile, saveProfile } from "./lib/profile-store";
import type { SavedProfile } from "../../src/profile/profile";
import { ProfilePage } from "./profile-page";
import { TopbarAvatar } from "./topbar-avatar";
import { WorkflowsScreen } from "./workflows/workflows-screen";
import { SchedulesScreen } from "./schedules/schedules-screen";
import { SessionShareBanner } from "./sessions/session-share-banner";
import { SessionsScreen } from "./sessions/sessions-screen";
import { SessionCompare } from "./sessions/session-compare";
import { parseSessionCompareRoute, parseSessionContinueRoute } from "./lib/hash-router";
import { UsageScreen } from "./usage/usage-screen";
import { useSessionEvents } from "./sessions/use-session-events";
import { SavedItemPage } from "./saved-item-page";
import { TypedItemList } from "./typed-item-list";
import { createTeam, deleteTeam, listTeams, updateTeam } from "./lib/team-store";
import type { TeamInput } from "../../src/teams/team.js";
import { createProject, deleteProject, listProjects, setProjectAgents, updateProject } from "./lib/project-store";
import type { ProjectInput, SavedProject } from "../../src/projects/project.js";
import { StorageError } from "../../src/storage-result.js";
import { validSlugId } from "../../src/text-validation.js";
import { compareByCreatedAtThenName } from "../../src/saved-items.js";
import { compareTemplates } from "../../src/templates/template";
import { listTemplates, saveTemplate, deleteTemplate } from "./lib/template-store";
import { useSavedList } from "./lib/use-saved-list";
import { deleteAgent, listAgents, saveAgent } from "./lib/agent-store";
import type { AgentInput, SavedAgent } from "../../src/agents/agent.js";
import { modelLabel } from "../../src/agents/agent-data.js";
import { NEW_AGENT_ROUTE, NEW_PROJECT_ROUTE, NEW_TEAM_ROUTE, NEW_SESSION_ROUTE, parseWorkflowRoute, parseScheduleRoute, agentPath, parseAgentRoute, parseSessionRoute, parseProjectRoute, parseTeamRoute, projectPath, teamPath, useHashRouter } from "./lib/hash-router";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { EmptyState, Hint, LibraryLink, NotFoundCard } from "./shared";

type DeleteDescriptor = {
  name: string; title: string; description: string; confirmLabel: string; cancelLabel: string;
  errorMessage: string; busyErrorMessage?: () => Promise<string>; run: () => Promise<void>; returnTo?: string;
};

function findRouted<T extends { id: string }>(items: T[], route: { id: string } | null): T | undefined {
  return validSlugId(route?.id) ? items.find((item) => item.id === route.id) : undefined;
}

const sections = [
  { route: "#/agents", label: S.nav.agents, icon: BookOpen },
  { route: "#/projects", label: S.nav.projects, icon: Folder },
  { route: "#/teams", label: S.nav.teams, icon: Users },
  { route: "#/sessions", label: S.nav.sessions, icon: MessageSquare },
  { route: "#/review", label: S.guardrails.review, icon: ShieldCheck },
  { route: "#/schedules", label: S.nav.schedules, icon: Calendar },
  { route: "#/workflows", label: S.nav.workflows, icon: Workflow },
  { route: "#/usage", label: S.nav.usage, icon: ChartColumn },
  { route: "#/files", label: S.nav.files, icon: Files },
];

function HomeSection({ id, title, hint, empty, newRoute, newLabel, count, icon: Icon }: {
  id: string; title: string; hint: string; empty: string;
  newRoute: string; newLabel: string; count: number; icon: LucideIcon;
}) {
  return <section aria-labelledby={id}>
    <Card className="gap-4 p-5">
      <h1 id={id}>{title}</h1>
      {count > 0 ? <Hint>{hint}</Hint> : <EmptyState>
        <Icon aria-hidden="true" className="empty-icon" />
        <p>{empty}</p>
      </EmptyState>}
      <Button asChild className="self-start"><a href={newRoute}><Plus aria-hidden="true" />{newLabel}</a></Button>
    </Card>
  </section>;
}

export function App() {
  const router = useHashRouter();
  const [heldItems, setHeldItems] = useState<HeldItem[]>([]);
  const [heldLoading, setHeldLoading] = useState(true);
  const [heldError, setHeldError] = useState(false);
  const [heldRevision, setHeldRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const load = () => { if (!window.loom.guardrails) { if (active) setHeldLoading(false); return; }
      void request(() => window.loom.guardrails.listHeld()).then((items) => { if (active) { setHeldItems(items); setHeldError(false); } })
        .catch(() => { if (active) setHeldError(true); }).finally(() => { if (active) setHeldLoading(false); }); };
    load(); const timer = setInterval(load, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [heldRevision, router.route]);
  const [profile, setProfile] = useState<SavedProfile>();
  useEffect(() => {
    let canceled = false;
    void getProfile().then((saved) => { if (!canceled) setProfile(saved); })
      .catch(() => { if (!canceled) setProfile({ loadFailed: true }); });
    return () => { canceled = true; };
  }, []);
  const sessionTurns = useSessionEvents();
  const sessionRoute = parseSessionRoute(router.route);
  const sessionCompareRoute = parseSessionCompareRoute(router.route);
  const sessionContinueRoute = parseSessionContinueRoute(router.route);
  const workflowRoute = parseWorkflowRoute(router.route);
  const scheduleRoute = parseScheduleRoute(router.route);
  const [agents, setAgents] = useState<SavedAgent[]>([]);
  const { items: projects, add: addProjects, remove: removeProject, reload: reloadProjects,
    loading: projectLoading, loadError: projectLoadError } = useSavedList(listProjects, compareByCreatedAtThenName);
  const { items: templates, add: addTemplates, remove: removeTemplate, reload: reloadTemplates,
    loading: templateLoading, loadError: templateLoadError } = useSavedList(listTemplates, compareTemplates);
  const previousTemplateRoute = useRef(router.route);
  useEffect(() => {
    if (previousTemplateRoute.current === router.route) return;
    const wasSchedules = !!parseScheduleRoute(previousTemplateRoute.current);
    previousTemplateRoute.current = router.route;
    if (router.route === "#/files" || router.route === NEW_SESSION_ROUTE || parseSessionContinueRoute(router.route) || (!wasSchedules && parseScheduleRoute(router.route))) reloadTemplates();
  }, [router.route, reloadTemplates]);
  const projectAgentSaves = useRef(new Map<string, Promise<SavedProject | undefined>>());
  const { items: teams, add: addTeams, remove: removeTeam,
    loading: teamLoading, loadError: teamLoadError } = useSavedList(listTeams, compareByCreatedAtThenName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [agentRetry, setAgentRetry] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<DeleteDescriptor | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listAgents().then((saved) => {
      if (!cancelled) setAgents(saved);
    }).catch(() => {
      if (!cancelled) setLoadError(true);
    }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [agentRetry]);

  function openDelete(descriptor: DeleteDescriptor) {
    setPendingDelete(descriptor);
    setDeleteError(null);
    setDeleteOpen(true);
  }

  function openItemDelete(name: string, copy: { deleteTitle: string; deleteDescription: string; deleteError: string }, run: () => Promise<void>) {
    openDelete({ name, title: copy.deleteTitle, description: copy.deleteDescription, errorMessage: copy.deleteError,
      confirmLabel: S.common.delete, cancelLabel: S.builder.cancel, run });
  }

  async function confirmDelete() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await pendingDelete.run();
      setDeleteOpen(false);
      router.leave(pendingDelete.returnTo ?? "#/");
    } catch (error) { setDeleteError(error instanceof StorageError && error.code === "busy" && pendingDelete.busyErrorMessage
      ? await pendingDelete.busyErrorMessage().catch(() => pendingDelete.errorMessage) : pendingDelete.errorMessage); }
    finally { setDeleting(false); }
  }

  const agentRoute = router.route === "#/agents" ? null : parseAgentRoute(router.route);
  const activeAgent = findRouted(agents, agentRoute);
  const projectRoute = parseProjectRoute(router.route);
  const activeProject = findRouted(projects, projectRoute);
  const teamRoute = parseTeamRoute(router.route);
  const activeTeam = findRouted(teams, teamRoute);
  const homeResources = [
    { route: "#/agents", id: "agent-library-title", title: S.nav.agentLibrary, icon: BookOpen,
      hint: S.library.saved, empty: S.home.noAgents, newRoute: NEW_AGENT_ROUTE, newLabel: S.home.newAgent, count: agents.length },
    { route: "#/projects", id: "projects-title", title: S.nav.projects, icon: Folder,
      hint: S.projects.saved, empty: S.home.noProjects, newRoute: NEW_PROJECT_ROUTE, newLabel: S.home.newProject, count: projects.length },
    { route: "#/teams", id: "teams-title", title: S.nav.teams, icon: Users,
      hint: S.teams.saved, empty: S.home.noTeams, newRoute: NEW_TEAM_ROUTE, newLabel: S.home.newTeam, count: teams.length },
  ];

  async function persistAgent(agent: AgentInput, apiKey?: string) {
    upsertAgent(await saveAgent(agent, apiKey));
  }

  function upsertAgent(saved: SavedAgent) {
    setAgents((current) => current.some((agent) => agent.id === saved.id)
      ? current.map((agent) => agent.id === saved.id ? saved : agent) : [...current, saved]);
  }
  const onDirtyChange = useCallback((dirty: boolean) => { router.dirty.current = dirty; }, [router.dirty]);

  async function persistProject(input: ProjectInput) {
    const saved = await createProject(input);
    addProjects([saved]);
  }

  async function persistProjectAgents(id: string, change: (ids: string[]) => string[]) {
    const previous = projectAgentSaves.current.get(id) ?? Promise.resolve(projects.find((project) => project.id === id));
    const save = previous.then(async (project) => {
      if (!project) throw new StorageError("invalid");
      const ids = change(project.agents);
      if (ids === project.agents) return project;
      const updated = await setProjectAgents(id, ids);
      addProjects([updated]);
      return updated;
    });
    // Keep the last saved result for queued changes, while the caller still receives failures.
    projectAgentSaves.current.set(id, save.catch(() => previous));
    await save;
  }

  async function persistTeam(input: TeamInput) {
    const saved = await createTeam(input);
    addTeams([saved]);
  }

  function retryResources() {
    if (loadError) { setLoading(true); setLoadError(false); setAgentRetry((value) => value + 1); }
    if (projectLoadError) reloadProjects();
  }

  let content: ReactNode;
  let showsAgentLoadError = false;
  let showsProjectLoadError = false;
  if (router.route === "#/review") {
    content = <ReviewPage items={heldItems} loading={heldLoading} error={heldError} reload={() => setHeldRevision((value) => value + 1)} />;
  } else if (router.route === "#/settings") {
    content = <SettingsScreen sessionBusy={Object.values(sessionTurns).some((turn) => turn.running)} />;
  } else if (router.route === "#/profile") {
    content = <ProfilePage profile={profile} agents={agents} projects={projects} resourcesUnavailable={loading || projectLoading || loadError || projectLoadError}
      onSave={async (changes) => setProfile(await saveProfile(changes))} />;
  } else if (router.route === "#/usage") {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = <UsageScreen agents={agents} projects={projects} loadingResources={loading || projectLoading}
      resourcesError={loadError || projectLoadError} onRetryResources={retryResources} />;
  } else if (router.route === "#/files") {
    content = <FilesScreen templates={templates} loading={templateLoading} loadError={templateLoadError}
      onRetry={reloadTemplates}
      onSave={async (input, id) => {
        const saved = await saveTemplate(input, id);
        addTemplates([saved]);
        if (id && id !== saved.id) removeTemplate(id);
      }}
      onDelete={async (id) => { await deleteTemplate(id); removeTemplate(id); }} />;
  } else if (workflowRoute) {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = <WorkflowsScreen id={workflowRoute.id} navigate={router.leave} onDirtyChange={onDirtyChange} resources={{
      agents, projects, agentsLoading: loading, agentsError: loadError,
      projectsLoading: projectLoading, projectsError: projectLoadError,
      onRetry: retryResources,
    }} onDelete={(name, run, busyMessage) => openDelete({
      name, title: S.workflows.deleteTitle, description: S.workflows.deleteDescription,
      confirmLabel: S.workflows.form.delete, cancelLabel: S.builder.cancel, errorMessage: S.workflows.deleteError, busyErrorMessage: busyMessage,
      run, returnTo: "#/workflows",
    })} />;
  } else if (scheduleRoute) {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = <SchedulesScreen id={scheduleRoute.id} navigate={router.leave} onDirtyChange={onDirtyChange} resources={{
      agents, projects, templates, agentsLoading: loading, agentsError: loadError,
      projectsLoading: projectLoading, projectsError: projectLoadError,
      templatesLoading: templateLoading, templatesError: templateLoadError,
    }} />;
  } else if (sessionCompareRoute) {
    content = <SessionCompare {...sessionCompareRoute} projects={projects} navigate={router.leave} />;
  } else if (sessionRoute || sessionContinueRoute) {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = <SessionsScreen profile={profile} id={(sessionContinueRoute ?? sessionRoute)!.id} continuing={!!sessionContinueRoute} agents={agents} projects={projects} templates={templates}
      loadingResources={loading || projectLoading} resourcesError={loadError || projectLoadError}
      turns={sessionTurns} navigate={router.leave} />;
  } else if (router.route === NEW_AGENT_ROUTE) {
    content = <NewAgent onDirtyChange={onDirtyChange} onSave={persistAgent}
      onExit={() => router.leave("#/")} />;
  } else if (router.route === NEW_PROJECT_ROUTE) {
    content = <ProjectCreator onDirtyChange={onDirtyChange} onSave={persistProject} onExit={() => router.leave("#/")} />;
  } else if (router.route === NEW_TEAM_ROUTE) {
    showsAgentLoadError = true;
    content = <TeamCreator agents={agents} loading={loading} loadError={loadError}
      onDirtyChange={onDirtyChange} onSave={persistTeam} onExit={() => router.leave("#/")} />;
  } else if (projectRoute) {
    showsAgentLoadError = !!activeProject && !projectLoading && !projectLoadError && !projectRoute.editing;
    showsProjectLoadError = true;
    content = <SavedItemPage item={activeProject} loading={projectLoading} loadError={projectLoadError} editing={projectRoute.editing}
      messages={{ ...S.projects.detail, loadError: S.projects.loadError }}
      edit={(project) => <ProjectCreator key={project.id} initial={project} onDirtyChange={onDirtyChange}
        onSave={async (input) => { addProjects([await updateProject(project.id, input)]); }}
        onExit={() => router.leave(projectPath(project.id))} />}
      detail={(project) => <ProjectDetail key={project.id} project={project} agents={agents} loading={loading} loadError={loadError}
        onChangeAgents={(change) => persistProjectAgents(project.id, change)} onSaved={(saved) => addProjects([saved])}
        onDelete={() => openItemDelete(project.name, S.projects.detail, async () => {
          await deleteProject(project.id); removeProject(project.id); projectAgentSaves.current.delete(project.id);
        })} />} />;
  } else if (teamRoute) {
    showsAgentLoadError = !!activeTeam && !teamLoading && !teamLoadError && teamRoute.editing;
    content = <SavedItemPage item={activeTeam} loading={teamLoading} loadError={teamLoadError} editing={teamRoute.editing}
      messages={{ ...S.teams.detail, loadError: S.teams.loadError }}
      edit={(team) => <TeamCreator key={team.id} initial={team} agents={agents} loading={loading} loadError={loadError}
        onDirtyChange={onDirtyChange} onSave={async (input) => { addTeams([await updateTeam(team.id, input)]); }}
        onExit={() => router.leave(teamPath(team.id))} />}
      detail={(team) => <TeamDetail team={team} agents={agents} loading={loading} loadError={loadError}
        onDelete={() => openItemDelete(team.name, S.teams.detail, async () => {
          await deleteTeam(team.id); removeTeam(team.id);
        })} />} />;
  } else if (agentRoute && !activeAgent) {
    content = <NotFoundCard loading={loading} message={loading ? S.profile.loading : S.profile.notFound} />;
  } else if (activeAgent && agentRoute?.editing) {
    content = <AgentEdit key={activeAgent.id} agent={activeAgent} onDirtyChange={onDirtyChange}
      onExit={() => router.leave(agentPath(activeAgent.id))}
      onSave={(draft, apiKey) => persistAgent({ ...draft, id: activeAgent.id, createdAt: activeAgent.createdAt, hasApiKey: activeAgent.hasApiKey }, apiKey)} />;
  } else if (activeAgent) {
    showsProjectLoadError = true;
    content = <AgentProfile onDirtyChange={onDirtyChange} key={activeAgent.id} agent={activeAgent} projects={projects}
      projectsLoading={projectLoading} projectsLoadError={projectLoadError} onSaved={upsertAgent}
      onDelete={() => openDelete({
        name: activeAgent.identity.name, title: S.library.deleteTitle, description: S.library.deleteDescription,
        confirmLabel: S.library.delete, cancelLabel: S.library.keep, errorMessage: S.library.deleteError,
        run: async () => {
          await deleteAgent(activeAgent.id);
          setAgents((current) => current.filter((agent) => agent.id !== activeAgent.id));
        },
      })} />;
  } else {
    content = <>
      {homeResources.filter((resource) => router.route === "#/" || router.route === resource.route)
        .map((resource) => <HomeSection key={resource.route} {...resource} />)}
    </>;
  }

  if (router.route === "#/agents") content = <ImportAgents onImported={async () => {
    const saved = await listAgents(); setAgents(saved); setLoadError(false);
  }}>{content}</ImportAgents>;

  const isCurrent = (r: string) => router.route === r || router.route.startsWith(r + "/");

  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <div className="app-rail">
          <span className="wordmark">{S.app.name}</span>
          <nav className="main-nav">
            {sections.map(({ route, label, icon: Icon }) => (
              <Button key={route} asChild variant="ghost" size="sm">
                <a href={route} title={label} aria-current={isCurrent(route) ? "page" : undefined}>
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                  {route === "#/review" && heldItems.length > 0 && <Badge>{heldItems.length}</Badge>}
                </a>
              </Button>
            ))}
          </nav>
          <div className="rail-actions">
            <Button asChild variant="ghost" size="sm">
              <a href="#/settings" className="rail-link" title={S.nav.settings}
                aria-current={isCurrent("#/settings") ? "page" : undefined}>
                <Settings aria-hidden="true" />
                <span>{S.nav.settings}</span>
              </a>
            </Button>
            <TopbarAvatar name={profile?.displayName} active={router.route === "#/profile"} />
          </div>
        </div>
        {(agents.length > 0 || projects.length > 0 || teams.length > 0) && <div className="sidebar-lists">
          {agents.length > 0 && <section className="sidebar-library" aria-labelledby="sidebar-library-title">
            <h2 id="sidebar-library-title">{S.nav.agentLibrary}</h2>
            <ul className="library-list">
              {agents.map((agent) => <li key={agent.id}>
                <LibraryLink href={agentPath(agent.id)} active={activeAgent?.id === agent.id}>
                  <Card className="library-card">
                    <div className="library-name"><span className="agent-dot" data-color={agent.identity.color} aria-hidden="true" /><h3>{agent.identity.name}</h3></div>
                    <Hint className="line-clamp-2">{agent.identity.role || S.library.noRole}</Hint>
                    <Badge>{modelLabel(agent.backend)}</Badge>
                    {agent.imported && <Badge>{S.transfer.imported}</Badge>}
                  </Card>
                </LibraryLink>
              </li>)}
            </ul>
          </section>}
          {projects.length > 0 && <section className="sidebar-library" aria-labelledby="sidebar-projects-title">
            <h2 id="sidebar-projects-title">{S.nav.projects}</h2>
            <TypedItemList items={projects} href={projectPath} activeId={activeProject?.id} />
          </section>}
          {teams.length > 0 && <section className="sidebar-library" aria-labelledby="sidebar-teams-title">
            <h2 id="sidebar-teams-title">{S.nav.teams}</h2>
            <TypedItemList items={teams} href={teamPath} activeId={activeTeam?.id} />
          </section>}
        </div>}
      </aside>
      <main className={`page-content${sessionRoute || sessionCompareRoute || sessionContinueRoute || scheduleRoute || workflowRoute ? " sessions-page" : ""}`}>
        <SessionShareBanner />
        {loadError && !showsAgentLoadError && <Hint error>{S.library.loadError}</Hint>}
        {projectLoadError && !showsProjectLoadError && <Hint error>{S.projects.loadError}</Hint>}
        {teamLoadError && !teamRoute && <Hint error>{S.teams.loadError}</Hint>}
        {content}
        {pendingDelete && <DeleteConfirmation {...pendingDelete} open={deleteOpen} deleting={deleting} error={deleteError}
          onClose={() => setDeleteOpen(false)} onConfirm={confirmDelete} />}
        <Dialog open={router.pendingRoute !== null} onOpenChange={(open) => { if (!open) router.stay(); }}>
          <DialogContent className="confirm-dialog">
            <DialogHeader>
              <DialogTitle>{S.builder.leaveTitle}</DialogTitle>
              <DialogDescription>{S.builder.leaveDescription}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild><Button type="button" variant="outline">{S.builder.stay}</Button></DialogClose>
              <Button type="button" onClick={() => { if (router.pendingRoute) router.leave(router.pendingRoute); }}>{S.builder.discard}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}
