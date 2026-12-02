import { allowed, sheetPerm, statKey } from '@/game/skills';
import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';
import { useSpacetimeDB, useTable } from 'spacetimedb/react';
import type { Identity } from 'spacetimedb';
import { toast } from 'sonner';
import { DbConnection, tables } from '@/module_bindings';
import type {
  Article,
  MovePlan,
  Effect,
  KnowledgeSeen,
  Appraisal,
  Note,
  Creature,
  CreatureSkill,
  CreatureStat,
  Encounter,
  PlayerScene,
  Scene,
  SceneToken,
  Notification,
  Participant,
  Player,
  Request,
  RollLog,
  Setting,
  SkillDef, TitleDef,
  SkillStatLink,
  StatDef,
  QueuedEvent,
  Channel,
  ChatMessage,
} from '@/module_bindings/types';
import { chime } from './chime';

/** Pop-ups that arrive together (say, the SM applying the queue) show one at a time. */
const POPUP_SPACING_MS = 2000;
let nextPopupAt = 0;
function popup(n: Notification) {
  const now = Date.now();
  const at = Math.max(now, nextPopupAt);
  nextPopupAt = at + POPUP_SPACING_MS;
  setTimeout(() => {
    chime();
    if (n.kind === 'levelup') toast.success(n.text);
    else if (n.kind === 'request') toast.warning(n.text);
    else toast(n.text);
  }, at - now);
}

export interface Game {
  ready: boolean;
  connected: boolean;
  identity?: Identity;
  me?: Player;
  isSm: boolean;
  players: readonly Player[];
  settings: Map<string, Setting>;
  /** Scenes I can see: all of them for the SM. */
  scenes: readonly Scene[];
  sceneTokens: readonly SceneToken[];
  /** Moves being planned that I may see (mine, or others' with inner thought). */
  movePlans: readonly MovePlan[];
  /** Who's in which scene (just me, for players). */
  playerScenes: readonly PlayerScene[];
  /** The scene I'm in. */
  scene?: Scene;
  stats: StatDef[];
  skills: SkillDef[];
  titles: TitleDef[];
  statById: Map<bigint, StatDef>;
  skillById: Map<bigint, SkillDef>;
  links: readonly SkillStatLink[];
  creatures: readonly Creature[];
  creatureById: Map<bigint, Creature>;
  creatureStats: readonly CreatureStat[];
  creatureSkills: readonly CreatureSkill[];
  encounters: readonly Encounter[];
  participants: readonly Participant[];
  rolls: readonly RollLog[];
  /** The roll log has loaded (so new rows after this are fresh rolls). */
  rollsReady: boolean;
  notifications: readonly Notification[];
  requests: readonly Request[];
  appraisals: readonly Appraisal[];
  /** My private notes (the SM gets everyone's). */
  notes: readonly Note[];
  /** Knowledgebase articles I may read. */
  articles: readonly Article[];
  queue: readonly QueuedEvent[];
  /** Effects on my creatures (the SM sees every effect). */
  effects: readonly Effect[];
  /** When my creatures last recalled each knowledge entry. */
  knowledge: readonly KnowledgeSeen[];
  /** Links (Telepathy) with one of my creatures at either end, and what's been said. */
  channels: readonly Channel[];
  messages: readonly ChatMessage[];
  /** May any creature of mine do or see this? The SM may do anything. */
  can: (permission: string) => boolean;
  /** May this creature of mine? */
  canSelf: (creatureId: bigint, permission: string) => boolean;
  /** Does this creature itself have the permission (from its skills and titles), whoever I am? */
  creatureCan: (creatureId: bigint, permission: string) => boolean;
  /**
   * Can I read this field of a sheet (entity.sheet.<section>.<field>[.xp])? The same
   * for every creature's sheet; any creature I control can grant it. The SM reads everything.
   */
  sees: (creatureId: bigint, section: string, field: string, xp?: boolean) => boolean;
  /** Can I act for this creature? (I own it, or I'm the SM.) */
  controls: (c: Creature | undefined) => boolean;
  /** Calls a reducer and shows any error as a toast. */
  call: <T>(fn: (conn: DbConnection) => Promise<T>) => Promise<T | undefined>;
}

const GameContext = createContext<Game | null>(null);

export const sameId = (a?: Identity | null, b?: Identity | null) =>
  !!a && !!b && a.toHexString() === b.toHexString();

export function GameProvider({ children }: { children: ReactNode }) {
  const { isActive, identity, getConnection } = useSpacetimeDB();
  const [players, pReady] = useTable(tables.player);
  const [settingRows] = useTable(tables.setting);
  const [scenes] = useTable(tables.visibleScenes);
  const [sceneTokens] = useTable(tables.visibleSceneTokens);
  const [movePlans] = useTable(tables.visibleMovePlans);
  const [playerScenes] = useTable(tables.visiblePlayerScenes);
  const [statRows, sReady] = useTable(tables.statDef);
  const [skillRows] = useTable(tables.skillDef);
  const [titleRows] = useTable(tables.titleDef);
  const [links] = useTable(tables.skillStatLink);
  const [creatures] = useTable(tables.visibleCreatures);
  const [creatureStats] = useTable(tables.visibleCreatureStats);
  const [creatureSkills] = useTable(tables.visibleCreatureSkills);
  const [encounters] = useTable(tables.visibleEncounters);
  const [participants] = useTable(tables.visibleParticipants);
  const [rolls, rollsReady] = useTable(tables.visibleRolls);
  const [requests] = useTable(tables.myRequests);
  const [appraisals] = useTable(tables.myAppraisals);
  const [notes] = useTable(tables.myNotes);
  const [articles] = useTable(tables.myArticles);
  const [queue] = useTable(tables.smQueue);
  const [effects] = useTable(tables.myEffects);
  const [knowledge] = useTable(tables.myKnowledge);
  const [channels] = useTable(tables.myChannels);
  const [messages] = useTable(tables.myMessages);
  const [permRows] = useTable(tables.myPermissions);

  // Each new notification pops up with the same-pitch chime, 2 seconds apart.
  // Rows replayed when the subscription first loads are old news: no chime.
  const seen = useRef(new Set<string>());
  const readyRef = useRef(false);
  const [notifications, nReady] = useTable(tables.myNotifications, {
    onInsert: n => {
      const key = String(n.id);
      if (seen.current.has(key)) return;
      seen.current.add(key);
      if (!readyRef.current) return;
      popup(n);
    },
  });

  readyRef.current = nReady;

  const game = useMemo<Game>(() => {
    const me = players.find(p => sameId(p.identity, identity));
    const isSm = !!me?.isSm;
    const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
    const stats = [...statRows].sort((a, b) => Number(a.id - b.id));
    const skills = [...skillRows].sort(byName);
    const creatureById = new Map(creatures.map(c => [c.id, c]));
    const perms = new Map(permRows.map(p => [p.creatureId, p]));
    const can = (permission: string) => isSm || permRows.some(p => allowed(p.grants, p.revokes, permission));
    const creatureCan = (creatureId: bigint, permission: string) => {
      const p = perms.get(creatureId);
      return !!p && allowed(p.grants, p.revokes, permission);
    };
    const canSelf = (creatureId: bigint, permission: string) => isSm || creatureCan(creatureId, permission);
    return {
      ready: pReady && sReady,
      connected: isActive,
      identity,
      me,
      isSm,
      players,
      settings: new Map(settingRows.map(s => [s.key, s])),
      scenes: [...scenes].sort((a, b) => Number(a.id - b.id)),
      sceneTokens,
      movePlans,
      playerScenes,
      scene: scenes.find(s => s.id === playerScenes.find(p => sameId(p.identity, identity))?.sceneId),
      stats,
      skills,
      titles: [...titleRows].sort(byName),
      statById: new Map(stats.map(s => [s.id, s])),
      skillById: new Map(skills.map(s => [s.id, s])),
      links,
      creatures,
      creatureById,
      creatureStats,
      creatureSkills,
      encounters,
      participants,
      rolls,
      rollsReady,
      notifications,
      requests,
      appraisals,
      notes,
      articles,
      queue,
      effects,
      knowledge,
      channels,
      messages,
      can,
      canSelf,
      creatureCan,
      sees: (_creatureId, section, field, xp) => can(sheetPerm(section, field, xp)),
      controls: c => !!c && (isSm || sameId(c.owner, identity)),
      call: async fn => {
        const conn = getConnection() as DbConnection | null;
        if (!conn) {
          toast.error('Not connected to the System.');
          return undefined;
        }
        try {
          return await fn(conn);
        } catch (e) {
          toast.error(e instanceof Error ? e.message : String(e));
          return undefined;
        }
      },
    };
  }, [
    players, pReady, sReady, isActive, identity, settingRows, scenes, sceneTokens, movePlans, playerScenes, statRows, skillRows, titleRows, links, creatures,
    creatureStats, creatureSkills, encounters, participants, rolls, rollsReady, notifications, requests, appraisals, notes, articles, queue, effects, knowledge,
    channels, messages, permRows, getConnection,
  ]);

  return <GameContext.Provider value={game}>{children}</GameContext.Provider>;
}

export function useGame() {
  const g = useContext(GameContext);
  if (!g) throw new Error('useGame must be used inside GameProvider');
  return g;
}

/** Helpers for reading one creature's window. */
export function useCreatureSheet(creatureId: bigint) {
  const g = useGame();
  return useMemo(() => {
    const creature = g.creatureById.get(creatureId);
    const stats = g.stats.map(def => ({
      def,
      row: g.creatureStats.find(r => r.creatureId === creatureId && r.statId === def.id),
    }));
    const skills = g.creatureSkills
      .filter(r => r.creatureId === creatureId)
      .map(row => ({
        row,
        def: g.skillById.get(row.skillId),
        feeds: g.links.filter(l => l.skillId === row.skillId).map(l => g.statById.get(l.statId)?.name ?? '?'),
      }))
      .filter(s => !!s.def)
      .sort((a, b) => a.def!.name.localeCompare(b.def!.name));
    const statLevel = (role: string) => stats.find(s => s.def.role === role)?.row?.level ?? 1;
    /** Stat levels by their skill-maths names: stat.strength, stat.vitality… */
    const statLevels = new Map<string, number>();
    for (const st of stats) {
      statLevels.set(statKey(st.def.name), st.row?.level ?? 1);
      if (st.def.role) statLevels.set(`stat.${st.def.role}`, st.row?.level ?? 1);
    }
    const encounter = g.encounters.find(
      e => e.active && g.participants.some(p => p.encounterId === e.id && p.creatureId === creatureId)
    );
    return { creature, stats, skills, statLevel, statLevels, encounter, apMax: statLevel('agility') };
  }, [g, creatureId]);
}
