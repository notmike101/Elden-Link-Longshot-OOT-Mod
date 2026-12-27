# Animation feasibility: what could be reused?

**Historical review.** The review compared previous playback tests with an offline inventory. It did not launch a new fight.

## A skinned mesh is not an animation library

The two inspected model exports each had a 151-joint skin. Neither had animation channels. Separate motion resources contained 102 candidate files. A narrow event report referenced 36 distinct names in the attack range. Matching those filenames proved availability, not 36 distinct attacks.

The report covered only one event category and omitted higher logical variants. A blank row did not exclude a throw, effect or movement. Repeated event intervals did not necessarily describe separate hits. Some actions imported motion under another number. The [selector review](../MARGIT-SELECTOR.md) later resolved several of those ambiguities.

## What a retargeting proof must preserve

The [idle-slot experiment](../MARGIT-ANIMATION.md) showed that skeletal motion could play on a combined rig. The visible character retained its proportions. Hidden contact anchors needed to follow that pose, not the proportions of the shorter donor.

The original worklist marked 22 proposed beats as new because the donor lacked matching attack slots. That did not mean 22 full animations needed hand authoring. A multi-hit action can supply several beats but may lack a valid early stop or a different ending.

The next experiment tested the offhand silhouette, grip, cane clearance and recovery. It [rejected the proposed barrage identity](../MARGIT-OFFHAND.md) despite a close numerical match to the selected motion. Native selection, weapon visibility, travel and damage still required separate tests.
