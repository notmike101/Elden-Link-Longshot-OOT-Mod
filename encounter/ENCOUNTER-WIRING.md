# Encounter lifecycle and ownership

The original assembly plan described a small entrance ring, an earlier boundary and a speech-first opening. Those details changed. This note preserves the event ordering that protects later attempts and saves. See [main.ts](src/main.ts) and [duel.ts](src/duel.ts) for current behaviour.

## One attempt, one actor

`Available` and `Completed` are idle states. A fresh invitation reserves one `Duel` before the first asynchronous check. `Initializing` covers site checks, spawning and the entrance. `Active` begins only after the returned actor passes validation. The only result states are `BossDefeated` and `PlayerDefeated`. They are alternative outcomes.

Keep the spawn request exclusive until it settles, even after cancellation. Recheck the attempt, save, map, Link and location after each wait. A stale request must remove only its own returned actor. A null result or a lost actor cannot award victory.

The entry calculation uses maximum quarter-hearts, not missing health. Three hearts give the baseline. Each additional container adds ten percent to the base scale. Check the resulting native maximum against the current actor key. A phase change retains that key and health pool.

## Resolve events before dispatch

1. Check the current save, map and encounter safety. A withdrawal invalidates the attempt.
2. Route damage and guard reports by victim, source and owner. Include only this attempt's hazards. A mesh, sound or distance test cannot create a hit.
3. At zero boss life, disarm threats immediately. Wait for a matching death event. A missing actor, timeout or zero-life snapshot alone cannot win.
4. Resolve eligible simultaneous deaths as a loss. Death during initialization cancels the attempt. A stale event must never affect a new key.
5. When combat continues, process the phase decision, controller and owned weapons once per update. Suspend decisions while paused.

A confirmed result ends combat. Leaving the arena afterward cannot change the outcome. A map or save change still ends the presentation. Harmless effects and accepted speech can finish without keeping collision actors or attack decisions alive.

## Reset and storage

An attempt owns its controller, temporary rules, projectiles, effects and pending actions. Release those resources before another attempt. Clear targeting history, queued moves, counters, phase latches and timers. A rematch starts with a fresh actor at full scaled life in phase one.

The slot stores separate flags for the introduction, first clear and rematch. A rematch flag alone cannot create a clear. Report storage failures and verify persistence with a normal save and reload. Do not serialize transient combat state.

See [voice integration](VOICE-INTEGRATION.md) and the [verification scenarios](FIGHT-VERIFICATION.md).
