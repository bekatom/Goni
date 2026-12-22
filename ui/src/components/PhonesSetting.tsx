import { Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { commands, type PairingQr } from "@/bindings";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { StatusDot } from "@/components/StatusDot";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { PairedPhone } from "@/lib/types";
import { errorMessage } from "@/lib/utils";
import { whenText } from "@/lib/where";
import { usePhones } from "@/state/phones";

/** Settings → Phones: whether phones may connect, which ones, and adding one. */
export function PhonesSetting() {
  const state = usePhones((s) => s.state);
  const set = usePhones((s) => s.set);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<PairedPhone | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(on: boolean, keepAwake: boolean) {
    setBusy(true);
    await set(on, keepAwake);
    setBusy(false);
  }

  return (
    <section className="mt-8">
      <h2 className="text-[13px] font-semibold">Phones</h2>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        Use Goni from your phone while this Mac is on and on the same network. The connection is encrypted. A
        phone can message your agents and approve what they ask for, so add only your own.
      </p>
      <label className="mt-3 flex items-start gap-2 text-[13px]">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={state?.on ?? false}
          disabled={state === null || busy}
          onChange={(e) => state && void change(e.target.checked, state.keepAwake)}
        />
        <span>Let my phones connect</span>
      </label>
      {state?.on && (
        <label className="mt-2 flex items-start gap-2 text-[13px]">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={state.keepAwake}
            disabled={busy}
            onChange={(e) => void change(true, e.target.checked)}
          />
          <span>
            Keep this Mac awake for them while it is plugged in
            <span className="block text-muted-foreground">Closing the lid can still put it to sleep.</span>
          </span>
        </label>
      )}
      {state?.error && (
        <p role="alert" className="mt-3 text-[13px] text-destructive">
          {state.error}
        </p>
      )}
      {state && state.phones.length > 0 && (
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
          {state.phones.map((phone) => (
            <li key={phone.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
              <Smartphone className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{phone.name}</span>
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  {phone.connected ? (
                    <>
                      <StatusDot tone="ok" label="Connected" /> Connected
                    </>
                  ) : (
                    `Last connected ${whenText(phone.lastSeenAt)}`
                  )}
                </span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove ${phone.name}`}
                onClick={() => setRemoving(phone)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {state?.on && !state.error && (
        <Button variant="secondary" size="sm" className="mt-3" onClick={() => setAdding(true)}>
          Add phone
        </Button>
      )}
      {adding && <AddPhoneDialog onClose={() => setAdding(false)} />}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          description="It is cut off at once and can't connect again until you add it again."
          action="Remove"
          onConfirm={() => usePhones.getState().remove(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}
    </section>
  );
}

/** Shows a code to scan until a phone scans it or I close the dialog. */
function AddPhoneDialog({ onClose }: { onClose: () => void }) {
  const asking = usePhones((s) => s.state?.asking ?? null);
  const [round, setRound] = useState(1);

  // The phone is there: `PhoneAsksDialog` takes over.
  useEffect(() => {
    if (asking) onClose();
  }, [asking, onClose]);

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Add phone"
      description="Open Goni on your phone and scan this code. Don't share a picture of it."
    >
      <PairingCode key={round} onAgain={() => setRound(round + 1)} />
      <div className="mt-4 flex justify-end">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </Dialog>
  );
}

/** One code, and the time it has left. */
function PairingCode({ onAgain }: { onAgain: () => void }) {
  const [code, setCode] = useState<PairingQr | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    let closed = false;
    let id: string | null = null;
    // No code works once it is off the screen, also one that arrives late.
    const cancel = () => {
      if (id) void commands.cancelPairing(id).catch(() => {});
    };
    commands.pairPhone().then(
      (next) => {
        id = next.id;
        if (closed) return cancel();
        setCode(next);
        setLeft(secondsTo(next.until));
      },
      (e: unknown) => setError(errorMessage(e)),
    );
    return () => {
      closed = true;
      cancel();
    };
  }, []);

  useEffect(() => {
    if (!code) return;
    const timer = setInterval(() => setLeft(secondsTo(code.until)), 1000);
    return () => clearInterval(timer);
  }, [code]);

  if (error || (code && left === 0)) {
    return (
      <div className="flex items-center justify-between gap-3 text-[13px]">
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : (
          <p className="text-muted-foreground">This code has run out.</p>
        )}
        <Button size="sm" onClick={onAgain}>
          New code
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-3">
      {code ? (
        <img
          src={`data:image/svg+xml;base64,${btoa(code.svg)}`}
          alt="Pairing code"
          className="size-60 rounded-lg border border-border bg-white"
        />
      ) : (
        <div className="size-60 rounded-lg border border-border" />
      )}
      <p className="text-[13px] tabular-nums text-muted-foreground">
        Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
      </p>
    </div>
  );
}

const secondsTo = (until: number) => Math.max(0, Math.ceil((until - Date.now()) / 1000));

/** Asks me about a phone that scanned the code, wherever I am in Goni. Closing it means no. */
export function PhoneAsksDialog() {
  const asking = usePhones((s) => s.state?.asking ?? null);
  const answer = usePhones((s) => s.answer);
  if (!asking) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && void answer(asking.id, false)}
      title={`Add "${asking.name}"?`}
      description="This phone scanned your code. Once added, it can read your chats, message your agents and approve what they ask for. Add it only if it is yours."
    >
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={() => void answer(asking.id, false)}>
          Don't add
        </Button>
        <Button onClick={() => void answer(asking.id, true)}>Add phone</Button>
      </div>
    </Dialog>
  );
}
