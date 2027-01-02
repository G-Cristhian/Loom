import { requestError } from "./lib/bridge-request";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Bot,
  Calendar,
  ChartColumn,
  Files,
  Folder,
  House,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldCheck,
  Users,
  Workflow,
} from "lucide-react";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { ReviewPage } from "./guardrails/review-page";
import { useHeldItems } from "./guardrails/use-held-items";
import { NewAgent } from "./new-agent";
import { AgentEdit } from "./agent-edit";
import { AgentProfile } from "./agent-profile";
import { AgentLibrary } from "./agent-library";
import { ProjectCover } from "./projects/project-card";
import { ProjectsPage } from "./projects/projects-page";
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
import {
  parseNewSessionRoute,
  parseSessionCompareRoute,
  parseSessionContinueRoute,
} from "./lib/hash-router";
import { UsageScreen } from "./usage/usage-screen";
import { useSessionEvents } from "./sessions/use-session-events";
import { SavedItemPage } from "./saved-item-page";
import { TeamCover } from "./teams/team-card";
import { TeamsPage } from "./teams/teams-page";
import { SidebarList, agentItem, typedItem } from "./sidebar-list";
import { createTeam, deleteTeam, listTeams, updateTeam } from "./lib/team-store";
import type { SavedTeam, TeamInput } from "../../src/teams/team.js";
import {
  createProject,
  deleteProject,
  listProjects,
  setProjectAgents,
  updateProject,
} from "./lib/project-store";
import type { ProjectInput, SavedProject } from "../../src/projects/project.js";
import { StorageError } from "../../src/storage-result.js";
import { validSlugId } from "../../src/text-validation.js";
import { compareByCreatedAtThenName } from "../../src/saved-items.js";
import { compareTemplates } from "../../src/templates/template";
import { listTemplates, saveTemplate, deleteTemplate } from "./lib/template-store";
import { useSavedList } from "./lib/use-saved-list";
import { deleteAgent, listAgents, saveAgent } from "./lib/agent-store";
import type { AgentInput, SavedAgent } from "../../src/agents/agent.js";
import {
  NEW_AGENT_ROUTE,
  NEW_PROJECT_ROUTE,
  NEW_TEAM_ROUTE,
  NEW_SESSION_ROUTE,
  parseWorkflowRoute,
  parseScheduleRoute,
  agentPath,
  parseAgentRoute,
  parseSessionRoute,
  parseProjectRoute,
  parseTeamRoute,
  projectPath,
  teamPath,
  useHashRouter,
} from "./lib/hash-router";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog";
import { Hint, NotFoundCard } from "./shared";
import { CreateMenu } from "./create-menu";
import { HomeGreeting, HomeScreen } from "./home-screen";
import { NotificationsMenu } from "./notifications-menu";
import { WorkspaceSearch } from "./workspace-search";
import { SIDEBAR_KEY } from "./lib/storage-keys";
import { useVisit } from "./lib/last-visit";

type DeleteDescriptor = {
  name: string;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  errorMessage: string;
  busyErrorMessage?: () => Promise<string>;
  run: () => Promise<void>;
  returnTo: string;
  media?: ReactNode;
};

function findRouted<T extends { id: string }>(
  items: T[],
  route: { id: string } | null,
): T | undefined {
  return validSlugId(route?.id) ? items.find((item) => item.id === route.id) : undefined;
}

const sections = [
  { route: "#/", label: S.nav.home, icon: House },
  { route: "#/agents", label: S.nav.agents, icon: Bot },
  { route: "#/projects", label: S.nav.projects, icon: Folder },
  { route: "#/teams", label: S.nav.teams, icon: Users },
  { route: "#/sessions", label: S.nav.sessions, icon: MessageSquare },
  { route: "#/review", label: S.guardrails.review, icon: ShieldCheck },
  { route: "#/schedules", label: S.nav.schedules, icon: Calendar },
  { route: "#/workflows", label: S.nav.workflows, icon: Workflow },
  { route: "#/usage", label: S.nav.usage, icon: ChartColumn },
  { route: "#/files", label: S.nav.files, icon: Files },
];

const NO_QUICK_LISTS = [
  "#/agents",
  "#/projects",
  "#/teams",
  NEW_AGENT_ROUTE,
  NEW_PROJECT_ROUTE,
  NEW_TEAM_ROUTE,
];

function isCurrentSection(current: string, route: string): boolean {
  return current === route || (route !== "#/" && current.startsWith(`${route}/`));
}

function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === "true";
  } catch {
    return false;
  }
}

export function App() {
  const router = useHashRouter();
  const pageContent = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pageContent.current) pageContent.current.scrollTop = 0;
    document.documentElement.scrollTop = 0;
  }, [router.route]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const toggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    try {
      localStorage.setItem(SIDEBAR_KEY, String(next));
    } catch {}
  };
  const sidebarToggleLabel = sidebarCollapsed ? S.nav.expandSidebar : S.nav.collapseSidebar;
  const {
    items: heldItems,
    loading: heldLoading,
    error: heldError,
    reload: reloadHeld,
  } = useHeldItems();
  const [profile, setProfile] = useState<SavedProfile>();
  useEffect(() => {
    let canceled = false;
    void getProfile()
      .then((saved) => {
        if (!canceled) setProfile(saved);
      })
      .catch(() => {
        if (!canceled) setProfile({ loadFailed: true });
      });
    return () => {
      canceled = true;
    };
  }, []);
  const sessionTurns = useSessionEvents();
  const visit = useVisit();
  const sessionRoute = parseSessionRoute(router.route);
  const sessionPreset = parseNewSessionRoute(router.route);
  const sessionCompareRoute = parseSessionCompareRoute(router.route);
  const sessionContinueRoute = parseSessionContinueRoute(router.route);
  const workflowRoute = parseWorkflowRoute(router.route);
  const scheduleRoute = parseScheduleRoute(router.route);
  const [agents, setAgents] = useState<SavedAgent[]>([]);
  const {
    items: projects,
    add: addProjects,
    remove: removeProject,
    reload: reloadProjects,
    loading: projectLoading,
    loadError: projectLoadError,
  } = useSavedList(listProjects, compareByCreatedAtThenName);
  const {
    items: templates,
    add: addTemplates,
    remove: removeTemplate,
    reload: reloadTemplates,
    loading: templateLoading,
    loadError: templateLoadError,
  } = useSavedList(listTemplates, compareTemplates);
  const previousTemplateRoute = useRef(router.route);
  useEffect(() => {
    if (previousTemplateRoute.current === router.route) return;
    const wasSchedules = !!parseScheduleRoute(previousTemplateRoute.current);
    previousTemplateRoute.current = router.route;
    if (
      router.route === "#/files" ||
      router.route === NEW_SESSION_ROUTE ||
      parseNewSessionRoute(router.route) ||
      parseSessionContinueRoute(router.route) ||
      (!wasSchedules && parseScheduleRoute(router.route))
    )
      reloadTemplates();
  }, [router.route, reloadTemplates]);
  const projectAgentSaves = useRef(new Map<string, Promise<SavedProject | undefined>>());
  const teamSaves = useRef(new Map<string, Promise<SavedTeam>>());
  const {
    items: teams,
    add: addTeams,
    remove: removeTeam,
    loading: teamLoading,
    loadError: teamLoadError,
  } = useSavedList(listTeams, compareByCreatedAtThenName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [agentRetry, setAgentRetry] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<DeleteDescriptor | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listAgents()
      .then((saved) => {
        if (!cancelled) setAgents(saved);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentRetry]);

  function openDelete(descriptor: DeleteDescriptor) {
    setPendingDelete(descriptor);
    setDeleteError(null);
    setDeleteOpen(true);
  }

  function openItemDelete(
    name: string,
    copy: { deleteTitle: string; deleteDescription: string; deleteError: string; delete?: string },
    returnTo: string,
    run: () => Promise<void>,
    media?: ReactNode,
  ) {
    openDelete({
      name,
      title: copy.deleteTitle,
      description: copy.deleteDescription,
      errorMessage: copy.deleteError,
      confirmLabel: copy.delete ?? S.common.delete,
      cancelLabel: S.builder.cancel,
      returnTo,
      run,
      media,
    });
  }

  function openAgentDelete({ id, identity }: SavedAgent) {
    openDelete({
      name: identity.name,
      title: S.library.deleteTitle,
      description: S.library.deleteDescription,
      confirmLabel: S.library.delete,
      cancelLabel: S.library.keep,
      errorMessage: S.library.deleteError,
      returnTo: "#/agents",
      run: async () => {
        await deleteAgent(id);
        setAgents((current) => current.filter((agent) => agent.id !== id));
      },
    });
  }

  async function confirmDelete() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await pendingDelete.run();
      setDeleteOpen(false);
      router.leave(pendingDelete.returnTo ?? "#/");
    } catch (error) {
      setDeleteError(
        requestError(
          error,
          error instanceof StorageError && error.code === "busy" && pendingDelete.busyErrorMessage
            ? await pendingDelete.busyErrorMessage().catch(() => pendingDelete.errorMessage)
            : pendingDelete.errorMessage,
        ),
      );
    } finally {
      setDeleting(false);
    }
  }

  const itemRoute = (parse: typeof parseAgentRoute, list: string, create: string) =>
    router.route === list || router.route === create ? null : parse(router.route);
  const agentRoute = itemRoute(parseAgentRoute, "#/agents", NEW_AGENT_ROUTE);
  const activeAgent = findRouted(agents, agentRoute);
  const projectRoute = itemRoute(parseProjectRoute, "#/projects", NEW_PROJECT_ROUTE);
  const activeProject = findRouted(projects, projectRoute);
  const teamRoute = itemRoute(parseTeamRoute, "#/teams", NEW_TEAM_ROUTE);
  const activeTeam = findRouted(teams, teamRoute);

  async function persistAgent(agent: AgentInput, apiKey?: string) {
    const saved = await saveAgent(agent, apiKey);
    upsertAgent(saved);
    return saved;
  }

  function upsertAgent(saved: SavedAgent) {
    setAgents((current) =>
      current.some((agent) => agent.id === saved.id)
        ? current.map((agent) => (agent.id === saved.id ? saved : agent))
        : [...current, saved],
    );
  }
  const onDirtyChange = useCallback(
    (dirty: boolean) => {
      router.dirty.current = dirty;
    },
    [router.dirty],
  );

  async function persistProject(input: ProjectInput) {
    const saved = await createProject(input);
    addProjects([saved]);
    router.leave(projectLoadError ? "#/projects" : projectPath(saved.id));
  }

  async function persistProjectAgents(id: string, change: (ids: string[]) => string[]) {
    const previous =
      projectAgentSaves.current.get(id) ??
      Promise.resolve(projects.find((project) => project.id === id));
    const save = previous.then(async (project) => {
      if (!project) throw new StorageError("invalid");
      const ids = change(project.agents);
      if (ids === project.agents) return project;
      const updated = await setProjectAgents(id, ids);
      addProjects([updated]);
      return updated;
    });
    projectAgentSaves.current.set(
      id,
      save.catch(() => previous),
    );
    await save;
  }

  async function persistTeam(input: TeamInput) {
    const saved = await createTeam(input);
    addTeams([saved]);
    router.leave(teamLoadError ? "#/teams" : teamPath(saved.id));
  }

  function changeTeam(team: SavedTeam, change: (input: TeamInput) => TeamInput): Promise<void> {
    const previous = teamSaves.current.get(team.id) ?? Promise.resolve(team);
    const save = previous.then(async ({ name, type, description, members, leadAgentId, cover }) => {
      const updated = await updateTeam(
        team.id,
        change({
          name,
          type,
          description,
          members,
          ...(leadAgentId && { leadAgentId }),
          ...(cover && { cover }),
        }),
      );
      addTeams([updated]);
      return updated;
    });
    teamSaves.current.set(
      team.id,
      save.catch(() => previous),
    );
    return save.then(() => {});
  }

  function retryResources() {
    if (loadError) {
      setLoading(true);
      setLoadError(false);
      setAgentRetry((value) => value + 1);
    }
    if (projectLoadError) reloadProjects();
  }

  const agentRoles = agents.map((agent) => agent.identity.role);
  let content: ReactNode;
  let showsAgentLoadError = false;
  let showsProjectLoadError = false;
  let showsTeamLoadError = !!teamRoute;
  if (router.route === "#/review") {
    content = (
      <ReviewPage items={heldItems} loading={heldLoading} error={heldError} reload={reloadHeld} />
    );
  } else if (router.route === "#/settings") {
    content = (
      <SettingsScreen sessionBusy={Object.values(sessionTurns).some((turn) => turn.running)} />
    );
  } else if (router.route === "#/profile") {
    content = (
      <ProfilePage
        profile={profile}
        agents={agents}
        projects={projects}
        resourcesUnavailable={loading || projectLoading || loadError || projectLoadError}
        onSave={async (changes) => setProfile(await saveProfile(changes))}
      />
    );
  } else if (router.route === "#/usage") {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = (
      <UsageScreen
        agents={agents}
        projects={projects}
        loadingResources={loading || projectLoading}
        resourcesError={loadError || projectLoadError}
        onRetryResources={retryResources}
      />
    );
  } else if (router.route === "#/files") {
    content = (
      <FilesScreen
        templates={templates}
        loading={templateLoading}
        loadError={templateLoadError}
        onRetry={reloadTemplates}
        onSave={async (input, id) => {
          const saved = await saveTemplate(input, id);
          addTemplates([saved]);
          if (id && id !== saved.id) removeTemplate(id);
        }}
        onDelete={async (id) => {
          await deleteTemplate(id);
          removeTemplate(id);
        }}
      />
    );
  } else if (workflowRoute) {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = (
      <WorkflowsScreen
        id={workflowRoute.id}
        navigate={router.leave}
        onDirtyChange={onDirtyChange}
        resources={{
          agents,
          projects,
          agentsLoading: loading,
          agentsError: loadError,
          projectsLoading: projectLoading,
          projectsError: projectLoadError,
          onRetry: retryResources,
        }}
        onDelete={(name, run, busyMessage) =>
          openDelete({
            name,
            title: S.workflows.deleteTitle,
            description: S.workflows.deleteDescription,
            confirmLabel: S.workflows.form.delete,
            cancelLabel: S.builder.cancel,
            errorMessage: S.workflows.deleteError,
            busyErrorMessage: busyMessage,
            run,
            returnTo: "#/workflows",
          })
        }
      />
    );
  } else if (scheduleRoute) {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = (
      <SchedulesScreen
        id={scheduleRoute.id}
        navigate={router.leave}
        onDirtyChange={onDirtyChange}
        resources={{
          agents,
          projects,
          templates,
          agentsLoading: loading,
          agentsError: loadError,
          projectsLoading: projectLoading,
          projectsError: projectLoadError,
          templatesLoading: templateLoading,
          templatesError: templateLoadError,
        }}
      />
    );
  } else if (sessionCompareRoute) {
    content = (
      <SessionCompare {...sessionCompareRoute} projects={projects} navigate={router.leave} />
    );
  } else if (sessionRoute || sessionPreset || sessionContinueRoute) {
    showsAgentLoadError = true;
    showsProjectLoadError = true;
    content = (
      <SessionsScreen
        profile={profile}
        id={sessionPreset ? "new" : (sessionContinueRoute ?? sessionRoute)!.id}
        preset={sessionPreset ?? undefined}
        continuing={!!sessionContinueRoute}
        agents={agents}
        projects={projects}
        templates={templates}
        loadingResources={loading || projectLoading}
        resourcesError={loadError || projectLoadError}
        turns={sessionTurns}
        navigate={router.leave}
      />
    );
  } else if (router.route === NEW_AGENT_ROUTE) {
    content = (
      <NewAgent
        availableAgents={agents}
        roles={agentRoles}
        onDirtyChange={onDirtyChange}
        onSave={async (draft, apiKey) =>
          router.leave(agentPath((await persistAgent(draft, apiKey)).id))
        }
        onExit={() => router.leave("#/agents")}
      />
    );
  } else if (router.route === NEW_PROJECT_ROUTE) {
    content = (
      <ProjectCreator
        onDirtyChange={onDirtyChange}
        onSave={persistProject}
        onExit={() => router.leave("#/projects")}
      />
    );
  } else if (router.route === NEW_TEAM_ROUTE) {
    showsAgentLoadError = true;
    content = (
      <TeamCreator
        agents={agents}
        loading={loading}
        loadError={loadError}
        onDirtyChange={onDirtyChange}
        onSave={persistTeam}
        onExit={() => router.leave("#/teams")}
      />
    );
  } else if (projectRoute) {
    showsAgentLoadError =
      !!activeProject && !projectLoading && !projectLoadError && !projectRoute.editing;
    showsProjectLoadError = true;
    content = (
      <SavedItemPage
        item={activeProject}
        loading={projectLoading}
        loadError={projectLoadError}
        editing={projectRoute.editing}
        messages={{ ...S.projects.detail, loadError: S.projects.loadError }}
        edit={(project) => (
          <ProjectCreator
            key={project.id}
            initial={project}
            onDirtyChange={onDirtyChange}
            onSave={async (input) => {
              addProjects([await updateProject(project.id, input)]);
            }}
            onExit={() => router.leave(projectPath(project.id))}
          />
        )}
        detail={(project) => (
          <ProjectDetail
            key={project.id}
            project={project}
            agents={agents}
            loading={loading}
            loadError={loadError}
            onChangeAgents={(change) => persistProjectAgents(project.id, change)}
            onSaved={(saved) => addProjects([saved])}
            onDelete={() =>
              openItemDelete(
                project.name,
                S.projects.detail,
                "#/projects",
                async () => {
                  await deleteProject(project.id);
                  removeProject(project.id);
                  projectAgentSaves.current.delete(project.id);
                },
                <ProjectCover type={project.type} />,
              )
            }
          />
        )}
      />
    );
  } else if (teamRoute) {
    showsAgentLoadError = !!activeTeam && !teamLoading && !teamLoadError && teamRoute.editing;
    content = (
      <SavedItemPage
        item={activeTeam}
        loading={teamLoading}
        loadError={teamLoadError}
        editing={teamRoute.editing}
        messages={{ ...S.teams.detail, loadError: S.teams.loadError }}
        edit={(team) => (
          <TeamCreator
            key={team.id}
            initial={team}
            agents={agents}
            loading={loading}
            loadError={loadError}
            onDirtyChange={onDirtyChange}
            onSave={(input) => changeTeam(team, () => input)}
            onExit={() => router.leave(teamPath(team.id))}
          />
        )}
        detail={(team) => (
          <TeamDetail
            key={team.id}
            team={team}
            agents={agents}
            loading={loading}
            loadError={loadError}
            projects={projects}
            defaultProjectId={profile?.defaultProjectId}
            onOpen={router.leave}
            onAddMember={(member) =>
              changeTeam(team, (input) => ({ ...input, members: [...input.members, member] }))
            }
            onDelete={() =>
              openItemDelete(
                team.name,
                S.teams.detail,
                "#/teams",
                async () => {
                  await deleteTeam(team.id);
                  removeTeam(team.id);
                  teamSaves.current.delete(team.id);
                },
                <TeamCover team={team} />,
              )
            }
          />
        )}
      />
    );
  } else if (agentRoute && !activeAgent) {
    content = (
      <NotFoundCard loading={loading} message={loading ? S.profile.loading : S.profile.notFound} />
    );
  } else if (activeAgent && agentRoute?.editing) {
    content = (
      <AgentEdit
        key={activeAgent.id}
        agent={activeAgent}
        availableAgents={agents}
        roles={agentRoles}
        onDirtyChange={onDirtyChange}
        onExit={() => router.leave(agentPath(activeAgent.id))}
        onSave={async (draft, apiKey) => {
          await persistAgent(
            {
              ...draft,
              id: activeAgent.id,
              createdAt: activeAgent.createdAt,
              hasApiKey: activeAgent.hasApiKey,
            },
            apiKey,
          );
        }}
      />
    );
  } else if (activeAgent) {
    showsProjectLoadError = true;
    showsTeamLoadError = true;
    content = (
      <AgentProfile
        onDirtyChange={onDirtyChange}
        key={activeAgent.id}
        agent={activeAgent}
        projects={projects}
        projectsLoading={projectLoading}
        projectsLoadError={projectLoadError}
        teams={teams}
        teamsLoading={teamLoading}
        teamsLoadError={teamLoadError}
        onSaved={upsertAgent}
        onDelete={() => openAgentDelete(activeAgent)}
      />
    );
  } else if (router.route === "#/agents") {
    content = (
      <AgentLibrary
        agents={agents}
        onDelete={openAgentDelete}
        onImported={async () => {
          setAgents(await listAgents());
          setLoadError(false);
        }}
      />
    );
  } else if (router.route === "#/projects") {
    content = (
      <ProjectsPage
        projects={projects}
        agents={agents}
        loading={projectLoading}
        loadError={projectLoadError}
      />
    );
  } else if (router.route === "#/teams") {
    content = (
      <TeamsPage
        teams={teams}
        agents={agents}
        loading={teamLoading}
        loadError={teamLoadError}
        agentsLoading={loading}
        agentsError={loadError}
      />
    );
  } else if (router.route === "#/") {
    content = (
      <HomeScreen
        agents={agents}
        projects={projects}
        turns={sessionTurns}
        visit={visit}
        ready={!loading && !loadError && !projectLoading && !projectLoadError}
      />
    );
  } else {
    content = <NotFoundCard loading={false} message={S.common.pageNotFound} />;
  }

  return (
    <div
      className="app-shell"
      data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}
      data-home={router.route === "#/" || undefined}
    >
      <header className="app-titlebar">
        <span className="wordmark">{S.app.name}</span>
        <div className="titlebar-actions">
          <NotificationsMenu held={heldItems.length} heldError={heldError} turns={sessionTurns} />
          <Button asChild variant="ghost" size="icon-sm">
            <a
              href="#/settings"
              title={S.nav.settings}
              aria-label={S.nav.settings}
              aria-current={isCurrentSection(router.route, "#/settings") ? "page" : undefined}
            >
              <Settings aria-hidden="true" />
            </a>
          </Button>
          <TopbarAvatar name={profile?.displayName} active={router.route === "#/profile"} />
        </div>
      </header>
      <aside className="app-sidebar">
        <div className="sidebar-head">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="sidebar-toggle"
            aria-label={sidebarToggleLabel}
            title={sidebarToggleLabel}
            onClick={toggleSidebar}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen aria-hidden="true" />
            ) : (
              <PanelLeftClose aria-hidden="true" />
            )}
          </Button>
        </div>
        <nav className="main-nav">
          {sections.map(({ route, label, icon: Icon }) => (
            <Button key={route} asChild variant="ghost" size="sm">
              <a
                href={route}
                title={label}
                aria-label={
                  route === "#/review" && heldItems.length ? `${label} ${heldItems.length}` : label
                }
                aria-current={isCurrentSection(router.route, route) ? "page" : undefined}
              >
                <span className="rail-icon">
                  <Icon aria-hidden="true" />
                  {route === "#/review" && heldItems.length > 0 && (
                    <span className="rail-count">{heldItems.length}</span>
                  )}
                </span>
                <span className={sidebarCollapsed ? "sr-only" : undefined}>{label}</span>
              </a>
            </Button>
          ))}
        </nav>
        {!sidebarCollapsed &&
          !NO_QUICK_LISTS.includes(router.route) &&
          (agents.length > 0 || projects.length > 0 || teams.length > 0) && (
            <div className="sidebar-lists">
              {agents.length > 0 && (
                <section className="sidebar-library" aria-labelledby="sidebar-library-title">
                  <h2 id="sidebar-library-title">{S.nav.agentLibrary}</h2>
                  <SidebarList
                    href={agentPath}
                    activeId={activeAgent?.id}
                    items={agents.map(agentItem)}
                  />
                </section>
              )}
              {projects.length > 0 && (
                <section className="sidebar-library" aria-labelledby="sidebar-projects-title">
                  <h2 id="sidebar-projects-title">{S.nav.projects}</h2>
                  <SidebarList
                    items={projects.map(typedItem)}
                    href={projectPath}
                    activeId={activeProject?.id}
                  />
                </section>
              )}
              {teams.length > 0 && (
                <section className="sidebar-library" aria-labelledby="sidebar-teams-title">
                  <h2 id="sidebar-teams-title">{S.nav.teams}</h2>
                  <SidebarList
                    items={teams.map(typedItem)}
                    href={teamPath}
                    activeId={activeTeam?.id}
                  />
                </section>
              )}
            </div>
          )}
      </aside>
      <div className="app-topbar">
        {router.route === "#/" && <HomeGreeting name={profile?.displayName} />}
        <div className="topbar-actions">
          <WorkspaceSearch agents={agents} projects={projects} teams={teams} />
          <CreateMenu />
        </div>
      </div>
      <main
        ref={pageContent}
        className={`page-content${sessionRoute || sessionPreset || sessionCompareRoute || sessionContinueRoute || scheduleRoute || workflowRoute ? " sessions-page" : router.route === "#/" ? " home-page" : ["#/agents", "#/projects", "#/teams"].some((route) => isCurrentSection(router.route, route)) ? " agents-page" : ""}`}
      >
        {!window.loom?.isWebBrowser && <SessionShareBanner />}
        {loadError && !showsAgentLoadError && <Hint error>{S.library.loadError}</Hint>}
        {projectLoadError && !showsProjectLoadError && <Hint error>{S.projects.loadError}</Hint>}
        {teamLoadError && !showsTeamLoadError && <Hint error>{S.teams.loadError}</Hint>}
        {content}
        {pendingDelete && (
          <DeleteConfirmation
            {...pendingDelete}
            open={deleteOpen}
            deleting={deleting}
            error={deleteError}
            onClose={() => setDeleteOpen(false)}
            onConfirm={confirmDelete}
          />
        )}
        <Dialog
          open={router.pendingRoute !== null}
          onOpenChange={(open) => {
            if (!open) router.stay();
          }}
        >
          <DialogContent className="confirm-dialog">
            <DialogHeader>
              <DialogTitle>{S.builder.leaveTitle}</DialogTitle>
              <DialogDescription>{S.builder.leaveDescription}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  {S.builder.stay}
                </Button>
              </DialogClose>
              <Button
                type="button"
                onClick={() => {
                  if (router.pendingRoute) router.leave(router.pendingRoute);
                }}
              >
                {S.builder.discard}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </div>
  );
}
