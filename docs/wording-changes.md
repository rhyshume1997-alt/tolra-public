# Wording changes (display only)

Routes, roles and ids are unchanged. Match the Tooly text to the NEW wording.

| Where | Old | New |
|---|---|---|
| Sidebar, top bar, /quotes heading, quotes redesign and preview heading | Quote Generator | Quotes |
| Sidebar, top bar, /approval heading | Approval Queue / Ready to Send / Needs Approval | Needs Approval |
| Sidebar, top bar, /numbers heading | Numbers | Business Finances |
| Page-access list (lib/sections.ts) and approval preview title | Quote Generator / Approval Queue | Quotes / Needs Approval |
| Dashboard "attention" card heading | Needs your attention | Needs Checking |

Sentence under the heading: /numbers now reads "What the business earns, spends and is owed." (the other main screens already had a one-sentence description).

Also renamed (display text only; marker keys, routes and ids unchanged):
- Tooly tour steps and notes (components/tooly/tour/*) use Needs Approval, Quotes and Needs Checking, and the switch "Show Quotes".
- Body text, toasts and empty states that said "Approval Queue" now say "Needs Approval"; the dashboard tile label (lib/dashboard-tiles.ts) and card say "Needs Checking".
- Settings "Show ..." toggles use the new names (for example "Show Quotes", "Show Needs Approval"); the stored keys are unchanged.
- The Business Finances page (/numbers) heading, preview and redesign title.
