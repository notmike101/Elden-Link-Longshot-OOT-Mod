# PowerShell 7, Node 24, Blender 5.2 and Longshot 4.2. Uses only the generated test rig.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$import = "$root\tools\import.ps1"
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("rig-" + [guid]::NewGuid() + ".glb")
try {
    & node "$PSScriptRoot\make-rig.mjs" $fixture
    if ($LASTEXITCODE) { throw 'Rig generation failed' }
    $before = (Get-FileHash -LiteralPath $fixture).Hash
    $preview = & $import -Source $fixture -Clip Bend
    $report = Get-Content -Raw -LiteralPath "$preview\..\report.json" | ConvertFrom-Json
    if ($report.frames.Count -ne 12 -or $report.poses.Count -ne 7 -or $report.skins -ne 1 -or
        $report.estimatedBytes -ne 51520) { throw 'Unexpected clip or budget' }
    foreach ($pose in $report.poses) {
        if ($pose.pixels -ne 4 -or $pose.triangles -ne 68) { throw 'Texture or geometry lost' }
    }
    if ((& $import -Source $fixture -Clip Bend) -ne $preview) { throw 'Repeat produced a new directory' }
    $slice = & $import -Source $fixture -Clip Bend -Offset 0.25 -Duration 0.25
    $segment = Get-Content -Raw -LiteralPath "$slice\..\report.json" | ConvertFrom-Json
    if ($segment.frames.Count -ne 3 -or $segment.poses[0].sha256 -ne $report.poses[3].sha256) { throw 'Sample offset failed' }
    try {
        & $import -Source $fixture -Clip Missing
        throw 'Accepted a missing clip'
    } catch {
        if ($_.Exception.Message -notmatch 'Specify one clip') { throw }
    }
    if ((Get-FileHash -LiteralPath $fixture).Hash -ne $before) { throw 'Source changed' }
    Write-Output "Passed. Preview is $preview"
} finally {
    if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture }
}
