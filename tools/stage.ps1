# Only the public Margit runtime and its registration patches are staged.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference = 'Stop'
python "$PSScriptRoot/release.py" stage $Destination
if ($LASTEXITCODE) { throw 'Could not create a clean Margit stage. Use a new destination.' }
