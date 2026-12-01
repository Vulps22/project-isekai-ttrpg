import { t } from 'spacetimedb/server';
import spacetimedb, {
  appraisal,
  channel,
  chatMessage,
  creature,
  creatureSkill,
  creatureStat,
  encounter,
  mapState,
  note,
  notification,
  participant,
  queuedEvent,
  request,
  rollLog,
  type Ctx,
} from './schema';
import { permissionsOf } from './skills/engine';
import { allowed, sheetPerm } from './skills/permissions';

/** Your own notifications only. */
export const myNotifications = spacetimedb.view(
  { name: 'my_notifications', public: true },
  t.array(notification.rowType),
  ctx => [...ctx.db.notification.byRecipient.filter(ctx.sender)]
);

/** Requests you made or must answer. The SM sees every request. */
export const myRequests = spacetimedb.view(
  { name: 'my_requests', public: true },
  t.array(request.rowType),
  ctx => {
    if (ctx.db.player.identity.find(ctx.sender)?.isSm) return [...ctx.db.request.iter()];
    const rows = [...ctx.db.request.byResponder.filter(ctx.sender), ...ctx.db.request.byRequester.filter(ctx.sender)];
    return rows.filter((r, i) => rows.findIndex(x => x.id === r.id) === i);
  }
);

/** What your Appraisals and Insights have shown you. */
export const myAppraisals = spacetimedb.view(
  { name: 'my_appraisals', public: true },
  t.array(appraisal.rowType),
  ctx => [...ctx.db.appraisal.byViewer.filter(ctx.sender)]
);

/** The SM's queue. Empty for players, so changes stay behind the scenes. */
export const smQueue = spacetimedb.view(
  { name: 'sm_queue', public: true },
  t.array(queuedEvent.rowType),
  ctx => (ctx.db.player.identity.find(ctx.sender)?.isSm ? [...ctx.db.queuedEvent.iter()] : [])
);

/** Your own notes, if a creature of yours can keep them (table.notes). The SM sees everyone's. */
export const myNotes = spacetimedb.view(
  { name: 'my_notes', public: true },
  t.array(note.rowType),
  ctx => {
    const v = viewerOf(ctx);
    if (v.isSm) return [...ctx.db.note.iter()];
    return v.can('table.notes') ? [...ctx.db.note.byAuthor.filter(ctx.sender)] : [];
  }
);

/** Creature ids this person speaks for: their own, or every creature for the SM. */
function myCreatureIds(ctx: { db: any; sender: any }): Set<bigint> | 'all' {
  if (ctx.db.player.identity.find(ctx.sender)?.isSm) return 'all';
  const out = new Set<bigint>();
  for (const c of ctx.db.creature.iter()) if (c.owner && c.owner.isEqual(ctx.sender)) out.add(c.id);
  return out;
}

/** Links (Telepathy and the like) with one of your creatures at either end. */
export const myChannels = spacetimedb.view(
  { name: 'my_channels', public: true },
  t.array(channel.rowType),
  ctx => {
    const mine = myCreatureIds(ctx);
    if (mine === 'all') return [...ctx.db.channel.iter()];
    const rows = [...mine].flatMap(id => [...ctx.db.channel.byA.filter(id), ...ctx.db.channel.byB.filter(id)]);
    return rows.filter((r, i) => rows.findIndex(x => x.id === r.id) === i);
  }
);

/** Messages down those links. */
export const myMessages = spacetimedb.view(
  { name: 'my_messages', public: true },
  t.array(chatMessage.rowType),
  ctx => {
    const mine = myCreatureIds(ctx);
    if (mine === 'all') return [...ctx.db.chatMessage.iter()];
    const ids = new Set<bigint>();
    for (const id of mine) {
      for (const ch of ctx.db.channel.byA.filter(id)) ids.add(ch.id);
      for (const ch of ctx.db.channel.byB.filter(id)) ids.add(ch.id);
    }
    return [...ids].flatMap(id => [...ctx.db.chatMessage.byChannel.filter(id)]);
  }
);

// ---------------------------------------------------------------------------
// What each person may see. The game tables are private; these views hand
// each player only what their creatures' skills grant. The SM sees it all.
// ---------------------------------------------------------------------------

type ViewCtx = { db: any; sender: any };

/** Who's looking, and what their creatures let them see. */
function viewerOf(vctx: ViewCtx) {
  const ctx = vctx as unknown as Ctx;
  const isSm = !!ctx.db.player.identity.find(vctx.sender)?.isSm;
  const mine = new Map<bigint, { grants: string[]; revokes: string[] }>();
  if (!isSm) {
    for (const c of ctx.db.creature.iter()) {
      if (c.owner && c.owner.isEqual(vctx.sender)) mine.set(c.id, permissionsOf(ctx, c.id));
    }
  }
  return {
    isSm,
    owns: (creatureId: bigint) => isSm || mine.has(creatureId),
    /** Any creature of mine may (senses, and looking at others). */
    can: (permission: string) => isSm || [...mine.values()].some(p => allowed(p.grants, p.revokes, permission)),
    /** This creature of mine may (its own sheet). */
    canSelf: (creatureId: bigint, permission: string) => {
      if (isSm) return true;
      const p = mine.get(creatureId);
      return !!p && allowed(p.grants, p.revokes, permission);
    },
  };
}

type Viewer = ReturnType<typeof viewerOf>;

/**
 * Can the viewer read this field of this creature's sheet? Sheet permissions
 * are about a creature knowing itself, so they only ever open your own
 * creatures' sheets. Other creatures are seen through skills (Appraisal).
 */
function sees(v: Viewer, creatureId: bigint, section: string, field: string, xp = false) {
  return v.owns(creatureId) && v.canSelf(creatureId, sheetPerm(section, field, xp));
}

function activeParticipants(ctx: Ctx): Set<bigint> {
  const out = new Set<bigint>();
  for (const e of ctx.db.encounter.iter()) {
    if (!e.active) continue;
    for (const p of ctx.db.participant.byEncounter.filter(e.id)) out.add(p.creatureId);
  }
  return out;
}

/**
 * Creatures you know are there: your own, tokens on the map if you can see it
 * (table.map), and anyone in a fight if you can see the turn order. Of other
 * creatures you only see the token: name, picture, place and whether it lives.
 * Fields you can't read come back blank: '' for words, 0 for level, -1 for pools.
 */
export const visibleCreatures = spacetimedb.view(
  { name: 'visible_creatures', public: true },
  t.array(creature.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.creature.iter()];
    const map = v.can('table.map');
    const fighting = v.can('table.encounter') ? activeParticipants(ctx) : new Set<bigint>();
    const out = [];
    for (const c of ctx.db.creature.iter()) {
      const own = v.owns(c.id);
      if (!own && !(map && c.onMap) && !fighting.has(c.id)) continue;
      const b = (field: string) => sees(v, c.id, 'basics', field);
      const pool = (field: string) => sees(v, c.id, 'pools', field);
      out.push({
        ...c,
        // Everyone at the table can read a token's label; your own sheet's name needs basics.name.
        name: !own || b('name') ? c.name : '',
        species: b('species') ? c.species : '',
        age: b('age') ? c.age : '',
        className: b('class') ? c.className : '',
        level: b('level') ? c.level : 0,
        titles: c.titles.filter(t => sees(v, c.id, 'titles', t)),
        hp: pool('hp') ? c.hp : -1,
        maxHp: pool('hp') ? c.maxHp : -1,
        mp: pool('mp') ? c.mp : -1,
        maxMp: pool('mp') ? c.maxMp : -1,
        stamina: pool('stamina') ? c.stamina : -1,
        maxStamina: pool('stamina') ? c.maxStamina : -1,
        ap: pool('ap') ? c.ap : -1,
        onMap: map ? c.onMap : false,
        // Private bookkeeping stays with the creature's own side.
        luckBonus: own ? c.luckBonus : 0,
        disadvantage: own ? c.disadvantage : false,
        zeroHpTurns: own ? c.zeroHpTurns : 0,
        reviveTried: own ? c.reviveTried : false,
      });
    }
    return out;
  }
);

/** Your own creatures' stats, each one only if you may read it (entity.sheet.stats.<stat>), XP under .xp (-1 otherwise). */
export const visibleCreatureStats = spacetimedb.view(
  { name: 'visible_creature_stats', public: true },
  t.array(creatureStat.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.creatureStat.iter()];
    const names = new Map([...ctx.db.statDef.iter()].map(d => [d.id, d.name]));
    const out = [];
    for (const r of ctx.db.creatureStat.iter()) {
      const name = names.get(r.statId) ?? '';
      if (!sees(v, r.creatureId, 'stats', name)) continue;
      out.push(sees(v, r.creatureId, 'stats', name, true) ? r : { ...r, xp: -1 });
    }
    return out;
  }
);

/**
 * Your own creatures' skills. They're always listed, so you can use them;
 * each level needs entity.sheet.skills.<skill> (0 otherwise) and its XP
 * needs .xp under that (-1 otherwise).
 */
export const visibleCreatureSkills = spacetimedb.view(
  { name: 'visible_creature_skills', public: true },
  t.array(creatureSkill.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.creatureSkill.iter()];
    const names = new Map([...ctx.db.skillDef.iter()].map(d => [d.id, d.name]));
    const out = [];
    for (const r of ctx.db.creatureSkill.iter()) {
      if (!v.owns(r.creatureId)) continue;
      const name = names.get(r.skillId) ?? '';
      const level = sees(v, r.creatureId, 'skills', name);
      out.push({ ...r, level: level ? r.level : 0, xp: sees(v, r.creatureId, 'skills', name, true) ? r.xp : -1 });
    }
    return out;
  }
);

/** The battle map, if you can see (table.map). */
export const visibleMap = spacetimedb.view(
  { name: 'visible_map', public: true },
  t.array(mapState.rowType),
  vctx => (viewerOf(vctx).can('table.map') ? [...(vctx as unknown as Ctx).db.mapState.iter()] : [])
);

/** Encounters and turn order, if you can see them (table.encounter). */
export const visibleEncounters = spacetimedb.view(
  { name: 'visible_encounters', public: true },
  t.array(encounter.rowType),
  vctx => (viewerOf(vctx).can('table.encounter') ? [...(vctx as unknown as Ctx).db.encounter.iter()] : [])
);

export const visibleParticipants = spacetimedb.view(
  { name: 'visible_participants', public: true },
  t.array(participant.rowType),
  vctx => (viewerOf(vctx).can('table.encounter') ? [...(vctx as unknown as Ctx).db.participant.iter()] : [])
);

/**
 * The Fate log. Your own creatures' rolls always (so Luck can reach them);
 * everyone else's with table.fate_log. Insight stays with the reader's side.
 */
export const visibleRolls = spacetimedb.view(
  { name: 'visible_rolls', public: true },
  t.array(rollLog.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.rollLog.iter()];
    const all = v.can('table.fate_log');
    return [...ctx.db.rollLog.iter()].filter(r => v.owns(r.creatureId) || (all && r.kind !== 'insight'));
  }
);

const CreaturePermissions = t.object('CreaturePermissions', {
  creatureId: t.u64(),
  grants: t.array(t.string()),
  revokes: t.array(t.string()),
});

/** What each of your creatures' skills grant and revoke, so the screen can show what you may use. */
export const myPermissions = spacetimedb.view(
  { name: 'my_permissions', public: true },
  t.array(CreaturePermissions),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const out = [];
    for (const c of ctx.db.creature.iter()) {
      if (c.owner && c.owner.isEqual(vctx.sender)) out.push({ creatureId: c.id, ...permissionsOf(ctx, c.id) });
    }
    return out;
  }
);
