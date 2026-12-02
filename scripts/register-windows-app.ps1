param([string]$Exe = '')
# The Tauri build is the only supported launcher (the old Electron path made right-click and double-click start different apps)
$candidates = @($Exe, "$env:USERPROFILE\Desktop\jetide.exe", "$PSScriptRoot\..\src-tauri\target\release\jetide.exe") |
  Where-Object { $_ -and (Test-Path -LiteralPath $_) }
if (-not $candidates) { throw 'jetide.exe (Tauri build) not found. Run: register-windows-app.ps1 -Exe <path to jetide.exe>' }
$targetExe  = (Resolve-Path -LiteralPath $candidates[0]).Path
$iconPath   = (Resolve-Path -LiteralPath "$PSScriptRoot\..\src-tauri\icons\icon.ico").Path
$workingDir = Split-Path -Parent $targetExe

Write-Host "Registering JetIDE in Windows Registry..." -ForegroundColor Cyan

# 1. Applications\JetIDE.exe
$appKey = "HKCU:\Software\Classes\Applications\JetIDE.exe"
New-Item -Path $appKey -Force | Out-Null
Set-ItemProperty -Path $appKey -Name "(Default)" -Value "JetIDE"
Set-ItemProperty -Path $appKey -Name "FriendlyAppName" -Value "JetIDE"
Set-ItemProperty -Path $appKey -Name "ApplicationCompany" -Value "JetIDE"

New-Item -Path "$appKey\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$appKey\DefaultIcon" -Name "(Default)" -Value "$iconPath,0"

New-Item -Path "$appKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$appKey\shell\open\command" -Name "(Default)" -Value "`"$targetExe`" `"%1`""

New-Item -Path "$appKey\SupportedTypes" -Force | Out-Null
Set-ItemProperty -Path "$appKey\SupportedTypes" -Name "*" -Value ""

# 2. Explorer Context Menu: Files (*\shell\JetIDE) - use .NET Registry API so PowerShell does not treat '*' as a wildcard
$fileMenuSub = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\*\shell\JetIDE")
$fileMenuSub.SetValue("", "Open with JetIDE")
$fileMenuSub.SetValue("Icon", "$iconPath,0")
$fileMenuSub.Close()
$fileCmdSub = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\*\shell\JetIDE\command")
$fileCmdSub.SetValue("", "`"$targetExe`" `"%1`"")
$fileCmdSub.Close()

# 3. Explorer Context Menu: Folders (Directory\shell\JetIDE and Directory\Background\shell\JetIDE)
$dirMenuKey = "HKCU:\Software\Classes\Directory\shell\JetIDE"
New-Item -Path $dirMenuKey -Force | Out-Null
Set-ItemProperty -Path $dirMenuKey -Name "(Default)" -Value "Open with JetIDE"
Set-ItemProperty -Path $dirMenuKey -Name "Icon" -Value "$iconPath,0"
New-Item -Path "$dirMenuKey\command" -Force | Out-Null
Set-ItemProperty -Path "$dirMenuKey\command" -Name "(Default)" -Value "`"$targetExe`" `"%V`""

$dirBgMenuKey = "HKCU:\Software\Classes\Directory\Background\shell\JetIDE"
New-Item -Path $dirBgMenuKey -Force | Out-Null
Set-ItemProperty -Path $dirBgMenuKey -Name "(Default)" -Value "Open with JetIDE"
Set-ItemProperty -Path $dirBgMenuKey -Name "Icon" -Value "$iconPath,0"
New-Item -Path "$dirBgMenuKey\command" -Force | Out-Null
Set-ItemProperty -Path "$dirBgMenuKey\command" -Name "(Default)" -Value "`"$targetExe`" `"%V`""

# 4. ProgID: JetIDE.AssocFile
$progIdKey = "HKCU:\Software\Classes\JetIDE.AssocFile"
New-Item -Path $progIdKey -Force | Out-Null
Set-ItemProperty -Path $progIdKey -Name "(Default)" -Value "Source Code File"
Set-ItemProperty -Path $progIdKey -Name "FriendlyTypeName" -Value "Source Code File"

New-Item -Path "$progIdKey\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$progIdKey\DefaultIcon" -Name "(Default)" -Value "$iconPath,0"

New-Item -Path "$progIdKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$progIdKey\shell\open\command" -Name "(Default)" -Value "`"$targetExe`" `"%1`""

# 5. File Extensions Registration
$extensions = @(
    ".java", ".kt", ".py", ".js", ".ts", ".tsx", ".jsx", ".json", ".html", ".css",
    ".rs", ".go", ".c", ".cpp", ".h", ".cs", ".md", ".xml", ".yaml", ".yml",
    ".sql", ".sh", ".bat", ".ps1", ".txt", ".properties", ".gradle"
)

$capFileAssoc = "HKCU:\Software\JetIDE\Capabilities\FileAssociations"
New-Item -Path $capFileAssoc -Force | Out-Null

foreach ($ext in $extensions) {
    # OpenWithProgids
    $owpKey = "HKCU:\Software\Classes\$ext\OpenWithProgids"
    New-Item -Path $owpKey -Force | Out-Null
    Set-ItemProperty -Path $owpKey -Name "JetIDE.AssocFile" -Value ""

    # OpenWithList
    $owlKey = "HKCU:\Software\Classes\$ext\OpenWithList\JetIDE.exe"
    New-Item -Path $owlKey -Force | Out-Null

    # Capability mapping
    Set-ItemProperty -Path $capFileAssoc -Name $ext -Value "JetIDE.AssocFile"
}

# 6. RegisteredApplications
$regAppKey = "HKCU:\Software\RegisteredApplications"
New-Item -Path $regAppKey -Force | Out-Null
Set-ItemProperty -Path $regAppKey -Name "JetIDE" -Value "Software\JetIDE\Capabilities"

$capKey = "HKCU:\Software\JetIDE\Capabilities"
Set-ItemProperty -Path $capKey -Name "ApplicationName" -Value "JetIDE"
Set-ItemProperty -Path $capKey -Name "ApplicationDescription" -Value "Universal Desktop IDE with Monaco IntelliSense and real language servers"

# 7. Create/Update Desktop Shortcut
$desktopDir = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktopDir "JetIDE.lnk"
$wshShell = New-Object -ComObject WScript.Shell
$shortcut = $wshShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $targetExe
$shortcut.WorkingDirectory = $workingDir
$shortcut.IconLocation = "$iconPath,0"
$shortcut.Description = "JetIDE - Universal JetBrains Desktop IDE"
$shortcut.Save()

Write-Host "Created Desktop Shortcut: $shortcutPath" -ForegroundColor Green

# Notify Explorer of file association / context menu changes
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class ShellNotify {
    [DllImport("shell32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    public static extern void SHChangeNotify(uint wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
[ShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "JetIDE registered successfully in Windows 'Open with' and Explorer Context Menu!" -ForegroundColor Green
