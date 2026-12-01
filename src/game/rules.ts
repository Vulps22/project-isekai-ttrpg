import { skillDoes } from '@/game/skills';
import type { Game } from './GameContext';

/**
 * The rules of the game, written for players, for the Knowledge tab.
 *
 * Bodies are built from the live game: stat and skill names come from their
 * role (so renames show up), and numbers come from the settings table (so
 * the SM's tuning shows up). Paragraphs are split on blank lines; lines that
 * start with "- " are bullets, and lines that start with "| " are table rows.
 */
export interface Rule {
  id: string;
  title: string;
  /** Extra words people might search for. */
  tags: string;
  body: (r: RuleWords) => string;
}

export interface RuleWords {
  stat: (role: string, fallback: string) => string;
  skill: (role: string, fallback: string) => string;
  set: (key: string, fallback: number) => number;
  pct: (key: string, fallback: number) => string;
  xpAt: (level: number) => string;
}

export function ruleWords(g: Game): RuleWords {
  const set = (key: string, fallback: number) => g.settings.get(key)?.value ?? fallback;
  return {
    stat: (role, fallback) => g.stats.find(s => s.role === role)?.name ?? fallback,
    skill: (role, fallback) => g.skills.find(s => skillDoes(s, role))?.name ?? fallback,
    set,
    pct: (key, fallback) => `${Math.round(set(key, fallback) * 1000) / 10}%`,
    xpAt: level => {
      const base = set('xp_base', 100);
      const growth = set('xp_growth', 0.11);
      const xp = level <= 1 ? 0 : (base * (Math.pow(1 + growth, level - 1) - 1)) / growth;
      return Math.round(xp).toLocaleString('en-GB');
    },
  };
}

export const RULES: Rule[] = [
  {
    id: 'system-master',
    title: 'The System Master',
    tags: 'sm gm game master dm referee',
    body: () => `The System Master (SM) runs the game and is in charge at all times.

- They can give or take skills, titles and items, and overwrite any stat.
- They can set the challenge on any roll, or put you at a disadvantage.
- Changes they make wait in a queue, so play never pauses for bookkeeping.

Every rule here is a default. If the SM says otherwise, the SM is right.`,
  },
  {
    id: 'status-window',
    title: 'Your status window',
    tags: 'character sheet window name level class titles',
    body: () => `Your status window is your character sheet. From the top, it shows your name, level, class and titles, then your HP, MP and Stamina bars, then your stats. Below those are your actions, skills and items.

Players and monsters use exactly the same window. There is no mechanical difference between them.`,
  },
  {
    id: 'levels',
    title: 'Levels and the XP curve',
    tags: 'xp experience level up curve cap',
    body: r => `Everything that levels uses one curve: skills, stats and your overall level. Going from level 1 to 2 costs ${r.set('xp_base', 100)} XP, and each later level costs ${r.pct('xp_growth', 0.11)} more than the one before.

| Level | Total XP (about)
| 10 | ${r.xpAt(10)}
| 20 | ${r.xpAt(20)}
| 40 | ${r.xpAt(40)}
| 70 | ${r.xpAt(70)}
| 100 | ${r.xpAt(100)}

There is no level cap. Your overall level comes from the combined XP of all your stats.

XP is a decimal underneath, and your window shows it rounded.`,
  },
  {
    id: 'stats',
    title: 'Stats',
    tags: 'stat attributes passive strength agility intelligence charisma',
    body: r => `Stats are passive capacities. You don't press a stat; your skills feed it.

- ${r.stat('vitality', 'Vitality')} drives HP.
- ${r.stat('intelligence', 'Intelligence')} drives MP.
- ${r.stat('agility', 'Agility')} drives Stamina and Action Points.
- ${r.stat('recovery', 'Recovery')} sets how fast your pools come back.
- ${r.stat('resistance', 'Resistance')} is your passive armour against every attack.
- ${r.stat('obscurity', 'Obscurity')} is how hard you are to see or read.
- ${r.stat('awareness', 'Awareness')} is your passive sense of the world.

Stats grow when the skills that feed them earn XP. There are no points to spend.`,
  },
  {
    id: 'skills',
    title: 'Skills',
    tags: 'skill abilities use xp feeds grow',
    body: r => `A skill is something you choose to do, like pressing a button: a sword swing, a Fireball, cooking. Each skill has its own level.

Skills grow by use. Outside an encounter, each use earns ${r.set('use_xp', 1)} XP. Inside an encounter, your uses are counted and decide how kill XP is split (see Kill XP).

A skill's XP flows on into the stats it feeds, so using a skill also grows those stats.`,
  },
  {
    id: 'pools',
    title: 'HP, MP, Stamina and AP',
    tags: 'pools health hit points mana stamina action points max',
    body: r => `Pools are what you spend and lose. They aren't stats; stats drive them.

- HP is driven by ${r.stat('vitality', 'Vitality')}. At zero, you are dying.
- MP is driven by ${r.stat('intelligence', 'Intelligence')} and pays for mana skills.
- Stamina is driven by ${r.stat('agility', 'Agility')} and pays for physical skills like ${r.skill('running', 'Running')}.
- AP is your ${r.stat('agility', 'Agility')} level and pays for actions in an encounter.

Every new creature starts with ${r.set('base_hp', 10)} HP, ${r.set('base_mp', 10)} MP and ${r.set('base_stamina', 10)} Stamina. Each time a driving stat levels up, a Fate from 1 to the stat's new level is added to that pool's maximum.`,
  },
  {
    id: 'recovery',
    title: 'Recovery and regeneration',
    tags: 'regen heal rest recovery turn',
    body: r => `At the end of each round of an encounter, every pool (HP, MP, Stamina and AP) climbs by your ${r.stat('recovery', 'Recovery')} level, up to its maximum.

AP doesn't reset each turn. If you burn it on a big skill, you wait for it to come back.

Natural healing is ${r.stat('recovery', 'Recovery')}. Active healing is just another skill.`,
  },
  {
    id: 'fate',
    title: 'Fate rolls',
    tags: 'roll dice chance success fail pass check challenge',
    body: () => `There are no modifiers. Your level decides. A Fate roll picks a whole number from 1 up to the challenge's level, and you succeed if it lands at or under your level.

- Level 5 against a level 50 challenge: roll 1 to 50, needing 5 or under (10%).
- Level 50 against a level 5 challenge: roll 1 to 5, needing 50 or under (always).

Against another creature, the challenge is their level. For anything else, like picking a lock, the SM sets the challenge while the Fate spins.

Fate is read low: low is good.`,
  },
  {
    id: 'luck',
    title: 'Luck',
    tags: 'luck reroll save failed penalty backfire',
    body: r => `${r.skill('luck', 'Luck')} is a skill you can use after a failed Fate roll. It rolls from 1 to double your ${r.skill('luck', 'Luck')} level, so it's always 50/50.

- At or under your ${r.skill('luck', 'Luck')} level, it works: the number is taken off your failed roll. If that brings the roll down to your level, you pass.
- Above it, it misses, and the miss has a price. If you were up against a creature, they get the margin off their own next roll. If not, the SM turns it into a consequence: miss by 2 and you stumble, miss by 25 and the soup is on fire.

${r.skill('luck', 'Luck')} has no cooldown. The price of missing is the limit.`,
  },
  {
    id: 'disadvantage',
    title: 'Disadvantage',
    tags: 'disadvantage guaranteed fail sm lock',
    body: () => `The SM can put you at a disadvantage. Your next roll, whatever it is, fails, and Luck can't save it.

It shows as a red line on your status window until that roll happens.`,
  },
  {
    id: 'encounters',
    title: 'Encounters and turns',
    tags: 'combat fight encounter round turn initiative',
    body: () => `The SM starts an encounter when a fight (or anything turn-by-turn) begins. One turn is ten seconds in the game, not real time.

During an encounter, actions cost AP, every skill you press is counted for the XP split, and pools regenerate at the end of each round.

When the encounter ends, the SM's queue is applied: kills, XP and anything else they've noted.`,
  },
  {
    id: 'speed',
    title: 'Speed and turn order',
    tags: 'initiative speed turn order first reaction',
    body: r => `When an encounter starts, everyone makes a Speed roll from 1 up to their ${r.skill('reaction', 'Reaction')} level. The highest goes first.

Speed is read high, where Fate is read low. It isn't pass or fail; it only decides when you act. The stronger fighter usually goes first, but an underdog can get lucky.`,
  },
  {
    id: 'action-points',
    title: 'Action Points (AP)',
    tags: 'ap action points cost turn',
    body: r => `In an encounter, every action costs AP. Your AP pool is your ${r.stat('agility', 'Agility')} level.

An action costs ${r.set('ap_cost_per_level', 1)} AP per level of the skill used. Mighty skills eat more of your turn; cheap ones can be chained.

Mana skills also cost ${r.set('mana_cost_per_level', 1)} MP per level, and Stamina skills ${r.set('stamina_cost_per_level', 1)} Stamina per level, in or out of an encounter.

${r.skill('appraisal', 'Appraisal')} costs a flat 1 AP whatever its level, and ${r.skill('insight', 'Insight')} is free.`,
  },
  {
    id: 'attacks',
    title: 'Attacking and defending',
    tags: 'attack defend defence reaction hit miss dodge',
    body: r => `When you attack, the target chooses to defend or take it.

Defending Fates their ${r.skill('reaction', 'Reaction')} against your attack's level. It costs AP like any skill (their ${r.skill('reaction', 'Reaction')} level in AP), so a drained fighter can't react. If the defence works, the attack misses.

If they take it, or the defence fails, the attack goes against their ${r.stat('resistance', 'Resistance')} (see Damage and Resistance).`,
  },
  {
    id: 'damage',
    title: 'Damage and Resistance',
    tags: 'damage resistance armour armor dice hit floor',
    body: r => `Everyone resists attacks passively. The attacker rolls from 1 up to the target's ${r.stat('resistance', 'Resistance')} level and lands if the roll is at or under their skill level.

The same roll sets how hard it hits: a 1 does full damage, a roll at the ${r.stat('resistance', 'Resistance')} level does ${r.pct('damage_floor', 0.1)}, sliding evenly between. ${r.stat('resistance', 'Resistance')} never cancels a hit completely.

Damage dice: the stat the skill uses is the number of dice, and the skill's level is the size of each. A level 10 Fireball with 10 ${r.stat('intelligence', 'Intelligence')} rolls ten d10s.

Damage comes straight off HP.`,
  },
  {
    id: 'named-resistances',
    title: 'Named resistances',
    tags: 'heat cold lightning holy unholy poison physical mental element',
    body: r => `Named resistances (Heat, Cold, Poison and so on) are skills. When an attack has a matching element, your named resistance is used instead of plain ${r.stat('resistance', 'Resistance')} if it's higher.

They level by use and feed ${r.stat('resistance', 'Resistance')}.`,
  },
  {
    id: 'immunities',
    title: 'Immunities',
    tags: 'immune immunity element',
    body: () => `Not everyone has immunities; the system or the SM grants them. An immunity is a skill with a level, and it's Fated against an attack of its element. Standing on the sun takes far more than a match flame.

If the immunity wins, you take no damage at all. It's the only thing that beats the damage floor.`,
  },
  {
    id: 'zero-hp',
    title: 'Zero HP and death',
    tags: 'death dying dead unconscious revive zero hp',
    body: r => `At zero HP you get a number of turns equal to your level divided by 10, at least one.

Each turn you can use ${r.skill('luck', 'Luck')} to Fate your way back. A success leaves you on 1 HP, alive by sheer dumb luck. Run out of turns and the character is dead.

The SM can still bring someone back.`,
  },
  {
    id: 'kill-xp',
    title: 'Kill XP',
    tags: 'kill xp reward punch up down level gap',
    body: r => `A kill's XP comes from the level gap.

- Punching up pays a share of what the victim's level is worth, so it grows fast with the gap. A level 1 who kills a level 70 can jump to about level 20.
- Punching down keeps ${r.pct('punch_down_factor', 0.8)} of it for each level you are above the victim.
- It's never zero.

The SM notes who got the kill, and the XP lands when the encounter ends or they push the queue.`,
  },
  {
    id: 'xp-split',
    title: 'How XP is split',
    tags: 'split share xp skills stats use',
    body: () => `During an encounter, every skill you press is counted. Kill XP is divided across your skills in proportion to use, then each skill's share flows on into the stats it feeds.

Example: 100 sword swings and 20 shield blocks gives 5/6 to the sword and 1/6 to the shield.

If you pressed nothing, the XP spreads evenly across your stats.`,
  },
  {
    id: 'appraisal',
    title: 'Appraisal',
    tags: 'appraise look inspect basics stats permission',
    body: r => `Everyone can ${r.skill('appraisal', 'Appraisal')}. It shows a creature's basics (name, age, class, titles, level) and stats.

It asks permission. The target can say Yes, No, or Choose exactly what to share. Then your ${r.skill('appraisal', 'Appraisal')} is Fated against their ${r.stat('obscurity', 'Obscurity')}. If you win, you see everything it allows, whatever they said.`,
  },
  {
    id: 'insight',
    title: 'Insight',
    tags: 'insight covert spy read whole window skills xp decimals',
    body: r => `${r.skill('insight', 'Insight')} is a covert, enhanced Appraisal. It reads the whole window: basics, pools, stats, skills and XP. At level ${r.set('fine_grained_level', 50)} and up, it shows exact XP decimals.

It asks nobody. Your ${r.skill('insight', 'Insight')} is Fated against their ${r.stat('obscurity', 'Obscurity')}.

They might notice, though: their ${r.stat('awareness', 'Awareness')} is Fated against your ${r.stat('obscurity', 'Obscurity')}, and if they win, they're told who's reading them.`,
  },
  {
    id: 'obscurity',
    title: 'Obscurity and Awareness',
    tags: 'hide hidden stealth notice sneak',
    body: r => `${r.stat('obscurity', 'Obscurity')} is one number across your whole window. It hides your window from ${r.skill('appraisal', 'Appraisal')} and ${r.skill('insight', 'Insight')}, and it hides your own snooping from others.

${r.stat('awareness', 'Awareness')} is your passive sense of the world. It decides whether you notice someone using ${r.skill('insight', 'Insight')} on you. ${r.skill('appraisal', 'Appraisal')} and ${r.skill('insight', 'Insight')} both feed it.`,
  },
  {
    id: 'revealed',
    title: 'Revealed, Perceived and Remembered',
    tags: 'revealed perceived remembered hidden ???? knowledge',
    body: () => `What you learn about a creature is marked by how you know it.

- Revealed: they chose to share it.
- Perceived: their Obscurity tried to hide it and failed.
- Remembered (amber): a later look was refused or failed, so you're going on what you saw before. It may have changed.

Anything you've never seen shows as ????.`,
  },
  {
    id: 'asking',
    title: 'Doing things',
    tags: 'action request accept decline sm challenge lockpick',
    body: () => `When you do something with a skill, the SM (or whoever it affects) gets a pop-up: Accept, Decline, or Roll Fate.

For a plain Fate roll with no opponent, the Fate starts spinning for everyone and keeps going until the SM sets the challenge. Then it settles on PASS or FAIL.`,
  },
  {
    id: 'queue',
    title: 'The event queue',
    tags: 'queue push events notifications behind the scenes',
    body: () => `The SM can make changes behind the scenes while you keep playing: kills, XP, new skills, titles, healing. Nothing lands until the encounter ends or the SM pushes the queue.

When it lands, each change pops up for you one at a time.`,
  },
  {
    id: 'titles',
    title: 'Titles',
    tags: 'title name honour honor',
    body: () => `Titles are granted (and taken) by the SM. They show under your name, and anyone who appraises you can see them.`,
  },
  {
    id: 'knowledge',
    title: 'Knowledge and notes',
    tags: 'knowledge notes search remember lore',
    body: () => `The Knowledge tab holds everything you know: creatures you've looked at, skills and items you've come across, your notes, lore the SM shares, and these rules.

Notes are private to you, though the SM can always read them. Write one with the Note button on the map.`,
  },
];
