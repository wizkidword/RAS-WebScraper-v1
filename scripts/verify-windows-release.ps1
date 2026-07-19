[CmdletBinding()]
param(
  [string]$ReleaseDirectory
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
if (-not (Get-Command Get-AuthenticodeSignature -ErrorAction SilentlyContinue)) {
  throw "Authenticode signature validation is unavailable in this PowerShell environment."
}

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
$checksumPath = Join-Path $root "SHA256SUMS.txt"
if (-not (Test-Path -LiteralPath $checksumPath -PathType Leaf)) {
  throw "SHA256SUMS.txt is missing. Generate checksums before validating the signed release."
}

$artifacts = @(Get-ChildItem -LiteralPath $root -File -Filter "*.exe" | Sort-Object Name)
if ($artifacts.Count -lt 2) {
  throw "Expected signed installer and portable .exe files in $root."
}

$recordedNames = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
foreach ($line in Get-Content -LiteralPath $checksumPath) {
  if ([string]::IsNullOrWhiteSpace($line)) {
    continue
  }
  if ($line -notmatch "^(?<hash>[a-fA-F0-9]{64}) \*(?<name>[^\\/]+)$") {
    throw "Invalid checksum line in SHA256SUMS.txt: $line"
  }

  $artifactName = $Matches.name
  $artifactPath = Join-Path $root $artifactName
  if (-not (Test-Path -LiteralPath $artifactPath -PathType Leaf)) {
    throw "Checksum references a missing release artifact: $artifactName"
  }
  $actualHash = Get-Sha256Hex -Path $artifactPath
  if (-not [string]::Equals($actualHash, $Matches.hash, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "SHA-256 checksum does not match for $artifactName."
  }
  [void]$recordedNames.Add($artifactName)
}

foreach ($artifact in $artifacts) {
  if (-not $recordedNames.Contains($artifact.Name)) {
    throw "SHA256SUMS.txt does not include $($artifact.Name)."
  }

  $signature = Get-AuthenticodeSignature -LiteralPath $artifact.FullName
  if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or -not $signature.SignerCertificate) {
    throw "Release artifact is not signed with a valid Authenticode signature: $($artifact.Name) ($($signature.Status))."
  }
}

Write-Host "Validated Authenticode signatures and SHA-256 checksums for $($artifacts.Count) Windows release artifacts."
