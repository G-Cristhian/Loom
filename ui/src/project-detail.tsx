import { S } from "../../src/strings";
import { projectFields, type SavedProject } from "../../src/projects/project.js";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Card } from "./components/ui/card";
import { Hint, ProfileCard } from "./shared";
import { projectPath } from "./lib/hash-router";

export function ProjectDetail({ project, onDelete }: { project: SavedProject; onDelete: () => void }) {
  const fields = projectFields(project.type).filter((field) => field.key !== "name" && project[field.key]?.trim());
  return <div className="project-detail">
    <nav aria-label={S.profile.breadcrumb} className="breadcrumb">
      <a href="#/">{S.common.home}</a><span aria-hidden="true">{S.projects.detail.breadcrumbSeparator}</span><span>{project.name}</span>
    </nav>
    <header className="page-head">
      <div className="profile-identity">
        <div className="profile-title"><h1>{project.name}</h1><Badge>{S.types[project.type]}</Badge></div>
        <Hint>{S.projects.detail.created}{" "}<time dateTime={project.createdAt}>
          {new Date(project.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
        </time></Hint>
      </div>
      <div className="button-row">
        <Button asChild variant="outline"><a href={projectPath(project.id, true)}>{S.common.edit}</a></Button>
        <Button type="button" variant="destructive" onClick={onDelete}>{S.common.delete}</Button>
      </div>
    </header>
    <div className="profile-grid">
      {fields.length ? fields.map((field) => <ProfileCard key={field.key} title={field.label}>
        <p className="profile-text">{field.options?.[project[field.key]!] ?? project[field.key]}</p>
      </ProfileCard>) : <Card className="panel profile-wide"><Hint>{S.projects.detail.empty}</Hint></Card>}
    </div>
  </div>;
}
