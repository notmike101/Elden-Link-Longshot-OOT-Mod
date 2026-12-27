# Set up a clean Windows PC

Use 64-bit Windows and a writable folder outside the game, launcher, saves and cloud-synced directories. Download the [source](https://github.com/notmike101/Elden-Link-Longshot-OOT-Mod) as a ZIP and extract it, or clone it with Git. Start PowerShell **7** in the folder containing `README.md`, `encounter`, `tests` and `tools`. Use the same shell for the following guides. Keep LF line endings: packaging checks the exact runtime bytes.

## Get tools from their publishers

| Tool | Needed for | Where to get it |
| --- | --- | --- |
| PowerShell 7 | Packaging and examples | [Microsoft Windows installation guide](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows) |
| Python 3.14 x64 | Installer, checks and generation. The motion upgrade uses the 3.14 standard library. | [Python for Windows](https://www.python.org/downloads/windows/) |
| Node.js 24 LTS | Inventory, TypeScript move tables, validation and effects | [Node.js downloads](https://nodejs.org/en/download) and [version archives](https://nodejs.org/dist/) |
| Longshot 4.3.1 | Checking, packaging and installing | [Team MagicBean launcher](https://longshot.magicbean.dev/install/) and [version notes](https://git.magicbean.dev/MagicBeanDev/Longshot/releases/tag/v4.3.1) |
| FFmpeg with `libvorbis` | Private audio checks, synthetic tests and optional conversion | [FFmpeg's Windows build links](https://ffmpeg.org/download.html#build-windows). Keep the build's DLLs with it and put its `bin` directory on PATH. |
| NumPy, Pillow, SciPy and a local font | Private installation and synthetic tests | Install the Python wheels below. Windows Fonts must contain Baskerville `BASKVILL.TTF` or Times New Roman `times.ttf`. Don't copy fonts into the project. |

Verify each download before running it. Compare the exact release filename and SHA-256 with the publisher's listing (for Node, the version directory's `SHASUMS256.txt`), or verify the publisher's signed installer. A checksum you generate yourself only detects later changes; it does not authenticate a download.

```powershell
$file = Read-Host 'Full path of the downloaded file'
$expected = Read-Host 'SHA-256 from the publisher for this exact file'
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected.Trim()) { throw 'Download mismatch' }
```

Use the official launcher to install **4.3.1**. Follow its setup with your own supported copy for play, and confirm the target build `e0f3ccfa`. Create a separate profile, back up saves and close the game before installation. The repository does not include game images, keys, the SDK or builder binaries. Select 4.3.1 as the launcher default or specify the builder explicitly. If the launcher isn't installed in its default location, set `$env:LONGSHOT_BUILDER` to the absolute path of the corresponding `Longshot.exe` and pass `-Builder $env:LONGSHOT_BUILDER` to the PowerShell scripts.

## Prepare the shell

`python` and `node` must resolve on PATH. For inventory alone you can stop after the first three commands. For archive builds you also need Longshot and PowerShell, but not the private inputs. For the full tests and installation, use a virtual environment outside the repository. The tools invoke `python` by name, so put the environment first on PATH in **each new shell**.

```powershell
python --version
node --version
python tools/install.py inputs
$venv = Join-Path $env:LOCALAPPDATA 'EldenLink-venv'
python -m venv $venv
if ($LASTEXITCODE) { throw 'Cannot create Python environment' }
$env:Path = "$venv\Scripts;$env:Path"
python -m pip install --only-binary=:all: numpy Pillow scipy
if ($LASTEXITCODE) { throw 'Check Python version and wheel availability' }
Get-Command python,node,ffmpeg
ffmpeg -hide_banner -encoders | Select-String libvorbis
```

Expect Python 3.14, Node 24 and an encoder line mentioning `libvorbis`. If a command is missing, fix PATH before proceeding. Do not install an npm package or fetch a private registry configuration; these tools use built-in Node modules. For repeat builds, record the tool versions and `python -m pip freeze` privately. Font and tool differences can change generated images and archives even with identical inputs.

Next: [build and check the kit](build-install.md) or [prepare private inputs](private-inputs.md).
