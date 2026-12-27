# Adult Field: why this clearing?

**Historical design.** The first proposal used a 22 m playable radius, a 26 m reserve and a small entrance ring. The later encounter uses a wider 24 m boundary and an invitation area rather than the original ring. See the [current geometry](src/duel.ts) and [player guide](../docs/play-troubleshooting.md).

## Size and ground

The chosen clearing lies west of the ruined drawbridge, north of the guidepost. Measure horizontal distance from X −90, Z 74. The eastern approach is distinct from the centre of the arena. The southern slope rises enough that a single floor height would leave effects floating or buried.

Two observed enemy backsteps ended just over 16 m from the centre. In another run, shield break moved adult Link about 2.32 m. A separate locked movement covered about 3.30 m. Combining these observations estimated the space a player might need to recover. It did not demonstrate that exact sequence in play. Child Field dodge measurements did not establish adult movement limits.

A 27 m reserve would exceed the nearest open edge on both surveyed meshes. The smaller reserve still left little margin. A knockback sequence in phase two outlasted an early three-second recovery allowance. Normal movement, recovery grace and the absolute outer limit therefore need separate checks.

## Start and cancellation

The trigger design separated approaching the clearing from consenting to a fight. It required a grounded, stationary and untargeted Link. A fresh release and hold prevented an accidental summon during traversal. Interrupted holds, pauses and loads could not contribute time to the next attempt.

A location scan alone could not establish safety. Three pursuit routes crossed the proposed disk despite distant activation areas. The design checked the wider field for a hunt and the reserve for nearby hazards. A missing observation could not establish that an off-screen pursuit was absent.

Check both adult map variants, uphill and downhill movement, shield recoil, retreat, jumps and camera clearance. See [terrain findings](ARENA-VALIDATION.md) and [attempt ownership](ENCOUNTER-WIRING.md).
