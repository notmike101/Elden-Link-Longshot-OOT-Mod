# Play and troubleshooting

1. Back up your saves. [Install the private build](build-install.md#install-for-play) into its own profile. In Longshot 4.3.1 select that profile and **Mod pack → None**. Enable **Margit** only. Do not enable an archive named `Margit-Source` or install the earlier Gilded Watch prototype alongside it.
2. Review permissions. The encounter reads input, actors, equipment and map state. It registers actors, changes their movement and animation, manages damage rules, draws effects and a HUD, plays audio and stores progress per slot. It uses player-state writes to restore missing hearts on adult Field entry and after a successful summon, and to keep Link in the fog. It does not grant heart containers. It removes nearby Blue and Red Tektites during clearance and the fight. Normal respawn rules still apply.
3. Restart after enabling the actor content. Use single-player, normal play mode and a connected controller. Enter Hyrule Field as adult Link. Both `HyruleField_Adult` and `HyruleField_Adult_WithLakeHyliaDrained` work; the water level does not need to change.

**New permission on update: `camera.write`.** Longshot asks for this additional grant even if you approved the previous version. The mod can briefly frame Margit's entrance if he's out of view or lift a low camera while you're locked onto him. Move the right stick to take back control. During combat, releasing lock-on also returns the view to the game.

## Summon and rematch

From the broken castle drawbridge head west and slightly south to the clearing north of the guidepost at X −100, Z 115. The centre is **X −90, Z 74**. From the east, walk west past X −74 at Z 74. The bottom prompt marks the 16 m summon area; there is no painted circle.

Dismount, release your target, stop on level ground and release ZL. When **Hold ZL to summon** appears, hold continuously for **0.8 seconds**. If you moved or paused, release and try again. A 24 m fog boundary forms. You can fight while Margit speaks. A separate press can skip an introduction you have already heard in full when the skip prompt appears. ZL targets normally during combat.

After **Margit defeated**, save normally. Return to the clearing, release ZL and hold it on the rematch prompt. Each rematch starts in phase one with a new opponent. Losing or leaving the map does not erase a previous clear. Loading a save does not resume a fight.

## Changes in 0.5.0

- Crossing the health threshold reserves the phase change rather than cutting off a committed attack. The transition light follows the hammer wind-up. The voice and second theme start with the transformation, not simply when the health bar crosses the threshold.
- A staff landing throws up a small burst of grit. The large ground wave belongs to the hammer. Dialogue stays above the score, which returns to combat volume gradually.
- The updated private motion set changes the collapse. A confirmed clear records progress immediately; the empty bar gives way to the victory seal after the fall. The result line can finish after the body disappears. To skip, release and press ZL again.
- If Link falls, the boss HUD fades and Margit's victory line can play. The game controls the death movie and may hold Margit still during it.
- The updated walking, retreat and attack animations require [matching private banks](private-inputs.md#on-the-new-pc). The public converter cannot recreate them from an older overlay.

### Combat changes in source only (unreleased)

- Staying close, repeatedly blocking or backing away twice and stepping back in can each draw a different staff reply. Leave space or move off the attack line to avoid the reply.
- An isolated block can still make Margit recoil. Block twice within six seconds and he can finish a light cane swing against your shield instead. Your shield still blocks. In the first phase, watch for a close dagger reply. Taking a hit or going seven seconds without another block ends this pressure.
- Keep landing hits to break Margit’s stance. Six light hits or three heavy ones can make him reel for about a second. He starts recovering poise after 2.75 seconds without a qualifying hit. He can finish a protected landing or phase change first. Hits in the first 2.5 seconds after a break still deal damage but don’t build another break.
- Margit eases into close turns and slows as he finishes aiming. Grounded lunges accelerate and brake more smoothly. Attacks still commit at the same point.
- Margit can start a single staff swing mid-turn instead of getting stuck when you step back into reach.
- Committed swings keep their direction if you sidestep. Daggers stay with Margit’s hand as he steps back, without changing where they launch.
- The area counter needs room to escape near the fog. After a missed jump, the boss waits for your close-range counterattack to finish before forcing a follow-up from a walking stride.
- Don’t rely on your shield alone against close-range pulses or hammer ground waves. Step out of the lane in front of Margit and wait out both pulses. For a ground wave, move well beyond the flash once Margit locks his aim. In controlled runs, 5 m from the locked impact point was still inside the wave, but 7.5 m was clear.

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

## Measure foot sliding

This is an optional, private developer test. Use [PowerShell 7.3 or newer and the verified 4.3.1 builder](windows.md). Back up saves. Use a disposable profile with no other mods or modpack. In one terminal set `$profileDir` to that profile, `$modDir` to the complete [private installation](build-install.md#install-for-play) containing `mod.toml`, `src` and `romfs`, and launch **one** instance:

```powershell
& $env:LONGSHOT_BUILDER --profile $profileDir mod run $modDir --eval
```

`--eval` lets local commands run code inside the mod. Use it only for this test. Load adult Hyrule Field and approach the clearing. In another terminal at the source root set `$profileDir` to the same profile. Check the frame, field and Big Poe count:

```powershell
$builder = $env:LONGSHOT_BUILDER
$cli = '--profile',$profileDir,'mod','eval','--id','notmike101/elden-ring-hyrule'
& $builder @cli 'import game from \"longshot/game\"; import actors from \"longshot/actors\"; export default [game.state().frame, game.state().map, actors.list({file:\"Enemy_Poe_Big\"}).length]'
```

Development mode requires operator clearance. Only proceed on an idle, freshly loaded field with no pursuit, no Big Poe and no boss. Check the scene and save progress, take a private screenshot and record your observations. If unsure, stop. The mod logs your answers; use short labels, not private paths.

```powershell
$evidence = @{
    checkedFrame = [long](Read-Host 'Checked game frame')
    screenshot = Read-Host 'Screenshot label'
    field = Read-Host 'Map and observed scene'
    actors = Read-Host 'Actor check and pursuit observations'
    completionFlags = Read-Host 'Save progress checked'
    trigger = 'zl'
    confirmed = (Read-Host 'Field checked and Poe-free? Type yes to attest') -eq 'yes'
} | ConvertTo-Json -Compress
$ok = & $builder @cli \"export default margitTrial.attest($evidence)\"
if ($LASTEXITCODE -or $ok -ne 'true') { throw 'No trial clearance' }
```

Record **only the game window, with all audio capture disabled**. Save it as `game.mp4` in a new private folder outside the checkout. Start the loop below, summon with ZL and play normally. Keep both feet visible. Include a stationary pose, a walk or turn, an attack and its recovery. Avoid pauses, slow motion and loading screens. Leave a second of extra footage at each end; the observer holds recent frames while terrain queries finish.

```powershell
$take = Read-Host 'Private take folder'
$trace = Join-Path $take 'feet.jsonl'
if (Test-Path -LiteralPath $trace) { throw 'Use a new take folder' }
& $builder @cli (Get-Content -Raw tools/observe-feet.mjs)
if ($LASTEXITCODE) { throw 'Observer did not start' }
try {
    1..100 | ForEach-Object {
        $batch = & $builder @cli 'export default footwork.drain()'
        if ($LASTEXITCODE) { throw 'Observer read failed' }
        ($batch | ConvertFrom-Json -ErrorAction Stop) | ForEach-Object {
            $_ | ConvertTo-Json -Depth 6 -Compress
        } | Add-Content -LiteralPath $trace -ErrorAction Stop
        Start-Sleep -Milliseconds 150
    }
} finally {
    & $builder @cli 'export default footwork.off()'
}
```

Stop recording and close the evaluation session. Discard incomplete or overflowing takes. `sec` is elapsed game time since the observer started, not the animation clock. Match a visible action change to the same row in the trace. Set `$offset` to **video seconds minus trace seconds** there (zero for an already synchronized trace). Check another action near the end. If timing drifts, use a shorter take or timestamp the samples against the recorder's clock.

```powershell
$offset = [double](Read-Host 'Video offset in seconds')
python tools/footwork.py $trace --offset $offset > \"$take/report.json\"
if ($LASTEXITCODE) { throw 'Measurement failed' }
$report = Get-Content -Raw \"$take/report.json\" | ConvertFrom-Json
$report.calibration
$report.byAction | Format-Table
$report.events | Sort-Object excursionCm -Descending | Select-Object -First 5
```

To review the largest excursion with a second of context on each side, re-encode a silent clip. For a pop or reversal, select that event instead.

```powershell
$event = $report.events | Where-Object kind -eq slide | Sort-Object excursionCm -Descending | Select-Object -First 1
if (!$event) { throw 'No slide candidates in this take' }
$from = [math]::Max(0.0, $event.start.sec - 1)
$length = $event.end.sec + 1 - $from
ffmpeg -n -ss $from -i \"$take/game.mp4\" -t $length -map 0:v:0 -an \"$take/review.mp4\"
```

Keep each test short (under a minute). Check the observer's final status: `overflow` must be false. A few pending frames are normal while ray queries settle. If there are many pending frames or ray failures, repeat the test. Restart the game between takes; prolonged polling can exhaust the mod's memory.

### Read the report

- Each sample uses game `frame`, actor, action, optional move and 30 Hz animation `clock`. Root and both ankle/toe pairs are **world XYZ in metres**, Y up. The observer resolves the pose through its parents and actor transform. Terrain rays measure the floor under each joint. A missing hit breaks contact; a trace with no terrain uses **root estimate** instead. Do not compare different bases.
- Calibration uses the lower 15th percentile of each joint's height above the floor, pooling both feet while grounded. A candidate stance needs low, vertically stable joints for about 0.1 seconds. Lifts, airborne frames, sample gaps, teleports and actor changes break the window. Horizontal speed does not determine contact.
- `slide` flags at least 8 cm of horizontal excursion. `distanceCm` is the end displacement; `excursionCm` is the greatest displacement from the start, not a sum of noisy steps. The smaller displacement across foot markers discounts pivots. `rootCm` is the actor's end displacement. These are joint estimates, not proof of sole contact. Low swings, slopes and a pivot behind the ankle can mislead the detector.
- `pop` marks an isolated foot jump, large yaw change or change in head orientation relative to the actor. `reversal` marks consecutive grounded root steps in nearly opposite directions. Check the video: an intentional turn, recoil or attack is not necessarily a defect.
- For a second take run `python tools/footwork.py $newTrace --reference $trace --offset $newOffset` to reuse the first calibration. Compare `slides` per qualifying `stances` in `byAction` for the **same side, starting action and move**, not whole-fight totals. Check the end action for transitions. A missing action is not a clean result. Keep videos, traces, reports and clips private.
