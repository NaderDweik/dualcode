# Installs the DualCode terminal command on Windows.
#   irm https://naderdweik.com/dualcode/install.ps1 | iex
# Downloads the binary from the newest GitHub release, checks its SHA-256 and puts it in %USERPROFILE%\.dualcode\bin
# (or $env:DUALCODE_INSTALL), then adds that folder to your user PATH. Pin a version with $env:DUALCODE_VERSION = "1.1.0".
$ErrorActionPreference = 'Stop'
$repo = 'NaderDweik/dualcode'
$dir = if ($env:DUALCODE_INSTALL) { $env:DUALCODE_INSTALL } else { Join-Path $HOME '.dualcode\bin' }

$arch = 'x64' # Windows on Arm runs the x64 build through emulation.
$name = "dualcode-windows-$arch.exe"
$base = if ($env:DUALCODE_VERSION) { "https://github.com/$repo/releases/download/v$($env:DUALCODE_VERSION.TrimStart('v'))" } else { "https://github.com/$repo/releases/latest/download" }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("dualcode-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "Downloading DualCode for windows-$arch..." -ForegroundColor DarkGray
  try { Invoke-WebRequest "$base/$name" -OutFile (Join-Path $tmp $name) -UseBasicParsing }
  catch { throw "No DualCode build for windows-$arch was found at $base. The terminal version may not be released yet." }
  Invoke-WebRequest "$base/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS') -UseBasicParsing

  $want = (Get-Content (Join-Path $tmp 'SHA256SUMS') | Where-Object { ($_ -split '\s+\*?')[1] -eq $name } | ForEach-Object { ($_ -split '\s+')[0] }) | Select-Object -First 1
  $got = (Get-FileHash (Join-Path $tmp $name) -Algorithm SHA256).Hash.ToLower()
  if (-not $want -or $want.ToLower() -ne $got) { throw 'The download does not match its checksum. Nothing was installed.' }

  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $exe = Join-Path $dir 'dualcode.exe'
  if (Test-Path $exe) { Move-Item -Force $exe "$exe.old" }
  Move-Item -Force (Join-Path $tmp $name) $exe
} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }

$version = & $exe --version
Write-Host ""
Write-Host "Installed $version to $exe" -ForegroundColor Green

$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not (($userPath -split ';') -contains $dir)) {
  [Environment]::SetEnvironmentVariable('Path', (($userPath.TrimEnd(';'), $dir) -join ';').TrimStart(';'), 'User')
  $env:Path = "$env:Path;$dir"
  Write-Host "Added $dir to your PATH. Open a new terminal to use it everywhere." -ForegroundColor DarkGray
}
Write-Host ""
Write-Host "Get started:"
Write-Host "  cd your-project"
Write-Host '  dualcode "fix the failing tests"'
