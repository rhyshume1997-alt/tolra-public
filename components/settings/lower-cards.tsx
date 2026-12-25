"use client";

/**
 * BOUNDARY (Settings): the big cards far down the page, whose code comes after the page's own, so the company details can be used sooner.
 * Inputs: none. Outputs: the cards, each in a box that keeps some height free meanwhile. Must not change: a card that can't be fetched says so
 * in its own place with "Try again"; the other cards, and what is typed in them, stay as they are. Each card still reads and saves for itself.
 */
import { panelOnDemand } from "@/components/ui/on-demand";

export const WorksheetBuilderCard = panelOnDemand(() => import("@/components/worksheet-builder/worksheet-builder-card").then((m) => m.WorksheetBuilderCard), { height: "h-64" });
export const EmailSchedulesCard = panelOnDemand(() => import("@/components/email-schedules/settings-card").then((m) => m.EmailSchedulesCard), { height: "h-96" });
export const EmailTemplatesCard = panelOnDemand(() => import("@/components/email/email-templates-card").then((m) => m.EmailTemplatesCard), { height: "h-96" });
