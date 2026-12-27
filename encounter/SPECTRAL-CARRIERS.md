# Spectral carriers: admission plan

**Historical plan.** A carrier is the native action, contact mechanism or projectile that makes a visible weapon playable. The original proposal started with a release-only selection proof. Its proposed phase restrictions were not a complete description of later gameplay.

## Keep the existing actor intact

The plan added unique actions to the encounter clone without replacing the global donor or the staff bank. Switching an entire bank at the phase change would have removed staff choices. One actor key and one native health pool had to survive the transition.

To check for accidental replacement, alternate a staff strike, a candidate and the same staff strike again. Test the triple and the travelling jump afterward. Use a second unselected actor as a control. Verify the poses, not only the command names.

## Prove each mechanism separately

| Candidate | Required evidence |
| --- | --- |
| Thrown pair | Separate release markers, real launch positions, unique projectile keys and independent lifetimes. Interrupt between releases. |
| Sword | A visible offhand crossing with contact from the correct weapon, not the cane or forearm. |
| Knife | Blade-scale reach. Isolate the return by letting the first cut miss. |
| Hammer | A travelling impact and recovery. A head strike does not establish area damage. Verify the transition sweep separately. |
| Alternating spin | Consistent pivot, correct visible hand at each crossing and no invented contact from an overlapping event. |

## Reject stale decisions

Bind an offer to the current actor, body slot and expected request. Confirm actual playback before spending a marker. A pause must not advance it. After an interruption, cancel pending releases and remove the grip, glow and hazards. A late result must not attach to the next attempt.

For current checks, see the [spectral dispatcher](src/margit-spectral.ts), [projectile ownership](src/margit-shots.ts) and [entry tests](../tests/margit-entry.test.mjs). The [weapon study](SPECTRAL-WEAPONS.md) explains why successful selection alone did not prove a hit.

For a focused simulation, run `node --test tests/margit-shots.test.mjs tests/margit-dispatch.test.mjs` from the repository root. Use the [native contact checklist](FIGHT-VERIFICATION.md) for the separate moving-actor trials.
