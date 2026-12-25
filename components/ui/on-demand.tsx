"use client";

/**
 * BOUNDARY (module 7, Shared UI): a part of a page whose code is fetched when it is first needed, not with the page. Two forms:
 * - `dialogOnDemand`: a dialog that closes itself when its code can't be fetched. Inputs: how to fetch it, and how to tell from its props that it
 *   is open. The person is told, its own `onClose` runs, and the next tap tries again;
 * - `panelOnDemand`: anything drawn in a place of its own, a dialog without that close included. Inputs: how to fetch it; the height to keep free
 *   meanwhile; `openWhen` for a dialog that is always on the page; `askTwice` to ask a second time straight away, as one lost request on a phone is
 *   common; `failedText` for a part whose place is small. Code that can't be fetched shows "Try again" in that one place.
 * A dialog whose code is still on its way after WAITING_SHOWN_MS shows the usual dialog with loading bars in it, so the tap is seen to have worked.
 * Outputs: a component with the part's own props, whose `warm()` fetches the code ahead of time. `warmWhenIdle` and `useWarm` do that for several.
 * Must not change:
 * - a failed fetch never throws, so it never takes the page, or a form open on it, down;
 * - closing the dialog that is still loading closes the part, exactly as its own Close does; the part never opens after that by itself;
 * - once fetched a part is drawn at once, and a dialog that has been opened stays on the page, as one written into the page does;
 * - never used for a part that has to work with no signal (worksheet, inspection, rework, photos, machines, Pause and Finish), or whose absence
 *   changes what a person may do.
 */
import { RotateCw } from "lucide-react";
import { type ComponentType, useEffect, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog as DialogFrame, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { isChunkLoadError } from "@/lib/chunk-reload";
import { savingData } from "@/lib/ready-pages";
import { cn } from "@/lib/utils";

export const NOT_FETCHED = "Couldn't open this. Check the connection, then try again.";
const NOT_FETCHED_ONLINE = "Couldn't open this. Try again, or reload the page: a newer version may be out.";
/** Long enough to finish reading and reach the button. */
const RELOAD_OFFER_MS = 20_000;

/**
 * Tells the person that a part's code couldn't be fetched. In a tab left open across a new release the old code is gone for good and only a reload
 * helps, so with a connection that is offered. Never reloads by itself: a form may be open.
 */
export function sayNotFetched(error: unknown): void {
  if (navigator.onLine === false || !isChunkLoadError(error)) { toast.error(NOT_FETCHED); return; }
  toast.error(NOT_FETCHED_ONLINE, { id: "code-not-fetched", description: "Save what you are working on first.", duration: RELOAD_OFFER_MS, action: { label: "Reload", onClick: () => window.location.reload() } });
}

const IDLE_TIMEOUT_MS = 10_000;
/** Browsers without requestIdleCallback (Safari). */
const NO_IDLE_DELAY_MS = 2_000;

/** A part that arrives sooner is simply shown: a frame that comes and goes at once would only flicker. */
export const WAITING_SHOWN_MS = 100;
/** On <body> while a part takes the place of its loading dialog, which is already on the screen: it doesn't fade in a second time (app/globals.css). */
const IN_PLACE = "data-dialog-in-place";
const IN_PLACE_MS = 1_000;

/** The usual dialog, with loading bars where the part will be. */
function DialogWaiting({ onClose }: { onClose: () => void }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), WAITING_SHOWN_MS);
    return () => clearTimeout(timer);
  }, []);
  useLayoutEffect(() => {
    if (!late) return;
    return () => {
      document.body.setAttribute(IN_PLACE, "");
      setTimeout(() => document.body.removeAttribute(IN_PLACE), IN_PLACE_MS);
    };
  }, [late]);
  if (!late) return null;
  return (
    <DialogFrame open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent aria-describedby={undefined} data-testid="dialog-waiting">
        <DialogTitle className="sr-only">Loading</DialogTitle>
        <div role="status" aria-busy="true" aria-label="Loading" className="space-y-5">
          <Skeleton className="h-7 w-1/2" />
          <Skeleton className="h-32 w-full" />
          <Skeleton className="h-10 w-1/3" />
        </div>
      </DialogContent>
    </DialogFrame>
  );
}

type Warmable = { warm: () => Promise<void> };
type OnDemand<P> = ComponentType<P> & Warmable;

/** One fetch for everyone who asks while it is on its way; a failed one is forgotten, so the next ask tries again. */
function codeOf<P>(load: () => Promise<ComponentType<P>>) {
  const code = {
    ready: null as ComponentType<P> | null,
    coming: null as Promise<void> | null,
    get(): Promise<void> {
      code.coming ??= load().then((component) => { code.ready = component; }).finally(() => { code.coming = null; });
      return code.coming;
    },
    warm: (): Promise<void> => (code.ready ? Promise.resolve() : code.get().catch(() => undefined)),
  };
  return code;
}

export function dialogOnDemand<P extends { onClose: () => void }>(load: () => Promise<ComponentType<P>>, isOpen: (props: P) => boolean): OnDemand<P> {
  const code = codeOf(load);

  function DialogOnDemand(props: P) {
    const [opened, setOpened] = useState(false);
    const [, drawn] = useState(0);
    const open = isOpen(props);
    const close = useRef(props.onClose);
    useEffect(() => { close.current = props.onClose; });
    useEffect(() => {
      if (!open) return;
      setOpened(true);
      if (code.ready) return;
      let here = true;
      code.get().then(
        () => { if (here) drawn((n) => n + 1); },
        (error) => { if (here) { sayNotFetched(error); close.current(); } },
      );
      return () => { here = false; };
    }, [open]);
    const Dialog = code.ready;
    if (!Dialog) return open ? <DialogWaiting onClose={props.onClose} /> : null;
    return opened ? <Dialog {...props} /> : null;
  }
  DialogOnDemand.warm = code.warm;
  return DialogOnDemand;
}

export function panelOnDemand<P extends object>(load: () => Promise<ComponentType<P>>, { height, openWhen, askTwice, failedText }: { height?: string; openWhen?: (props: P) => boolean; askTwice?: boolean; failedText?: string } = {}): OnDemand<P> {
  const code = codeOf(askTwice ? () => load().catch(load) : load);

  function PanelOnDemand(props: P) {
    const [opened, setOpened] = useState(false);
    const [failed, setFailed] = useState(false);
    const [, drawn] = useState(0);
    const wanted = !openWhen || opened || openWhen(props);
    useEffect(() => {
      if (!wanted) return;
      setOpened(true);
      if (code.ready || failed) return;
      let here = true;
      code.get().then(() => { if (here) drawn((n) => n + 1); }, (error) => { console.error(error); if (here) setFailed(true); });
      return () => { here = false; };
    }, [failed, wanted]);
    if (!wanted) return null;
    const Panel = code.ready;
    if (Panel) return <Panel {...props} />;
    if (failed && failedText) {
      return (
        <p className={cn("flex items-center justify-center text-sm text-muted-foreground", height)}>
          {failedText}
          <Button type="button" variant="ghost" size="icon" aria-label="Try again" onClick={() => setFailed(false)}><RotateCw className="size-4" /></Button>
        </p>
      );
    }
    if (failed) {
      return (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <span>This part couldn&apos;t be loaded. Check your connection and try again. If it still won&apos;t load, save what you can and reload the page.</span>
          <Button type="button" variant="outline" size="sm" onClick={() => setFailed(false)}>Try again</Button>
        </div>
      );
    }
    if (openWhen) {
      const onClose = (props as { onClose?: unknown }).onClose;
      return openWhen(props) && typeof onClose === "function" ? <DialogWaiting onClose={onClose as () => void} /> : null;
    }
    return height ? <div aria-hidden className={height} /> : null;
  }
  PanelOnDemand.warm = code.warm;
  return PanelOnDemand;
}

/** Fetches these parts' code once the page has loaded, the device is online and the browser is idle, so that the first tap doesn't wait. Never on a device set to save data: there the tap fetches it. A failure is ignored: the first tap fetches it. Returns the effect's cleanup. */
export function warmWhenIdle(parts: ReadonlyArray<Warmable>): () => void {
  let cancel: () => void = () => undefined;
  const warm = () => { if (navigator.onLine && !savingData()) for (const part of parts) void part.warm(); };
  const arm = () => {
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: IDLE_TIMEOUT_MS });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(warm, NO_IDLE_DELAY_MS);
      cancel = () => window.clearTimeout(id);
    }
  };
  if (document.readyState === "complete") arm();
  else {
    window.addEventListener("load", arm, { once: true });
    cancel = () => window.removeEventListener("load", arm);
  }
  return () => cancel();
}

/** warmWhenIdle, from the moment the list is in. */
export function useWarm(when: boolean, parts: ReadonlyArray<Warmable>): void {
  useEffect(() => (when ? warmWhenIdle(parts) : undefined), [parts, when]);
}
