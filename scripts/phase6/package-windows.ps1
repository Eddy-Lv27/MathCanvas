param([string] $ElectronZip)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
Push-Location -LiteralPath $root
try {
    npm --prefix frontend run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
    $stagingOutput = & '.\.venv-phase2\Scripts\python.exe' -X utf8 -u -m scripts.phase6.stage_runtime
    if ($LASTEXITCODE -ne 0) { throw 'Offline runtime staging failed.' }
    $stagingOutput | Write-Output
    $previousRuntime = $env:MATHCANVAS_PACKAGE_RUNTIME
    $stage = $stagingOutput[-1]
    $prefix = $root + [IO.Path]::DirectorySeparatorChar
    if (-not $stage.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Expected the staged runtime below the workspace.'
    }
    $env:MATHCANVAS_PACKAGE_RUNTIME = '../' + $stage.Substring($prefix.Length).Replace('\', '/')
    try {
        $options = @()
        if ($ElectronZip) {
            $zip = (Resolve-Path -LiteralPath $ElectronZip).Path
            $manifest = Get-Content -Raw -LiteralPath 'desktop/node_modules/electron/checksums.json' | ConvertFrom-Json
            $version = (Get-Content -Raw -LiteralPath 'desktop/package.json' | ConvertFrom-Json).devDependencies.electron
            $expected = $manifest."electron-v$version-win32-x64.zip"
            if (-not $expected -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $expected) {
                throw 'The Electron archive does not match its published SHA-256.'
            }
            $options += "-c.electronDist=$zip"
        }
        npm --prefix desktop run package:win -- @options
        if ($LASTEXITCODE -ne 0) { throw 'Windows installer build failed.' }

        $desktopVersion = (Get-Content -Raw -LiteralPath 'desktop/package.json' | ConvertFrom-Json).version
        $releaseDir = Join-Path $root 'release\nsis-web'
        $artifacts = "MathCanvas-Offline-Setup-$desktopVersion.exe", "mathcanvas-desktop-$desktopVersion-x64.nsis.7z"
        $checksums = foreach ($artifact in $artifacts) {
            $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $releaseDir $artifact)).Hash.ToLowerInvariant()
            "$hash  $artifact"
        }
        $checksums | Set-Content -Encoding ascii -LiteralPath (Join-Path $releaseDir 'SHA256SUMS.txt')
    } finally {
        $env:MATHCANVAS_PACKAGE_RUNTIME = $previousRuntime
    }
} finally {
    Pop-Location
}
