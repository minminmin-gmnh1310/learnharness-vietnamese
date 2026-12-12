param(
	[Parameter(Mandatory)][string]$Installer,
	[string]$SevenZip = (Join-Path $env:ProgramFiles '7-Zip\7z.exe')
)

$ErrorActionPreference = 'Stop'
$exe = (Resolve-Path -LiteralPath $Installer).ProviderPath
$tool = (Resolve-Path -LiteralPath $SevenZip).ProviderPath
$scratch = [IO.Directory]::CreateTempSubdirectory('elnope-installer-').FullName
try {
	$outer = Join-Path $scratch 'installer'
	$inner = Join-Path $scratch 'payload'
	& $tool x $exe "-o$outer" -y -bb0 | Out-Null
	if ($LASTEXITCODE) { throw 'Could not extract the Windows installer.' }
	$archive = Join-Path $outer '$PLUGINSDIR\app-64.7z'
	& $tool x $archive "-o$inner" -y -bb0 | Out-Null
	if ($LASTEXITCODE) { throw 'Could not extract the Windows app payload.' }
	node (Join-Path $PSScriptRoot 'verify-windows-payload.cjs') $inner
	if ($LASTEXITCODE) { throw 'The installer payload failed verification.' }
} finally {
	$resolved = (Resolve-Path -LiteralPath $scratch).ProviderPath
	if ($resolved -ine $scratch -or ((Get-Item -LiteralPath $resolved -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
		throw 'Unsafe installer verification directory.'
	}
	Remove-Item -LiteralPath $resolved -Recurse -Force
}
