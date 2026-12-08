/**
 * Computed-colour accessibility audit (WCAG 2.2 contrast), run inside the page by tests/e2e/contrast-audit.spec.ts.
 * Inputs: a Playwright page already showing a screen. Output: violations (text under 4.5:1, large text under 3:1, text-field boundaries under 3:1,
 * focus indicators under 3:1) and "cannot compute" notes (a gradient or image behind the text). Disabled controls are exempt (WCAG 1.4.3).
 * Must not change: it reads the DOM only; it never relaxes a ratio. The foreground is composed over the real effective background
 * (alpha, ancestor walk, element opacity), not guessed from class names.
 */
import type { Page } from "@playwright/test";

export type ContrastFinding = { kind: "text" | "boundary" | "focus" | "size"; selector: string; text: string; fg: string; bg: string; ratio: number; need: number; size: number; weight: number };
export type ContrastResult = { checked: number; violations: ContrastFinding[]; cannotCompute: Array<{ selector: string; text: string; why: string }> };

export async function auditContrast(page: Page): Promise<ContrastResult> {
  // Let finished-in-a-moment transitions settle (a field's border colour, a dialog opening); endless animations (spinners, shimmer) are left running.
  await page.evaluate(async () => { await Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))); });
  return page.evaluate(() => {
    type RGBA = [number, number, number, number];
    // Any CSS colour syntax Chrome computes (rgb, oklch, color-mix, color(srgb ...)) is read back through a canvas as sRGB 8-bit.
    const cvs = document.createElement("canvas"); cvs.width = cvs.height = 1;
    const g = cvs.getContext("2d", { willReadFrequently: true })!;
    const cache = new Map<string, RGBA>();
    const parse = (s: string): RGBA => {
      const hit = cache.get(s); if (hit) return hit;
      g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = s; g.fillRect(0, 0, 1, 1);
      const d = g.getImageData(0, 0, 1, 1).data;
      const out: RGBA = s === "transparent" || d[3] === 0 ? [0, 0, 0, 0] : [d[0], d[1], d[2], d[3] / 255];
      cache.set(s, out); return out;
    };
    const over = (top: RGBA, bottom: RGBA): RGBA => {
      const a = top[3] + bottom[3] * (1 - top[3]);
      if (a === 0) return [0, 0, 0, 0];
      return [0, 1, 2].map((i) => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a) as RGBA;
    };
    const ch = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const lum = (c: RGBA) => 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
    const ratio = (a: RGBA, b: RGBA) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
    const css = (c: RGBA) => `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])}${c[3] < 1 ? "," + c[3].toFixed(2) : ""})`;
    const sel = (el: Element) => {
      const parts: string[] = [];
      let n: Element | null = el;
      for (let i = 0; n && i < 3 && n !== document.body; i++, n = n.parentElement) {
        const id = n.getAttribute("data-testid") ? `[data-testid=${n.getAttribute("data-testid")}]` : "";
        const cls = typeof n.className === "string" ? n.className.split(/\s+/).filter((c) => c && !/^(\w+:)?(p|m|px|py|gap|space|min|max|w|h)-/.test(c)).slice(0, 2).join(".") : "";
        parts.unshift(n.tagName.toLowerCase() + id + (cls ? "." + cls : ""));
      }
      return parts.join(" > ");
    };
    /** The colour behind `el`: ancestors' backgrounds composed bottom-up. Returns null when an image or gradient is in the way before an opaque colour. */
    const backdrop = (el: Element): { color: RGBA; why?: string } => {
      const layers: RGBA[] = [];
      let why: string | undefined;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        const bg = parse(st.backgroundColor);
        const opacity = parseFloat(st.opacity);
        if (st.backgroundImage !== "none" && !why) why = `background-image on ${n.tagName.toLowerCase()}`;
        if (bg[3] > 0) layers.push(opacity < 1 ? [bg[0], bg[1], bg[2], bg[3] * opacity] : bg);
        if (bg[3] >= 1 && opacity >= 1) break;
      }
      let color: RGBA = [255, 255, 255, 1];
      if (document.documentElement.classList.contains("dark")) color = parse(getComputedStyle(document.documentElement).backgroundColor);
      if (color[3] === 0) color = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i--) color = over(layers[i], color);
      return { color, why };
    };
    const opacityChain = (el: Element) => { let o = 1; for (let n: Element | null = el; n; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity); return o; };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      if (r.right <= 0 || r.left >= window.innerWidth || r.bottom <= 0 || r.top >= document.documentElement.scrollHeight) return false; // off-canvas (a closed drawer)
      if (opacityChain(el) < 0.05) return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        if (st.display === "none" || st.visibility === "hidden" || st.clipPath === "inset(50%)") return false;
        if (n.getAttribute("aria-hidden") === "true" && n !== el && !n.closest("button, a")) return false;
      }
      return true;
    };
    const violations: ContrastFinding[] = [];
    const cannotCompute: Array<{ selector: string; text: string; why: string }> = [];
    const seen = new Set<string>();
    let checked = 0;
    const skipRoot = '[data-testid="document-html-preview"], [data-nextjs-dialog-overlay], nextjs-portal, [data-testid="tooly"], [aria-label="Tooly"]';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const text = (t.textContent ?? "").replace(/\s+/g, " ").trim();
      const el = t.parentElement;
      if (!text || !el || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName) || el.closest(skipRoot) || !visible(el)) continue;
      if (el.closest("[disabled], [aria-disabled='true']")) continue; // inactive components are exempt
      const st = getComputedStyle(el);
      const size = parseFloat(st.fontSize);
      const weight = Number(st.fontWeight) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const need = large ? 3 : 4.5;
      const { color: bg, why } = backdrop(el);
      let fg = parse(st.color);
      fg = over([fg[0], fg[1], fg[2], fg[3] * opacityChain(el)], bg);
      const key = `${sel(el)}|${css(fg)}|${css(bg)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      checked++;
      // Type size: nothing that is read is under 12px, and table cells (the working text) are 14px or more on a desktop screen.
      const inCell = Boolean(el.closest("td")) && !el.closest("button, [role=button], [data-slot=button], [data-slot=badge], [class*=badge]");
      const minSize = inCell && window.innerWidth >= 1280 ? 14 : 12;
      if (size + 0.01 < minSize) violations.push({ kind: "size", selector: sel(el), text: text.slice(0, 40), fg: css(fg), bg: css(bg), ratio: size, need: minSize, size, weight });
      if (why) { cannotCompute.push({ selector: sel(el), text: text.slice(0, 40), why }); continue; }
      const r = ratio(fg, bg);
      if (r + 0.005 < need) violations.push({ kind: "text", selector: sel(el), text: text.slice(0, 40), fg: css(fg), bg: css(bg), ratio: Math.round(r * 100) / 100, need, size, weight });
    }
    // Text-field boundaries (WCAG 1.4.11): the border or the fill of an input, select or textarea against what is behind it.
    for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=color]), select, textarea"))) {
      if (!visible(el) || el.closest(skipRoot) || (el as HTMLInputElement).disabled) continue;
      const st = getComputedStyle(el);
      const parent = el.parentElement ? backdrop(el.parentElement) : { color: [255, 255, 255, 1] as RGBA };
      if (parent.why) continue;
      const own = over(parse(st.backgroundColor), parent.color);
      const bw = parseFloat(st.borderTopWidth) > 0 && st.borderTopStyle !== "none";
      const border = bw ? over(parse(st.borderTopColor), parent.color) : null;
      const best = Math.max(ratio(own, parent.color), border ? ratio(border, parent.color) : 1, bw ? ratio(border!, own) : 1);
      checked++;
      if (best + 0.005 < 3) violations.push({ kind: "boundary", selector: sel(el), text: `${(el as HTMLInputElement).placeholder?.slice(0, 30) ?? ""}|${(el as HTMLInputElement).type}|focus=${el.matches(":focus")}|focus-visible=${el.matches(":focus-visible")}`, fg: border ? css(border) : "none", bg: css(parent.color), ratio: Math.round(best * 100) / 100, need: 3, size: parseFloat(st.fontSize), weight: 400 });
    }
    return { checked, violations, cannotCompute };
  });
}

/** Focus indicator (WCAG 2.4.7 / 1.4.11): focus the first visible control and measure its outline or ring against the surface behind it. */
export async function auditFocus(page: Page): Promise<ContrastFinding[]> {
  const out: ContrastFinding[] = [];
  const handles = await page.locator("main button:visible:not([disabled]), main a[href]:visible, main input:visible:not([disabled]), main select:visible:not([disabled])").all();
  for (const h of handles.slice(0, 4)) {
    await page.keyboard.press("Shift"); // keyboard modality, so :focus-visible applies to the programmatic focus below
    await h.focus();
    const f = await h.evaluate((el) => {
      const cvs = document.createElement("canvas"); cvs.width = cvs.height = 1;
      const g = cvs.getContext("2d", { willReadFrequently: true })!;
      const parse = (s: string): number[] => { g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = s; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return d[3] === 0 ? [0, 0, 0, 0] : [d[0], d[1], d[2], d[3] / 255]; };
      const ch = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      const lum = (c: number[]) => 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
      const st = getComputedStyle(el);
      let bg = [255, 255, 255, 1];
      const layers: number[][] = [];
      for (let n: Element | null = el.parentElement; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
      if (document.documentElement.classList.contains("dark")) bg = parse(getComputedStyle(document.documentElement).backgroundColor);
      for (let i = layers.length - 1; i >= 0; i--) bg = [0, 1, 2].map((k) => layers[i][k] * layers[i][3] + bg[k] * (1 - layers[i][3])).concat(1);
      let ring = st.outlineStyle !== "none" && parseFloat(st.outlineWidth) > 0 ? parse(st.outlineColor) : null;
      if (!ring) { const m = st.boxShadow.match(/(rgba?\([^)]+\)|oklch\([^)]+\)|color\([^)]+\))/); if (m && st.boxShadow !== "none") ring = parse(m[0]); }
      if (!ring) return { has: false, ratio: 0, ring: "none", bg: bg.join(",") };
      const [hi, lo] = [lum(ring), lum(bg)].sort((a, b) => b - a);
      return { has: true, ratio: (hi + 0.05) / (lo + 0.05), ring: ring.join(","), bg: bg.join(",") };
    });
    if (!f.has || f.ratio < 3) out.push({ kind: "focus", selector: await h.evaluate((e) => e.tagName.toLowerCase() + (e.getAttribute("aria-label") ? `[${e.getAttribute("aria-label")}]` : "")), text: "", fg: f.ring, bg: f.bg, ratio: Math.round(f.ratio * 100) / 100, need: 3, size: 0, weight: 0 });
  }
  return out;
}
