import { t } from 'spacetimedb/server';
import spacetimedb, {
  appraisal,
  channel,
  chatMessage,
  creature,
  creatureSkill,
  creatureStat,
  encounter,
  scene,
  sceneToken,
  movePlan,
  playerScene,
  note,
  article,
  notification,
  participant,
  queuedEvent,
  request,
  rollLog,
  effect,
  knowledgeSeen,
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
  ctx =>
    ctx.db.player.identity.find(ctx.sender)?.isSm ? [...ctx.db.appraisal.iter()] : [...ctx.db.appraisal.byViewer.filter(ctx.sender)]
);

/** The SM's queue. Empty for players, so changes stay behind the scenes. */
export const smQueue = spacetimedb.view(
  { name: 'sm_queue', public: true },
  t.array(queuedEvent.rowType),
  ctx => (ctx.db.player.identity.find(ctx.sender)?.isSm ? [...ctx.db.queuedEvent.iter()] : [])
);

/** Notes written by your creatures, each while that creature can keep notes (table.notes). The SM sees every note. */
export const myNotes = spacetimedb.view(
  { name: 'my_notes', public: true },
  t.array(note.rowType),
  ctx => {
    const v = viewerOf(ctx);
    if (v.isSm) return [...ctx.db.note.iter()];
    return [...ctx.db.note.iter()].filter(n =>
      n.creatureId === 0n
        ? n.author.isEqual(ctx.sender) && v.can('table.notes')
        : v.owns(n.creatureId) && v.canSelf(n.creatureId, 'table.notes')
    );
  }
);

/** Knowledgebase articles you may read (knowledge.<id>), while you can open the Knowledge tab. */
export const myArticles = spacetimedb.view(
  { name: 'my_articles', public: true },
  t.array(article.rowType),
  ctx => {
    const v = viewerOf(ctx);
    if (v.isSm) return [...ctx.db.article.iter()];
    if (!v.can('table.knowledge')) return [];
    return [...ctx.db.article.iter()].filter(a => v.can(`knowledge.${a.id}`));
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
    sender: vctx.sender,
    ids: [...mine.keys()],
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
 * Can the viewer read this field of a sheet? Sheet permissions apply to every
 * sheet alike, yours or anyone's: granting entity.sheet.pools.hp shows the HP
 * of every creature you can see. Any creature you control can grant it.
 */
function sees(v: Viewer, _creatureId: bigint, section: string, field: string, xp = false) {
  return v.can(sheetPerm(section, field, xp));
}

/** Creatures this viewer knows are there: their own, tokens they can see, and fighters in view. */
function knownCreatures(ctx: Ctx, v: Viewer): Set<bigint> {
  const map = v.can('table.map');
  const fighting = v.can('table.encounter') ? activeParticipants(ctx) : new Set<bigint>();
  const out = new Set<bigint>();
  const hidden = hiddenFrom(ctx, v);
  const onScene = new Set<bigint>();
  const sceneId = map ? ctx.db.playerScene.identity.find(v.sender)?.sceneId : undefined;
  if (sceneId !== undefined) for (const t of ctx.db.sceneToken.byScene.filter(sceneId)) onScene.add(t.creatureId);
  for (const c of ctx.db.creature.iter()) {
    if (v.owns(c.id)) out.add(c.id);
    else if (!hidden.has(c.id) && (onScene.has(c.id) || fighting.has(c.id))) out.add(c.id);
  }
  return out;
}

/** Creatures hiding (Sneak, Invisibility) that none of the viewer's creatures has spotted. */
function hiddenFrom(ctx: Ctx, v: Viewer): Set<bigint> {
  const out = new Set<bigint>();
  if (v.isSm) return out;
  const mine = new Set(v.ids);
  for (const e of ctx.db.effect.iter()) {
    if (!e.hide || v.owns(e.creatureId)) continue;
    const spotted = [...ctx.db.sighting.byHider.filter(e.creatureId)].some(s => s.effectId === e.id && s.seen && mine.has(s.viewerId));
    if (!spotted) out.add(e.creatureId);
  }
  return out;
}

/** How hurt a creature looks, 0 (down) to 4 (unhurt), for those who can see health but not HP. */
function healthBand(hp: number, maxHp: number) {
  if (hp <= 0) return 0;
  const r = maxHp > 0 ? hp / maxHp : 1;
  return r >= 1 ? 4 : r > 0.5 ? 3 : r > 0.25 ? 2 : 1;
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
 * (table.map), and anyone in a fight if you can see the turn order. Each
 * sheet field needs its entity.sheet permission, the same for every creature.
 * Fields you can't read come back blank: '' for words, 0 for level, -1 for pools.
 */
export const visibleCreatures = spacetimedb.view(
  { name: 'visible_creatures', public: true },
  t.array(creature.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.creature.iter()];
    const known = knownCreatures(ctx, v);
    const out = [];
    for (const c of ctx.db.creature.iter()) {
      const own = v.owns(c.id);
      if (!known.has(c.id)) continue;
      const b = (field: string) => sees(v, c.id, 'basics', field);
      const pool = (field: string) => sees(v, c.id, 'pools', field);
      out.push({
        ...c,
        name: b('name') ? c.name : '',
        species: b('species') ? c.species : '',
        age: b('age') ? c.age : '',
        className: b('class') ? c.className : '',
        level: b('level') ? c.level : 0,
        titles: c.titles.filter(t => sees(v, c.id, 'titles', t)),
        // Health without HP: hp is a band from 0 to 4 and maxHp is -2.
        hp: pool('hp') ? c.hp : pool('health') ? healthBand(c.hp, c.maxHp) : -1,
        maxHp: pool('hp') ? c.maxHp : pool('health') ? -2 : -1,
        mp: pool('mp') ? c.mp : -1,
        maxMp: pool('mp') ? c.maxMp : -1,
        stamina: pool('stamina') ? c.stamina : -1,
        maxStamina: pool('stamina') ? c.maxStamina : -1,
        ap: pool('ap') ? c.ap : -1,
        // Private bookkeeping stays with the creature's own side.
        luckBonus: own ? c.luckBonus : 0,
        disadvantage: own ? c.disadvantage : false,
        zeroHpTurns: own ? c.zeroHpTurns : 0,
        reviveTried: own ? c.reviveTried : false,
        moved: own ? c.moved : 0,
      });
    }
    return out;
  }
);

/** Stats of creatures you know are there, each only if you may read it (entity.sheet.stats.<stat>), XP under .xp (-1 otherwise). */
export const visibleCreatureStats = spacetimedb.view(
  { name: 'visible_creature_stats', public: true },
  t.array(creatureStat.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.creatureStat.iter()];
    const names = new Map([...ctx.db.statDef.iter()].map(d => [d.id, d.name]));
    const out = [];
    const known = knownCreatures(ctx, v);
    for (const r of ctx.db.creatureStat.iter()) {
      if (!known.has(r.creatureId)) continue;
      const name = names.get(r.statId) ?? '';
      if (!sees(v, r.creatureId, 'stats', name)) continue;
      out.push(sees(v, r.creatureId, 'stats', name, true) ? r : { ...r, xp: -1 });
    }
    return out;
  }
);

/**
 * Skills of creatures you know are there. Your own are always listed, so you
 * can use them; anyone else's only if you may read that skill. Each level needs
 * entity.sheet.skills.<skill> (0 otherwise) and its XP needs .xp (-1 otherwise).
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
    const known = knownCreatures(ctx, v);
    for (const r of ctx.db.creatureSkill.iter()) {
      if (!known.has(r.creatureId)) continue;
      const name = names.get(r.skillId) ?? '';
      const level = sees(v, r.creatureId, 'skills', name);
      if (!level && !v.owns(r.creatureId)) continue;
      out.push({ ...r, level: level ? r.level : 0, xp: sees(v, r.creatureId, 'skills', name, true) ? r.xp : -1 });
    }
    return out;
  }
);

/** Scenes: every one for the SM, the one you're in if you can see (table.map). */
export const visibleScenes = spacetimedb.view(
  { name: 'visible_scenes', public: true },
  t.array(scene.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.scene.iter()];
    const here = ctx.db.playerScene.identity.find(vctx.sender);
    if (!here || !v.can('table.map')) return [];
    const s = ctx.db.scene.id.find(here.sceneId);
    return s ? [s] : [];
  }
);

/** Tokens on the scene you're in, less anyone hidden from you. The SM sees every scene's. */
export const visibleSceneTokens = spacetimedb.view(
  { name: 'visible_scene_tokens', public: true },
  t.array(sceneToken.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.sceneToken.iter()];
    const here = ctx.db.playerScene.identity.find(vctx.sender);
    if (!here || !v.can('table.map')) return [];
    const known = knownCreatures(ctx, v);
    return [...ctx.db.sceneToken.byScene.filter(here.sceneId)].filter(t => known.has(t.creatureId));
  }
);

/**
 * Moves being planned: your own creatures', and, with inner thought
 * (entity.inner_thought), those of creatures you can see on your scene. The SM sees all.
 */
export const visibleMovePlans = spacetimedb.view(
  { name: 'visible_move_plans', public: true },
  t.array(movePlan.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.movePlan.iter()];
    const here = ctx.db.playerScene.identity.find(vctx.sender);
    const known = here && v.can('table.map') && v.can('entity.inner_thought') ? knownCreatures(ctx, v) : new Set<bigint>();
    return [...ctx.db.movePlan.iter()].filter(p => v.owns(p.creatureId) || (p.sceneId === here?.sceneId && known.has(p.creatureId)));
  }
);

/** Who's in which scene: everyone for the SM, yourself otherwise. */
export const visiblePlayerScenes = spacetimedb.view(
  { name: 'visible_player_scenes', public: true },
  t.array(playerScene.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    if (ctx.db.player.identity.find(vctx.sender)?.isSm) return [...ctx.db.playerScene.iter()];
    const mine = ctx.db.playerScene.identity.find(vctx.sender);
    return mine ? [mine] : [];
  }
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
    const sm = !!ctx.db.player.identity.find(vctx.sender)?.isSm;
    for (const c of ctx.db.creature.iter()) {
      if (sm || (c.owner && c.owner.isEqual(vctx.sender))) out.push({ creatureId: c.id, ...permissionsOf(ctx, c.id) });
    }
    return out;
  }
);

/** Effects on your own creatures. The SM sees them all. */
export const myEffects = spacetimedb.view(
  { name: 'my_effects', public: true },
  t.array(effect.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    return [...ctx.db.effect.iter()].filter(e => v.owns(e.creatureId));
  }
);

/** When your creatures last recalled each knowledge entry. */
export const myKnowledge = spacetimedb.view(
  { name: 'my_knowledge', public: true },
  t.array(knowledgeSeen.rowType),
  vctx => {
    const ctx = vctx as unknown as Ctx;
    const v = viewerOf(vctx);
    if (v.isSm) return [...ctx.db.knowledgeSeen.iter()];
    return v.ids.flatMap(id => [...ctx.db.knowledgeSeen.byCreature.filter(id)]);
  }
);
