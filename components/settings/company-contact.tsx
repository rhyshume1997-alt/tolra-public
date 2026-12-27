"use client";

// Allow editing verified contact fields during startup. Hand off only changed fields to the
// matching live admin form once. The regular form remains the only place that can save.
import { createContext, useLayoutEffect, useRef, type RefObject } from "react";
import { Input } from "@/components/ui/input";
import type { CompanyContact } from "@/lib/server/company-contact";

type Fields = CompanyContact["fields"];
type Key = keyof Fields;
export type ContactDraft = { original: Fields; edits: Partial<Fields>; focus?: Key; cursor?: number | null };
export const ContactContext = createContext<RefObject<ContactDraft | null> | null>(null);

export function ContactFields({ fields, change, children }: { fields: Fields; children?: React.ReactNode; change?: (key: Key, value: string) => void }) {
  const props = (key: Key) => change
    ? { value: fields[key], onChange: (event: React.ChangeEvent<HTMLInputElement>) => change(key, event.target.value) }
    : { defaultValue: fields[key] };
  const field = (label: string, key: Key, options: React.ComponentProps<typeof Input> = {}) => (
    <div><label htmlFor={`company-${key}`} className="text-sm font-semibold text-slate-700">{label}</label>
      <Input id={`company-${key}`} className="mt-2" {...props(key)} {...options} /></div>
  );
  return <>
    <div className="grid gap-4 md:grid-cols-2">
      {field("Trading name", "name", { placeholder: "Shown in the app" })}
      {field("Name on documents *", "documentName", { placeholder: "As printed on documents" })}
    </div>
    {children}
    <div className="grid gap-4 md:grid-cols-3">
      {field("Phone", "phone", { type: "tel", inputMode: "tel", autoComplete: "tel" })}
      {field("Fax", "fax", { type: "tel", inputMode: "tel" })}
      {field("Email", "email", { type: "email", inputMode: "email" })}
    </div>
  </>;
}

export function OpeningContact({ contact, draft }: { contact: CompanyContact; draft: RefObject<ContactDraft | null> }) {
  const ref = useRef<HTMLFieldSetElement>(null);
  useLayoutEffect(() => {
    const form = ref.current;
    return () => {
      if (!form) return;
      const pending: ContactDraft = { original: contact.fields, edits: {} };
      for (const key of Object.keys(contact.fields) as Key[]) {
        const input = form.querySelector<HTMLInputElement>(`#company-${key}`);
        if (!input) continue;
        if (input.value !== input.defaultValue) pending.edits[key] = input.value;
        if (input === document.activeElement) {
          pending.focus = key;
          pending.cursor = input.selectionStart;
        }
      }
      draft.current = pending;
    };
  }, [contact, draft]);
  return <section className="space-y-4 [font-family:system-ui,sans-serif]">
    <h1 className="text-2xl font-semibold text-ink">Settings</h1>
    <fieldset ref={ref} data-testid="company-details-form" data-loaded="true" className="min-w-0 space-y-4 rounded-xl border bg-surface p-4">
      <legend className="font-semibold">Company details</legend>
      <p className="text-sm text-muted-foreground">You can edit these details now. Save when the rest of Settings loads.</p>
      <ContactFields fields={contact.fields} />
    </fieldset>
  </section>;
}
