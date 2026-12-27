param([string]$Builder, [string]$Destination = "$PSScriptRoot/../dist")
$ErrorActionPreference = 'Stop'
if (!$Builder) {
    $base = "$env:LOCALAPPDATA\Longshot"
    $version = (Get-Content "${base}Launcher\library.json" -Raw | ConvertFrom-Json).default
    $Builder = "$base\data\versions\$version\Longshot.exe"
}
function Invoke-Builder {
    & $Builder @args | Out-String
    if ($LASTEXITCODE -ne 0) { throw "Longshot failed with exit code $LASTEXITCODE" }
}
$work = Join-Path ([IO.Path]::GetTempPath()) ('margit-' + [guid]::NewGuid())
$author = Join-Path $work 'author'
$staging = Join-Path $work 'encounter'
$pending = $null
try {
    & "$PSScriptRoot/stage.ps1" -Destination $staging
    $version = (Select-String -LiteralPath "$staging/mod.toml" -Pattern '^version\s*=\s*"([^"]+)"').Matches.Groups[1].Value
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version' }
    $base = (New-Item -ItemType Directory -Force -Path $Destination).FullName
    $release = Join-Path $base $version
    if (Test-Path -LiteralPath $release) { throw "$release already exists. Choose a new -Destination." }
    $direct = "$work/Margit-Source-$version.lsmod"
    $bundle = "$work/Margit-Source-$version.lsmodpack"
    $kit = "$work/Margit-Tools-$version.zip"
    Invoke-Builder mod --profile $author check $staging
    Invoke-Builder mod --profile $author pack $staging --out $direct
    Invoke-Builder modpack new --profile $author --name Margit
    Invoke-Builder mod --profile $author --modpack local.margit add $direct
    Invoke-Builder modpack export local.margit --profile $author --id notmike101/margit --version $version --longshot '=4.3.1' --summary 'Source only. Not a playable installation.' --description 'Private assets are not included. See README.md for setup.' --out $bundle
    Invoke-Builder modpack check $bundle --profile $author
    foreach ($path in $direct,$bundle) {
        python "$PSScriptRoot/release.py" verify $path
        if ($LASTEXITCODE) { throw "Unsafe distribution artifact: $path" }
    }
    python "$PSScriptRoot/release.py" kit $kit
    if ($LASTEXITCODE) { throw 'Could not build a source-only installer kit' }
    # Keep partial copies out of the version directory, even across volumes.
    $pending = (New-Item -ItemType Directory -Path (Join-Path $base ('.margit-' + [guid]::NewGuid()))).FullName
    Copy-Item -LiteralPath $bundle,$direct,$kit -Destination $pending
    Get-FileHash -LiteralPath $direct,$bundle,$kit -Algorithm SHA256 | ForEach-Object {
        "$($_.Hash.ToLowerInvariant())  $([IO.Path]::GetFileName($_.Path))`n"
    } | Set-Content -LiteralPath "$pending/SHA256SUMS" -Encoding ascii -NoNewline
    [IO.Directory]::Move($pending, $release)
    $pending = $null
    Write-Output "Validated Margit sources in $release. Do not enable without a private build."
} finally {
    if ($pending) { Remove-Item -LiteralPath $pending -Recurse -Force }
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
}
