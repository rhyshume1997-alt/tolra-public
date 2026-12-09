# Wording changes (display only)

Routes, roles and ids are unchanged. Match the Tooly text to the NEW wording.

| Where | Old | New |
|---|---|---|
| Sidebar, top bar, /quotes heading, quotes redesign and preview heading | Quote Generator | Quotes |
| Sidebar, top bar, /approval heading | Approval Queue | Ready to Send / Needs Approval |
| Sidebar, top bar, /numbers heading | Numbers | Business Finances |
| Page-access list (lib/sections.ts) and approval preview title | Quote Generator / Approval Queue | Quotes / Ready to Send / Needs Approval |
| Dashboard "attention" card heading | Needs your attention | Needs Checking |

Sentence under the heading: /numbers now reads "What the business earns, spends and is owed." (the other main screens already had a one-sentence description).

Not renamed (outside this change, still the old words; the integrator should align them):
- Tooly tour steps (components/tooly/tour/*) target the heading "Approval Queue" and the switch "Show Quote Generator"; they need the new names.
- Body text that says "Approval Queue" (email settings, invoices toasts, email page), the dashboard tile label "Needs your attention" (lib/dashboard-tiles.ts), the approval/dashboard preview prototypes, and the Settings toggle label "Show ...".
