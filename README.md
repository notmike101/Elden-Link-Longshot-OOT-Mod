# Elden Link Longshot OOT Mod

Fight Margit in adult Link’s Hyrule Field. This repository contains the **source and offline build tools**, not a playable mod. Target: Windows, Longshot **4.3.1**, API **0.1**, game build **`e0f3ccfa`**, single-player. Release **0.5.0**.

| What you have | Where to start |
| --- | --- |
| A clean PC and this repository | [Install the tools](docs/windows.md), then [build the source archives](docs/build-install.md). You can list the required files, inspect the code and test installation with synthetic inputs. |
| Your own conversion with the current private animation banks | [Make and verify a private transfer](docs/private-inputs.md), then [install into a separate profile](docs/build-install.md#install-for-play). |
| Only an older 0.5.0 overlay or pre-motion transfer | Keep your existing installation. The public tools build source archives but cannot recreate the [current private footwork banks](docs/private-inputs.md#on-the-new-pc). |
| Only the retail games or loose character archives | Read [what the conversion tools can and cannot do](docs/private-inputs.md#conversion-boundary). The kit cannot create the required merged rig, animation graph and actor packs from retail files. |
| A complete local installation | [Enable, summon, rematch or troubleshoot](docs/play-troubleshooting.md). |

The full checkout includes [development setup and tests](https://github.com/notmike101/Elden-Link-Longshot-OOT-Mod/blob/main/docs/development.md), [encounter research](https://github.com/notmike101/Elden-Link-Longshot-OOT-Mod/blob/main/encounter/README.md) and [import experiments](https://github.com/notmike101/Elden-Link-Longshot-OOT-Mod/blob/main/IMPORT.md). These are not part of the tools ZIP or the source mod. For development and publication, read [AGENTS.md](AGENTS.md). Keep it current when the build, testing or release process changes.

From the repository root in PowerShell 7, after setup:

```powershell
python tools/install.py inputs
./tools/package.ps1
```

**Do not enable a `Margit-Source` archive.** It has no models, animation banks, textures, recordings or generated effects. The `Margit-Tools` ZIP is a rebuildable copy of the text kit. If you're reading this inside a standalone source mod, get the [full repository](https://github.com/notmike101/Elden-Link-Longshot-OOT-Mod) for the linked guides and tools.

`encounter/src/margit.ts` selects the encounter; `main.ts` manages attempts and saves. The controller coordinates movement, attacks and effects. `encounter/patches` registers the actors. The earlier Gilded Watch prototype shares the ID `notmike101/elden-ring-hyrule`; never install both in one profile.

Keep personal conversions, game data, profiles, logs, SDKs, third-party tools and their outputs out of the repository, issues and releases. Use only files you have permission to use. No rights to either game's content are granted here.
