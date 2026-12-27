# Gilded Watch 0.2.0: field validation

**Historical prototype, Longshot 4.2.0.** These tests used the child Field, a disposable save and a native Stalfos opponent. They are not results for the current adult Field duel.

## What the runs showed

| Trial | Observation | Limit |
| --- | --- | --- |
| Normal fight | Link approached, summoned one opponent, locked on, blocked a cast and a triple swing, landed two hits and died. | The 24-HP run established contact and defeat, not a full-health clear. |
| Guard-heavy replay | Link removed one point of boss life before defeat. | The win assertion failed. Repeating a guard sequence was not a balance test. |
| Two-HP fight | The first run after a recovery change lost. The repeat reached phase two, won and summoned a fresh opponent at full test health. | Fixed inputs produced different outcomes. Shortened health tested lifecycle transitions only. |
| Weapon probes | Standalone projectiles disappeared early. A moving native obstacle followed successive movement requests. Darts could hit or meet the shield. | Exact placement failed on that body. A visible prop did not define contact. |
| Forced maul | Link sidestepped without damage and the temporary collision actor disappeared. | Forced selection did not establish natural phase-two behaviour. |

## Calibration

The prototype measured running near 4.5 m/s, a sidehop near 1.93 m and a backflip near 2.63 m. In one delayed attack, 64 host frames separated startup from shield contact. The enemy remained in recoil for roughly 26 frames after Link's guard reaction ended. These were observed state changes, not exact hitbox boundaries.

The entry tests included delayed spawns, clear flags, reload notification and a 100-attempt loop. The simulated store stayed in memory. It did not test persistence across an actual save reload. Packaging checks used temporary profiles. They did not establish behaviour in a regular adventure.

## What remained open

The trial retained native melee, movement and guard behaviour. It stopped on retreat but did not isolate other field events. Adult equipment, camera coverage, immunity windows, full-health balance and long-term persistence still needed separate tests. Later work changed the actor, arena and combat system. See the [encounter research index](encounter/README.md).
