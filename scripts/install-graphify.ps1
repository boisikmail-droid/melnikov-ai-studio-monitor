# Explicit user-run install. Private to Studio, no global packages, hooks, skills, configuration, or login.
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'This pinned runtime targets Windows x64.' }
$python = (Get-Command python.exe -CommandType Application -ErrorAction Stop).Source
& $python -I -c "import sys,struct; assert sys.implementation.name=='cpython' and sys.version_info[:2]==(3,12) and struct.calcsize('P')==8"
if ($LASTEXITCODE -ne 0) { throw 'Install requires an existing CPython 3.12 x64. No system prerequisites were installed.' }
$local = [Environment]::GetFolderPath('LocalApplicationData')
$parent = Join-Path $local 'AI-Studio-Monitor'
$venv = Join-Path $parent 'graphify-0.9.138'
if (Test-Path -LiteralPath $venv) { throw 'The target already exists. Studio will not overwrite a runtime.' }
if (Test-Path -LiteralPath $parent) {
  $item = Get-Item -LiteralPath $parent
  if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unsafe runtime parent.' }
}
$requirements = Join-Path $PSScriptRoot 'graphify-win-py312.lock'
if (!(Test-Path -LiteralPath $requirements -PathType Leaf)) { throw 'The checked-in wheel hash lock is missing.' }
& $python -I -m venv $venv
if ($LASTEXITCODE -ne 0) { throw 'Failed to create private venv.' }
$p = Join-Path $venv 'Scripts\python.exe'
& $p -I -m pip --isolated --disable-pip-version-check install --index-url https://pypi.org/simple --no-cache-dir --require-hashes --only-binary=:all: --report (Join-Path $venv 'install-report.json') -r $requirements
if ($LASTEXITCODE -ne 0) { throw 'Installation did not complete. No fallback or automatic retry.' }
& $p -I -m pip check
if ($LASTEXITCODE -ne 0) { throw 'Private dependency check did not pass.' }
Write-Output 'Studio Graphify 0.9.138 installed. Nothing has been indexed.'
