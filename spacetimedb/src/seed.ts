import type { Ctx } from './schema';
import { DEFAULT_SETTINGS } from './helpers';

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
  role?: string;
  element?: string;
  usesMana?: boolean;
  usesStamina?: boolean;
  dealsDamage?: boolean;
  damageStat?: string;
  starter?: boolean;
  feeds: string[];
}

const SKILLS: SeedSkill[] = [
  { name: 'Luck', description: 'After a failed Fate roll, try to shave the number down', role: 'luck', starter: true, feeds: [] },
  { name: 'Reaction', description: 'Sets turn order, and defends against attacks', role: 'reaction', starter: true, feeds: ['Agility', 'Intelligence'] },
  { name: 'Appraisal', description: "Ask to see another creature's basics and stats", role: 'appraisal', starter: true, feeds: ['Awareness'] },
  { name: 'Insight', description: 'Covertly read a whole status window', role: 'insight', feeds: ['Awareness'] },
  { name: 'Running', description: 'Run. Drains Stamina', role: 'running', usesStamina: true, starter: true, feeds: ['Agility'] },
  { name: 'Sneak', description: 'Slip past unseen', feeds: ['Obscurity'] },
  { name: 'Invisibility', description: 'Vanish outright', usesMana: true, feeds: ['Obscurity', 'Intelligence'] },
  { name: 'Shield Block', description: 'Take the hit on a shield', feeds: ['Resistance', 'Strength'] },
  { name: 'Sword', description: 'Swing a sword', dealsDamage: true, damageStat: 'Strength', feeds: ['Strength', 'Agility'] },
  { name: 'Fireball', description: 'Hurl a ball of fire', element: 'heat', usesMana: true, dealsDamage: true, damageStat: 'Intelligence', feeds: ['Intelligence'] },
  { name: 'Cooking', description: 'Make food worth eating', feeds: ['Intelligence', 'Agility'] },
  { name: 'Lockpicking', description: 'Open what was meant to stay shut', feeds: ['Agility', 'Intelligence'] },
  ...['Heat', 'Cold', 'Lightning', 'Holy', 'Unholy', 'Poison', 'Physical', 'Mental'].map(el => ({
    name: `${el} Resistance`,
    description: el === 'Poison' ? 'Resist poison and disease' : `Resist ${el.toLowerCase()} attacks`,
    role: 'resistance',
    element: el.toLowerCase(),
    feeds: ['Resistance'],
  })),
];

export function seedDefaults(ctx: Ctx) {
  for (const [key, [value, label]] of Object.entries(DEFAULT_SETTINGS)) {
    if (!ctx.db.setting.key.find(key)) ctx.db.setting.insert({ key, value, label });
  }
  if (!ctx.db.mapState.id.find(0)) ctx.db.mapState.insert({ id: 0, imageUrl: '', gridSize: 50 });
  if (ctx.db.statDef.count() > 0n) return;

  const statIds = new Map<string, bigint>();
  for (const [name, role, description] of STATS) {
    statIds.set(name, ctx.db.statDef.insert({ id: 0n, name, role, description }).id);
  }
  for (const s of SKILLS) {
    const skill = ctx.db.skillDef.insert({
      id: 0n,
      name: s.name,
      description: s.description,
      role: s.role ?? '',
      element: s.element ?? '',
      usesMana: s.usesMana ?? false,
      usesStamina: s.usesStamina ?? false,
      dealsDamage: s.dealsDamage ?? false,
      damageStatId: s.damageStat ? statIds.get(s.damageStat)! : 0n,
      starter: s.starter ?? false,
    });
    for (const stat of s.feeds) {
      ctx.db.skillStatLink.insert({ id: 0n, skillId: skill.id, statId: statIds.get(stat)!, weight: 1 });
    }
  }
}
