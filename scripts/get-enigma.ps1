# Puts the pinned Enigma Virtual Box installer at $Path.
#
# The vendor's site sometimes refuses GitHub's build machines (HTTP 415), so the
# workflows cache this file. A cached copy is checked against the same hash as a
# fresh download. The cache key is a hash of this script: a new version pinned
# here is downloaded again.
param([Parameter(Mandatory)][string]$Path)

$ErrorActionPreference = 'Stop'
$url = 'https://www.enigmaprotector.com/assets/files/enigmavb.exe'
$expectedHash = 'ab743f5e3dd927a288e126bbb053d367f270592e89378c9a06b7f3b15fa1ee35'

function Get-Hash { (Get-FileHash $Path -Algorithm SHA256).Hash.ToLowerInvariant() }

if (Test-Path $Path) {
  if ((Get-Hash) -eq $expectedHash) {
    Write-Host 'Using the cached Enigma Virtual Box installer.'
    exit 0
  }
  Write-Host 'The cached Enigma Virtual Box installer does not match its hash. Downloading it again.'
  Remove-Item $Path
}

& curl.exe --fail --location --retry 5 --retry-all-errors --retry-delay 5 --retry-max-time 300 `
  --connect-timeout 30 --max-time 300 `
  --user-agent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36' `
  --header 'Accept: application/octet-stream,*/*;q=0.8' `
  --referer 'https://www.enigmaprotector.com/en/downloads.html' `
  --output $Path $url
if ($LASTEXITCODE -ne 0) { throw 'Failed to download Enigma Virtual Box.' }

$actualHash = Get-Hash
if ($actualHash -ne $expectedHash) {
  Remove-Item $Path # Never leave an unverified file where it could be cached.
  throw "Enigma installer hash mismatch: $actualHash"
}
Write-Host 'Downloaded the Enigma Virtual Box installer.'
