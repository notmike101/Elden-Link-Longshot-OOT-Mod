# Fight verification scenarios

This checklist adapts the original integration plan. It describes evidence to collect, not a list of completed tests. Earlier trial radii and shortened fights do not define current acceptance criteria.

## Identify the build and the attempt

1. Use a disposable profile and a copy of a save. Record the game build, mod revision, private input revision and actual mounted files.
2. Check the [manifest](mod.toml) and [entry](src/margit.ts). Enable only one copy. Check an ordinary field enemy for unintended global changes.
3. Record the map, Link's age, equipment, capacity, current life and damage settings. Test full and wounded entry at the same capacity. Repeat with extra containers.
4. Require one fresh actor key. Compare its initial and maximum life with the [entry calculation](src/main.ts). Use that key throughout the attempt.
5. Synchronize video with host frames. Record the requested action, actual body slot, playback rate, clip progress, positions, target key, guard and damage events. Separate host frames from animation frames.

For a hit, record the victim, source, owner, reaction and life before and after contact. Reject ambiguous attribution. A reconstructed contact shape does not prove that physics enabled it. A missing pose sample is not a miss.

## Matched trials

| Test | What distinguishes a pass |
| --- | --- |
| Staff tip | Repeat the same swing just outside and inside its reach. Include travel. Exclude forearm contact and kicks. Only the inside trial should produce an attributed hit. |
| Shield | Repeat the inside trial with and without a raised shield. Record the reaction and life separately. Exclude unrelated protection effects. |
| Immunity | Confirm overlapping contact during native immunity and again after it expires. A missed second swing proves nothing. |
| Incoming attack | Strike the exposed torso, waist and both arms in recovery. Compare with a swing through empty space. Separate a block from an unguarded hit. |
| Lunge | Strafe across a lunge while locked on. Check the target key, cursor, camera and direction of Link's next attack. |
| Phase | Compare exactly 65% life with just below it. At a maximum of 40 these are 26 and 25. Interrupt the transition before its cue, then retry. Verify one change on the same actor. |
| Death | Confirm the opponent's death event while Link survives. Zero life without confirmation is insufficient. Check the defeat presentation, storage and actual reload. |
| Rematch | Approach with targeting already held. Require a fresh challenge, a new key, full scaled life and phase one. Check for old hazards and duplicate rewards. |
| Loss and withdrawal | Test player death, leaving the reserve and a map change during initialization separately. None may create a clear or erase an earlier win. |

Use the [lifecycle notes](ENCOUNTER-WIRING.md) to distinguish live hazards from harmless effects that finish after contact. Keep forced cases separate from normal play.

## Reproducible checks before live play

From the repository root with Node 24, run:

```text
node --test tests/margit-entry.test.mjs tests/margit-dispatch.test.mjs
node --test tests/margit-strike.test.mjs tests/margit-shots.test.mjs
```

These checks simulate events. They do not inspect a mounted actor or render a camera. For a live framing test, compare the [4.3.1 camera guide](https://git.magicbean.dev/MagicBeanDev/Longshot/src/tag/v4.3.1/docs/modding/camera.md) with the [manifest](mod.toml). Verify manual look, loss of target and release on a map change separately.
