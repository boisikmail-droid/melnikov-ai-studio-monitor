$ErrorActionPreference = 'Stop'
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { throw 'Нужна Windows x64' }
$dir = Join-Path $PSScriptRoot '..\node_modules\.studio-rtk'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$zip = Join-Path $dir 'rtk-v1.4.0.zip'
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/rtk-ai/rtk/releases/download/v1.4.0/rtk-oss-x86_64-pc-windows-msvc.zip' -OutFile $zip
if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne '21b784caca5ade58b7db59ef91cd57d6ba453fe16f4416d47351526b0f65ae37') { throw 'RTK checksum mismatch' }
Expand-Archive -LiteralPath $zip -DestinationPath $dir -Force
Get-ChildItem -LiteralPath $dir -Name
