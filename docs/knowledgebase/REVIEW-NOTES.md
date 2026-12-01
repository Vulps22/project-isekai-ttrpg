# Review notes

Gaps found while writing the knowledgebase. The entries describe what the code does today; these are the places where that looks wrong or thin.

1. **Nothing feeds Vitality or Recovery.** No seed skill links to either, so HP and regeneration never grow by play. Candidates: Running or Shield Block into Vitality; a Rest or Meditation skill into Recovery; resistances into Recovery.
2. **Passive skills never level.** Sight, Body and Memory have no `on_use` or hooks, so they earn no XP and their levels mean nothing. Either drop their stat links or give them level-gated grants (e.g. Sight 20 grants seeing hidden tokens).
3. **Charisma has one feeder** (Telepathy, which few will have). A Persuade or Barter skill would help.
4. **Shield Block isn't a defence.** It's an `ask_sm` skill, not a `defend` hook, so it never enters the attack flow. Consider a `defend` hook (it would then compete with Reaction as "best defend skill").
5. **Conditions don't wear off.** Recovery is meant to shake off conditions like Paralysis; nothing does that yet.
6. **Turn order doesn't train Reaction.** Speed rolls don't count as a use. Defences do.
7. **Telepathy duration is real time**, not in-game time (5 real minutes per level).
8. **Luck on turn order** is in the design doc as undecided and isn't built.
