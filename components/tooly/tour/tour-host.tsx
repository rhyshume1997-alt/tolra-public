"use client";

/**
 * BOUNDARY (Tooly, scripted tours): decides whether the tour is wanted on this page load, and only then downloads it (admin-tour.tsx, with its
 * steps, notes and pictures). Most visits never show it. Mounted once by the shell.
 * Inputs: `envOn` (the server flag as a boolean), the signed-in person and view (lib/use-user), the saved "done" flag (lib/auth/tour-flag), a tour
 * that was running before the Settings page reloaded (tour-resume.ts). Outputs: the tour, or nothing; and the offer of a replay (tour-replay.ts)
 * until the tour itself is here to make it.
 * Must not change: the same rules as the tour's own (tour-switch.ts): off with the emergency switch, never for a viewer, by itself only until the
 * person has seen it once. It holds no words of the tour and never clicks anything. A download that fails shows nothing and offers the
 * replay again; only a person who asked for the tour is told.
 */
import { type ComponentType, useEffect, useState } from "react";

import { setTourReplayHost } from "@/components/tooly/tour/tour-replay";
import { type TourResume, readTourResume, writeTourResume } from "@/components/tooly/tour/tour-resume";
import { toolyTourEnabledFor } from "@/components/tooly/tour/tour-switch";
import { sayNotFetched } from "@/components/ui/on-demand";
import { isTourDone } from "@/lib/auth/tour-flag";
import { useUser } from "@/lib/use-user";

type Tour = ComponentType<{ envOn: boolean; resume?: TourResume | null }>;
const loadTour = (): Promise<Tour> => import("@/components/tooly/tour/admin-tour").then((module) => module.AdminTour);

export function AdminTour({ envOn, load = loadTour }: { envOn: boolean; load?: () => Promise<Tour> }) {
  const { user, activeRole } = useUser();
  /** Read once: it may only be used by the page load that follows the Settings page's own reload. */
  const [resume, setResume] = useState(() => readTourResume());
  const [Loaded, setLoaded] = useState<Tour | null>(null);
  const [failed, setFailed] = useState(false);

  const enabled = toolyTourEnabledFor({ envOn, role: activeRole });
  const seen = !user || isTourDone(user.id, user.user_metadata);
  const askedFor = Boolean(resume?.replay);
  const wanted = enabled && !failed && (!seen || Boolean(user && resume?.replay));

  useEffect(() => {
    if (!wanted || Loaded) return;
    let active = true;
    load().then((tour) => { if (active) setLoaded(() => tour); }, (error) => { if (active) { if (askedFor) sayNotFetched(error); setFailed(true); setResume(null); } });
    return () => { active = false; };
  }, [wanted, askedFor, Loaded, load]);

  // A step saved by a tour that is no longer running is not picked up by a later one.
  useEffect(() => { if (user && seen && !resume && !Loaded) writeTourResume(null); }, [user, seen, resume, Loaded]);

  const offerReplay = enabled && !wanted && !Loaded;
  useEffect(() => {
    if (!offerReplay) return;
    setTourReplayHost(() => { setFailed(false); setResume({ index: 0, replay: true }); });
    return () => setTourReplayHost(null);
  }, [offerReplay]);

  return Loaded ? <Loaded envOn={envOn} resume={resume} /> : null;
}
