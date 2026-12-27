# Convert one authorized loose source into private staging. Never touches encounter/ or dist/.
param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,55}$')][string]$Boss,
    [string]$Builder
)
$ErrorActionPreference = 'Stop'
$inputFile = Get-Item -LiteralPath $Source
if ($inputFile.PSIsContainer -or !$inputFile.Length) { throw 'Expected a non-empty loose source file.' }
$name = $inputFile.BaseName
if ($name -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,55}$') { throw 'Use a short file name with letters, numbers, hyphens or underscores.' }
$ext = $inputFile.Extension.ToLowerInvariant()
if ($ext -notin '.wav','.ogg','.flac','.glb') { throw 'Only local WAV, Ogg, FLAC and self-contained animation GLB files are supported.' }
$key = (Get-FileHash -LiteralPath $inputFile.FullName -Algorithm SHA256).Hash
$dest = Join-Path (Split-Path $PSScriptRoot) ".local\converted\$Boss\$name\$key"
New-Item -ItemType Directory -Force $dest | Out-Null
$temp = Join-Path $dest ([guid]::NewGuid().ToString())
New-Item -ItemType Directory $temp | Out-Null
try {
    if ($ext -eq '.glb') {
        if (!$Builder) { throw 'Supply -Builder with Longshot.exe for GLB animation conversion.' }
        $leaf = "$name.anim.bfres"
        Copy-Item -LiteralPath $inputFile.FullName -Destination "$temp\$name.glb"
        & $Builder mod anim "$temp\$name.glb" --out "$temp\$leaf" --fps 30 | Out-String
        if ($LASTEXITCODE -ne 0) { throw 'Longshot rejected the GLB. Check named bone animation tracks.' }
    } else {
        $ffmpeg = (Get-Command ffmpeg.exe -ErrorAction Stop).Source
        $leaf = "$name.wav"
        & $ffmpeg -nostdin -v error -xerror -protocol_whitelist file -f $ext.Substring(1) -i $inputFile.FullName -map 0:a:0 -map_metadata -1 -c:a pcm_s16le -ar 48000 -ac 2 -n "$temp\$leaf"
        if ($LASTEXITCODE -ne 0) { throw 'Audio decode failed. Check the file format and audio stream.' }
        & $ffmpeg -nostdin -v error -xerror -i "$temp\$leaf" -f null -
        if ($LASTEXITCODE -ne 0 -or (Get-Item "$temp\$leaf").Length -le 80) { throw 'Invalid converted WAV.' }
    }
    if (!(Get-Item "$temp\$leaf").Length) { throw 'Empty conversion output.' }
    foreach ($file in Get-ChildItem -LiteralPath $temp -File) {
        $out = Join-Path $dest $file.Name
        if (Test-Path -LiteralPath $out) {
            if ((Get-FileHash -LiteralPath $out).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
                throw 'Different output already present. Keep that conversion or choose a different name.'
            }
        } else { [IO.File]::Copy($file.FullName,$out,$false) }
    }
    Write-Output (Join-Path $dest $leaf)
} finally {
    if ((Resolve-Path -LiteralPath $temp).Path -eq $temp -and (Split-Path $temp) -eq $dest) {
        Remove-Item -LiteralPath $temp -Recurse -Force
    }
}
