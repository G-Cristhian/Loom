import type { ReactElement, Ref } from "react";
import type { ProjectField } from "../../src/projects/project.js";
import { S } from "../../src/strings";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";
import { Field, NativeSelect } from "./shared";

export function ProjectFieldInput({
  field,
  value,
  onChange,
  inputRef,
  error,
  placeholder,
}: {
  field: ProjectField;
  value: string;
  onChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
  error?: string | null;
  placeholder?: string;
}) {
  const props = {
    value,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    required: field.required,
    "aria-required": field.required,
    readOnly: field.key === "localPath" && !!window.loom?.isWebBrowser,
  };
  let input: ReactElement;
  switch (field.kind) {
    case "multiline":
      input = (
        <Textarea {...props} placeholder={placeholder} maxLength={field.maxLength} rows={4} />
      );
      break;
    case "select":
      input = (
        <NativeSelect {...props}>
          <option value="">{S.projects.optional}</option>
          {Object.entries(field.options ?? {}).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      );
      break;
    case "text":
    case "date":
      input = (
        <Input
          {...props}
          placeholder={placeholder}
          type={field.kind}
          maxLength={field.maxLength}
          ref={inputRef}
        />
      );
      break;
  }
  return (
    <Field
      label={field.label}
      hint={
        field.key === "localPath" && window.loom?.isWebBrowser
          ? S.browserAccess.desktopOnly
          : undefined
      }
      error={error}
    >
      {input}
    </Field>
  );
}
