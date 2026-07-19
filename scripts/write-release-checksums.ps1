[CmdletBinding()]
param(
  [string]$ReleaseDirectory
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ([string]::IsNullOrWhiteSpace($ReleaseDirectory)) {
  $ReleaseDirectory = Join-Path $PSScriptRoot "..\release"
}

if (-not (Test-Path -LiteralPath $ReleaseDirectory -PathType Container)) {
  throw "Release directory does not exist: $ReleaseDirectory"
}

function Get-Sha256Hex {
  param([Parameter(Mandatory = $true)][string]$Path)

  $stream = [System.IO.File]::OpenRead($Path)
  $algorithm = [System.Security.Cryptography.SHA256]::Create()
  try {
    return [System.BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace("-", "").ToLowerInvariant()
  } finally {
    $algorithm.Dispose()
    $stream.Dispose()
  }
}

$root = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
$artifacts = @(Get-ChildItem -LiteralPath $root -File -Filter "*.exe" | Sort-Object Name)
if ($artifacts.Count -lt 2) {
  throw "Expected signed installer and portable .exe files in $root before generating release checksums."
}

$checksumPath = Join-Path $root "SHA256SUMS.txt"
$lines = @(
  $artifacts | ForEach-Object {
    $hash = Get-Sha256Hex -Path $_.FullName
    "$hash *$($_.Name)"
  }
)

[System.IO.File]::WriteAllLines($checksumPath, $lines, [System.Text.UTF8Encoding]::new($false))
Write-Host "Wrote SHA-256 checksums for $($artifacts.Count) release artifacts to $checksumPath."
