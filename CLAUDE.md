# Project notes for AI-driven development

- Design source of truth: the "System TTRPG Design Document". Rules maths live in
  `spacetimedb/src/rules/rules.ts`; keep them pure and tested.
- SpacetimeDB 2.x reference: `docs/spacetimedb-reference.md`. Read it before
  changing the module.
- Every tunable number is a row in the `setting` table (seeded in
  `spacetimedb/src/helpers.ts` `DEFAULT_SETTINGS`) so the SM can change it on the
  admin page. New setting-driven features add a setting there.
- Stats and skills carry a `role` so the SM can rename them freely; code finds
  mechanics by role, never by name.
- Module test gotchas: never read `test.db` inside `withReducerTx` (it
  deadlocks), and multi-column index prefix scans fail in the test harness, so
  add a single-column index for prefix lookups.
- After changing the module: `npm run spacetime:publish:local` then
  `npm run spacetime:generate`. Run `npm test` before committing.
