# Encounter research and developer notes

These pages preserve earlier experiments and design decisions. They are not installation instructions or a claim that every proposed test passed. For the current workflow, see the [project overview](../README.md), [private input requirements](../docs/private-inputs.md) and [player guide](../docs/play-troubleshooting.md).

## Reproducing a problem

Use a separate single-player profile with a backed-up save. Enable one complete private build. The earlier Gilded Watch prototype shared the encounter identity. Do not load both. Restart after a content change and check which build the game actually mounted.

Record Link's age, map variant, equipment, maximum health and current health separately. For an adult Field entry, distinguish the invitation, the accepted summon and activation. For a rematch, check the fresh actor key, phase and health. An earlier clear must survive defeat or withdrawal.

## Research by question

| Question | Notes |
| --- | --- |
| Why this clearing? | [Site comparison](ARENA.md), [terrain checks](ARENA-VALIDATION.md) |
| What controls a fight? | [Attempt lifecycle](ENCOUNTER-WIRING.md), [voice ownership](VOICE-INTEGRATION.md) |
| Why keep native actions? | [Actor integration](FIGHT-ACTOR-INTEGRATION.md), [animation feasibility](ANIMATION-FEASIBILITY.md), [contact evidence](GATE2-COMBAT-FEASIBILITY.md) |
| How did the move design evolve? | [Design](COMBAT-DESIGN.md), [balance](COMBAT-BALANCE.md), [clip coverage](COMBAT-CLIPS.md), [move catalogue](MOVESET.md), [readiness criteria](MOVESET-READINESS.md) |
| How do spectral weapons work? | [Carrier experiments](SPECTRAL-CARRIERS.md), [weapon design](SPECTRAL-WEAPONS.md) |
| How should a new build be evaluated? | [Fight verification](FIGHT-VERIFICATION.md), [prototype results](../VALIDATION.md) |

The research summaries omit private payloads, converted motion, raw source data and local evidence locations. When the notes and current behaviour differ, check the active [entry point](src/margit.ts) and [lifecycle](src/main.ts).
