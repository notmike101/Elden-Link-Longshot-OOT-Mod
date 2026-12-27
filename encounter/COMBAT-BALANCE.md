# Adult Field combat balance: measurement protocol

**Historical design and test method.** The original 24-HP proposal and damage budgets predated capacity scaling. They were not measured production values. The design target was a fight possible with early adult equipment, including a shieldless route. The proposal did not demonstrate a no-damage win.

## Which numbers count?

An attack's age at contact is not the player's reaction margin. A clip duration is not a punish window. The early child trials demonstrated four shield responses, but no measured adult reaction margin. The first two cuts of the triple were a particular risk because the native string could continue after damage.

Record both the host update and the source frame. Measure the first unambiguous cue, final tracking correction, actual input, first movement, contact, landing and return of control. Keep full-speed and accelerated trials separate.

## Measure a defense

1. Match terrain, equipment, facing, spacing and the previous attack outcome. Establish a hit without defense before counting a dodge.
2. Vary the input onset. Find the approximate successful interval, then check every update at both boundaries and inside the interval.
3. Repeat each candidate at least three times. Keep only consecutive offsets that pass every repeat. Do not combine different defenses or bridge failures.
4. Track the entire response through the return swing and landing. A held shield requires a guard event, no unguarded hit and a safe continuation. A movement-only route must keep Link clear without losing the target or leaving the arena.
5. Measure human recognition separately from input playback. Without that measurement, report the mechanical interval only.

Test a single movement through both opening cuts. Then test the second cut from a blocked first cut and a missed first cut separately. Recoil changes the starting geometry. If two branches look identical, require a common safe response until their cues diverge.

## Measure retaliation

Start at the latest of the visible stop, Link regaining control and the final hazard clearing. Include travel and sword startup. The hit must precede the earliest guard or evasive exit. Then include Link's recovery and the next defense before the earliest new threat.

Check uphill movement, edge pressure, light and heavy equipment, both phases and the transition. Report forced patterns, shortened fights, protection effects and fixture caps separately. A successful isolated block cannot establish full-fight fairness.

The [official combat overview](https://www.nintendo.com/kr/games/switch2/aa9ja/action/index.html) provides context for Link's actions. The [combat tests](../tests/margit-combat.test.mjs) exercise decisions, not human cue recognition or usable input margins.
