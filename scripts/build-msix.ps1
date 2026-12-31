# Packs a built app for the Microsoft Store, which signs the package itself.
# With -Trial the package has an identity of its own that Windows installs
# without a signature, for check-msix.ps1.
param(
    [Parameter(Mandatory)] [string] $Executable,
    [Parameter(Mandatory)] [string] $OutputDirectory,
    [switch] $Trial
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot

$sdk = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin" -Directory |
    Where-Object { $_.Name -match '^\d+(\.\d+){3}$' -and (Test-Path "$($_.FullName)\x64\makeappx.exe") } |
    Sort-Object { [version] $_.Name } | Select-Object -Last 1
if (-not $sdk) { throw 'Install the Windows SDK.' }
$tools = Join-Path $sdk.FullName 'x64'

$output = (New-Item $OutputDirectory -ItemType Directory -Force).FullName
$stage = Join-Path $output 'package'
if (Test-Path $stage) { throw "$stage is there already. Choose a new folder." }
Copy-Item (Join-Path $root 'packaging/windows') $stage -Recurse
Copy-Item $Executable (Join-Path $stage 'officeview.exe')

# The Store wants a first number above 0 and keeps the last one for itself.
$app = [version] (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$version = "$($app.Major + 1).$($app.Minor).$($app.Build).0"
$manifestPath = Join-Path $stage 'AppxManifest.xml'
$manifest = [xml] (Get-Content $manifestPath -Raw)
$manifest.Package.Identity.Version = $version
if ($Trial) {
    $manifest.Package.Identity.Name = 'Officeview.Trial'
    # Windows takes unsigned packages only from publishers with this number.
    $manifest.Package.Identity.Publisher = 'CN=Officeview Trial, OID.2.25.311729368913984317654407730594956997722=1'
}
$manifest.Save($manifestPath)

# resources.pri is what makes Windows find the unplated icons.
$priConfig = Join-Path $output 'priconfig.xml'
& "$tools\makepri.exe" createconfig /cf $priConfig /dq en-US /o | Out-Null
if ($LASTEXITCODE) { throw 'makepri could not write its settings.' }
& "$tools\makepri.exe" new /pr $stage /cf $priConfig /mn $manifestPath /of (Join-Path $stage 'resources.pri') /o | Out-Null
if ($LASTEXITCODE) { throw 'makepri failed.' }

$name = $Trial ? 'Officeview-Trial' : 'Officeview-Store'
$package = Join-Path $output "${name}_${version}_x64.msix"
& "$tools\makeappx.exe" pack /o /d $stage /p $package | Out-Null
if ($LASTEXITCODE) { throw 'makeappx failed.' }
Get-FileHash $package
