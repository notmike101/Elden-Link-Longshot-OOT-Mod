# Private inputs and transfer between your own PCs

You need an authorized **converted** set, not a retail folder. There is no public asset download. Keep the private source, transfer, upgraded output and profile separate from each other and the public checkout. Never commit or attach any of them. The commands below use PowerShell 7 at the kit root after [Windows setup](windows.md). Use `--authorized` only when you have permission to use all inputs. Stop on any error.

## On the original PC

If you already have a transfer with `SHA256SUMS` alongside `overlay`, skip creation. Otherwise choose the directory containing `art`, `audio` and `romfs` **directly** from your own compatible conversion. This can be a private install you own. A public source checkout does not contain those directories. Use a **new** destination. This example is for the pre-motion conversion; label an already upgraded copy differently.

```powershell
$converted = Read-Host 'Converted folder containing art, audio and romfs'
$transfer = Join-Path $HOME 'Elden-Link-Private-PreMotion-0.5.0'
python tools/install.py transfer --authorized --source $converted --assets $transfer
if ($LASTEXITCODE) { throw 'Private transfer failed' }
python tools/install.py verify-inputs --assets $transfer
if ($LASTEXITCODE) { throw 'Do not copy this directory' }
(Get-FileHash -LiteralPath "$transfer\SHA256SUMS" -Algorithm SHA256).Hash
```

Keep the last hash independently. Copy only this directory over private storage to your other machine, keeping the relative names. The transfer contains **only** the files printed by `python tools/install.py inputs` and a plain-text checksum file with relative paths. No scripts, generated art, launcher, SDK, saves, logs, decoders or third-party tools belong here. `transfer` copies files; it does not establish compatibility, authenticity or permission to redistribute.

```text
Elden-Link-Private-PreMotion-0.5.0/
  SHA256SUMS
  overlay/
    art/
    audio/
      sfx/
    romfs/
      AS/
      AnimationEvent/AsNode/
      Model/
      Pack/Actor/
      Tex/
```

## On the new PC

**Updating from an earlier 0.5.0 build?** The footwork update changes all four animation banks (`MargitFight_A0`, `Rct`, `Spc` and `Sctl`), including movement, attacks and landing recovery. Overlays built from `a4f186b` through `bee426c` still have the old banks. Use your original **pre-motion transfer**, even on the original PC. If you no longer have it, recover the matching pre-motion conversion first. An older installation or upgraded overlay cannot replace it.

Put the transfer in your home directory or adjust `$transfer` below. Check the manifest against the hash saved separately. The verifier compares the actual files to the expected inventory, rejects additional files and checks every digest. It does not trust the manifest to select paths. Recopy a missing or damaged file from the original; never regenerate the checksum to hide a mismatch.

```powershell
$transfer = Join-Path $HOME 'Elden-Link-Private-PreMotion-0.5.0'
$expected = Read-Host 'SHA-256 of SHA256SUMS recorded on the original PC'
if ((Get-FileHash -LiteralPath "$transfer\SHA256SUMS" -Algorithm SHA256).Hash -ne $expected.Trim()) { throw 'Wrong transfer manifest' }
python tools/install.py verify-inputs --assets $transfer
if ($LASTEXITCODE) { throw 'Stop and recopy the original inputs' }
```

**Pre-motion copy or update:** create a new output folder. This requires the matching pre-motion banks and 292-node converted graph. Do not run the motion tool on its own output. Keep the original for future rebuilds. Before installing, back up your saves, disable the previous mod and close the game.

```powershell
$assets = Join-Path $HOME ("Elden-Link-Private-0.5.0-" + [guid]::NewGuid())
$assets
python tools/motion.py --authorized "$transfer\overlay" "$assets\overlay"
if ($LASTEXITCODE) { throw 'Check the input version and use a fresh output' }
$profileDir = Read-Host 'Full path to the closed, separate Longshot profile'
python tools/install.py install --authorized --assets $assets --profile $profileDir
if ($LASTEXITCODE) { throw 'Installation failed; do not enable the mod' }
```

**Copy built with the current motion tool:** skip `motion.py`, set `$assets = $transfer` and follow [install for play](build-install.md#install-for-play). The installer always takes the directory **above** `overlay`; the motion tool takes the two `overlay` directories themselves. Neither command enables the mod.

## What is checked

The motion upgrader compares the original body, boss pack, four banks, graph and event table to the eight compressed-file hashes in `tools/motion_inputs.py` before changing anything. It modifies the copied body, boss pack and four animation banks. It leaves the original and the linked command and event files intact.

Installation rejects any of the six original files, any of the four known pre-footwork banks and the obsolete `22586aa` boss pack, even if all other files are current. That pack's compressed SHA-256 is `67c4bdd677b4c5fd2b9a048582ec0ed040aa74f83253b47789c9121f952fdb5c`. To repair a mixed set, rebuild all files from the original transfer. Transfer verification checks copy integrity, not installation compatibility.

For other conversions the installer checks the named inputs, file sizes, self-contained GLBs, PNG chunks, compressed resource headers, rig anchors, clip names and joint references, actor-pack references, command aliases, contact bindings, WAV format and Vorbis decoding. It doesn't recognize every incompatible revision, prove the motion or audio is correct, or certify in-game behavior. A recompressed old file is not an exact hash match. Use one conversion you trust and test it on a separate profile.

## Required resources

`python tools/install.py inputs` is the exact list for this revision. Use a coherent set, not a mix from different versions. No redirected paths or inputs larger than 64 MiB. `.zs` means Zstandard-compressed.

| Directory under `overlay` | What it must contain |
| --- | --- |
| `art` | Three self-contained GLB 2.0 grip models: dagger, sword and hammer. |
| `romfs/Model`, `romfs/Tex` | The 301-joint `M2611da7a_Margit` body merged with the Stalfos rig; three weapon models, four PNG maps per weapon and six BNTX body textures. |
| `romfs/Model` animation banks | `M2611da7a_MargitFight_A0` (10 staff clips), `M2611da7a_Rct` (65 reaction and locomotion slots), `M2611da7a_Spc` (37 special actions) and `M2611da7a_Sctl` (two settle clips). Clips must bind to this rig. |
| `romfs/Pack/Actor`, `romfs/AS`, `romfs/AnimationEvent/AsNode` | Boss and projectile actor packs, matching ASB command graph and BAEV contact table. The pre-motion graph has 89 commands including `Z_ResumeRun`, the settle aliases and `MargitAction` routing. The two registration patches do not create these assets. |
| `audio`, `audio/sfx` | Four 48 kHz PCM16 dialogue WAVs, two stereo 48 kHz Vorbis tracks and mono PCM16 effects. Use 192 kHz for the four reaction IDs listed in `tools/margit-audio.json`, 48 kHz for all other effects including the hammer slam. |

## Conversion boundary

**A retail install alone is insufficient.** `node tools/source.mjs "D:\Games\ELDEN RING"` reads install metadata, sizes and index headers. Exit 2 means the packed installation is unsupported. `node tools/inventory.mjs "D:\LooseExport"` samples loose `chr` and `sd/enus` headers. Neither command unpacks, decrypts, downloads or prepares a playable asset set.

For authorized loose exports, the kit has intermediate tools, not the complete export pipeline. `tools/bfres-dump.mjs` inspects BFRES. `tools/margit-bfres.mjs`, `tools/bfres-surgery.mjs` and `tools/margit-atlas.py` work on a compatible exported body GLB and donor model. `tools/convert.ps1` converts a single named-track animation GLB with Longshot or a loose audio file with FFmpeg. These do not merge the skeleton, retarget complete animation banks, create weapon attachments, assemble donor actor packs or author native command and collision tables. Those steps require a separate authorized conversion. An isolated clip or renamed archive cannot substitute for it.

### Optional conversion of your own loose audio

Skip this if `audio` is already complete. Supply `sd/enus/cs_c2130.bnk`, `sd/enus/cs_main.bnk`, English dialogue `sd/enus/wem/NN/ID.wem` and complete stereo score streams `sd/wem/NN/ID.wem` from your authorized library. `NN` is the first two digits of each media ID. The loose `sd` folder may also be under `Game`. The recipe lists IDs and mix settings, not recordings. Packed `sd.bhd` and `sd.bdt` are not usable here.

Get [vgmstream-cli r2168 Windows x64](https://github.com/vgmstream/vgmstream/releases/download/r2168/vgmstream-win64.zip) from its publisher. Verify the ZIP's SHA-256 is `692d45070852a35c1fa42726aa3c9de528e44eec925d37d99b1074256b99a229` before extracting outside the kit. Keep the DLLs beside the executable. With FFmpeg on PATH:

```powershell
$loose = Read-Host 'Authorized loose export root'
$decoder = Read-Host 'Full path to vgmstream-cli.exe'
python tools/boss-audio.py $loose --decoder $decoder
```

The last line identifies the private `.local/boss-audio/<digest>/audio` output. The converter caches identical builds and refuses to overwrite modified output. Put the converted audio alongside the other private resource directories before making a transfer. The installer selects only the required files; unused barks, alternate surfaces and the short greeting are excluded.
