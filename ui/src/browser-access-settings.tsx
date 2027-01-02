import { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import type { BrowserAccessStatus } from "../../src/bridge";
import { S } from "../../src/strings";
import { Switch } from "./components/ui/switch";
import { Button } from "./components/ui/button";
import { ConfirmDialog } from "./delete-confirmation";
import { Hint, ProfileCard } from "./shared";
import { request } from "./lib/bridge-request";

const text = S.browserAccess;

export function BrowserAccessSettings() {
  const [status, setStatus] = useState<BrowserAccessStatus>();
  const previousStatus = useRef<BrowserAccessStatus | undefined>(undefined);
  function updateStatus(value: BrowserAccessStatus) {
    const previous = previousStatus.current;
    if (
      !value.enabled ||
      (previous &&
        (previous.network !== value.network ||
          previous.port !== value.port ||
          JSON.stringify(previous.urls) !== JSON.stringify(value.urls)))
    )
      setLink(undefined);
    if (!value.enabled) setPasscode(null);
    previousStatus.current = value;
    setStatus(value);
  }
  const [link, setLink] = useState<{ link: string; expiresAt: number }>();
  const [now, setNow] = useState(Date.now());
  const [passcode, setPasscode] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void request(() => window.loom.browserAccess.get())
      .then((value) => {
        if (active) updateStatus(value);
      })
      .catch(() => {
        if (active) setError(text.error);
      });
    const unsubscribe = window.loom.browserAccess.onChanged((value) => {
      updateStatus(value);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (!link) return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time >= link.expiresAt) setLink(undefined);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [link]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch {
      setError(text.error);
    } finally {
      setBusy(false);
    }
  }
  const seconds = link ? Math.max(0, Math.ceil((link.expiresAt - now) / 1000)) : 0;
  let svg = "";
  if (link && seconds > 0) {
    const qr = qrcode(0, "M");
    qr.addData(link.link);
    qr.make();
    svg = qr.createSvgTag({ cellSize: 4, margin: 16 });
  }
  return (
    <ProfileCard title={text.title}>
      <label className="flex items-center gap-2">
        <Switch
          checked={status?.enabled ?? false}
          disabled={!status || busy}
          onChange={(event) =>
            void run(async () => {
              const value = await request(() =>
                window.loom.browserAccess.set({ enabled: event.target.checked }),
              );
              updateStatus(value);
            })
          }
        />
        {text.allow}
      </label>
      <Hint>{text.help}</Hint>
      {status?.error && <Hint error>{status.error}</Hint>}
      {error && <Hint error>{error}</Hint>}
      {status?.enabled && (
        <div className="form">
          <label>
            <input
              type="radio"
              name="browser-network"
              checked={status.network === "local"}
              disabled={busy}
              onChange={() =>
                void run(async () =>
                  updateStatus(
                    await request(() => window.loom.browserAccess.set({ network: "local" })),
                  ),
                )
              }
            />{" "}
            {text.local}
          </label>
          <label>
            <input
              type="radio"
              name="browser-network"
              checked={status.network === "lan"}
              disabled={busy}
              onChange={() =>
                void run(async () =>
                  updateStatus(
                    await request(() => window.loom.browserAccess.set({ network: "lan" })),
                  ),
                )
              }
            />{" "}
            {text.lan}
          </label>
          {status.network === "lan" && <Hint>{text.warning}</Hint>}
          {status.urls.map((url) => (
            <p className="select-text break-all" key={url}>
              {url}
            </p>
          ))}
          <Button
            className="self-start"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setLink(await request(() => window.loom.browserAccess.createLink()));
                setNow(Date.now());
              })
            }
          >
            {text.createLink}
          </Button>
          {link && seconds > 0 && (
            <div className="form">
              <p className="select-text break-all">{link.link}</p>
              <Button
                variant="outline"
                className="self-start"
                onClick={() => void navigator.clipboard.writeText(link.link)}
              >
                {text.copy}
              </Button>
              <div
                aria-label={text.createLink}
                role="img"
                style={{ colorScheme: "light" }}
                className="self-start bg-white p-2"
                dangerouslySetInnerHTML={{ __html: svg }}
              />
              <Hint>{text.expires}</Hint>
              <Hint>
                {text.remaining(
                  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`,
                )}
              </Hint>
            </div>
          )}
          <div className="button-row">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                if (passcode !== null) setPasscode(null);
                else
                  void run(async () =>
                    setPasscode(await request(() => window.loom.browserAccess.revealPasscode())),
                  );
              }}
            >
              {passcode !== null ? text.hidePasscode : text.showPasscode}
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(true)}>
              {text.newPasscode}
            </Button>
          </div>
          {passcode !== null && (
            <div className="button-row">
              <span className="select-text">{passcode}</span>
              <Button
                variant="outline"
                onClick={() => void navigator.clipboard.writeText(passcode)}
              >
                {text.copy}
              </Button>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        title={text.confirmTitle}
        description={text.confirmDescription}
        confirmLabel={text.newPasscode}
        cancelLabel={text.cancel}
        busy={busy}
        onClose={() => setConfirm(false)}
        onConfirm={() =>
          void run(async () => {
            updateStatus(await request(() => window.loom.browserAccess.newPasscode()));
            setPasscode(null);
            setLink(undefined);
            setConfirm(false);
          })
        }
      />
    </ProfileCard>
  );
}
