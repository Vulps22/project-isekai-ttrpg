# The event queue

Whenever a creature performs an action, the system logs it in the event queue. Every action yields an outcome, whether that's XP, a level up, a new title or something else. The SM, being the personification of The System, can add their own events to the queue too.

When the encounter ends, or the SM pushes the queue, the system works through it in order and applies the changes to each creature, one at a time. Each creature is notified of a change as it happens.