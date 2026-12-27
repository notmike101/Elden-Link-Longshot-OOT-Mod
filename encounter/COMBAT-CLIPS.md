# Combat clips: coverage and branch cuts

**Historical inventory.** The reviewed donor animation project contained 75 skeletal clips. Ten names described attack-related clips. A similarly named resource held no skeletal clips. The resource selected by the actor mattered more than the filename.

## Commands, clips and beats

| Native path | Observation | Editing consequence |
| --- | --- | --- |
| Single | A normal attack and a variant shared the strike. One variant included a separate ending. | Changing the strike affects both commands. An ending is not another hit. |
| Triple | Both variants used the same three strike clips. | There was no independent stop after either of the first two cuts. A different ending required a separate route. |
| Jump | Startup, airborne motion, landing and recovery used different clips. | Verify the travelling action. Playing a landing clip at a fixed position is not equivalent. |

The initial 39-beat worklist assigned five beats to existing strike slots. Twelve needed edits and 22 lacked donor equivalents. Those counts described design coverage, not the number of source animations or actions available in a fight.

## Where a branch can go wrong

- A charge and a delayed overhead can share the raise. Adding another startup after commitment changes the warning and hit timing.
- A link should leave the current beat before terminal recovery. An unavailable exit must not replay a later strike merely to reach its ending.
- A throw needs an actual release and a separately owned flight. The visible hand movement alone cannot supply it.
- Alternating sword and cane passes need the correct weapon on every pass. Repeating a triple to fill a missing slot would change the sequence.

For each change, compare the selected clip, the [move definitions](src/margit-moves.ts) and the actual sensor over the first and last active frames. Check both sides of a blend, travel and every permitted exit. See [playback evidence](../MARGIT-ANIMATION.md) and [native contact tests](GATE2-COMBAT-FEASIBILITY.md).
