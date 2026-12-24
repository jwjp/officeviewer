# Installs the staged build for the current user, checks what it registered,
# and removes it again. Meant for CI: it replaces an installed Officeview.
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Run this in CI. It would replace and remove an installed Officeview.' }

$classes = 'HKCU:\Software\Classes'
$progId = 'Officeview.Document'
$extensions = 'pdf', 'hwp', 'hwpx', 'docx', 'docm', 'dotx', 'pptx', 'pptm', 'ppsx', 'potx', 'odt', 'ott', 'rtf', 'odp', 'otp', 'epub'

function Assert-That([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}
function Get-OpenWith([string]$Extension) {
    $key = Get-Item "$classes\.$Extension\OpenWithProgids" -ErrorAction SilentlyContinue
    return [bool]($key -and $key.GetValueNames() -contains $progId)
}
function Get-Default([string]$Extension) {
    return (Get-Item "Registry::HKEY_CLASSES_ROOT\.$Extension" -ErrorAction SilentlyContinue)?.GetValue('')
}

$defaults = $extensions | ForEach-Object { Get-Default $_ }
$setup = @(Get-ChildItem release/*-setup.exe)
Assert-That ($setup.Count -eq 1) 'Expected one installer'
$run = Start-Process $setup[0].FullName -ArgumentList '/S' -PassThru -Wait
Assert-That ($run.ExitCode -eq 0) "The installer returned $($run.ExitCode)"

$folder = Join-Path $env:LOCALAPPDATA 'Officeview'
$app = Join-Path $folder 'officeview.exe'
Assert-That (Test-Path $app) 'The app was not installed'
foreach ($extension in $extensions) { Assert-That (Get-OpenWith $extension) ".$extension was not registered" }
$command = (Get-Item "$classes\$progId\shell\open\command").GetValue('')
Assert-That ($command -eq "`"$app`" `"%1`"") "Unexpected open command: $command"
$after = $extensions | ForEach-Object { Get-Default $_ }
Assert-That (($defaults -join '|') -eq ($after -join '|')) 'A default app was changed'

$process = Start-Process $app -PassThru
Start-Sleep -Seconds 5
Assert-That (-not $process.HasExited) 'The app closed right after starting'
Stop-Process -Id $process.Id
$process.WaitForExit()

# The uninstaller continues in a copy of itself, so wait for the result.
Start-Process (Join-Path $folder 'uninstall.exe') -ArgumentList '/S' -Wait
for ($try = 0; $try -lt 30 -and (Test-Path $app); $try++) { Start-Sleep -Seconds 1 }
Start-Sleep -Seconds 2
Assert-That (-not (Test-Path $app)) 'The app was not removed'
foreach ($extension in $extensions) { Assert-That (-not (Get-OpenWith $extension)) ".$extension is still registered" }
Assert-That (-not (Test-Path "$classes\$progId")) 'The document type is still registered'
Write-Host 'Install, registration and removal work.'
