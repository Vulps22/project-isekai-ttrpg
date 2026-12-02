import type { Ctx } from './schema';
import { DEFAULT_SETTINGS } from './helpers';
import { KB_RULES, KB_VERSION } from './knowledgebase.generated';
import { statKey } from './skills/engine';
import { migrateToScenes } from './reducers/scenes';
import { EMPTY_SPEC, cachedSpec as specOf, parseSkillYaml, summaryColumns } from './skills/spec';

function summaryOf(yaml: string) {
  const r = parseSkillYaml(yaml);
  return summaryColumns(r.ok ? r.spec : EMPTY_SPEC);
}

/** Starting stats from the design doc. Role ties each one to a mechanic. */
const STATS: Array<[name: string, role: string, description: string]> = [
  ['Strength', '', 'Physical power'],
  ['Agility', 'agility', 'Drives Stamina and Action Points'],
  ['Intelligence', 'intelligence', 'All the thinky jobs. Drives MP'],
  ['Charisma', '', 'Convincing people'],
  ['Obscurity', 'obscurity', 'How hard you are for others to see or read'],
  ['Awareness', 'awareness', 'Passive sense of the world'],
  ['Recovery', 'recovery', 'How fast pools regenerate and conditions wear off'],
  ['Vitality', 'vitality', 'Drives HP'],
  ['Resistance', 'resistance', 'Passive armour against every attack'],
];

interface SeedSkill {
  name: string;
  description: string;
  starter?: boolean;
  feeds: string[];
  yaml: string;
}

const attack = (roll: string, type: string) => `on_use:\n  - attack:\n      roll: "${roll}"\n      type: ${type}\n`;
const MANA = 'costs:\n  mana: level * setting.mana_cost_per_level\n';
const STAMINA = 'costs:\n  stamina: level * setting.stamina_cost_per_level\n';
const FATE_SM = 'on_use:\n  - fate:\n      against: sm\nxp: if(success, challenge, challenge / 2)\n';

const APPRAISAL_V2 = 'grants:\n  - entity.sheet.*\ncosts:\n  ap: 1\non_use:\n  - reveal:\n      show: [basics]\n      ask_target: true\n';
const APPRAISAL_YAML = APPRAISAL_V2 + '      on_refuse: [bars]\n';

const SKILLS: SeedSkill[] = [
  // The senses and body every new character starts with. Without them you see and do nothing.
  { name: 'Sight', description: 'See the map, the turn order and the Fate log', starter: true, feeds: ['Awareness'],
    yaml: 'grants:\n  - table.map\n  - table.encounter\n  - table.fate_log\n  - entity.sheet.basics.species\n  - entity.sheet.basics.age\n  - entity.sheet.pools.health\n' },
  { name: 'Body', description: 'Move, act and speak, and have HP and Stamina', starter: true, feeds: [],
    yaml: 'grants:\n  - entity.self.move\n  - entity.self.act\n  - entity.self.speak\n  - entity.pools.hp\n  - entity.pools.stamina\n' },
  { name: 'Memory', description: 'Keep notes and recall what you know', starter: true, feeds: ['Intelligence'],
    yaml: 'grants:\n  - table.notes\n  - table.knowledge\n  - knowledge.rules.*\nhooks:\n  - memory\nxp: if(success, staleness, 0)\n' },
  { name: 'Perfect Recall', description: 'Never forget', feeds: ['Intelligence'], yaml: 'hooks:\n  - recall\n' },
  { name: 'Luck', description: 'After a failed Fate roll, try to bring the number down', starter: true, feeds: [],
    yaml: 'hooks:\n  - luck\n' },
  { name: 'Reaction', description: 'Sets turn order, and defends against attacks', starter: true, feeds: ['Agility', 'Intelligence'],
    yaml: 'hooks:\n  - defend\n  - initiative\n' },
  { name: 'Appraisal', description: "Read your own status window, and ask to see another creature's", starter: true, feeds: ['Awareness'],
    yaml: APPRAISAL_YAML },
  { name: 'Scrutinise', description: "See what a creature isn't making obvious", feeds: ['Awareness'],
    yaml: 'on_use:\n  - reveal:\n      show: [basics]\n      ask_target: true\n  - fate:\n      against: target.obscurity\n  - reveal:\n      show: [stats, pools, titles, level]\n' },
  { name: 'Insight', description: 'Covertly see what a creature can do and carries', feeds: ['Awareness'],
    yaml: 'grants:\n  - entity.xp.fractions\ncosts:\n  ap: 0\non_use:\n  - fate:\n      against: target.obscurity\n      covert: true\n  - reveal:\n      show: [actions, skills, items]\n      covert: true\nxp: if(success, target.obscurity, 0)\n' },
  { name: 'Running', description: 'Move twice as far this turn, for half the Stamina', starter: true, feeds: ['Agility'],
    yaml: 'item: Legs\ntarget: none\non_use:\n  - effect:\n      move_limit: 2\n      move_cost: 0.5\n      lasts: turn\nxp: distance\n' },
  { name: 'Sneak', description: 'Slip past unseen', feeds: ['Obscurity', 'Agility'],
    yaml: 'target: none\n' + STAMINA + 'on_use:\n  - effect:\n      hide: skill\n      lasts: sm\nxp: target.awareness\n' },
  { name: 'Invisibility', description: 'Turn invisible', feeds: ['Obscurity', 'Intelligence'],
    yaml: 'target: none\ncosts:\n  ap: 1\n  mana: level\non_use:\n  - effect:\n      obscurity: 1 + level / 10\n      hide: obscurity\n      lasts: sm\nxp: target.awareness\n' },
  { name: 'Shield Block', description: 'Raise your shield as you defend', feeds: ['Strength', 'Agility', 'Resistance'],
    yaml: 'item: Shield\ndefence: true\ncosts:\n  ap: level\n  stamina: level * setting.stamina_cost_per_level\nxp: if(success, attack, 0)\n' },
  { name: 'Punch', description: 'Hit someone with your fist', starter: true, feeds: ['Strength', 'Agility'],
    yaml: 'item: Fists\n' + STAMINA + attack('{stat.strength}d{level}', 'physical') },
  { name: 'Swordcraft', description: 'Attack with a bladed weapon', feeds: ['Strength', 'Agility'],
    yaml: 'item: Sword\n' + STAMINA + attack('{stat.strength}d{level}', 'physical (slashing)') },
  { name: 'Fireball', description: 'Throw a ball of fire that burns everything in its blast', feeds: ['Intelligence'],
    yaml: 'choose:\n  radius:\n    min: 0\n    max: level\ntarget: area(radius)\ncosts:\n  ap: 1\n  mana: radius\n' + attack('{stat.intelligence}d{level}', 'magic (fire)') + 'xp: damage\n' },
  { name: 'Telepathy', description: 'Read minds, or form a mind link', feeds: ['Intelligence', 'Awareness'],
    yaml: 'grants:\n  - table.messaging\nactions:\n  Mind reading:\n    costs:\n      mana: level\n    on_use:\n      - fate:\n          against: target.obscurity\n          covert: true\n      - ask_sm\n  Mind link:\n    costs:\n      mana: level\n    on_use:\n      - link:\n          max: max(1, ceil(log2(level)))\n' },
  { name: 'Cooking', description: 'Cook food', feeds: ['Intelligence', 'Agility'], yaml: 'target: none\n' + FATE_SM },
  { name: 'Lockpicking', description: 'Open a lock without the key', feeds: ['Agility', 'Intelligence'], yaml: 'item: Lockpicks\ntarget: none\n' + FATE_SM },
  { name: 'Paralysis', description: 'A condition: the creature cannot move', feeds: [],
    yaml: 'revokes:\n  - entity.self.move\n' },
  ...['Heat', 'Cold', 'Lightning', 'Holy', 'Unholy', 'Poison', 'Physical', 'Mental'].map(el => ({
    name: `${el} Resistance`,
    description: el === 'Poison' ? 'Resist poison and disease' : `Resist ${el.toLowerCase()} attacks`,
    feeds: ['Resistance'],
    yaml: `hooks:\n  - resist: ${el.toLowerCase()}\n${el === 'Heat' ? '  - resist: fire\n' : ''}xp: if(fraction <= 0.5, absorbed, 0)\n`,
  })),
];

/** Built-in skills that were renamed: old name to new. */
const RENAMED: Record<string, string> = { Sword: 'Swordcraft' };

/** The YAML a pre-YAML skill means, from its old columns. */
export function legacyYaml(ctx: Ctx, d: {
  role: string; element: string; usesMana: boolean; usesStamina: boolean; dealsDamage: boolean;
  damageStatId: bigint; item: string; noTarget: boolean; id: bigint;
}): string {
  const lines: string[] = [];
  if (d.item) lines.push(`item: ${d.item}`);
  if (d.noTarget) lines.push('target: none');
  const costs: string[] = [];
  if (d.role === 'appraisal') costs.push('  ap: 1');
  if (d.role === 'insight') costs.push('  ap: 0');
  if (d.usesMana) costs.push('  mana: level * setting.mana_cost_per_level');
  if (d.usesStamina) costs.push('  stamina: level * setting.stamina_cost_per_level');
  if (costs.length) lines.push('costs:', ...costs);
  if (d.role === 'appraisal') lines.push('grants:', '  - entity.sheet.*');

  const hooks: string[] = [];
  if (d.role === 'luck') hooks.push('  - luck');
  if (d.role === 'reaction') hooks.push('  - defend', '  - initiative');
  if (d.role === 'resistance' && d.element) hooks.push(`  - resist: ${d.element}`);
  if (d.role === 'immunity' && d.element) hooks.push(`  - immune: ${d.element}`);

  if (d.dealsDamage) {
    const statId = d.damageStatId !== 0n ? d.damageStatId : [...ctx.db.skillStatLink.bySkill.filter(d.id)][0]?.statId;
    const stat = statId !== undefined ? ctx.db.statDef.id.find(statId) : undefined;
    const count = stat ? `{${statKey(stat.name)}}` : '1';
    lines.push('on_use:', '  - attack:', `      roll: "${count}d{level}"`, `      type: ${d.element || 'physical'}`);
  } else if (d.role === 'appraisal') {
    lines.push('on_use:', '  - reveal:', '      show: [basics, stats]', '      ask_target: true');
  } else if (d.role === 'insight') {
    lines.push('on_use:', '  - reveal:', '      show: [basics, pools, stats, skills, xp]', '      covert: true');
  } else if (!hooks.length) {
    lines.push('on_use:', '  - ask_sm');
  }
  if (hooks.length) lines.push('hooks:', ...hooks);
  return lines.length ? lines.join('\n') + '\n' : '';
}

export function seedDefaults(ctx: Ctx) {
  for (const [key, [value, label]] of Object.entries(DEFAULT_SETTINGS)) {
    if (!ctx.db.setting.key.find(key)) ctx.db.setting.insert({ key, value, label });
  }
  // Settings no rule uses any more.
  for (const key of ['fine_grained_level']) if (ctx.db.setting.key.find(key)) ctx.db.setting.key.delete(key);
  if (!ctx.db.mapState.id.find(0)) ctx.db.mapState.insert({ id: 0, imageUrl: '', gridSize: 50 });
  migrateToScenes(ctx);

  const fresh = ctx.db.statDef.count() === 0n;
  if (fresh) {
    for (const [name, role, description] of STATS) ctx.db.statDef.insert({ id: 0n, name, role, description });
  }
  addMissingSeedSkills(ctx, fresh);
  syncRules(ctx);
}

/** Bring the rules articles in line with docs/knowledgebase/rules, once per version. */
function syncRules(ctx: Ctx) {
  const key = `kb:${KB_VERSION}`;
  if (ctx.db.seedApplied.name.find(key)) return;
  ctx.db.seedApplied.insert({ name: key });
  const want = new Map(KB_RULES.map(r => [`rules.${r.slug}`, r]));
  for (const row of [...ctx.db.article.iter()]) {
    if (row.kind === 'rules' && !want.has(row.id)) ctx.db.article.id.delete(row.id);
  }
  for (const [id, r] of want) {
    const row = { id, kind: 'rules', title: r.title, body: r.body };
    if (ctx.db.article.id.find(id)) ctx.db.article.id.update(row);
    else ctx.db.article.insert(row);
  }
}

/**
 * Add any seed skill this database hasn't had yet, so new built-in skills reach
 * existing games. Each seed skill is offered once: if the SM later deletes or
 * renames it, it stays gone. New starter skills are granted to every creature.
 * Skills from before YAML get their YAML written once, from the seed or their
 * old columns.
 */
function addMissingSeedSkills(ctx: Ctx, fresh: boolean) {
  const statIds = new Map([...ctx.db.statDef.iter()].map(s => [s.name, s.id]));
  const existing = new Set([...ctx.db.skillDef.iter()].map(s => s.name));
  const creatures = [...ctx.db.creature.iter()];
  const seedByName = new Map(SKILLS.map(s => [s.name, s]));

  // Convert every pre-YAML skill once.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `yaml:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    if (def.yaml.trim()) continue;
    const yaml = seedByName.get(def.name)?.yaml ?? legacyYaml(ctx, def);
    ctx.db.skillDef.id.update({ ...def, ...summaryOf(yaml), yaml });
  }

  // Sheet permissions lost their self/other level (2026-12-01): entity.sheet.self.x -> entity.sheet.x.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `sheetperm:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    const yaml = def.yaml.replace(/entity\.sheet\.self\./g, 'entity.sheet.').replace(/entity\.sheet\.self\b/g, 'entity.sheet');
    if (yaml !== def.yaml) ctx.db.skillDef.id.update({ ...def, yaml });
  }

  // Plainer seed descriptions (2026-12-01): replace ones the SM hasn't changed.
  const plainer: Record<string, string> = {
    'Throw a punch. Everyone can': 'Hit someone with your fist',
    'Open what was meant to stay shut': 'Open a lock without the key',
    'Make food worth eating': 'Cook food',
    'Vanish outright': 'Turn invisible',
    'Slip past unseen': 'Move quietly and stay out of sight',
    'Hurl a ball of fire. It spreads as you level': 'Throw a ball of fire. It hits a wider area at higher levels',
    'Speak mind to mind': 'Talk to another creature mind to mind',
    'Run. Drains Stamina': 'Run. Costs Stamina',
    'After a failed Fate roll, try to shave the number down': 'After a failed Fate roll, try to bring the number down',
    'Take the hit on a shield': 'Block a hit with a shield',
  };
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `desc-plain:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    const next = plainer[def.description];
    if (next) ctx.db.skillDef.id.update({ ...def, description: next });
  }

  // Appraisal costs a flat 1 AP (2026-12-01), not nothing: any skill that asks the target to be appraised.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `appraisal-ap:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    const asks = specOf(def.yaml).onUse.some(st => st.kind === 'reveal' && st.askTarget);
    const yaml = def.yaml.replace(/^(\s+)ap:\s*0\s*$/m, '$1ap: 1');
    if (asks && yaml !== def.yaml) ctx.db.skillDef.id.update({ ...def, yaml });
  }

  // Only Insight shows XP fractions (2026-12-01): covert reveal skills grant entity.xp.fractions.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `xp-fractions:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    const covert = specOf(def.yaml).onUse.some(st => st.kind === 'reveal' && st.covert);
    if (!covert || def.yaml.includes('entity.xp.fractions')) continue;
    const yaml = /^grants:\s*$/m.test(def.yaml)
      ? def.yaml.replace(/^grants:\s*$/m, 'grants:\n  - entity.xp.fractions')
      : `grants:\n  - entity.xp.fractions\n${def.yaml}`;
    ctx.db.skillDef.id.update({ ...def, ...summaryOf(yaml), yaml });
  }

  // Rules articles are permission-gated (2026-12-01): whatever opens the Knowledge tab also grants knowledge.rules.*.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `kb-rules:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    if (!/^\s+-\s*table\.knowledge\s*$/m.test(def.yaml) || def.yaml.includes('knowledge.rules')) continue;
    const yaml = def.yaml.replace(/^(\s+)-\s*table\.knowledge\s*$/m, '$1- table.knowledge\n$1- knowledge.rules.*');
    ctx.db.skillDef.id.update({ ...def, ...summaryOf(yaml), yaml });
  }

  // The skills plan (2026-12-02): built-in skills get the YAML that drives the knowledgebase pages.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `skills-v2:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    const name = RENAMED[def.name] ?? def.name;
    const seed = seedByName.get(name);
    if (!seed) continue;
    ctx.db.skillDef.id.update({ ...def, name, description: seed.description, ...summaryOf(seed.yaml), yaml: seed.yaml });
    existing.add(name);
    ctx.db.seedApplied.insert({ name });
  }

  // A refused Appraisal still shows the pool bars, without numbers (2026-12-02). Only an untouched Appraisal.
  for (const def of [...ctx.db.skillDef.iter()]) {
    const key = `appraisal-bars:${def.id}`;
    if (ctx.db.seedApplied.name.find(key)) continue;
    ctx.db.seedApplied.insert({ name: key });
    if (def.yaml !== APPRAISAL_V2) continue;
    ctx.db.skillDef.id.update({ ...def, ...summaryOf(APPRAISAL_YAML), yaml: APPRAISAL_YAML });
  }

  for (const s of SKILLS) {
    if (ctx.db.seedApplied.name.find(s.name)) continue;
    ctx.db.seedApplied.insert({ name: s.name });
    if (existing.has(s.name)) continue;
    const skill = ctx.db.skillDef.insert({
      id: 0n,
      name: s.name,
      description: s.description,
      role: '',
      damageStatId: 0n,
      starter: s.starter ?? false,
      ...summaryOf(s.yaml),
      yaml: s.yaml,
    });
    ctx.db.seedApplied.insert({ name: `yaml:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `sheetperm:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `appraisal-ap:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `desc-plain:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `xp-fractions:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `kb-rules:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `skills-v2:${skill.id}` });
    ctx.db.seedApplied.insert({ name: `appraisal-bars:${skill.id}` });
    for (const stat of s.feeds) {
      const statId = statIds.get(stat);
      if (statId !== undefined) ctx.db.skillStatLink.insert({ id: 0n, skillId: skill.id, statId, weight: 1 });
    }
    if (!fresh && skill.starter) {
      for (const c of creatures) ctx.db.creatureSkill.insert({ id: 0n, creatureId: c.id, skillId: skill.id, xp: 0, level: 1 });
    }
  }
}
