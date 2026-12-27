// @vitest-environment jsdom
// A jump requested during profile verification must still reach the selected live panel.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SettingsRedesign } from "@/components/settings/settings-redesign";

it("honours the latest tab click when the other editors finish mounting", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const scroll = vi.fn();
  function render(ready: boolean) {
    act(() => root.render(createElement(SettingsRedesign, {
      productName: "Test", company: createElement("section", { id: "setup-company" }),
      documentDesigns: null,
      panels: ready ? createElement("section", { id: "setup-email", ref: (el: HTMLElement | null) => {
        if (el) el.scrollIntoView = scroll;
      } }) : null,
    })));
  }
  try {
    render(false);
    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    act(() => tabs[1].click());
    act(() => tabs[2].click());
    expect(scroll).not.toHaveBeenCalled();
    render(true);
    expect(scroll).toHaveBeenCalledOnce();
    render(true);
    expect(scroll).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
