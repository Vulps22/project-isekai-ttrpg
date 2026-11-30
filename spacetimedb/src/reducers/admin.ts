import { SenderError, t } from 'spacetimedb/server';
import spacetimedb, { type Ctx } from '../schema';
import { requireSm, rules, statByRole } from '../helpers';
import { levelForXp } from '../rules/rules';

const STAT_ROLES = ['', 'vitality', 'intelligence', 'agility', 'recovery', 'resistance', 'obscurity', 'awareness'];
const SKILL_ROLES = ['', 'luck', 'reaction', 'appraisal', 'insight', 'resistance', 'immunity', 'running'];

export const setSetting = spacetimedb.reducer(
  { key: t.string(), value: t.f64() },
  (ctx, { key, value }) => {
    requireSm(ctx);
    if (!Number.isFinite(value)) throw new SenderError('Settings must be numbers.');
    const row = ctx.db.setting.key.find(key);
    if (!row) throw new SenderError(`No setting called ${key}.`);
    ctx.db.setting.key.update({ ...row, value });
    // The XP curve changed: re-read every level off the new curve.
    if (key === 'xp_base' || key === 'xp_growth') {
      const s = rules(ctx);
      for (const r of [...ctx.db.creatureStat.iter()]) ctx.db.creatureStat.id.update({ ...r, level: levelForXp(r.xp, s) });
      for (const r of [...ctx.db.creatureSkill.iter()]) ctx.db.creatureSkill.id.update({ ...r, level: levelForXp(r.xp, s) });
    }
  }
);

export const setMap = spacetimedb.reducer(
  { imageUrl: t.string(), gridSize: t.u32() },
  (ctx, { imageUrl, gridSize }) => {
    requireSm(ctx);
    ctx.db.mapState.id.update({ id: 0, imageUrl: imageUrl.trim(), gridSize: Math.max(10, gridSize) });
  }
);

// --- Stats ------------------------------------------------------------------

function checkStatRole(ctx: Ctx, role: string, selfId: bigint) {
  if (!STAT_ROLES.includes(role)) throw new SenderError(`Unknown stat role "${role}".`);
  if (role) {
    const holder = statByRole(ctx, role);
    if (holder && holder.id !== selfId) throw new SenderError(`${holder.name} already has the ${role} role.`);
  }
}

export const createStat = spacetimedb.reducer(
  { name: t.string(), role: t.string(), description: t.string() },
  (ctx, { name, role, description }) => {
    requireSm(ctx);
    if (!name.trim()) throw new SenderError('Stats need a name.');
    checkStatRole(ctx, role, 0n);
    const stat = ctx.db.statDef.insert({ id: 0n, name: name.trim(), role, description });
    // Every creature gets the new stat at level 1.
    for (const c of [...ctx.db.creature.iter()]) {
      ctx.db.creatureStat.insert({ id: 0n, creatureId: c.id, statId: stat.id, xp: 0, level: 1 });
    }
  }
);

export const updateStat = spacetimedb.reducer(
  { id: t.u64(), name: t.string(), role: t.string(), description: t.string() },
  (ctx, { id, name, role, description }) => {
    requireSm(ctx);
    const row = ctx.db.statDef.id.find(id);
    if (!row) throw new SenderError('No such stat.');
    checkStatRole(ctx, role, id);
    ctx.db.statDef.id.update({ ...row, name: name.trim() || row.name, role, description });
  }
);

export const deleteStat = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  requireSm(ctx);
  for (const r of [...ctx.db.creatureStat.iter()]) if (r.statId === id) ctx.db.creatureStat.id.delete(r.id);
  for (const l of [...ctx.db.skillStatLink.iter()]) if (l.statId === id) ctx.db.skillStatLink.id.delete(l.id);
  for (const s of [...ctx.db.skillDef.iter()]) if (s.damageStatId === id) ctx.db.skillDef.id.update({ ...s, damageStatId: 0n });
  ctx.db.statDef.id.delete(id);
});

// --- Skills -----------------------------------------------------------------

const SkillInput = t.object('SkillInput', {
  name: t.string(),
  description: t.string(),
  role: t.string(),
  element: t.string(),
  usesMana: t.bool(),
  usesStamina: t.bool(),
  dealsDamage: t.bool(),
  damageStatId: t.u64(),
  starter: t.bool(),
  item: t.string(),
  noTarget: t.bool(),
});

const LinkInput = t.object('LinkInput', { statId: t.u64(), weight: t.f64() });

function cleanSkill(input: {
  name: string; description: string; role: string; element: string; usesMana: boolean;
  usesStamina: boolean; dealsDamage: boolean; damageStatId: bigint; starter: boolean; item: string; noTarget: boolean;
}) {
  if (!input.name.trim()) throw new SenderError('Skills need a name.');
  if (!SKILL_ROLES.includes(input.role)) throw new SenderError(`Unknown skill role "${input.role}".`);
  return { ...input, name: input.name.trim(), element: input.element.trim().toLowerCase(), item: input.item.trim() };
}

export const createSkill = spacetimedb.reducer({ input: SkillInput }, (ctx, { input }) => {
  requireSm(ctx);
  const skill = ctx.db.skillDef.insert({ id: 0n, ...cleanSkill(input) });
  ensureManaLink(ctx, skill.id);
});

export const updateSkill = spacetimedb.reducer({ id: t.u64(), input: SkillInput }, (ctx, { id, input }) => {
  requireSm(ctx);
  if (!ctx.db.skillDef.id.find(id)) throw new SenderError('No such skill.');
  ctx.db.skillDef.id.update({ id, ...cleanSkill(input) });
  ensureManaLink(ctx, id);
});

export const deleteSkill = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  requireSm(ctx);
  for (const r of [...ctx.db.creatureSkill.iter()]) if (r.skillId === id) ctx.db.creatureSkill.id.delete(r.id);
  for (const l of [...ctx.db.skillStatLink.bySkill.filter(id)]) ctx.db.skillStatLink.id.delete(l.id);
  ctx.db.skillDef.id.delete(id);
});

/** Replace the stats a skill feeds and the weights of its XP split. */
export const setSkillLinks = spacetimedb.reducer(
  { skillId: t.u64(), links: t.array(LinkInput) },
  (ctx, { skillId, links }) => {
    requireSm(ctx);
    if (!ctx.db.skillDef.id.find(skillId)) throw new SenderError('No such skill.');
    for (const l of [...ctx.db.skillStatLink.bySkill.filter(skillId)]) ctx.db.skillStatLink.id.delete(l.id);
    const seen = new Set<bigint>();
    for (const l of links) {
      if (seen.has(l.statId) || !ctx.db.statDef.id.find(l.statId)) continue;
      seen.add(l.statId);
      ctx.db.skillStatLink.insert({ id: 0n, skillId, statId: l.statId, weight: Math.max(0, l.weight) });
    }
    ensureManaLink(ctx, skillId);
  }
);

/** Any skill that uses mana also feeds Intelligence. */
function ensureManaLink(ctx: Ctx, skillId: bigint) {
  const skill = ctx.db.skillDef.id.find(skillId);
  const intel = statByRole(ctx, 'intelligence');
  if (!skill?.usesMana || !intel) return;
  const links = [...ctx.db.skillStatLink.bySkill.filter(skillId)];
  if (!links.some(l => l.statId === intel.id)) {
    ctx.db.skillStatLink.insert({ id: 0n, skillId, statId: intel.id, weight: 1 });
  }
}
