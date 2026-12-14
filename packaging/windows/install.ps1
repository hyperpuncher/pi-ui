$ErrorActionPreference = "Stop"

$repository = "hyperpuncher/pi-ui"
$arch = [Environment]::GetEnvironmentVariable("PROCESSOR_ARCHITECTURE", "Machine")
if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
switch ($arch.ToUpperInvariant()) {
	"AMD64" { $archiveName = "pi-ui-windows-x64.tar.zst" }
	"ARM64" { $archiveName = "pi-ui-windows-arm64.tar.zst" }
	default { throw "pi-ui requires 64-bit Windows (x64 or arm64), detected $arch." }
}
$archiveUrl = "https://github.com/$repository/releases/latest/download/$archiveName"
$installDirectory = Join-Path $env:LOCALAPPDATA "Programs\pi-ui"
$executable = Join-Path $installDirectory "pi-ui.exe"
$tempDirectory = Join-Path ([System.IO.Path]::GetTempPath()) "pi-ui-$([guid]::NewGuid())"
$tempArchive = Join-Path $tempDirectory $archiveName

try {
	New-Item -ItemType Directory -Path $tempDirectory -Force | Out-Null
	Write-Host "Downloading the latest pi-ui ($arch)..."
	Invoke-WebRequest -Uri $archiveUrl -OutFile $tempArchive -UseBasicParsing
	& tar.exe -xf $tempArchive -C $tempDirectory
	if ($LASTEXITCODE -ne 0) {
		throw "Could not extract $archiveName (exit code $LASTEXITCODE)."
	}

	Get-Process -Name "pi-ui" -ErrorAction SilentlyContinue |
		Stop-Process -Force -ErrorAction SilentlyContinue
	New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
	Copy-Item (Join-Path $tempDirectory "pi-ui.exe") $executable -Force

	$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
	$entries = @($userPath -split ";" | Where-Object { $_ })
	if ($installDirectory -notin $entries) {
		$entries += $installDirectory
	}
	[Environment]::SetEnvironmentVariable("Path", ($entries -join ";"), "User")

	$command = Start-Process $executable -ArgumentList @("service", "install") -PassThru
	$command.WaitForExit()
	if ($command.ExitCode -ne 0) {
		throw "Could not install the pi-ui service (exit code $($command.ExitCode))."
	}
	Write-Host "pi-ui installed. Open http://127.0.0.1:31415 in your browser."
	Write-Host "Future updates are installed automatically, or run 'pi-ui update' anytime."
} finally {
	Remove-Item $tempDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
