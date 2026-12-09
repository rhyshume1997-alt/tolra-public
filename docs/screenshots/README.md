# Responsive screenshots

Viewport screenshots (not full page) of Dashboard, Inbox, Quote Generator (/quotes), Job Board, Invoices, Delivery Notes and Settings at 1536, 768 and 390 px wide, light and dark. Folders are `<width>-<light|dark>/<screen>.png`.

**These use mock / demo data.** They were taken against a local stand-in for Supabase (one admin user, empty tables) with `NEXT_PUBLIC_DEMO_MODE=true`, so lists are empty or show the "Demo mode" banner and some cards read "Couldn't load this". They show layout, spacing and theming only, not real company data. The first-login Tooly tour was marked done in the browser so it does not move the page.

`overflow-log.json` has one entry per screenshot, including `horizontalOverflowPx` (documentElement scrollWidth minus clientWidth) and `scrollWidthGtInnerWidth`. Regenerate with `node scripts/screenshots-responsive.mjs` (needs `next dev -p 3101` and the mock server; set `ONLY=quotes,jobs` to limit screens).

Caveats: the Inbox screen shows "Inbox is off" because the mock company has the inbox switched off, so Inbox layout with real messages is not covered. The small round "N" at bottom-left is the Next.js dev-mode badge, not part of the app.
