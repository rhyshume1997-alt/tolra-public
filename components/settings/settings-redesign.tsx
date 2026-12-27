"use client";
/** Live settings navigation and presentation. Panel controls, writes and Document Designs are rendered by the route. */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { PageHeader, Tabs, premiumTokens } from "@/components/ui/premium";

import styles from "./settings-redesign.module.css";

const JUMPS = [
  { value: "setup-company", label: "Company" },
  { value: "setup-breaks", label: "Working hours" },
  { value: "setup-email", label: "Email templates" },
];

export function SettingsRedesign({ productName, company, documentDesigns, panels }: {
  productName: string;
  company: ReactNode;
  documentDesigns: ReactNode;
  panels: ReactNode;
}) {
  const [jump, setJump] = useState(JUMPS[0].value);
  // A click during the initial company read must still land on its section once mounted.
  const pending = useRef<string | null>(null);
  const mounted = panels != null;
  useLayoutEffect(() => {
    if (mounted && pending.current) {
      alignSection(pending.current);
      pending.current = null;
    }
  }, [mounted]);
  function jumpTo(value: string) {
    setJump(value);
    pending.current = !mounted && value !== "setup-company" ? value : null;
    if (!pending.current) alignSection(value);
  }
  function alignSection(value: string) {
    const target = document.getElementById(value);
    if (!target) return;
    // Smooth scrolling stops short when offscreen controls acquire their actual heights.
    // Align once more after layout, before an editor at the end of the page expands.
    const align = () => target.scrollIntoView({ block: "start", behavior: "instant" });
    align();
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (target.isConnected && target.getBoundingClientRect().top >= window.innerHeight) align();
    }));
  }
  return (
    <div className={styles.screen} data-testid="settings-v2">
      <PageHeader title="Settings" description={`Company-wide settings for ${productName}. Only admins can change them.`} />
      {/* Same three targets as before; selecting one scrolls to its section, nothing is hidden or reordered. */}
      <div className={premiumTokens}>
        <Tabs label="Jump to settings" value={jump} tabs={JUMPS} onChange={jumpTo} />
      </div>
      <div className={`${premiumTokens} ${styles.panels}`}>{company}</div>
      {documentDesigns}
      <div className={`${premiumTokens} ${styles.panels}`}>{panels}</div>
    </div>
  );
}
