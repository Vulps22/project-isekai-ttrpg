import { SenderError, t } from 'spacetimedb/server';
import spacetimedb, { type Ctx } from '../schema';
import { rules, statByRole, syncTitles } from '../helpers';
import { levelForXp } from '../rules/rules';
import { parseSkillYaml, summaryColumns } from '../skills/spec';
import { slug } from '../skills/permissions';
import { parseTitleYaml } from '../skills/titles';
import { isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml';
import { knownNames, specOf, requirePerm } from '../skills/engine';

const STAT_ROLES = ['', 'vitality', 'intelligence', 'agility', 'recovery', 'resistance', 'obscurity', 'awareness'];

export const setSetting = spacetimedb.reducer(
  { key: t.string(), value: t.f64() },
  (ctx, { key, value }) => {
    requirePerm(ctx, 'admin.rules');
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
    requirePerm(ctx, 'admin.map.edit');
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
    requirePerm(ctx, 'admin.rules');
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
    requirePerm(ctx, 'admin.rules');
    const row = ctx.db.statDef.id.find(id);
    if (!row) throw new SenderError('No such stat.');
    checkStatRole(ctx, role, id);
    ctx.db.statDef.id.update({ ...row, name: name.trim() || row.name, role, description });
  }
);

export const deleteStat = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  requirePerm(ctx, 'admin.rules');
  for (const r of [...ctx.db.creatureStat.iter()]) if (r.statId === id) ctx.db.creatureStat.id.delete(r.id);
  for (const l of [...ctx.db.skillStatLink.iter()]) if (l.statId === id) ctx.db.skillStatLink.id.delete(l.id);
  for (const s of [...ctx.db.skillDef.iter()]) if (s.damageStatId === id) ctx.db.skillDef.id.update({ ...s, damageStatId: 0n });
  ctx.db.statDef.id.delete(id);
});

// --- Skills -----------------------------------------------------------------

const SkillInput = t.object('SkillInput', {
  name: t.string(),
  description: t.string(),
  starter: t.bool(),
  yaml: t.string(),
});

const LinkInput = t.object('LinkInput', { statId: t.u64(), weight: t.f64() });

/** Check a skill before saving. Bad YAML is refused with every mistake listed. */
function cleanSkill(ctx: Ctx, input: { name: string; description: string; starter: boolean; yaml: string }) {
  if (!input.name.trim()) throw new SenderError('Skills need a name.');
  const r = parseSkillYaml(input.yaml, knownNames(ctx));
  if (!r.ok) throw new SenderError(r.errors.join('\n'));
  return {
    name: input.name.trim(),
    description: input.description,
    starter: input.starter,
    yaml: input.yaml,
    ...summaryColumns(r.spec),
  };
}

const LEGACY = { role: '', damageStatId: 0n };

export const createSkill = spacetimedb.reducer({ input: SkillInput }, (ctx, { input }) => {
  requirePerm(ctx, 'admin.rules');
  const skill = ctx.db.skillDef.insert({ id: 0n, ...LEGACY, ...cleanSkill(ctx, input) });
  ctx.db.seedApplied.insert({ name: `yaml:${skill.id}` });
  ensureManaLink(ctx, skill.id);
});

export const updateSkill = spacetimedb.reducer({ id: t.u64(), input: SkillInput }, (ctx, { id, input }) => {
  requirePerm(ctx, 'admin.rules');
  const row = ctx.db.skillDef.id.find(id);
  if (!row) throw new SenderError('No such skill.');
  const name = row.name;
  ctx.db.skillDef.id.update({ ...row, ...cleanSkill(ctx, input) });
  ensureManaLink(ctx, id);
  // Titles name their skills: follow a rename.
  const now = ctx.db.skillDef.id.find(id)!.name;
  if (now !== name) {
    for (const t of [...ctx.db.titleDef.iter()]) {
      const yaml = renameSkillInYaml(t.yaml, name, now);
      if (yaml !== t.yaml) ctx.db.titleDef.id.update({ ...t, yaml });
    }
  }
});

export const deleteSkill = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  requirePerm(ctx, 'admin.rules');
  for (const r of [...ctx.db.creatureSkill.iter()]) if (r.skillId === id) ctx.db.creatureSkill.id.delete(r.id);
  for (const r of [...ctx.db.titleSkill.iter()]) if (r.skillId === id) ctx.db.titleSkill.id.delete(r.id);
  for (const l of [...ctx.db.skillStatLink.bySkill.filter(id)]) ctx.db.skillStatLink.id.delete(l.id);
  ctx.db.skillDef.id.delete(id);
});

/** Replace the stats a skill feeds and the weights of its XP split. */
export const setSkillLinks = spacetimedb.reducer(
  { skillId: t.u64(), links: t.array(LinkInput) },
  (ctx, { skillId, links }) => {
    requirePerm(ctx, 'admin.rules');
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
  if (!skill || !intel || specOf(ctx, skill).costs.mana === undefined) return;
  const links = [...ctx.db.skillStatLink.bySkill.filter(skillId)];
  if (!links.some(l => l.statId === intel.id)) {
    ctx.db.skillStatLink.insert({ id: 0n, skillId, statId: intel.id, weight: 1 });
  }
}

// --- Knowledgebase ----------------------------------------------------------

/**
 * Write or rewrite a lore article. A new one (id '') takes its id from the
 * title: lore.<slug>. Creatures read it once a skill grants knowledge.lore.<slug>.
 */
export const saveLore = spacetimedb.reducer(
  { id: t.string(), title: t.string(), body: t.string() },
  (ctx, { id, title, body }) => {
    requirePerm(ctx, 'admin.rules');
    const tt = title.trim();
    if (!tt) throw new SenderError('Articles need a title.');
    if (body.length > 50000) throw new SenderError('That article is too long.');
    if (id) {
      const row = ctx.db.article.id.find(id);
      if (!row || row.kind !== 'lore') throw new SenderError('Only lore articles can be edited here.');
      ctx.db.article.id.update({ ...row, title: tt, body: body.trim() });
      return;
    }
    const newId = `lore.${slug(tt)}`;
    if (ctx.db.article.id.find(newId)) throw new SenderError(`There's already an article called ${tt}.`);
    ctx.db.article.insert({ id: newId, kind: 'lore', title: tt, body: body.trim() });
  }
);

export const deleteLore = spacetimedb.reducer({ id: t.string() }, (ctx, { id }) => {
  requirePerm(ctx, 'admin.rules');
  const row = ctx.db.article.id.find(id);
  if (!row || row.kind !== 'lore') throw new SenderError('Only lore articles can be deleted.');
  ctx.db.article.id.delete(id);
});
// --- Titles -----------------------------------------------------------------

const TitleInput = t.object('TitleInput', { name: t.string(), description: t.string(), yaml: t.string() });

function cleanTitle(ctx: Ctx, input: { name: string; description: string; yaml: string }, selfId: bigint) {
  const name = input.name.trim();
  if (!name) throw new SenderError('Titles need a name.');
  for (const d of ctx.db.titleDef.iter()) {
    if (d.id !== selfId && d.name.trim().toLowerCase() === name.toLowerCase()) throw new SenderError(`There is already a title called ${d.name}.`);
  }
  const r = parseTitleYaml(input.yaml, [...ctx.db.skillDef.iter()].map(s => s.name));
  if (!r.ok) throw new SenderError(r.errors.join('\n'));
  return { name, description: input.description, yaml: input.yaml };
}

/** Creatures holding a title, by name. */
function holders(ctx: Ctx, name: string) {
  const key = name.trim().toLowerCase();
  return [...ctx.db.creature.iter()].filter(c => c.titles.some(t => t.trim().toLowerCase() === key));
}

export const createTitle = spacetimedb.reducer({ input: TitleInput }, (ctx, { input }) => {
  requirePerm(ctx, 'admin.rules');
  const row = ctx.db.titleDef.insert({ id: 0n, ...cleanTitle(ctx, input, 0n) });
  for (const c of holders(ctx, row.name)) syncTitles(ctx, c.id);
});

export const updateTitle = spacetimedb.reducer({ id: t.u64(), input: TitleInput }, (ctx, { id, input }) => {
  requirePerm(ctx, 'admin.rules');
  const row = ctx.db.titleDef.id.find(id);
  if (!row) throw new SenderError('No such title.');
  const next = cleanTitle(ctx, input, id);
  const affected = holders(ctx, row.name);
  ctx.db.titleDef.id.update({ ...row, ...next });
  for (const c of affected) {
    if (next.name !== row.name) {
      const old = row.name.trim().toLowerCase();
      const cur = ctx.db.creature.id.find(c.id)!;
      ctx.db.creature.id.update({ ...cur, titles: cur.titles.map(t => (t.trim().toLowerCase() === old ? next.name : t)) });
    }
    syncTitles(ctx, c.id);
  }
});

export const deleteTitle = spacetimedb.reducer({ id: t.u64() }, (ctx, { id }) => {
  requirePerm(ctx, 'admin.rules');
  const row = ctx.db.titleDef.id.find(id);
  if (!row) return;
  const key = row.name.trim().toLowerCase();
  ctx.db.titleDef.id.delete(id);
  for (const c of holders(ctx, row.name)) {
    ctx.db.creature.id.update({ ...c, titles: c.titles.filter(t => t.trim().toLowerCase() !== key) });
    syncTitles(ctx, c.id);
  }
});

/** Swap one skill name for another in a title's skills list. */
function renameSkillInYaml(yaml: string, from: string, to: string): string {
  const doc = parseDocument(yaml);
  const skills = doc.get('skills');
  if (!isMap(skills) && !isSeq(skills)) return yaml;
  let changed = false;
  for (const item of skills.items) {
    const node = isPair(item) ? item.key : item;
    if (isScalar(node) && typeof node.value === 'string' && node.value.trim().toLowerCase() === from.trim().toLowerCase()) {
      node.value = to;
      changed = true;
    }
  }
  return changed ? doc.toString() : yaml;
}
