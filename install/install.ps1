# Installs the DualCode terminal command on Windows.
#   irm https://naderdweik.com/dualcode/install.ps1 | iex
# Downloads the binary from the newest GitHub release, checks its SHA-256 and puts it in %USERPROFILE%\.dualcode\bin
# (or $env:DUALCODE_INSTALL), then adds that folder to your user PATH. Pin a version with $env:DUALCODE_VERSION = "1.1.0".
$ErrorActionPreference = 'Stop'
$repo = 'NaderDweik/dualcode'
$dir = if ($env:DUALCODE_INSTALL) { $env:DUALCODE_INSTALL } else { Join-Path $HOME '.dualcode\bin' }

$arch = 'x64' # Windows on Arm runs the x64 build through emulation.
$name = "dualcode-windows-$arch.exe"
$mirror = if ($env:DUALCODE_MIRROR) { $env:DUALCODE_MIRROR } else { 'https://naderdweik-dualcode.pages.dev' }
$base = if ($env:DUALCODE_VERSION) { "https://github.com/$repo/releases/download/v$($env:DUALCODE_VERSION.TrimStart('v'))" } else { "https://github.com/$repo/releases/latest/download" }

# Download with a live bar: spinner, blue-to-green bar, percent, size, speed and time left.
# The URLs are joined in order into one file (the mirror serves each file in parts); $total 0 asks the server.
function Get-WithBar([string[]]$urls, $out, [double]$total = 0) {
  Add-Type -AssemblyName System.Net.Http
  $client = New-Object System.Net.Http.HttpClient
  $file = [IO.File]::Create($out)
  try {
    $buf = New-Object byte[] 262144; $got = 0; $sw = [Diagnostics.Stopwatch]::StartNew(); $last = -1000; $i = 0
    $spin = @(0x280B,0x2819,0x2839,0x2838,0x283C,0x2834,0x2826,0x2827,0x2807,0x280F) | ForEach-Object { [char]$_ }; $dot = [char]0xB7; $e = [char]27; $w = 28; $live = -not [Console]::IsOutputRedirected
    if ($live) { [Console]::Write("$e[?25l") }
    try {
     foreach ($url in $urls) {
      $res = $client.GetAsync($url, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).Result
      if (-not $res.IsSuccessStatusCode) { throw "Download failed: $([int]$res.StatusCode)" }
      if ($total -le 0) { $total = [double]($res.Content.Headers.ContentLength) }
      $in = $res.Content.ReadAsStreamAsync().Result
      while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
        $file.Write($buf, 0, $n); $got += $n
        if ($live -and ($sw.ElapsedMilliseconds - $last -ge 80)) {
          $last = $sw.ElapsedMilliseconds; $i++
          $full = if ($total -gt 0) { [Math]::Min($w, [int][Math]::Floor($got * $w / $total)) } else { 0 }
          $bar = ''
          for ($k = 0; $k -lt $w; $k++) {
            if ($k -lt $full) { $t = $k / ($w - 1); $bar += "$e[38;2;$([int](135 - 41 * $t));$([int](175 + 39 * $t));$([int](255 - 115 * $t))m" + [char]0x2588 }
            else { $bar += "$e[90m" + [char]0x2591 }
          }
          $sec = [Math]::Max(0.1, $sw.Elapsed.TotalSeconds); $rate = $got / $sec
          $pct = if ($total -gt 0) { [int]($got * 100 / $total) } else { 0 }
          $info = ('{0:N0} / {1:N0} MB ' + $dot + ' {2:N1} MB/s') -f ($got / 1MB), ($total / 1MB), ($rate / 1MB)
          if ($total -gt $got -and $rate -gt 0) { $info += (' ' + $dot + ' {0:N0}s left') -f (($total - $got) / $rate) }
          [Console]::Write("`r$e[2K  $e[38;2;135;175;255m$($spin[$i % 10])$e[0m $bar$e[0m {0,3}%  $e[90m$info$e[0m" -f $pct)
        }
      }
      $in.Dispose()
     }
    } finally { $file.Dispose(); if ($live) { [Console]::Write("$e[?25h") } }
    if ($live) { [Console]::WriteLine("`r$e[2K  $e[38;2;94;214;140m" + [char]0x2714 + "$e[0m Downloaded {0:N0} MB in {1:N0}s" -f ($got / 1MB), [Math]::Max(1, $sw.Elapsed.TotalSeconds)) }
  } finally { $client.Dispose(); $file.Dispose() }
}

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("dualcode-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "Downloading DualCode for windows-$arch..." -ForegroundColor DarkGray
  $ProgressPreference = 'SilentlyContinue' # the built-in progress bar makes Invoke-WebRequest many times slower
  $sumOf = { param($f) ($script:sums | Where-Object { ($_ -split '\s+\*?')[1] -eq $f } | ForEach-Object { ($_ -split '\s+')[0] }) | Select-Object -First 1 }
  $file = $null
  # 1. The Cloudflare mirror, much faster than GitHub in many places (newest version only, in 20 MB parts).
  if (-not $env:DUALCODE_VERSION -and -not $env:DUALCODE_NO_MIRROR) {
    try {
      $v = (Invoke-WebRequest "$mirror/VERSION" -UseBasicParsing -TimeoutSec 8).Content
      if ($v -is [byte[]]) { $v = [Text.Encoding]::ASCII.GetString($v) }
      $v = $v.Trim()
      $files = (Invoke-WebRequest "$mirror/FILES" -UseBasicParsing -TimeoutSec 8).Content
      if ($files -is [byte[]]) { $files = [Text.Encoding]::ASCII.GetString($files) }
      Invoke-WebRequest "$mirror/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS') -UseBasicParsing -TimeoutSec 8
      $line = ($files -split "`n" | Where-Object { ($_ -split '\s+')[0] -eq "$name.gz" } | Select-Object -First 1)
      if ($line) {
        $f = "$name.gz"; $size = [double](($line -split '\s+')[1]); $n = [int](($line -split '\s+')[2])
        $urls = 0..($n - 1) | ForEach-Object { "$mirror/v$v/$f.part{0:D2}" -f $_ }
        Get-WithBar $urls (Join-Path $tmp $f) $size
        $file = $f
      }
    } catch { Write-Host "The fast mirror failed, trying GitHub..." -ForegroundColor DarkGray; $file = $null }
  }
  # 2. GitHub releases.
  if (-not $file) {
    try { Invoke-WebRequest "$base/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS') -UseBasicParsing }
    catch { throw "No DualCode build for windows-$arch was found at $base. The terminal version may not be released yet." }
    $script:sums = Get-Content (Join-Path $tmp 'SHA256SUMS')
    # The .gz copy is about half the size; older releases only have the raw .exe.
    $file = if (& $sumOf "$name.gz") { "$name.gz" } else { $name }
    Get-WithBar @("$base/$file") (Join-Path $tmp $file)
  }
  $script:sums = Get-Content (Join-Path $tmp 'SHA256SUMS')

  $want = & $sumOf $file
  $got = (Get-FileHash (Join-Path $tmp $file) -Algorithm SHA256).Hash.ToLower()
  if (-not $want -or $want.ToLower() -ne $got) { throw 'The download does not match its checksum. Nothing was installed.' }
  if ($file -like '*.gz') {
    $in = [IO.File]::OpenRead((Join-Path $tmp $file)); $out = [IO.File]::Create((Join-Path $tmp $name))
    try { $gz = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress); $gz.CopyTo($out) }
    finally { if ($gz) { $gz.Dispose() }; $out.Dispose(); $in.Dispose() }
  }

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
