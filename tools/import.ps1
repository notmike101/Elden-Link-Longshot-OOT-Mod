# Build an isolated, private preview. No pack, save or installed mod is edited.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [string]$Clip,
    [ValidateRange(1,60)][int]$Fps = 12,
    [ValidateRange(0,86400)][double]$Offset = 0,
    [ValidateRange(0,24)][double]$Duration = 0,
    [string]$Blender = "$env:ProgramFiles\Blender Foundation\Blender 5.2\blender.exe",
    [string]$Builder
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
if (!$Builder) {
    $version = (Get-Content "$env:LOCALAPPDATA\LongshotLauncher\library.json" -Raw | ConvertFrom-Json).default
    $Builder = "$env:LOCALAPPDATA\Longshot\data\versions\$version\Longshot.exe"
}
foreach ($exe in $Blender,$Builder) {
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "Missing $exe. Supply -Blender and -Builder with installed executable paths." }
}
$file = Get-Item -LiteralPath $Source
if ($file.PSIsContainer -or $file.Extension -ne '.glb' -or $file.Length -lt 28 -or $file.Length -gt 64MB) {
    throw 'Supply a self-contained animation GLB, up to 64 MiB.'
}
$base = Join-Path $root '.local\imports'
New-Item -ItemType Directory -Force -Path $base | Out-Null
$work = Join-Path $base ([guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $preview = "$work\preview"
    # Stage only runtime files. The baker writes src/clip.ts beside main.ts.
    $template = "$root\importer\preview"
    New-Item -ItemType Directory -Path "$preview\src" | Out-Null
    Copy-Item -LiteralPath "$template\mod.toml", "$template\test" -Destination $preview -Recurse
    Copy-Item -LiteralPath "$template\src\main.ts" -Destination "$preview\src"
    $culture = [Globalization.CultureInfo]::InvariantCulture
    $opts = @('--fps',$Fps,'--offset',$Offset.ToString($culture),'--duration',$Duration.ToString($culture))
    if ($Clip) { $opts += @('--clip',$Clip) }
    $before = (Get-FileHash -LiteralPath $file.FullName).Hash
    $output = & $Blender -b --factory-startup --disable-autoexec -t 4 --python-exit-code 1 --python "$root\importer\bake.py" -- $file.FullName $work @opts 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Blender failed. $($output | Select-Object -Last 14 | Out-String)" }
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne $before) { throw 'Source changed while baking. Try again.' }
    $report = Get-Content -Raw -LiteralPath "$work\report.json" | ConvertFrom-Json
    $output = & $Builder mod format $preview 2>&1 | Out-String
    if ($LASTEXITCODE) { throw "Could not format the generated mod. $output" }
    $output = & $Builder mod check $preview 2>&1 | Out-String
    if ($LASTEXITCODE) { throw "Longshot validation failed. $output" }
    Write-Verbose ($output | Out-String)
    $before | Set-Content -LiteralPath "$work\source.sha256" -Encoding ascii
    function Get-ImportDigest([string]$Folder) {
        $lines = foreach ($entry in (Get-ChildItem -LiteralPath $Folder -File -Recurse -Force | Sort-Object FullName)) {
            $entry.FullName.Substring($Folder.Length) + ' ' + (Get-FileHash -LiteralPath $entry.FullName).Hash
        }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { return [Convert]::ToHexString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes(($lines -join "`n")))) }
        finally { $sha.Dispose() }
    }
    $digest = Get-ImportDigest $work
    $dest = Join-Path $base $digest.Substring(0,24)
    if (Test-Path -LiteralPath $dest) {
        if ((Get-ImportDigest $dest) -ne $digest) { throw "Files changed at $dest. Move that directory aside to preserve your edits." }
    } else {
        [IO.Directory]::Move($work,$dest)
    }
    Write-Verbose "$($report.frames.Count) samples and $($report.poses.Count) models, estimated $($report.estimatedBytes) bytes."
    Write-Output "$dest\preview"
} finally {
    if ((Test-Path -LiteralPath $work) -and (Split-Path $work) -eq $base -and
        (Resolve-Path -LiteralPath $work).Path -eq $work -and (Split-Path $work -Leaf) -match '^[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}

