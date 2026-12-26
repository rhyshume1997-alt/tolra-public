Read [current-state](docs/agent-control/current-state.md) and [decisions](docs/agent-control/decisions.md) first. Never reopen DONE work without new evidence. One task, one owner. DONE must say whether it means coded, merged, deployed or verified in production; these are different claims.

<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

# Tolra SaaS Hard Rules for AI Agents (Claude Code, ChatGPT, etc.)

You are building a production multi-tenant SaaS. Follow these rules exactly or stop.

## Absolute Rules
1. **Scope only**: Touch ONLY the files listed in the current task. No extra cleanups, no unrelated refactors, no "while I'm here".
2. **One module per task/PR**: Never edit files from two different modules in the same change.
3. **Extract, don't grow**: If a page.tsx is >10k lines of logic, extract a component or hook first. Never add more code to god pages.
4. **Interfaces first**: All new or changed business logic goes behind a typed function/interface in `lib/` or a dedicated module file. Pages and components only call the interface.
5. **Tests required**: Must pass `npm run typecheck` and the relevant unit/db tests for the changed module before finishing. No green = not done.
6. **No production or migration changes** unless the task explicitly lists the exact SQL/file and says "migration allowed".
7. **Document the boundary**: Add a short comment at the top of any new/changed file stating inputs, outputs, and what must not be changed.
8. **Stop on ambiguity**: If the task would affect another module or is unclear, STOP and ask. Do not guess or invent.
9. **Feature flags**: New integrations (Xero, AI, email, etc.) must be off-by-default and isolated behind a flag or company setting.
10. **Future-proof**: Changes to one module must not break others. Prefer composition over inheritance, clear contracts.

## Modules
See `docs/MODULES.md` for allowed files, ownership and interfaces.

## Roadmap
See `docs/SAAS_ROADMAP.md` for the step-by-step path to verification and production.

Hard rule: Do not make extra work or go looking for problems; only do what is asked.

## Definition of done (permanent rule, set by Rhys, 8 Dec 2026)

1. Passing CI, a merged PR or passing mocked tests is never proof that a user-facing feature works. Never present it as such.
2. Every feature has acceptance criteria written from the point of view of the person using Tolra (for example: "an office user opens an emailed PO, picks the quote, and the job exists"). They are written before the work starts.
3. A feature is "verified" only when that user journey was actually performed in the real app (and, for Microsoft email, against a real authorised test mailbox), with observable evidence recorded: the command or steps, what was seen, and the commit.
4. If a test was not performed, say so. If a feature depends on unapplied SQL, missing configuration or an external permission, it is not operational, whatever the code says.
5. Neon reviews both the implementation and the evidence that the journey was demonstrated, not the diff alone.
6. The requirements matrix is the single source of truth for Microsoft 365 email status; a row changes status only with recorded test evidence.
7. Customer and supplier email always needs an explicit human send. The only automatic send is an explicitly enabled internal administrative schedule (the timesheet reminder, off by default).
