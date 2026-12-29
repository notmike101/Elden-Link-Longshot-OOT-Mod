# Build, check, install and remove

Run commands from the checkout or an extracted `Margit-Tools-0.5.0.zip` in [PowerShell 7 with the prerequisites](windows.md). None of these commands starts the game. A private installation and a public source build are separate operations. You do **not** need to import a source archive to play.

## Build from text only

```powershell
python tools/install.py inputs
if ($LASTEXITCODE) { throw 'Inventory failed' }
./tools/package.ps1 -Builder $env:LONGSHOT_BUILDER
```

If `LONGSHOT_BUILDER` is unset, the launcher default is used. The build checks the 4.3.1 mod in a temporary profile, packs it, checks the nested modpack and compares the files to the approved sources. `tools/release.py` lists every public file and checks runtime SHA-256 pins, including the entry, scripts, manifest and both registration patches. Modified sources or line endings fail closed. Do not replace a pin to make an unknown copy pass. For development, review and test changed runtime files separately before approving their digests for release.

The output is a new `dist/0.5.0` directory. To build again use a different parent, such as `./tools/package.ps1 -Destination .\build\review`. Existing version directories are never replaced.

| Output | Use |
| --- | --- |
| `Margit-Source-0.5.0.lsmod` | Inspect the source-only runtime. Do not enable it. |
| `Margit-Source-0.5.0.lsmodpack` | Inspect the source pack. Keep it next to the matching standalone mod. Do not activate the pack. |
| `Margit-Tools-0.5.0.zip` | Rebuild the approved source tree with the scripts, guides and portable tests. |
| `SHA256SUMS` | Compare each output after copying. This is separate from the private transfer manifest. |

```powershell
$dist = 'dist/0.5.0'
Get-Content -LiteralPath "$dist/SHA256SUMS"
foreach ($file in 'Margit-Source-0.5.0.lsmod','Margit-Source-0.5.0.lsmodpack','Margit-Tools-0.5.0.zip') {
    (Get-FileHash -LiteralPath "$dist/$file" -Algorithm SHA256).Hash
    python tools/release.py verify "$dist/$file"
    if ($LASTEXITCODE) { throw "Rejected $file" }
}
```

Compare hashes with the published or original `SHA256SUMS`, ignoring letter case. Verification checks content, not a promise that two independently generated ZIPs have identical timestamps. Never publish a checkout, private mod folder or a ZIP assembled by hand. The source kit is an explicit allowlist, not a recursive directory copy.

## Exercise the installer without private inputs

The stage test builds in a temporary directory, unpacks the kit, generates synthetic local fixtures, tests rejected transfers and updates, installs and removes them, and checks that a model inserted inside a nested archive is rejected. This tests packaging and lifecycle, not game playback.

```powershell
./tests/stage.ps1 -Builder $env:LONGSHOT_BUILDER
```

To run the portable encounter, diagnostic and installer checks in the extracted text kit (no private files needed):

```powershell
node --test "tests/*.test.mjs"
if ($LASTEXITCODE) { throw 'Encounter or diagnostic test failed' }
python -m unittest discover -s tests -p "test_*.py"
if ($LASTEXITCODE) { throw 'Installer or conversion test failed' }
python tools/visuals/test_visuals.py
if ($LASTEXITCODE) { throw 'Visual staging test failed' }
```

The optional motion reconstruction test covers the older public converter, not the current private banks. It is skipped unless you set `$env:MARGIT_PRE_MOTION` to your authorized **pre-motion** `overlay` folder. To exercise an already built kit use `python tests/test_kit.py dist/0.5.0/Margit-Tools-0.5.0.zip`. Use only a trusted archive: this test runs extracted code. To inspect source-only discovery manually:

```powershell
$scratch = (New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))).FullName
python tools/install.py install-source --profile $scratch
if ($LASTEXITCODE) { throw 'Source installation failed' }
python tools/install.py remove --profile $scratch
```

## Install for play

Use [your verified, current private inputs](private-inputs.md), not a pre-motion copy or a source mod. Back up your saves. Create a separate Longshot profile, disable any previous copy and close the game. Use the **profile directory**, not `mods`, the default profile, a game directory or a modpack.

```powershell
$assets = Read-Host 'Full path of the verified transfer folder ABOVE overlay'
$profileDir = Read-Host 'Full path of the existing, closed profile'
python tools/install.py install --authorized --assets $assets --profile $profileDir
if ($LASTEXITCODE) { throw 'Do not enable this installation' }
```

If you have a complete current conversion but no `overlay` folder, first run `python tools/install.py extract --authorized --source $converted --assets $assets` with `$converted` pointing to the parent of `art`, `audio` and `romfs`. The destination must not already contain `overlay`. You can also add `--source $converted` to the install command on the first run. If installation fails after extraction, fix the input and retry **without** `--source`.

The installer checks the selected files, creates the HUD, effects and cue sounds in temporary staging, asks Longshot to check the mod and then installs `mods/margit-private`. It checks discovery before discarding the previous installation. It won't enable the mod, grant permissions, edit saves or start the game. Continue to [play and troubleshooting](play-troubleshooting.md).

## Update or remove

**Updating from an earlier 0.5.0 build?** `a4f186b` shipped the previous combat changes. `05340bc` added measurement tools and `bee426c` added development checks and research. Neither changed the playable encounter or its animation banks. The version number alone cannot tell you whether your overlay includes the new footwork.

Use a [matching current private transfer](private-inputs.md#on-the-new-pc). The public converter cannot upgrade older banks to this revision. If you only have an older overlay, keep your existing installation. Replacing the `22586aa` boss pack alone is not sufficient.

Disable the mod and close the game first. For an update, back up the profile and repeat the private installation with the matching new inputs and the same profile. Identical files are retained. A source-only install cannot replace a private one. If you changed installed files or the receipt is missing, move the folder aside after backing it up; do not bypass the ownership check.

When you enable the update, Longshot asks for an additional `camera.write` grant. [Review how the encounter uses the camera](play-troubleshooting.md) before granting it. The installer does not approve the request for you.

```powershell
python tools/install.py remove --profile $profileDir
```

Removal checks the installation receipt and deletes only the installer-owned folder. It leaves saves, permission settings and private inputs alone. Running it again does nothing. Do not delete a profile or pack to remove a mod; doing so can delete saves.
