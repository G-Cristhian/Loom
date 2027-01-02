import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { S } from "../../../src/strings";
import {
  detectImageType,
  imageBytes,
  IMAGE_EXTENSIONS,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_IMAGES_BYTES,
  type SessionAttachment,
  type SessionImageInput,
} from "../../../src/sessions/session-images";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "../components/ui/dialog";
import { request } from "../lib/bridge-request";

const imageUrl = (image: SessionImageInput) => `data:${image.type};base64,${image.data}`;

export function ImageAttachments({
  images,
  onChange,
  supported,
  disabled,
  hintId,
  reading,
  onReading,
  messageField,
  children,
}: {
  images: SessionImageInput[];
  onChange: (images: SessionImageInput[]) => void;
  supported: boolean;
  disabled: boolean;
  hintId: string;
  reading: boolean;
  messageField: RefObject<HTMLTextAreaElement | null>;
  onReading: (reading: boolean) => void;
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const attach = useRef<HTMLButtonElement>(null);
  const removes = useRef<(HTMLButtonElement | null)[]>([]);
  const nextFocus = useRef<number | null>(null);
  const previousCount = useRef(images.length);
  const reader = useRef<FileReader | null>(null);
  const mounted = useRef(true);
  const [errors, setErrors] = useState({ revision: 0, messages: [] as string[] });
  const clearErrors = () => setErrors((previous) => ({ ...previous, messages: [] }));
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reader.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (nextFocus.current !== null) {
      const target = images.length
        ? removes.current[nextFocus.current]
        : attach.current?.disabled
          ? messageField.current
          : attach.current;
      target?.focus();
      nextFocus.current = null;
    }
    if (!images.length && previousCount.current) clearErrors();
    previousCount.current = images.length;
  }, [images, messageField]);
  async function pick(files: File[]) {
    if (disabled || !supported || reading) return;
    onReading(true);
    const next = [...images];
    const problems = new Set<string>();
    let total = next.reduce((sum, image) => sum + imageBytes(image.data), 0);
    try {
      for (const file of files) {
        if (!mounted.current) return;
        if (file.size > MAX_IMAGE_BYTES) {
          problems.add(S.sessions.images.tooLarge);
          continue;
        }
        if (next.length >= MAX_IMAGES) {
          problems.add(S.sessions.images.tooMany);
          continue;
        }
        if (total + file.size > MAX_IMAGES_BYTES) {
          problems.add(S.sessions.images.totalTooLarge);
          continue;
        }
        try {
          const data = await new Promise<string>((resolve, reject) => {
            const current = new FileReader();
            reader.current = current;
            current.onload = () =>
              typeof current.result === "string"
                ? resolve(current.result.slice(current.result.indexOf(",") + 1))
                : reject();
            current.onerror = current.onabort = () => reject();
            current.readAsDataURL(file);
          });
          const header = Uint8Array.from(atob(data.slice(0, 16)), (character) =>
            character.charCodeAt(0),
          );
          const type = detectImageType(header);
          if (!type) {
            problems.add(S.sessions.images.wrongType(file.name));
            continue;
          }
          next.push({ name: file.name, type, data });
          total += file.size;
        } catch {
          problems.add(S.sessions.images.readError);
        }
      }
      if (mounted.current) {
        onChange(next);
        setErrors((previous) => ({ revision: previous.revision + 1, messages: [...problems] }));
      }
    } finally {
      reader.current = null;
      if (mounted.current) {
        onReading(false);
      }
    }
  }
  return (
    <div className="w-full space-y-2">
      <input
        ref={input}
        type="file"
        hidden
        aria-label={S.sessions.images.attach}
        accept={Object.keys(IMAGE_EXTENSIONS).join(",")}
        multiple
        disabled={disabled || !supported || reading}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          void pick(files);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={attach}
          type="button"
          variant="outline"
          disabled={disabled || !supported || reading}
          aria-describedby={!supported ? hintId : undefined}
          onClick={() => input.current?.click()}
        >
          {S.sessions.images.attach}
        </Button>
        {children}
      </div>
      {!supported && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {S.sessions.images.hint}
        </p>
      )}
      {!!images.length && (
        <div className="flex flex-wrap gap-2">
          {images.map((image, index) => (
            <div key={index} className="space-y-1">
              <img
                className="max-h-24 max-w-40 rounded object-contain"
                src={imageUrl(image)}
                alt={image.name}
              />
              <Button
                ref={(button) => {
                  removes.current[index] = button;
                }}
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled || reading}
                onClick={() => {
                  nextFocus.current = Math.min(index, images.length - 2);
                  clearErrors();
                  onChange(images.filter((_, item) => item !== index));
                }}
              >
                {S.sessions.images.remove(
                  image.name,
                  images.filter((item) => item.name === image.name).length > 1
                    ? index + 1
                    : undefined,
                )}
              </Button>
            </div>
          ))}
        </div>
      )}
      <div role="status" aria-live="polite">
        {errors.messages.map((error) => (
          <p key={`${errors.revision}-${error}`} className="text-sm text-destructive">
            {error}
          </p>
        ))}
      </div>
    </div>
  );
}

function SavedImage({
  sessionId,
  attachment,
}: {
  sessionId: string;
  attachment: SessionAttachment;
}) {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let cancelled = false;
    setUrl(undefined);
    setFailed(false);
    void request(() => window.loom.sessions.attachment(sessionId, attachment.file))
      .then((value) => {
        if (!cancelled) setUrl(value);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, attachment.file]);
  return (
    <>
      {failed && <p role="status">{S.sessions.images.loadError(attachment.name)}</p>}
      {!url && !failed && <p role="status">{S.sessions.images.loading}</p>}
      {url && (
        <>
          <button
            ref={button}
            type="button"
            aria-label={S.sessions.images.view(attachment.name)}
            className="rounded focus-visible:outline-2"
            onClick={() => setOpen(true)}
          >
            <img
              src={url}
              alt={attachment.name}
              className="max-h-24 max-w-40 rounded object-contain"
            />
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent
              aria-describedby={undefined}
              className="sm:max-w-4xl"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                button.current?.focus();
              }}
            >
              <DialogTitle className="break-words">{attachment.name}</DialogTitle>
              <img
                src={url}
                alt={attachment.name}
                className="max-h-[75vh] max-w-full justify-self-center object-contain"
              />
            </DialogContent>
          </Dialog>
        </>
      )}
    </>
  );
}
export function MessageImages({
  sessionId,
  attachments,
}: {
  sessionId: string;
  attachments: SessionAttachment[];
}) {
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {attachments.map((attachment) => (
        <SavedImage key={attachment.file} sessionId={sessionId} attachment={attachment} />
      ))}
    </div>
  );
}
