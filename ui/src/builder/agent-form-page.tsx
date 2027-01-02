import { useId, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  Bot,
  Brain,
  Check,
  ChevronDown,
  FileText,
  FlaskConical,
  Library,
  ListChecks,
  ShieldCheck,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { ToggleGroup } from "radix-ui";
import { AGENT_COLORS, AGENT_ICONS } from "../../../src/agents/agent-data.js";
import { createAgentDraft, type AgentDraft } from "../../../src/agents/agent.js";
import { versionEqual } from "../../../src/agents/agent-versions.js";
import { S } from "../../../src/strings";
import { AGENT_ICON_COMPONENTS, AgentCard } from "../agent-card";
import { Badge } from "../components/ui/badge";
import { Card } from "../components/ui/card";
import { Breadcrumb } from "../shared";
import { AgentFormSection, EDIT_SECTIONS, type EditSection } from "./agent-form-section";
import { coverFor } from "../../../src/agents/agent-covers.js";
import { CoverPicker } from "./cover-picker";
import { FormHeader } from "./form-header";
import type { AgentForm } from "./use-agent-form";

type Section = EditSection | "preview";
const ICONS: Record<Section, LucideIcon> = {
  identity: Bot,
  harness: FileText,
  memory: Brain,
  skills: ListChecks,
  tools: Wrench,
  helpers: Users,
  guardrails: ShieldCheck,
  knowledge: Library,
  preview: FlaskConical,
};
const defaults = createAgentDraft();

function toolCount({ custom, github, canvas, files, web, terminal }: AgentDraft["tools"]): number {
  return (
    [github, canvas, files, web].filter((tool) => tool.enabled).length +
    (terminal.permission === "none" ? 0 : 1) +
    custom.length
  );
}

export function useFormSections(draft: AgentDraft) {
  const [open, setOpen] = useState<Record<Section, boolean>>(() => ({
    identity: true,
    harness: true,
    preview: false,
    skills: draft.skills.length > 0,
    helpers: !!draft.helpers?.agentIds.length,
    guardrails: !!draft.guardrails?.length,
    knowledge: true,
    memory: !versionEqual(draft.memory, defaults.memory),
    tools: !versionEqual(draft.tools, defaults.tools),
  }));
  const elements = useRef<Partial<Record<Section, HTMLElement | null>>>({});
  return {
    open,
    elements,
    toggle: (id: Section) => setOpen((current) => ({ ...current, [id]: !current[id] })),
    show: (id: Section) => {
      flushSync(() => setOpen((current) => ({ ...current, [id]: true })));
      elements.current[id]?.scrollIntoView({ block: "start" });
      elements.current[id]?.focus({ preventScroll: true });
    },
  };
}

function FormSection({
  id,
  sections,
  badge,
  fixed = false,
  children,
}: {
  id: Section;
  sections: ReturnType<typeof useFormSections>;
  badge?: string;
  fixed?: boolean;
  children: ReactNode;
}) {
  const baseId = useId();
  const Icon = ICONS[id];
  const open = fixed || sections.open[id];
  const title = id === "knowledge" ? S.knowledgeBase.title : S.builder.sections[id];
  return (
    <section
      ref={(element) => {
        sections.elements.current[id] = element;
      }}
      aria-labelledby={`${baseId}-title`}
      tabIndex={-1}
      className="form-section"
    >
      <Card className="panel">
        <div className="section-head">
          <Icon aria-hidden="true" />
          <h2 id={`${baseId}-title`}>
            {fixed ? (
              title
            ) : (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={`${baseId}-body`}
                onClick={() => sections.toggle(id)}
              >
                {title}
              </button>
            )}
          </h2>
          {badge && <Badge>{badge}</Badge>}
          {!fixed && <ChevronDown aria-hidden="true" className="section-chevron" />}
        </div>
        <div id={`${baseId}-body`} className="form" hidden={!open}>
          {children}
        </div>
      </Card>
    </section>
  );
}

function Appearance({ form }: { form: AgentForm }) {
  const {
    draft: { identity },
    patch,
  } = form;
  const text = S.identity;
  return (
    <Card className="panel">
      <h2>{text.appearance}</h2>
      <div className="appearance-row">
        <span>{text.color}</span>
        <ToggleGroup.Root
          type="single"
          value={identity.color}
          aria-label={text.color}
          className="color-options"
          onValueChange={(value) => {
            const color = AGENT_COLORS.find((item) => item === value);
            if (color) patch("identity", { color });
          }}
        >
          {AGENT_COLORS.map((color) => (
            <ToggleGroup.Item
              key={color}
              value={color}
              data-color={color}
              aria-label={text.colors[color]}
              title={text.colors[color]}
            >
              {identity.color === color && <Check aria-hidden="true" />}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
      </div>
      <div className="appearance-row">
        <span>{text.icon}</span>
        <ToggleGroup.Root
          type="single"
          value={identity.icon}
          aria-label={text.icon}
          className="icon-options"
          onValueChange={(value) => {
            const icon = AGENT_ICONS.find((item) => item === value);
            if (icon) patch("identity", { icon });
          }}
        >
          {AGENT_ICONS.map((icon) => {
            const Icon = AGENT_ICON_COMPONENTS[icon];
            return (
              <ToggleGroup.Item
                key={icon}
                value={icon}
                aria-label={text.icons[icon]}
                title={text.icons[icon]}
              >
                <Icon aria-hidden="true" />
              </ToggleGroup.Item>
            );
          })}
        </ToggleGroup.Root>
      </div>
      <CoverPicker
        cover={identity.cover}
        autoCover={coverFor({ ...identity, cover: "" })}
        autoLabel={text.autoCover}
        hint={text.coverHint}
        onChange={(cover) => patch("identity", { cover })}
      />
    </Card>
  );
}

export function AgentFormPage({
  form,
  sections,
  title,
  crumb,
  saveLabel,
  roles,
  knowledge = false,
  onExit,
  actions,
  notice,
  preview,
}: {
  form: AgentForm;
  sections: ReturnType<typeof useFormSections>;
  title: string;
  crumb: string;
  saveLabel: string;
  roles?: string[];
  knowledge?: boolean;
  onExit: () => void;
  actions?: ReactNode;
  notice?: ReactNode;
  preview?: ReactNode;
}) {
  const { draft } = form;
  const tools = toolCount(draft.tools);
  const badges: Partial<Record<Section, string>> = {
    memory: draft.memory.enabled ? S.memory.on : S.memory.offBadge,
    skills: draft.skills.length ? String(draft.skills.length) : undefined,
    tools: tools ? String(tools) : undefined,
    helpers: draft.helpers?.agentIds.length ? String(draft.helpers.agentIds.length) : undefined,
    guardrails: draft.guardrails?.length ? String(draft.guardrails.length) : undefined,
  };
  return (
    <div className="builder">
      <Breadcrumb name={crumb} href="#/agents" label={S.profile.agents} />
      {notice}
      <FormHeader
        title={title}
        saveLabel={saveLabel}
        saving={form.saving}
        error={form.saveError || form.rawError}
        onSave={form.save}
        onCancel={onExit}
      >
        {actions}
      </FormHeader>
      <div className="agent-form">
        <div className="agent-form-main">
          {EDIT_SECTIONS.map((id) => (
            <FormSection
              key={id}
              id={id}
              sections={sections}
              badge={badges[id]}
              fixed={id === "identity" || id === "harness"}
            >
              <AgentFormSection id={id} form={form} roles={roles} />
            </FormSection>
          ))}
          {knowledge && (
            <FormSection id="knowledge" sections={sections}>
              <AgentFormSection id="knowledge" form={form} />
            </FormSection>
          )}
          {preview && (
            <FormSection id="preview" sections={sections}>
              {preview}
            </FormSection>
          )}
        </div>
        <div className="agent-form-side">
          <Card className="panel" aria-hidden="true">
            <p className="panel-title">{S.identity.preview}</p>
            <AgentCard
              agent={{
                backend: draft.backend,
                identity: {
                  ...draft.identity,
                  name: draft.identity.name.trim() || S.identity.previewName,
                },
              }}
            />
          </Card>
          <Appearance form={form} />
        </div>
      </div>
    </div>
  );
}
