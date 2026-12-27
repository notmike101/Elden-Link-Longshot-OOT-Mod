# Combat design: decisions and commitment

**Historical design.** The first staff bank offered three native choices, not an arbitrary sequence of individual cuts. The proposal separated what the controller wanted from what the game actually played. For current decisions, see [combat selection](src/margit-combat.ts) and [native coordination](src/margit-controller.ts).

## From candidate to contact

1. Observe the current command, phase, motion, facing and terrain. Filter incompatible choices before ranking them. A successful hit distance is not necessarily a suitable starting distance.
2. Arm one compatible future request for the current actor. Expire it on interruption, stale geometry or a different request. Never redirect a fall, hit reaction, death or jump already in progress.
3. Confirm the command and pose before committing history, sounds or props. If the native controller chose another action, record the actual outcome.
4. Track until the visible commitment. Then hold the heading or landing mark. Check the entire forced part of a string, including an escape for Link.
5. Process a crossed release once. A pause or repeated pose cannot create another release. If the next branch becomes unsafe, take the visible stop rather than choose again.
6. End optional pressure after a hit or heavy recoil. A callback can withdraw a future request. It cannot erase a collision that already occurred.

## Why the restrictions matter

The original triple continued after damage. Its middle cuts did not expose independent endings. Replaying the whole command could create unintended strikes. The design therefore distinguished an interrupted decision from a proven interruption of native movement.

The variation proposal used completed actions, observed retreat and guard outcomes. It did not depend on reading the player's next input. Increased pressure was meant to reduce idle time without reducing warning or recovery time. A normal backward step did not imply a dagger release.

Check [dispatch tests](../tests/margit-dispatch.test.mjs) alongside [selection tests](../tests/margit-combat.test.mjs). Use the [balance protocol](COMBAT-BALANCE.md) for live counterplay. A synthetic request tests control flow, not physical reach.
