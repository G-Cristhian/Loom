import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BookOpen, Folder, Files, MessageSquare, Plus, Settings, Users, type LucideIcon } from "lucide-react";
import { ToggleGroup } from "radix-ui";
import { S } from "../../src/strings";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Badge } from "./components/ui/badge";
import { AgentBuilder } from "./agent-builder";
import { AgentEdit } from "./agent-edit";
import { AgentProfile } from "./agent-profile";
import { ProjectCreator } from "./project-creator";
import { ProjectDetail } from "./project-detail";
import { DeleteConfirmation } from "./delete-confirmation";
import { TeamCreator } from "./team-creator";
import { TypedItemList } from "./typed-item-list";
import { createTeam, listTeams } from "./lib/team-store";
import type { TeamInput } from "../../src/teams/team.js";
import { createProject, deleteProject, listProjects, updateProject } from "./lib/project-store";
import type { ProjectInput } from "../../src/projects/project.js";
import { validSlugId } from "../../src/text-validation.js";
import { compareByCreatedAtThenName } from "../../src/saved-items.js";
import { useSavedList } from "./lib/use-saved-list";
import { deleteAgent, listAgents, saveAgent } from "./lib/agent-store";
import type { AgentInput, SavedAgent } from "../../src/agents/agent.js";
import { modelLabel } from "../../src/agents/agent-data.js";
import { useTheme } from "./lib/theme";
import { NEW_AGENT_ROUTE, NEW_PROJECT_ROUTE, NEW_TEAM_ROUTE, agentPath, parseAgentRoute, parseProjectRoute, projectPath, useHashRouter } from "./lib/hash-router";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./components/ui/dialog";
import { EmptyState, Hint, LibraryLink, NotFoundCard } from "./shared";

type DeleteDescriptor = {
  name: string; title: string; description: string; confirmLabel: string; cancelLabel: string;
  errorMessage: string; run: () => Promise<void>;
};

const sections = [
  { route: "#/agents", label: S.nav.agentLibrary, icon: BookOpen },
  { route: "#/projects", label: S.nav.projects, icon: Folder },
  { route: "#/teams", label: S.nav.teams, icon: Users },
  { route: "#/sessions", placeholder: true, label: S.nav.sessions, icon: MessageSquare },
  { route: "#/files", placeholder: true, label: S.nav.files, icon: Files },
  { route: "#/settings", placeholder: true, label: S.nav.settings, icon: Settings },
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
  const [theme, setTheme] = useTheme();
  const router = useHashRouter();
  const [agents, setAgents] = useState<SavedAgent[]>([]);
  const { items: projects, add: addProjects, remove: removeProject,
    loading: projectLoading, loadError: projectLoadError } = useSavedList(listProjects, compareByCreatedAtThenName);
  const { items: teams, add: addTeams, loadError: teamLoadError } = useSavedList(listTeams, compareByCreatedAtThenName);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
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
  }, []);

  function openDelete(descriptor: DeleteDescriptor) {
    setPendingDelete(descriptor);
    setDeleteError(null);
    setDeleteOpen(true);
  }

  async function confirmDelete() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await pendingDelete.run();
      setDeleteOpen(false);
      router.leave("#/");
    } catch { setDeleteError(pendingDelete.errorMessage); }
    finally { setDeleting(false); }
  }

  const agentRoute = router.route === "#/agents" ? null : parseAgentRoute(router.route);
  const activeAgent = validSlugId(agentRoute?.id) ? agents.find((agent) => agent.id === agentRoute.id) : undefined;
  const projectRoute = parseProjectRoute(router.route);
  const activeProject = validSlugId(projectRoute?.id) ? projects.find((project) => project.id === projectRoute.id) : undefined;
  const placeholder = sections.find((section) => section.route === router.route && section.placeholder);
  const homeResources = [
    { route: "#/agents", id: "agent-library-title", title: S.nav.agentLibrary, icon: BookOpen,
      hint: S.library.saved, empty: S.home.noAgents, newRoute: NEW_AGENT_ROUTE, newLabel: S.home.newAgent, count: agents.length },
    { route: "#/projects", id: "projects-title", title: S.nav.projects, icon: Folder,
      hint: S.projects.saved, empty: S.home.noProjects, newRoute: NEW_PROJECT_ROUTE, newLabel: S.home.newProject, count: projects.length },
    { route: "#/teams", id: "teams-title", title: S.nav.teams, icon: Users,
      hint: S.teams.saved, empty: S.home.noTeams, newRoute: NEW_TEAM_ROUTE, newLabel: S.home.newTeam, count: teams.length },
  ];

  async function persistAgent(agent: AgentInput, apiKey?: string) {
    const saved = await saveAgent(agent, apiKey);
    setAgents((current) => current.some((agent) => agent.id === saved.id)
      ? current.map((agent) => agent.id === saved.id ? saved : agent) : [...current, saved]);
  }
  const onDirtyChange = useCallback((dirty: boolean) => { router.dirty.current = dirty; }, [router.dirty]);

  async function persistProject(input: ProjectInput) {
    const saved = await createProject(input);
    addProjects([saved]);
  }

  async function persistTeam(input: TeamInput) {
    const saved = await createTeam(input);
    addTeams([saved]);
  }

  let content: ReactNode;
  if (router.route === NEW_AGENT_ROUTE) {
    content = <AgentBuilder onDirtyChange={onDirtyChange} onSave={persistAgent}
      onExit={() => router.leave("#/")} />;
  } else if (router.route === NEW_PROJECT_ROUTE) {
    content = <ProjectCreator onDirtyChange={onDirtyChange} onSave={persistProject} onExit={() => router.leave("#/")} />;
  } else if (router.route === NEW_TEAM_ROUTE) {
    content = <TeamCreator agents={agents} loading={loading} loadError={loadError}
      onDirtyChange={onDirtyChange} onSave={persistTeam} onExit={() => router.leave("#/")} />;
  } else if (projectRoute) {
    if (projectLoading || projectLoadError || !activeProject) {
      content = <NotFoundCard loading={projectLoading} error={projectLoadError} message={projectLoading ? S.projects.detail.loading
        : projectLoadError ? S.projects.loadError : S.projects.detail.notFound} />;
    } else if (projectRoute.editing) {
      content = <ProjectCreator key={activeProject.id} initial={activeProject} onDirtyChange={onDirtyChange}
        onSave={async (input) => { addProjects([await updateProject(activeProject.id, input)]); }}
        onExit={() => router.leave(projectPath(activeProject.id))} />;
    } else {
      content = <ProjectDetail project={activeProject}
        onDelete={() => openDelete({
          name: activeProject.name, title: S.projects.detail.deleteTitle, description: S.projects.detail.deleteDescription,
          confirmLabel: S.common.delete, cancelLabel: S.builder.cancel, errorMessage: S.projects.detail.deleteError,
          run: async () => { await deleteProject(activeProject.id); removeProject(activeProject.id); },
        })} />;
    }
  } else if (agentRoute && !activeAgent) {
    content = <NotFoundCard loading={loading} message={loading ? S.profile.loading : S.profile.notFound} />;
  } else if (activeAgent && agentRoute?.editing) {
    content = <AgentEdit key={activeAgent.id} agent={activeAgent} onDirtyChange={onDirtyChange}
      onExit={() => router.leave(agentPath(activeAgent.id))}
      onSave={(draft, apiKey) => persistAgent({ ...draft, id: activeAgent.id, createdAt: activeAgent.createdAt, hasApiKey: activeAgent.hasApiKey }, apiKey)} />;
  } else if (activeAgent) {
    content = <AgentProfile key={activeAgent.id} agent={activeAgent}
      onDelete={() => openDelete({
        name: activeAgent.identity.name, title: S.library.deleteTitle, description: S.library.deleteDescription,
        confirmLabel: S.library.delete, cancelLabel: S.library.keep, errorMessage: S.library.deleteError,
        run: async () => {
          await deleteAgent(activeAgent.id);
          setAgents((current) => current.filter((agent) => agent.id !== activeAgent.id));
        },
      })} />;
  } else if (placeholder) {
    content = <Card className="panel"><h1>{placeholder.label}</h1><EmptyState>
      <placeholder.icon aria-hidden="true" className="empty-icon" /><p>{S.placeholder.comingSoon}</p>
    </EmptyState></Card>;
  } else {
    content = <>
      {homeResources.filter((resource) => router.route === "#/" || router.route === resource.route)
        .map((resource) => <HomeSection key={resource.route} {...resource} />)}
    </>;
  }

  return (
    <div className="app-shell">
      <header className="app-topbar">
        <span className="wordmark">{S.app.name}</span>
      </header>
      <aside className="app-sidebar">
        <nav className="main-nav">
          {sections.map(({ route, label, icon: Icon }) => (
            <Button key={route} asChild variant="ghost" size="sm">
              <a href={route} aria-current={router.route === route ? "page" : undefined}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </a>
            </Button>
          ))}
        </nav>
        {agents.length > 0 && <section className="sidebar-library" aria-labelledby="sidebar-library-title">
          <h2 id="sidebar-library-title">{S.nav.agentLibrary}</h2>
          <ul className="library-list">
            {agents.map((agent) => <li key={agent.id}>
              <LibraryLink href={agentPath(agent.id)} active={activeAgent?.id === agent.id}>
                <Card className="library-card">
                  <div className="library-name"><span className="agent-dot" data-color={agent.identity.color} aria-hidden="true" /><h3>{agent.identity.name}</h3></div>
                  <Hint className="line-clamp-2">{agent.identity.role || S.library.noRole}</Hint>
                  <Badge>{modelLabel(agent.backend)}</Badge>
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
          <TypedItemList items={teams} />
        </section>}
        <ToggleGroup.Root
          type="single"
          value={theme}
          onValueChange={(value) => {
            if (value === "auto" || value === "light" || value === "dark") setTheme(value);
          }}
          className="theme-switch segmented-switch"
          aria-label={S.theme.label}
        >
          {(["auto", "light", "dark"] as const).map((value) => (
            <ToggleGroup.Item key={value} value={value}>
              {S.theme[value]}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
      </aside>
      <main className="page-content">
        {loadError && router.route !== NEW_TEAM_ROUTE && <Hint error>{S.library.loadError}</Hint>}
        {projectLoadError && !projectRoute && <Hint error>{S.projects.loadError}</Hint>}
        {teamLoadError && <Hint error>{S.teams.loadError}</Hint>}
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
