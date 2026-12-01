# Project notes for AI-driven development

- Design source of truth: the "System TTRPG Design Document". Rules maths live in
  `spacetimedb/src/rules/rules.ts`; keep them pure and tested.
- SpacetimeDB 2.x reference: `docs/spacetimedb-reference.md`. Read it before
  changing the module.
- Every tunable number is a row in the `setting` table (seeded in
  `spacetimedb/src/helpers.ts` `DEFAULT_SETTINGS`) so the SM can change it on the
  admin page. New setting-driven features add a setting there.
- Stats carry a `role` so the SM can rename them freely; code finds stat
  mechanics by role, never by name.
- Skills are YAML (`skill_def.yaml`, parsed by `spacetimedb/src/skills/spec.ts`,
  run by `skills/engine.ts` and `reducers/actions.ts`). Code finds skill
  mechanics by YAML hook (`luck`, `defend`, `initiative`, `resist`, `immune`)
  or on_use step, never by name or the old `role` column. The browser imports
  the same parser via `src/game/skills.ts`.
- Titles are YAML too (`title_def.yaml`, parsed by `skills/titles.ts`):
  levels, skills, grants, revokes. `syncTitles` in `helpers.ts` adds and
  removes title skills; `title_skill` records which skills a title added.
- Everything a player sees or does is a permission granted (or revoked) by
  their creatures' skills and titles; there is no base set. The SM has everything. The
  catalogue is in the "Skills as modules: spec" doc.
- Module test gotchas: never read `test.db` inside `withReducerTx` (it
  deadlocks), and multi-column index prefix scans fail in the test harness, so
  add a single-column index for prefix lookups.
- Knowledgebase rules pages (`docs/knowledgebase/rules`) are served to players as
  `article` rows gated by `knowledge.rules.<slug>`. `npm run kb:sync` copies them into
  `spacetimedb/src/knowledgebase.generated.ts`; the publish scripts run it first.
- After changing the module: `npm run spacetime:publish:local` then
  `npm run spacetime:generate`. Run `npm test` before committing.
