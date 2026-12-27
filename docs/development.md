# Development checks

Start in the source root in [PowerShell 7 on Windows](windows.md). Use a fresh working copy. None of the checks below starts the game. You don't need npm, an SDK or Blender to run the [portable tests](build-install.md#exercise-the-installer-without-private-inputs).

## Lint and type-check

Use Node.js 24 with npm. The lockfile pins packages from the public npm registry. You don't need credentials, a private registry or local package archives. `npm ci` replaces the current `node_modules`. The project `.npmrc` preserves the lockfile's peer resolution: `eslint-plugin-import` 2.32 declares support through ESLint 9, and `eslint.config.mjs` adapts its rules to ESLint 10 with `@eslint/compat`.

```powershell
npm ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE) { throw 'Dependency installation failed' }
npm run lint
if ($LASTEXITCODE) { throw 'Lint failed' }
```

Set `$env:LONGSHOT_BUILDER` to the verified **4.3.1** `Longshot.exe`. Generate the types locally before the first type-check and after changing builders. Both the encounter and the preview template use `encounter/types`. Keep that generated directory out of source control. Run the SDK tests against a disposable profile, not a play profile:

```powershell
& $env:LONGSHOT_BUILDER mod types encounter | Out-String
if ($LASTEXITCODE) { throw 'SDK generation failed' }
foreach ($project in 'encounter','importer/preview') {
    ./node_modules/.bin/tsc.cmd -p $project --noEmit
    if ($LASTEXITCODE) { throw "Type check failed: $project" }
}
$testProfile = Join-Path $env:TEMP ([guid]::NewGuid())
& $env:LONGSHOT_BUILDER --profile $testProfile mod test encounter | Out-String
if ($LASTEXITCODE) { throw 'SDK tests failed' }
```

## Optional private checks

Use a separate private working copy with **matching code and assets**. The [private installation](build-install.md#install-for-play) supplies `art` and `romfs`; put copies of those directories under `encounter/` in that working copy only. Don't overwrite existing files. The transfer alone doesn't include the generated visual effects or the original donor pack.

- `tests/margit-vfx.private.mjs` reads the generated HUD images and fog mesh in `encounter/art`.
- `tests/margit-spectral.private.mjs` reads the converted animation graph, spectral bank and event table in `encounter/romfs`.
- `tests/margit-content.private.mjs` checks production entry and the private actor pack, model, textures and animation resources. For the defeat-counter comparison it also needs your authorized, unmodified, **uncompressed** donor at `encounter/extracted-assets/Pack/Actor/Enemy_Stalfos.pack`.

```powershell
node --test "tests/*.private.mjs"
```

If you lack an input, run only the individual files you can support. These checks are separate from `node --test "tests/*.test.mjs"`. For a live session see [footwork measurements](play-troubleshooting.md#measure-foot-sliding).

## Optional animation tools

Use trusted, self-contained GLBs you have permission to process. These tools don't build the private Margit rig. Keep `.local/` and all generated output private.

- `./tests/import.ps1` uses Node 24 to make a two-joint test rig, then checks the Blender preview, sample range and repeatability. Use Blender 5.2 at the default Windows install path and set the launcher's default builder to Longshot 4.3.1. `./tools/import.ps1 -Source $glb -Clip $clip -Builder $env:LONGSHOT_BUILDER` builds a preview for your own clip in `.local/imports`; add `-Blender` for a non-default executable. The preview template needs the generated poses and `clip.ts` to run.
- `tests/make-motion.mjs` writes a synthetic one-joint animation for the standalone converter. This check needs Longshot but not Blender:

```powershell
$fixture = Join-Path $env:TEMP ("rise-" + [guid]::NewGuid() + '.glb')
node tests/make-motion.mjs $fixture
if ($LASTEXITCODE) { throw 'Fixture generation failed' }
./tools/convert.ps1 -Source $fixture -Boss Demo -Builder $env:LONGSHOT_BUILDER
```
