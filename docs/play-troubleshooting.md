# Play and troubleshooting

1. Back up your saves. [Install the private build](build-install.md#install-for-play) into its own profile. In Longshot 4.3.1 select that profile and **Mod pack → None**. Enable **Margit** only. Do not enable an archive named `Margit-Source` or install the earlier Gilded Watch prototype alongside it.
2. Review permissions. The encounter reads input, actors, equipment and map state. It registers actors, changes their movement and animation, manages damage rules, draws effects and a HUD, plays audio and stores progress per slot. It uses player-state writes to restore missing hearts on adult Field entry and after a successful summon, and to keep Link in the fog. It does not grant heart containers. It removes nearby Blue and Red Tektites during clearance and the fight. Normal respawn rules still apply.
3. Restart after enabling the actor content. Use single-player, normal play mode and a connected controller. Enter Hyrule Field as adult Link. Both `HyruleField_Adult` and `HyruleField_Adult_WithLakeHyliaDrained` work; the water level does not need to change.

## Summon and rematch

From the broken castle drawbridge head west and slightly south to the clearing north of the guidepost at X −100, Z 115. The centre is **X −90, Z 74**. From the east, walk west past X −74 at Z 74. The bottom prompt marks the 16 m summon area; there is no painted circle.

Dismount, release your target, stop on level ground and release ZL. When **Hold ZL to summon** appears, hold continuously for **0.8 seconds**. If you moved or paused, release and try again. A 24 m fog boundary forms. You can fight while Margit speaks. A separate press can skip an introduction you have already heard in full when the skip prompt appears. ZL targets normally during combat.

After **Margit defeated**, save normally. Return to the clearing, release ZL and hold it on the rematch prompt. Each rematch starts in phase one with a new opponent. Losing or leaving the map does not erase a previous clear. Loading a save does not resume a fight.

## Changes in 0.5.0

- Crossing the health threshold reserves the phase change rather than cutting off a committed attack. The transition light follows the hammer wind-up. The voice and second theme start with the transformation, not simply when the health bar crosses the threshold.
- A staff landing throws up a small burst of grit. The large ground wave belongs to the hammer. Dialogue stays above the score, which returns to combat volume gradually.
- The updated private motion set changes the collapse. A confirmed clear records progress immediately; the empty bar gives way to the victory seal after the fall. The result line can finish after the body disappears. To skip, release and press ZL again.
- If the installer reports a pre-motion file or the obsolete `22586aa` pack, [rebuild from the preserved pre-motion transfer](private-inputs.md#on-the-new-pc). Use a new output folder. Do not process the old upgraded overlay.

## Diagnose a problem

| Symptom | Next step |
| --- | --- |
| No prompt | Confirm the private folder is enabled in the correct profile, permissions are granted, the game build is `e0f3ccfa` and the adult map is active. Restart after enabling. |
| Tektite warning | If prompted, press ZL once to clear the area, then release and hold again. Otherwise move away or wait for the enemy to leave. |
| Nearby enemies, events, people or loose items | Finish combat or events. Leave and re-enter on foot after a Big Poe pursuit. Move away from loose items and other characters. Keep your equipped sword and shield. |
| Arena blocked, safety unavailable or uneven terrain | Wait for loading and nearby activity to finish. Try level ground and check the mod log if the warning persists. |
| Hold prompt keeps resetting | Dismount, drop lock-on, stop moving and release ZL before pressing it again. Check controller input. |
| Newer save version, mod storage full or rematch flag not saved | Back up the profile. Update the mod or resolve storage before relying on a saved clear. Do not erase the slot. |
| Missing overlay, rig, clips, graph, events or audio | Check `python tools/install.py inputs` against the private directory. Pass the parent of `overlay`. Recheck the transfer and motion version. A retail archive, source ZIP or isolated model is not an overlay. |
| SHA-256 or source mismatch | Recopy from the trusted original. Check LF endings and the release revision. Do not edit the expected digest to silence the failure. |
| `Longshot.exe` not found or rejected pack | Select 4.3.1 and check the [builder path](windows.md). The launcher is not the builder. Close the game before retrying. |
| Missing Python packages, font or audio encoder | Reopen the same virtual environment, check `Get-Command python,node,ffmpeg`, the installed fonts and `libvorbis` as in [setup](windows.md). |
| Existing version, duplicate mod ID or unowned directory | Choose a fresh output, a dedicated profile or back up and move the edited folder aside. Do not delete other mods, packs or saves. |

For a report, include the tool versions, failing command with paths redacted and exact message. Do not upload profiles, private paths, logs with personal information or game data.
