import { S } from "../../src/strings";
import { projectFields, type SavedProject } from "../../src/projects/project.js";
import { Card } from "./components/ui/card";
import { Breadcrumb, Hint, ProfileCard, ProfileHeader } from "./shared";
import { projectPath } from "./lib/hash-router";

export function ProjectDetail({ project, onDelete }: { project: SavedProject; onDelete: () => void }) {
  const fields = projectFields(project.type).filter((field) => field.key !== "name" && project[field.key]?.trim());
  return <div className="project-detail">
    <Breadcrumb name={project.name} />
    <ProfileHeader title={project.name} badge={S.types[project.type]} editHref={projectPath(project.id, true)} onDelete={onDelete}>
      <Hint>{S.projects.detail.created}{" "}<time dateTime={project.createdAt}>
        {new Date(project.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
      </time></Hint>
    </ProfileHeader>
    <div className="profile-grid">
      {fields.length ? fields.map((field) => <ProfileCard key={field.key} title={field.label}>
        <p className="profile-text">{field.options?.[project[field.key]!] ?? project[field.key]}</p>
      </ProfileCard>) : <Card className="panel profile-wide"><Hint>{S.projects.detail.empty}</Hint></Card>}
    </div>
  </div>;
}
