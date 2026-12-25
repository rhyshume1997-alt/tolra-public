"use client";

/**
 * BOUNDARY (module 7, Shared UI): room kept for a part of a page that is still being read, so what is under it doesn't move when it arrives.
 * Inputs: the place's own name, whether it is still waited for, whether it could not be read, the room to keep on a first visit (`usual`), and
 * the part itself. Outputs: the part in a plain box; while it is waited for the box is as tall as the part was last time on this device,
 * or as it was a moment ago when it is waited for again on the same visit.
 * Must not change: only the height in pixels is kept, never a word or a figure, for one person in one company and one width of the window
 * (anybody else's is dropped, not used); the room is never taller than the screen, never cuts anything off and goes as soon as the waiting
 * ends; and nothing waits for it: the part draws whatever it has, a message or an error included, at once.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import { viewOwner } from "@/lib/kept-view";
import { useUser } from "@/lib/use-user";

export const ROOMS_KEY = "tolra.rooms";
/** `usual` for a list that is normally longer than the screen. */
export const A_SCREENFUL = 10_000;

type Rooms = { owner: string; width: number; rooms: Record<string, number> };

function keptRooms(owner: string): Rooms {
  const none = { owner, width: window.innerWidth, rooms: {} };
  try {
    const kept = JSON.parse(window.localStorage.getItem(ROOMS_KEY) ?? "null") as Rooms | null;
    return kept?.owner === owner && kept.width === none.width && kept.rooms ? kept : none;
  } catch {
    return none;
  }
}

/** The room last used at `place`, or `usual`; never more than the screen, as what lies beyond it can't be seen to move. */
export function roomFor(owner: string | null, place: string, usual: number): number {
  if (typeof window === "undefined") return 0;
  const last = owner ? keptRooms(owner).rooms[place] : undefined;
  return Math.min(typeof last === "number" ? last : usual, window.innerHeight);
}

export function keepRoom(owner: string | null, place: string, height: number): void {
  if (!owner) return;
  const kept = keptRooms(owner);
  if (kept.rooms[place] === height) return;
  try {
    window.localStorage.setItem(ROOMS_KEY, JSON.stringify({ ...kept, rooms: { ...kept.rooms, [place]: height } }));
  } catch { /* storage blocked: the usual room is kept next time */ }
}

export function HeldRoom({ place, waiting, failed = false, usual = 0, className, filler, children }: {
  place: string; waiting: boolean; failed?: boolean; usual?: number; className?: string; /** Drawn only while room is kept, for a part that draws nothing of its own meanwhile. */ filler?: ReactNode; children?: ReactNode;
}) {
  const { profile } = useUser();
  const owner = viewOwner(profile);
  const box = useRef<HTMLDivElement>(null);
  const [first] = useState(() => roomFor(owner, place, usual));
  /** The part's height as last measured on this visit. A ref: a new measure is for the next wait, and must not draw the part again. */
  const measured = useRef<number | null>(null);
  useEffect(() => {
    if (waiting || failed) return;
    // Measured once the browser has laid the page out anyway.
    const frame = window.requestAnimationFrame(() => {
      if (!box.current) return;
      const height = box.current.offsetHeight;
      keepRoom(owner, place, height);
      measured.current = Math.min(height, window.innerHeight);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [waiting, failed, owner, place]);
  const room = measured.current ?? first;
  const held = waiting && room > 0;
  return <div ref={box} data-room={place} className={held ? className : `empty:hidden ${className ?? ""}`} style={held ? { minHeight: room } : undefined}>{held ? filler : null}{children}</div>;
}
