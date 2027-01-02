import { S } from "../strings.js";
import type { ItemType } from "../item-types.js";

type FieldKind = "text" | "multiline" | "date" | "select";
export interface ProjectField {
  key: keyof typeof S.projects.fields;
  label: string;
  kind: FieldKind;
  maxLength: number;
  required?: true;
  options?: Record<string, string>;
}
function field(
  key: ProjectField["key"],
  kind: FieldKind = "text",
  maxLength = 2_000,
  rules: Pick<ProjectField, "required" | "options"> = {},
): ProjectField {
  return { key, label: S.projects.fields[key], kind, maxLength, ...rules };
}

export const PROJECT_FIELDS = {
  name: field("name", "text", 200, { required: true }),
  description: field("description", "multiline", 20_000),
  framework: field("framework"),
  repoUrl: field("repoUrl"),
  localPath: field("localPath"),
  course: field("course"),
  institution: field("institution"),
  dueDate: field("dueDate", "date", 10),
  brief: field("brief", "multiline", 20_000),
  canvasUrl: field("canvasUrl"),
  question: field("question", "multiline", 20_000),
  sources: field("sources", "multiline", 20_000),
  writingType: field("writingType", "select", 2_000, { options: S.projects.writingTypes }),
  audience: field("audience"),
  additionalContext: field("additionalContext", "multiline", 20_000),
} as const;

const PROJECT_TYPES = {
  code: ["name", "description", "framework", "repoUrl", "localPath"],
  academic: ["name", "course", "institution", "dueDate", "brief", "canvasUrl"],
  research: ["name", "question", "description", "sources"],
  writing: ["name", "writingType", "audience", "description"],
  other: ["name", "description"],
} as const satisfies Record<ItemType, readonly (keyof typeof PROJECT_FIELDS)[]>;

export type ProjectType = ItemType;
export const MAX_PROJECT_AGENTS = 50;
export type ProjectFieldKey = keyof typeof PROJECT_FIELDS;
export type ProjectInput = { type: ProjectType; name: string } & Partial<
  Record<ProjectFieldKey, string>
>;
export type NormalizedProject = ProjectInput & { additionalContext: string };
export type Project = NormalizedProject & {
  agents: string[];
  contextFiles: string[];
  createdAt: string;
  updatedAt?: string;
};
export type SavedProject = Project & { id: string };

export function projectFields(type: ProjectType) {
  return [...PROJECT_TYPES[type], "additionalContext" as const].map((key) => PROJECT_FIELDS[key]);
}
