# Stormveil animation selector

**Historical static comparison using published version 1.10 parameters.** This is not a trace of the installed source game. The comparison did not establish that its parameters matched the published version.

## Why the action number was ambiguous

The same character supported multiple encounters. An action request identified a move, but not the animation variant. The direct offsets on the two compared actor rows were zero. A resident effect supplied a logical offset of two million for Stormveil. The comparison encounter did not use that offset.

A separate observation supported this result. The shifted phase-transition action contained the event that the encounter expected. The base action did not. The storage division did not select the encounter. Both variants of the first attack appeared in the same division.

## Consequences for the combat bank

- The earlier integration bank used unshifted attacks. For action 3001 the relevant event moved about half a second later. Swapping filenames without changing the clip boundaries would misalign the strike.
- An event could import a different action. The jump request was one example. Some supporting motions also resolved to the existing base variant.
- The dagger throw had release events rather than melee windows. The phase leap had a transition cue distinct from the later impact.
- The barrage contained a long overlapping event and four short intervals. The overlap alone did not prove a fifth cut. The [offhand study](MARGIT-OFFHAND.md) also rejected a different candidate.

The comparison established a static variant mapping for the reviewed staff, dagger, sword and hammer families. It did not establish that the encounter chose every action in live play. A selected animation, an attack request, a visible strike and a native contact require different evidence. See the [move catalogue](encounter/MOVESET.md).

## Rechecking the selector

1. In the [public 1.10 workbook](https://github.com/garyttierney/elden-ring-param-archive/releases/tag/1.10), compare the Stormveil and Leyndell NPC rows. Inspect both direct animation offsets and the resident effect reference in `NpcParam.spEffectID0`.
2. Follow each resident effect to `SpEffectParam.animIdOffset`. Compare the result with the [Paramdex effect labels](https://github.com/soulsmods/Paramdex/blob/master/ER/Names/SpEffectParam.txt). The labels corroborate the offset, not the installed version.
3. Check the chosen variant and any imported action before comparing the [controller's move records](encounter/src/margit-moves.ts). Matching a suffix or a folder name is insufficient.

The same-build question stays open without a matching parameter comparison or an observation of the live lookup.
