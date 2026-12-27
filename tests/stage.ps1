# Exercise the public source stage, then inject a forbidden asset inside its nested mod.
param([string]$Builder)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$work = Join-Path ([IO.Path]::GetTempPath()) ('margit-test-' + [guid]::NewGuid())
$stage = Join-Path $work 'encounter'
try {
    & "$root/tools/stage.ps1" -Destination $stage
    $entry = (Select-String -LiteralPath "$stage/mod.toml" -Pattern '^entry\s*=\s*"([^"]+)"').Matches.Groups[1].Value
    if ($entry -ne 'src/margit.ts' -or !(Test-Path -LiteralPath "$stage/$entry")) { throw 'The staged mod does not start Margit' }
    foreach ($file in 'src/margit-controller.ts','src/margit-strike.ts','patches/rows-ActorInfo.json','patches/rows-GameActorInfo.json') {
        if (!(Test-Path -LiteralPath "$stage/$file")) { throw "Missing encounter dependency: $file" }
    }
    $media = Get-ChildItem -LiteralPath $stage -Recurse -File | Where-Object Extension -notin '.ts','.tsx','.json','.toml','.md'
    if (Test-Path -LiteralPath "$stage/src/content.ts") { throw 'Watchman registration leaked into the release' }
    if ($media) { throw "Non-source file staged: $media" }
    $blocked = $false
    try { & "$root/tools/stage.ps1" -Destination $stage 2>$null } catch { $blocked = $true }
    if (!$blocked -or !(Test-Path -LiteralPath "$stage/$entry")) { throw 'Staging did not protect an occupied destination' }
    $destination = "$work/release"
    $version = (Select-String -LiteralPath "$stage/mod.toml" -Pattern '^version\s*=\s*"([^"]+)"').Matches.Groups[1].Value
    $dist = Join-Path $destination $version
    $null = & "$root/tools/package.ps1" -Builder $Builder -Destination $destination
    $sums = Get-Content -LiteralPath "$dist/SHA256SUMS"
    $artifacts = "Margit-Source-$version.lsmod","Margit-Source-$version.lsmodpack","Margit-Tools-$version.zip"
    if ($sums.Count -ne $artifacts.Count) { throw 'Expected a checksum for each release archive' }
    foreach ($name in $artifacts) {
        $hash = (Get-FileHash -LiteralPath "$dist/$name" -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($sums -cnotcontains "$hash  $name") { throw "Missing or incorrect checksum for $name" }
    }
    $blocked = $false
    try { $null = & "$root/tools/package.ps1" -Builder $Builder -Destination $destination }
    catch { $blocked = $_.Exception.Message -like "*$version*already exists*" }
    if (!$blocked) { throw 'Packaging must refuse to reuse a version directory' }
    $kit = (Get-ChildItem -LiteralPath $dist -Filter 'Margit-Tools-*.zip').FullName
    if (!$kit) { throw 'Missing source kit' }
    python "$root/tests/test_kit.py" $kit $Builder
    if ($LASTEXITCODE) { throw 'The unpacked source kit cannot run the documented workflow' }
    $pack = (Get-ChildItem -LiteralPath $dist -Filter '*.lsmodpack').FullName
    if (!$pack) { throw 'Missing Longshot pack' }
    $outer = [IO.Compression.ZipFile]::Open($pack, 'Update')
    try {
        $inner = $outer.Entries | Where-Object FullName -like '*.lsmod'
        $path = $inner.FullName
        $copy = Join-Path $work 'modified.lsmod'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($inner, $copy)
        $inner.Delete()
        $mod = [IO.Compression.ZipFile]::Open($copy, 'Update')
        try { $null = $mod.CreateEntry('art/private.glb') } finally { $mod.Dispose() }
        $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($outer, $copy, $path)
    } finally { $outer.Dispose() }
    $reason = python "$root/tools/release.py" verify $pack 2>&1 | Out-String
    if ($LASTEXITCODE -eq 0 -or $reason -notmatch 'art/private\.glb') { throw "Nested private model was not detected: $reason" }
    Write-Output 'Margit staging, nested release validation and private asset rejection passed.'
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
}
