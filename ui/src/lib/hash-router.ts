import { onScheduleOpen } from "./schedule-store";
import { useEffect, useRef, useState } from "react";

const currentRoute = () => location.hash || "#/";

export const NEW_AGENT_ROUTE = "#/agents/new";
export const NEW_PROJECT_ROUTE = "#/projects/new";
export const NEW_WORKFLOW_ROUTE = "#/workflows/new";
export const NEW_SCHEDULE_ROUTE = "#/schedules/new";
export const NEW_SESSION_ROUTE = "#/sessions/new";
export const NEW_TEAM_ROUTE = "#/teams/new";

function itemRoute(segment: string) {
  const prefix = `#/${segment}`;
  return {
    path(id: string, editing = false): string {
      return `${prefix}/${id}${editing ? "/edit" : ""}`;
    },
    parse(path: string): { id: string; editing: boolean } | null {
      if (path !== prefix && !path.startsWith(`${prefix}/`)) return null;
      const tail = path.slice(prefix.length + 1);
      const editing = tail.endsWith("/edit");
      return { id: editing ? tail.slice(0, -5) : tail, editing };
    },
  };
}

export const { path: workflowPath, parse: parseWorkflowRoute } = itemRoute("workflows");
export const { path: schedulePath, parse: parseScheduleRoute } = itemRoute("schedules");
const sessionRoutes = itemRoute("sessions");
export const sessionPath = sessionRoutes.path;
export function sessionComparePath(left: string, right: string): string {
  return `${sessionPath(left)}/compare/${right}`;
}
export function parseSessionCompareRoute(path: string): { leftId: string; rightId: string } | null {
  const match = /^#\/sessions\/([^/]+)\/compare\/([^/]+)$/.exec(path);
  return match ? { leftId: match[1], rightId: match[2] } : null;
}
export function sessionContinuePath(id: string): string {
  return `${sessionPath(id)}/continue`;
}
export function parseSessionContinueRoute(path: string): { id: string } | null {
  const match = /^#\/sessions\/([^/]+)\/continue$/.exec(path);
  return match ? { id: match[1] } : null;
}
export interface SessionPreset { agentId?: string; projectId?: string }
/** The new session page with its agent or project already chosen. */
export function newSessionPath(kind: "agent" | "project", id: string): string {
  return `${NEW_SESSION_ROUTE}/${kind}/${id}`;
}
export function parseNewSessionRoute(path: string): SessionPreset | null {
  const match = /^#\/sessions\/new\/(agent|project)\/([^/]+)$/.exec(path);
  return match ? match[1] === "agent" ? { agentId: match[2] } : { projectId: match[2] } : null;
}
export function parseSessionRoute(path: string): { id: string; editing: boolean } | null {
  const route = sessionRoutes.parse(path);
  return route && !route.id.includes("/") ? route : null;
}
export const { path: agentPath, parse: parseAgentRoute } = itemRoute("agents");
export const { path: projectPath, parse: parseProjectRoute } = itemRoute("projects");
export const { path: teamPath, parse: parseTeamRoute } = itemRoute("teams");

export function useHashRouter() {
  const [route, setRoute] = useState(() => ({ path: currentRoute() }));
  const [pendingRoute, setPendingRoute] = useState<string | null>(null);
  const activeRoute = useRef(route);
  const dirty = useRef(false);

  useEffect(() => {
    function change() {
      const next = currentRoute();
      if (next === activeRoute.current.path) {
        setPendingRoute(null);
        return;
      }
      if (dirty.current) {
        setPendingRoute(next);
        return;
      }
      activeRoute.current = { path: next };
      setRoute(activeRoute.current);
    }
    window.addEventListener("hashchange", change);
    const unsubscribe = onScheduleOpen((id) => { location.hash = id === null ? "#/schedules" : schedulePath(id); });
    return () => { window.removeEventListener("hashchange", change); unsubscribe(); };
  }, []);

  function leave(next: string) {
    // A completed save from a previous page must not close the current draft.
    if (route !== activeRoute.current) return;
    dirty.current = false;
    setPendingRoute(null);
    activeRoute.current = { path: next };
    setRoute(activeRoute.current);
    if (currentRoute() !== next) location.hash = next;
  }

  function stay() {
    setPendingRoute(null);
    // Restore the form as a history entry, so Back can be tried again.
    if (currentRoute() !== activeRoute.current.path) location.hash = activeRoute.current.path;
  }

  return { route: route.path, pendingRoute, dirty, leave, stay };
}
