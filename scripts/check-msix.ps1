# Installs a trial package, opens a document with it the way Explorer does,
# and removes it again. Meant for CI, where unsigned packages are allowed.
param([Parameter(Mandatory)] [string] $Package)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Run this in CI. Installing an unsigned package needs an administrator.' }

Add-Type @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class Shell {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Request {
        public int Size, Mask;
        public IntPtr Window;
        public string Verb, File, Parameters, Directory;
        public int Show;
        public IntPtr Instance, List;
        public string Class;
        public IntPtr Key;
        public int HotKey;
        public IntPtr Icon, Process;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool ShellExecuteExW(ref Request request);

    // "Open with" in Explorer: a file and the document type of the chosen app.
    public static void OpenWith(string type, string path) {
        var request = new Request { Mask = 0x101, File = path, Class = type, Show = 1 }; // SEE_MASK_CLASSNAME, SEE_MASK_NOASYNC
        request.Size = Marshal.SizeOf(request);
        if (!ShellExecuteExW(ref request)) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
'@

$document = Join-Path ([IO.Path]::GetTempPath()) 'store check.rtf'
Set-Content $document '{\rtf1 Opened from the package}' -Encoding ascii
Add-AppxPackage $Package -AllowUnsigned
$installed = Get-AppxPackage Officeview.Trial
try {
    $type = (Get-Item 'HKCU:\Software\Classes\.rtf\OpenWithProgids').GetValueNames() | Where-Object {
        $app = Get-Item "HKCU:\Software\Classes\$_\Application" -ErrorAction SilentlyContinue
        $app -and $app.GetValue('AppUserModelID') -eq "$($installed.PackageFamilyName)!Officeview"
    }
    if (-not $type) { throw 'The document types were not registered.' }
    [Shell]::OpenWith($type, $document)
    # The app adds a document to this list only after the page asked for it.
    $data = Join-Path $env:LOCALAPPDATA "Packages\$($installed.PackageFamilyName)"
    $recent = $null
    for ($try = 0; $try -lt 60 -and -not $recent; $try++) {
        Start-Sleep -Milliseconds 500
        $recent = Get-ChildItem $data -Recurse -Filter recent.json -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if (-not $recent) { throw 'The document was not opened, or the list is outside the package.' }
    if ((Get-Content $recent.FullName -Raw | ConvertFrom-Json) -notcontains $document) { throw 'Another document was opened.' }
    $running = Get-Process officeview -ErrorAction SilentlyContinue | Where-Object Path -like "$($installed.InstallLocation)\*"
    if (-not $running) { throw 'The app closed right after starting.' }
    $running | Stop-Process
} finally {
    Remove-AppxPackage $installed.PackageFullName
}
if (Get-AppxPackage Officeview.Trial) { throw 'The package was not removed.' }
Write-Host 'Install, opening a document and removal work.'
