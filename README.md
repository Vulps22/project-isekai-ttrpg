# The System: isekai TTRPG prototype

A lightweight web virtual tabletop for playtesting the System TTRPG. The status
window replaces the character sheet, a human System Master (SM) runs the game,
and the System does the maths.

- **Back end:** SpacetimeDB module in TypeScript (`spacetimedb/`). All the rules
  run server-side: Fate, Speed and Luck rolls, the XP curve, kill XP and its
  split by use, pool gains, damage against Resistance, encounters, the event
  queue, appraisal and notifications.
- **Front end:** React + TypeScript + Tailwind + shadcn/ui (`src/`). Builds to
  static files for Apache.

## Running it locally

You need Node 22+ and the [SpacetimeDB CLI](https://spacetimedb.com/install).

```bash
npm install
npm --prefix spacetimedb install

spacetime start                      # local SpacetimeDB on :3000 (leave running)
npm run spacetime:publish:local      # publishes the module as "isekai-dev"
cp .env.example .env.local
npm run dev                          # http://localhost:5173
```

The first person to join can press **Become System Master**. To play a second
seat in the same browser, open `http://localhost:5173/?seat=2`.

After changing the module, republish it and regenerate the client bindings:

```bash
npm run spacetime:publish:local
npm run spacetime:generate
```

If a schema change won't migrate, wipe the local database with
`spacetime publish isekai-dev --module-path spacetimedb --server local --delete-data=always --yes`.

## Tests

```bash
npm test          # rules maths + module tests (vitest, runs the real datastore in memory)
```

## Deploying

1. `spacetime login`, then `npm run spacetime:publish -- <database-name>` to put
   the module on Maincloud.
2. Set `VITE_SPACETIMEDB_HOST=wss://maincloud.spacetimedb.com` and
   `VITE_SPACETIMEDB_DB_NAME=<database-name>`, then `npm run build`.
3. Copy `dist/` to the Apache VPS. Paths are relative, so any folder works.

## Where things live

| Path | What |
| --- | --- |
| `spacetimedb/src/rules/rules.ts` | Pure rules maths, with tests beside it |
| `spacetimedb/src/schema.ts` | Tables |
| `spacetimedb/src/reducers/` | Players, admin, creatures, actions (rolls, skills, attacks, appraisal), encounters and the queue |
| `spacetimedb/src/seed.ts` | Starting stats, skills and settings from the design doc |
| `src/components/` | Status window, map, SM panel, admin page, requests, Fate log |
| `src/game/GameContext.tsx` | Subscribes to everything once and hands it to the UI |
| `docs/spacetimedb-reference.md` | SpacetimeDB 2.x reference for AI-driven development |
