import { schema, table, t, type InferSchema, type ReducerCtx } from 'spacetimedb/server';

// ---------------------------------------------------------------------------
// People and settings
// ---------------------------------------------------------------------------

/** Someone connected to the table: a player or the System Master. */
export const player = table(
  { name: 'player', public: true },
  {
    identity: t.identity().primaryKey(),
    name: t.string(),
    isSm: t.bool(),
    online: t.bool(),
    joinedAt: t.timestamp(),
  }
);

/** Every tunable number, editable on the admin page. */
export const setting = table(
  { name: 'setting', public: true },
  {
    key: t.string().primaryKey(),
    value: t.f64(),
    label: t.string(),
  }
);

/** The old single battle map. Read once to make the first scene. */
export const mapState = table(
  { name: 'map_state' },
  {
    id: t.u32().primaryKey(),
    imageUrl: t.string(),
    gridSize: t.u32(),
  }
);

/** A map. The grid is cellW × cellH pixels, starting at offsetX, offsetY. */
export const scene = table(
  { name: 'scene' },
  {
    id: t.u64().primaryKey().autoInc(),
    name: t.string(),
    imageUrl: t.string(),
    cellW: t.f64(),
    cellH: t.f64(),
    offsetX: t.f64(),
    offsetY: t.f64(),
    metresPerSquare: t.f64(),
  }
);

/**
 * A move being planned in an encounter: the waypoints (flat x, y pairs, map
 * pixels) from the token to where it would end up. Nothing is paid until it's done.
 */
export const movePlan = table(
  { name: 'move_plan' },
  {
    creatureId: t.u64().primaryKey(),
    sceneId: t.u64(),
    path: t.array(t.f64()),
  }
);

/** A token on a scene. Each scene keeps its own; a creature can be on several. */
export const sceneToken = table(
  {
    name: 'scene_token',
    indexes: [
      { accessor: 'byScene', algorithm: 'btree', columns: ['sceneId'] },
      { accessor: 'byCreature', algorithm: 'btree', columns: ['creatureId'] },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    sceneId: t.u64(),
    creatureId: t.u64(),
    x: t.f64(),
    y: t.f64(),
  }
);

/** The scene each person is in. */
export const playerScene = table(
  {
    name: 'player_scene',
    indexes: [{ accessor: 'byScene', algorithm: 'btree', columns: ['sceneId'] }],
  },
  {
    identity: t.identity().primaryKey(),
    sceneId: t.u64(),
  }
);

// ---------------------------------------------------------------------------
// Definitions the SM can create, rename and rewire
// ---------------------------------------------------------------------------

/**
 * A stat definition. `role` ties a stat to a mechanic so it can be renamed
 * freely: vitality (HP), intelligence (MP, mana skills), agility (Stamina, AP),
 * recovery, resistance, obscurity, awareness, or empty for none.
 */
export const statDef = table(
  { name: 'stat_def', public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    name: t.string(),
    role: t.string(),
    description: t.string(),
  }
);

/**
 * A skill definition. Its `yaml` says what it does. `role`, `element`,
 * `usesMana`, `usesStamina`, `dealsDamage`, `damageStatId`, `item` and
 * `noTarget` are from before skills were YAML: kept so old games can convert.
 */
export const skillDef = table(
  { name: 'skill_def', public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    name: t.string(),
    description: t.string(),
    role: t.string(),
    element: t.string(),
    usesMana: t.bool(),
    usesStamina: t.bool(),
    dealsDamage: t.bool(),
    /** Stat whose level is the number of damage dice (0 = first linked stat). */
    damageStatId: t.u64(),
    /** Every new character starts with this skill at level 1. */
    starter: t.bool(),
    /** What the creature uses for it, shown in the actions table: Fists, Sword, Shield. */
    item: t.string().default(''),
    /** Used on yourself or the world, never at another creature (Running, Cooking). */
    noTarget: t.bool().default(false),
    /**
     * The skill's behaviour: item, target, costs, grants, revokes, on_use and
     * hooks (see skills/spec.ts). The older columns above are only read to
     * write this the first time; the YAML is what the game runs.
     */
    yaml: t.string().default(''),
  }
);

/** Titles the SM has defined. `yaml` holds what the title gives (see skills/titles.ts). */
export const titleDef = table(
  { name: 'title_def', public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    name: t.string(),
    description: t.string(),
    yaml: t.string(),
  }
);

/** A skill a creature holds only because of a title. It goes when no title grants it. */
export const titleSkill = table(
  {
    name: 'title_skill',
    indexes: [{ accessor: 'byCreature', algorithm: 'btree', columns: ['creatureId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    creatureId: t.u64(),
    skillId: t.u64(),
  }
);

/** Which stats a skill feeds, and how its XP splits between them. */
export const skillStatLink = table(
  {
    name: 'skill_stat_link',
    public: true,
    indexes: [{ accessor: 'bySkill', algorithm: 'btree', columns: ['skillId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    skillId: t.u64(),
    statId: t.u64(),
    weight: t.f64(),
  }
);

// ---------------------------------------------------------------------------
// Creatures: players and monsters are the same thing
// ---------------------------------------------------------------------------

export const creature = table(
  { name: 'creature' },
  {
    id: t.u64().primaryKey().autoInc(),
    name: t.string(),
    species: t.string(),
    age: t.string(),
    className: t.string(),
    titles: t.array(t.string()),
    /** The player who controls it. None means the SM controls it. */
    owner: t.option(t.identity()),
    tokenUrl: t.string(),
    level: t.u32(),
    hp: t.f64(),
    maxHp: t.f64(),
    mp: t.f64(),
    maxMp: t.f64(),
    stamina: t.f64(),
    maxStamina: t.f64(),
    ap: t.f64(),
    /** Unused since scenes (scene_token). */
    onMap: t.bool(),
    mapX: t.f64(),
    mapY: t.f64(),
    alive: t.bool(),
    /** Turns left to Luck back from zero HP. */
    zeroHpTurns: t.u32(),
    /** A Luck attempt was made this turn while at zero HP. */
    reviveTried: t.bool(),
    /** Subtraction this creature may apply to its next roll (from an enemy's missed Luck). */
    luckBonus: t.u32(),
    /** The SM set it: the creature's next roll fails outright. */
    disadvantage: t.bool().default(false),
    /** Metres moved this turn in an encounter. */
    moved: t.f64().default(0),
  }
);

export const creatureStat = table(
  {
    name: 'creature_stat',
    indexes: [
      { accessor: 'byCreature', algorithm: 'btree', columns: ['creatureId'] },
      { accessor: 'byCreatureStat', algorithm: 'btree', columns: ['creatureId', 'statId'] },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    creatureId: t.u64(),
    statId: t.u64(),
    xp: t.f64(),
    level: t.u32(),
  }
);

export const creatureSkill = table(
  {
    name: 'creature_skill',
    indexes: [
      { accessor: 'byCreature', algorithm: 'btree', columns: ['creatureId'] },
      { accessor: 'byCreatureSkill', algorithm: 'btree', columns: ['creatureId', 'skillId'] },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    creatureId: t.u64(),
    skillId: t.u64(),
    xp: t.f64(),
    level: t.u32(),
  }
);

// ---------------------------------------------------------------------------
// Encounters and the event queue
// ---------------------------------------------------------------------------

export const encounter = table(
  { name: 'encounter' },
  {
    id: t.u64().primaryKey().autoInc(),
    name: t.string(),
    active: t.bool(),
    round: t.u32(),
    turnIndex: t.u32(),
    startedAt: t.timestamp(),
  }
);

export const participant = table(
  {
    name: 'participant',
    indexes: [{ accessor: 'byEncounter', algorithm: 'btree', columns: ['encounterId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    encounterId: t.u64(),
    creatureId: t.u64(),
    speedRoll: t.u32(),
    order: t.u32(),
  }
);

/** Every action button pressed during an encounter, for splitting kill XP. */
export const actionLog = table(
  {
    name: 'action_log',
    indexes: [{ accessor: 'byEncounterCreature', algorithm: 'btree', columns: ['encounterId', 'creatureId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    encounterId: t.u64(),
    creatureId: t.u64(),
    skillId: t.u64(),
    at: t.timestamp(),
  }
);

/**
 * The SM's queue. It holds events, not changes: each event becomes its changes
 * when the SM ends combat or pushes. Kinds: kill, award_skill_xp, award_stat_xp,
 * set_stat_level, set_skill_level, grant_skill, remove_skill, grant_title,
 * remove_title, heal, message.
 */
export const queuedEvent = table(
  { name: 'queued_event' },
  {
    id: t.u64().primaryKey().autoInc(),
    seq: t.u64(),
    kind: t.string(),
    creatureId: t.u64(),
    otherId: t.u64(),
    defId: t.u64(),
    amount: t.f64(),
    text: t.string(),
    encounterId: t.u64(),
    queuedAt: t.timestamp(),
  }
);

// ---------------------------------------------------------------------------
// Notifications, requests, rolls and appraisals
// ---------------------------------------------------------------------------

export const notification = table(
  {
    name: 'notification',
    indexes: [{ accessor: 'byRecipient', algorithm: 'btree', columns: ['recipient'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    recipient: t.identity(),
    kind: t.string(),
    text: t.string(),
    requestId: t.u64(),
    read: t.bool(),
    createdAt: t.timestamp(),
  }
);

/**
 * Something waiting on someone's answer. Kinds: appraisal (target chooses what
 * to share), action (SM accepts, declines or rolls Fate), attack (defender
 * chooses to defend or take it).
 */
export const request = table(
  {
    name: 'request',
    indexes: [
      { accessor: 'byResponder', algorithm: 'btree', columns: ['responder'] },
      { accessor: 'byRequester', algorithm: 'btree', columns: ['requester'] },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    kind: t.string(),
    status: t.string(),
    requester: t.identity(),
    /** Who must answer. For monsters and unowned creatures this is an SM. */
    responder: t.identity(),
    actorId: t.u64(),
    targetId: t.u64(),
    skillId: t.u64(),
    text: t.string(),
    result: t.string(),
    createdAt: t.timestamp(),
    /** A Fate roll on a stat rather than a skill. */
    statId: t.u64().default(0n),
    /** What the player said they're trying. */
    note: t.string().default(''),
    /** The roll_log row waiting on this request (a flat Fate roll). */
    rollId: t.u64().default(0n),
    /** The skill use waiting on this request. */
    runId: t.u64().default(0n),
  }
);

/**
 * A skill use part-way through its steps, waiting on a pop-up (a challenge,
 * Luck, consent or an appraisal). One per target.
 */
export const skillRun = table(
  { name: 'skill_run' },
  {
    id: t.u64().primaryKey().autoInc(),
    creatureId: t.u64(),
    skillId: t.u64(),
    /** Which of the skill's actions ('' for the skill itself). */
    action: t.string(),
    targetId: t.u64(),
    /** 'main' or 'fail' (a fate's on_fail list). */
    branch: t.string(),
    step: t.u32(),
    /** What has happened so far (success, challenge, chosen numbers...), as JSON. */
    vars: t.string(),
    requester: t.identity(),
  }
);

/** A lasting change on a creature: Invisibility, Running. */
export const effect = table(
  {
    name: 'effect',
    indexes: [{ accessor: 'byCreature', algorithm: 'btree', columns: ['creatureId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    creatureId: t.u64(),
    skillId: t.u64(),
    name: t.string(),
    /** Multipliers by key (a stat role, move_limit, move_cost), as JSON. */
    mods: t.string(),
    /** '' or how the creature hides: 'skill' or 'obscurity'. */
    hide: t.string(),
    /** 'turn' (ends with the creature's turn) or 'sm' (the SM ends it). */
    lasts: t.string(),
    createdAt: t.timestamp(),
  }
);

/** Whether one creature has spotted another that is hiding. */
export const sighting = table(
  {
    name: 'sighting',
    indexes: [
      { accessor: 'byHider', algorithm: 'btree', columns: ['hiderId'] },
      { accessor: 'byViewer', algorithm: 'btree', columns: ['viewerId'] },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    effectId: t.u64(),
    hiderId: t.u64(),
    viewerId: t.u64(),
    seen: t.bool(),
  }
);

/** When a creature last opened a knowledge entry, for Memory. */
export const knowledgeSeen = table(
  {
    name: 'knowledge_seen',
    indexes: [{ accessor: 'byCreature', algorithm: 'btree', columns: ['creatureId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    creatureId: t.u64(),
    key: t.string(),
    /** Last time it was opened and recalled. */
    openedAt: t.timestamp(),
    /** Whether the last attempt to open it was recalled. */
    recalled: t.bool(),
    checkedAt: t.timestamp(),
  }
);

/** Public log of rolls, so the table can see Fate at work. Covert rolls are not logged. */
export const rollLog = table(
  { name: 'roll_log' },
  {
    id: t.u64().primaryKey().autoInc(),
    at: t.timestamp(),
    creatureId: t.u64(),
    skillId: t.u64(),
    kind: t.string(),
    text: t.string(),
    roll: t.u32(),
    ceiling: t.u32(),
    level: t.u32(),
    success: t.bool(),
    /** A failed Fate roll that Luck can still be used on. */
    luckable: t.bool(),
    /** The SM pressed disadvantage: this roll is a guaranteed loss. */
    locked: t.bool(),
    /** Creature that may receive a penalty subtraction if Luck misses. */
    opponentId: t.u64(),
    /** What was tried, in words, without the numbers (the Fate log's Description). */
    description: t.string().default(''),
    /** Rolled, but the SM hasn't set the challenge yet: the dice are still spinning. */
    pending: t.bool().default(false),
  }
);

/** What one Appraisal or Insight showed its viewer. Snapshot taken at the time. */
export const appraisal = table(
  {
    name: 'appraisal',
    indexes: [{ accessor: 'byViewer', algorithm: 'btree', columns: ['viewer'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    viewer: t.identity(),
    viewerCreatureId: t.u64(),
    targetId: t.u64(),
    skillName: t.string(),
    roll: t.u32(),
    ceiling: t.u32(),
    success: t.bool(),
    revealed: t.array(t.string()),
    perceived: t.array(t.string()),
    fineGrained: t.bool(),
    /** JSON snapshot of the sections the viewer can see. */
    snapshot: t.string(),
    createdAt: t.timestamp(),
  }
);

/** A creature's private note. Only that creature's controller and the SM can read it. */
export const note = table(
  {
    name: 'note',
    indexes: [{ accessor: 'byAuthor', algorithm: 'btree', columns: ['author'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    author: t.identity(),
    title: t.string(),
    body: t.string(),
    createdAt: t.timestamp(),
    /** The creature that wrote it. 0 for the SM's own notes and notes from before creatures owned them. */
    creatureId: t.u64().default(0n),
  }
);

/**
 * A knowledgebase article. Its id is <kind>.<slug> (rules.luck, lore.the_old_war)
 * and reading it needs knowledge.<id>. Rules articles come from
 * docs/knowledgebase/rules; the SM writes lore articles.
 */
export const article = table(
  { name: 'article' },
  {
    id: t.string().primaryKey(),
    kind: t.string(),
    title: t.string(),
    body: t.string(),
  }
);

/**
 * A link between two creatures that lets them message each other, opened by a
 * skill's `message` step (Telepathy). Only the two ends can read it.
 */
export const channel = table(
  {
    name: 'channel',
    indexes: [
      { accessor: 'byA', algorithm: 'btree', columns: ['aId'] },
      { accessor: 'byB', algorithm: 'btree', columns: ['bId'] },
    ],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    aId: t.u64(),
    bId: t.u64(),
    /** The skill that opened it. */
    via: t.string(),
    openedAt: t.timestamp(),
    expiresAtMicros: t.i64(),
    /** A mind link: never expires. */
    permanent: t.bool().default(false),
  }
);

export const chatMessage = table(
  {
    name: 'chat_message',
    indexes: [{ accessor: 'byChannel', algorithm: 'btree', columns: ['channelId'] }],
  },
  {
    id: t.u64().primaryKey().autoInc(),
    channelId: t.u64(),
    fromId: t.u64(),
    text: t.string(),
    at: t.timestamp(),
  }
);

/** Built-in skills this database has already been given (private). */
export const seedApplied = table({ name: 'seed_applied' }, { name: t.string().primaryKey() });

const spacetimedb = schema({
  seedApplied,
  player,
  setting,
  mapState,
  scene,
  sceneToken,
  playerScene,
  statDef,
  skillDef,
  skillStatLink,
  titleDef,
  titleSkill,
  skillRun,
  effect,
  sighting,
  knowledgeSeen,
  movePlan,
  creature,
  creatureStat,
  creatureSkill,
  encounter,
  participant,
  actionLog,
  queuedEvent,
  notification,
  request,
  rollLog,
  appraisal,
  note,
  article,
  channel,
  chatMessage,
});

export default spacetimedb;

export type Ctx = ReducerCtx<InferSchema<typeof spacetimedb>>;
