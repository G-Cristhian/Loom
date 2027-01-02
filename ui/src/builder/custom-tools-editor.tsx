import { useState } from "react";
import { S } from "../../../src/strings";
import {
  customToolErrors,
  HTTP_METHODS,
  MAX_CUSTOM_TOOLS,
  type CustomTool,
} from "../../../src/tools/custom-tool";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Textarea } from "../components/ui/textarea";
import { DeleteConfirmation } from "../delete-confirmation";
import { Field, Hint, NativeSelect } from "../shared";

const s = S.tools.custom;
export function absoluteToolPath(
  path: string,
  windows = navigator.platform.startsWith("Win"),
): boolean {
  return windows ? /^[\\/]|^[a-z]:[\\/]/i.test(path) : path.startsWith("/");
}

function ToolForm({
  initial,
  tools,
  onSave,
  onCancel,
}: {
  initial: CustomTool;
  tools: CustomTool[];
  onSave: (tool: CustomTool) => void;
  onCancel: () => void;
}) {
  const [draft, setTool] = useState(initial);
  const [argumentsText, setArgumentsText] = useState(
    initial.type === "script" ? initial.args.join("\n") : "",
  );
  const args = argumentsText.split("\n");
  while (args.at(-1) === "") args.pop();
  const tool = draft.type === "script" ? { ...draft, args } : draft;
  const errors = customToolErrors(
    tool,
    tools.filter(({ id }) => id !== initial.id),
    absoluteToolPath,
  );
  const error = (field: keyof typeof errors) => (errors[field] ? s.errors[field] : undefined);
  function type(value: CustomTool["type"]) {
    setArgumentsText("");
    const base = { id: tool.id, name: tool.name, description: tool.description };
    setTool(
      value === "http"
        ? { ...base, type: value, url: "", method: "GET", headers: [] }
        : value === "script"
          ? { ...base, type: value, path: "", args: [] }
          : { ...base, type: value, path: "" },
    );
  }
  return (
    <div className="form rounded-md border p-3" role="group" aria-label={s.edit}>
      <Field label={s.name} error={error("name")}>
        <Input
          value={tool.name}
          onChange={(event) => setTool({ ...tool, name: event.target.value })}
        />
      </Field>
      <Field label={s.description} hint={s.descriptionHint} error={error("description")}>
        <Textarea
          value={tool.description}
          onChange={(event) => setTool({ ...tool, description: event.target.value })}
        />
      </Field>
      <Field label={s.type}>
        <NativeSelect
          value={tool.type}
          onChange={(event) => type(event.target.value as CustomTool["type"])}
        >
          {(["http", "script", "file"] as const).map((value) => (
            <option key={value} value={value}>
              {s.types[value]}
            </option>
          ))}
        </NativeSelect>
      </Field>
      {tool.type === "http" ? (
        <>
          <Field label={s.url} error={error("url")}>
            <Input
              value={tool.url}
              onChange={(event) => setTool({ ...tool, url: event.target.value })}
            />
          </Field>
          <Field label={s.method}>
            <NativeSelect
              value={tool.method}
              onChange={(event) =>
                setTool({ ...tool, method: event.target.value as typeof tool.method })
              }
            >
              {HTTP_METHODS.map((method) => (
                <option key={method}>{method}</option>
              ))}
            </NativeSelect>
          </Field>
          <div role="group" aria-label={s.headers} className="form">
            <h4>{s.headers}</h4>
            <Hint>{s.headersHint}</Hint>
            {tool.headers.map((header, index) => (
              <div key={index} className="form rounded-md border p-3">
                <Field label={s.headerName}>
                  <Input
                    value={header.name}
                    onChange={(event) =>
                      setTool({
                        ...tool,
                        headers: tool.headers.map((entry, i) =>
                          i === index ? { ...entry, name: event.target.value } : entry,
                        ),
                      })
                    }
                  />
                </Field>
                <Field label={s.headerValue}>
                  <Input
                    value={header.value}
                    onChange={(event) =>
                      setTool({
                        ...tool,
                        headers: tool.headers.map((entry, i) =>
                          i === index ? { ...entry, value: event.target.value } : entry,
                        ),
                      })
                    }
                  />
                </Field>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setTool({ ...tool, headers: tool.headers.filter((_, i) => i !== index) })
                  }
                >
                  {s.removeHeader}
                </Button>
              </div>
            ))}
            {errors.headers && <Hint error>{s.errors.headers}</Hint>}
            <Button
              type="button"
              variant="outline"
              disabled={tool.headers.length >= 20}
              onClick={() =>
                setTool({ ...tool, headers: [...tool.headers, { name: "", value: "" }] })
              }
            >
              {s.addHeader}
            </Button>
          </div>
        </>
      ) : (
        <>
          <Field label={s.path} error={error("path")}>
            <Input
              value={tool.path}
              onChange={(event) => setTool({ ...tool, path: event.target.value })}
            />
          </Field>
          {tool.type === "script" && (
            <Field label={s.args} hint={s.argsHint} error={error("args")}>
              <Textarea
                value={argumentsText}
                onChange={(event) => setArgumentsText(event.target.value)}
              />
            </Field>
          )}
        </>
      )}
      <div className="button-row">
        <Button
          type="button"
          disabled={Object.keys(errors).length > 0}
          onClick={() => onSave({ ...tool, description: tool.description.trim() })}
        >
          {s.save}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          {s.cancel}
        </Button>
      </div>
    </div>
  );
}

export function CustomToolsEditor({
  tools,
  onChange,
}: {
  tools: CustomTool[];
  onChange: (tools: CustomTool[]) => void;
}) {
  const [editing, setEditing] = useState<CustomTool>();
  const [deleting, setDeleting] = useState<CustomTool>();
  return (
    <section className="form" aria-label={s.title}>
      <h3>{s.title}</h3>
      <p role="note" className="hint rounded-md border p-3">
        {s.warning}
      </p>
      <ul>
        {tools.map((tool) => (
          <li key={tool.id} className="tool-row">
            <div className="profile-tool-heading">
              <strong>{tool.name}</strong>
              <span>{s.types[tool.type]}</span>
            </div>
            <Hint className="profile-text">{tool.description}</Hint>
            <div className="button-row">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!!editing}
                onClick={() => setEditing(tool)}
              >
                {S.common.edit}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!!editing}
                onClick={() => setDeleting(tool)}
              >
                {S.common.delete}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <ToolForm
          key={editing.id}
          initial={editing}
          tools={tools}
          onCancel={() => setEditing(undefined)}
          onSave={(tool) => {
            onChange(
              tools.some(({ id }) => id === tool.id)
                ? tools.map((entry) => (entry.id === tool.id ? tool : entry))
                : [...tools, tool],
            );
            setEditing(undefined);
          }}
        />
      ) : (
        <Button
          type="button"
          variant="outline"
          disabled={tools.length >= MAX_CUSTOM_TOOLS}
          onClick={() =>
            setEditing({
              id: crypto.randomUUID(),
              name: "",
              description: "",
              type: "http",
              url: "",
              method: "GET",
              headers: [],
            })
          }
        >
          {s.add}
        </Button>
      )}
      {tools.length >= MAX_CUSTOM_TOOLS && <Hint>{s.limit}</Hint>}
      <DeleteConfirmation
        open={!!deleting}
        deleting={false}
        title={s.deleteTitle}
        description={s.deleteDescription}
        name={deleting?.name}
        confirmLabel={S.common.delete}
        cancelLabel={s.cancel}
        onClose={() => setDeleting(undefined)}
        onConfirm={() => {
          onChange(tools.filter(({ id }) => id !== deleting?.id));
          setDeleting(undefined);
        }}
      />
    </section>
  );
}
