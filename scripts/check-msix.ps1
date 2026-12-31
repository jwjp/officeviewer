# Installs a trial package, opens a document with it the way Explorer does,
# and removes it again. Meant for CI, where unsigned packages are allowed.
param([Parameter(Mandatory)] [string] $Package)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Run this in CI. Installing an unsigned package needs an administrator.' }

Add-Type @'
using System;
using System.Runtime.InteropServices;

[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IApplicationActivationManager {
    int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string app, [MarshalAs(UnmanagedType.LPWStr)] string arguments, int options, out uint process);
    int ActivateForFile([MarshalAs(UnmanagedType.LPWStr)] string app, IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] string verb, out uint process);
}

public static class Shell {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid kind, out IntPtr item);
    [DllImport("shell32.dll", PreserveSig = false)]
    static extern void SHCreateShellItemArrayFromShellItem(IntPtr item, ref Guid kind, out IntPtr items);

    public static uint Open(string app, string path) {
        var itemKind = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
        var arrayKind = new Guid("b63ea76d-1f85-456f-a19c-48159efa858b");
        IntPtr item, items;
        SHCreateItemFromParsingName(path, IntPtr.Zero, ref itemKind, out item);
        SHCreateShellItemArrayFromShellItem(item, ref arrayKind, out items);
        var type = Type.GetTypeFromCLSID(new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c"));
        var manager = (IApplicationActivationManager)Activator.CreateInstance(type);
        uint process;
        Marshal.ThrowExceptionForHR(manager.ActivateForFile(app, items, "open", out process));
        return process;
    }
}
'@

$document = Join-Path ([IO.Path]::GetTempPath()) 'store check.rtf'
Set-Content $document '{\rtf1 Opened from the package}' -Encoding ascii
Add-AppxPackage $Package -AllowUnsigned
$installed = Get-AppxPackage Officeview.Trial
try {
    $id = [Shell]::Open("$($installed.PackageFamilyName)!Officeview", $document)
    # The app adds a document to this list only after the page asked for it.
    $data = Join-Path $env:LOCALAPPDATA "Packages\$($installed.PackageFamilyName)"
    $recent = $null
    for ($try = 0; $try -lt 60 -and -not $recent; $try++) {
        Start-Sleep -Milliseconds 500
        $recent = Get-ChildItem $data -Recurse -Filter recent.json -ErrorAction SilentlyContinue | Select-Object -First 1
    }
    if (-not $recent) { throw 'The document was not opened, or the list is outside the package.' }
    if ((Get-Content $recent.FullName -Raw | ConvertFrom-Json) -notcontains $document) { throw 'Another document was opened.' }
    if (-not (Get-Process -Id $id -ErrorAction SilentlyContinue)) { throw 'The app closed right after starting.' }
    Stop-Process -Id $id
} finally {
    Remove-AppxPackage $installed.PackageFullName
}
if (Get-AppxPackage Officeview.Trial) { throw 'The package was not removed.' }
Write-Host 'Install, opening a document and removal work.'
