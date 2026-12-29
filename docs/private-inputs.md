# Private inputs and transfer between your own PCs

You need an authorized **converted** set with the current private animation banks, not a retail folder. There is no public asset download. Keep the private source, transfer and profile separate from each other and the public checkout. Never commit or attach any of them. The commands below use PowerShell 7 at the kit root after [Windows setup](windows.md). Use `--authorized` only when you have permission to use all inputs. Stop on any error.

## On the original PC

If you already have a matching transfer with `SHA256SUMS` alongside `overlay`, skip creation. Otherwise choose the directory containing `art`, `audio` and `romfs` **directly** from your own compatible conversion. This can be a private install you own. A public source checkout does not contain those directories. Use a **new** destination.

```powershell
$converted = Read-Host 'Converted folder containing art, audio and romfs'
$transfer = Join-Path $HOME 'Elden-Link-Private-Current-0.5.0'
python tools/install.py transfer --authorized --source $converted --assets $transfer
if ($LASTEXITCODE) { throw 'Private transfer failed' }
python tools/install.py verify-inputs --assets $transfer
if ($LASTEXITCODE) { throw 'Do not copy this directory' }
(Get-FileHash -LiteralPath "$transfer\SHA256SUMS" -Algorithm SHA256).Hash
```

Keep the last hash independently. Copy only this directory over private storage to your other machine, keeping the relative names. The transfer contains **only** the files printed by `python tools/install.py inputs` and a plain-text checksum file with relative paths. No scripts, generated art, launcher, SDK, saves, logs, decoders or third-party tools belong here. `transfer` copies files; it does not establish compatibility, authenticity or permission to redistribute.

```text
Elden-Link-Private-Current-0.5.0/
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

**Check compatibility before installing.** The current private footwork set uses four updated banks: `MargitFight_A0`, `Rct`, `Spc` and `Sctl`. Overlays built from `a4f186b` through `bee426c` lack these changes despite the same 0.5.0 version. The public `tools/motion.py` produces an earlier revision. It cannot regenerate the current banks from pre-motion inputs. If you cannot confirm that your private set matches this runtime, keep your existing installation and use the [source-only workflow](build-install.md).

Put the transfer in your home directory or adjust `$transfer` below. Check the manifest against the hash saved separately. The verifier compares the actual files to the expected inventory, rejects additional files and checks every digest. It does not trust the manifest to select paths. Recopy a missing or damaged file from the original; never regenerate the checksum to hide a mismatch.

```powershell
$transfer = Join-Path $HOME 'Elden-Link-Private-Current-0.5.0'
$expected = Read-Host 'SHA-256 of SHA256SUMS recorded on the original PC'
if ((Get-FileHash -LiteralPath "$transfer\SHA256SUMS" -Algorithm SHA256).Hash -ne $expected.Trim()) { throw 'Wrong transfer manifest' }
python tools/install.py verify-inputs --assets $transfer
if ($LASTEXITCODE) { throw 'Stop and recopy the original inputs' }
```

If your transfer matches this runtime and passes verification, [install for play](build-install.md#install-for-play). Use `$transfer` as the assets directory, not its `overlay` subfolder. Do not run the motion converter first.

## What is checked

The installer rejects the six known original pre-motion files and the obsolete `22586aa` boss pack by exact hash. It can accept older footwork banks. Neither a successful installation nor transfer verification proves compatibility. If the installer suggests running `tools/motion.py`, that advice applies to the older conversion only. Restore a complete matching private set instead of mixing revisions.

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
