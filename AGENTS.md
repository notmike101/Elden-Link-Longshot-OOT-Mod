# Repository Guidelines

## Project overview

This project adds a single-player Margit duel to adult Link’s Hyrule Field. The public repository and `Margit-Tools` kit contain source, not a playable mod. The author workspace can also contain private conversions, SDK types and local tests.

**Maintain this file in the same change** whenever architecture, commands, dependencies, QA or publication rules change. Update the relevant [user guides](README.md) when behavior changes.

## Architecture and data flow

- `encounter/mod.toml` selects `encounter/src/margit.ts`. The two `encounter/patches/` row patches register the actors. Do not enable the older prototype alongside Margit.
- `margit.ts` supplies field checks and the controller factory to `main.ts` before save loading. `main.ts` owns the update loop, summon, slot progress and cleanup. `duel.ts` owns each attempt’s resources. Register resources with `run.own()` once. Reject late async results from retired attempts or stale actor keys.
- `margit-controller.ts` coordinates pursuit, guard, stagger and native animation slots. `margit-moves.ts` defines action IDs and timing. `margit-combat.ts` selects attacks and continuations. `margit-motion.ts` computes turns and travel. Give only one system control of the root per update.
- Count distinct native guard contacts, not button states. Keep Link’s block and the first recoil intact. For stagger, count qualifying player damage once and time the opening and cooldown from the observed recoil, not the play request. Verify both at 30 and 60 Hz.
- `margit-spectral.ts` dispatches attacks and reads the confirmed animation clock. Keep 30 Hz action frames separate from elapsed seconds. Action commitment does not determine when aim locks. Freeze aim at the attack’s lock frame or at each dagger’s release. An offer is not a play. An effect is not a hit. Match contacts by actor key in `margit-shots.ts` and `margit-strike.ts`.
- Keep presentation in `margit-audio.ts`, `margit-vfx.ts`, `effects.ts` and `hud.tsx`. Preserve native collision authority. Never add damage to compensate for missing visuals.
- `effects.ts` owns the temporary entrance and low lock-on camera through `DuelView`. `main.ts` binds it to one attempt. Keep `camera.write` disclosed in the update and play guides. Check that manual camera input, loss of lock during combat and cleanup return control to the game.

## Code conventions

Use strict TypeScript, ES modules, explicit `.ts` extensions and `import type`. Follow local four-space indentation, single quotes, camelCase functions and PascalCase types. Describe parameters and return values in JSDoc without repeating TypeScript types. Handle known failures explicitly. Propagate unexpected errors. Never overwrite unfamiliar saves, profiles or installation receipts.

## Development and testing

Use PowerShell 7 at the root. Follow [Windows setup](docs/windows.md) for Node 24, Python 3.14 and media dependencies. Set `$env:LONGSHOT_BUILDER` to the verified **4.3.1** `Longshot.exe`, not the launcher. Target game build `e0f3ccfa`. Stop on any command failure.

| Scope | Command |
| --- | --- |
| Required private files | `python tools/install.py inputs` |
| Focused Node tests | `node --test tests/margit-motion.test.mjs tests/margit-dispatch.test.mjs` |
| Python tests | `python -m unittest discover -s tests -p test_motion.py` |
| Synthetic footwork checks | `python -m unittest discover -s tests -p test_footwork.py` |
| Full checkout with dependencies and locally generated SDK types | `npm run lint` and `./node_modules/.bin/tsc.cmd -p encounter --noEmit` |
| Source build | `./tools/package.ps1 -Builder $env:LONGSHOT_BUILDER` |
| Synthetic installation and archive checks | `./tests/stage.ps1 -Builder $env:LONGSHOT_BUILDER` |

The tools ZIP supports the portable tests without npm. For lint, type checks, SDK tests and optional private checks, use a full checkout and follow `docs/development.md`. Run `npm ci --ignore-scripts --no-audit --no-fund` in a fresh checkout. Generate the local SDK types with `& $env:LONGSHOT_BUILDER mod types encounter`. Never commit the generated types. Use `tests/entry-host.mjs` for deterministic host events. Test changed behavior, interruption, delayed callbacks and cleanup. Run the [portable checks](docs/build-install.md) in the extracted kit. The `*.private.mjs` tests require authorized local inputs. `encounter/README.md` indexes historical research, not current installation instructions.

## Private installation and runtime QA

1. Use a [trusted private transfer](docs/private-inputs.md). Retail or loose files alone cannot rebuild the merged rig and graphs. Verify `SHA256SUMS` against an independently retained digest. Run `python tools/install.py verify-inputs --assets $transfer`.
2. Confirm that the transfer contains the current private `MargitFight_A0`, `Rct`, `Spc` and `Sctl` banks. Set `$assets = $transfer` only for a matching set. The public `tools/motion.py` cannot recreate these banks. The installer does not detect every old revision. If compatibility is uncertain, stop before installation.
3. Back up saves. Close the game. Set `$profileDir` to a separate disposable profile. Run `python tools/install.py install --authorized --assets $assets --profile $profileDir` only with permission to use the inputs.
4. For authorized [live QA](docs/play-troubleshooting.md), use one instance, no modpack and only the private mod. Restart after enabling it. Hold ZL at the summon prompt. Compare normal-speed play with controlled guard, dodge and contact tests. Check phase changes, defeat and rematch. On a player loss, check the HUD fade and dialogue separately from actor motion: the game can freeze field actors during the death movie. Report observed results separately from simulations and untested cases.
5. For [footwork QA](docs/play-troubleshooting.md#measure-foot-sliding), run the standalone observer in the private session. Record game-window video without audio. Compare the same actions and grounded windows at normal speed. Check candidate slides, pops and reversals in the video. Keep samples, timing data, reports and clips out of the source kit.

## Publication and Git identity

1. Use an isolated public checkout. Never push the author tree or its history. Use the exact paths in the public `.gitignore`. Keep checkout-only development sources and research notes separate from `kit_files()` in `tools/release.py`. Keep the deny-by-default `.gitignore` and LF-only `.gitattributes`. Preserve the reviewed user template `.github/PULL_REQUEST_TEMPLATE.md` unchanged. Keep those three metadata files outside the kit. For new kit files, update `TOOLING` or `RUNTIME` and the public allowlist together. List each reviewed checkout-only addition by name, never by wildcard. Update runtime SHA-256 pins only after QA of those exact bytes.
2. Inspect staged paths, bytes, hashes and outgoing history. Reject Elden Ring and Ocarina of Time assets, other game data, sampled curves and generated or disguised payloads. Reject logs, private tools, third-party tools, SDKs, dependencies and credentials. Never use `git add .` or rely on extensions alone.
3. Commit and push at each verified milestone. Use **only the approved agent identity** as author, committer and authenticated pusher. Verify the destination and all identities before publication. Stop on missing authorization or any mismatch. Never use personal credentials as a fallback.
4. Verify the remote branch SHA against the local commit. Verify remote authorship, committer and push attribution independently. Report any discrepancy immediately.
5. For traceability, open or reuse a PR to `main` for each verified milestone. Verify the exact head repository, branch and commit and the base repository and branch. Merge only our verified milestone PRs without waiting for user review. Never bypass checks, branch rules or identity controls. Before continuing, verify that GitHub reports the PR as merged and remote `main` contains the milestone commit. Report the branch, commit, PR link and status.
