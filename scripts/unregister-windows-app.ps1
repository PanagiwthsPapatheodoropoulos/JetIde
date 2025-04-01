Write-Host "Unregistering JetIDE from Windows Registry..." -ForegroundColor Yellow

# Remove registry entries
Remove-Item -Path "HKCU:\Software\Classes\Applications\JetIDE.exe" -Recurse -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\Classes\*\shell\JetIDE" -Recurse -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\Classes\Directory\shell\JetIDE" -Recurse -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\Classes\Directory\Background\shell\JetIDE" -Recurse -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\Classes\JetIDE.AssocFile" -Recurse -ErrorAction SilentlyContinue
Remove-Item -Path "HKCU:\Software\JetIDE" -Recurse -ErrorAction SilentlyContinue
Remove-ItemProperty -Path "HKCU:\Software\RegisteredApplications" -Name "JetIDE" -ErrorAction SilentlyContinue

$extensions = @(
    ".java", ".kt", ".py", ".js", ".ts", ".tsx", ".jsx", ".json", ".html", ".css",
    ".rs", ".go", ".c", ".cpp", ".h", ".cs", ".md", ".xml", ".yaml", ".yml",
    ".sql", ".sh", ".bat", ".ps1", ".txt", ".properties", ".gradle"
)

foreach ($ext in $extensions) {
    Remove-ItemProperty -Path "HKCU:\Software\Classes\$ext\OpenWithProgids" -Name "JetIDE.AssocFile" -ErrorAction SilentlyContinue
    Remove-Item -Path "HKCU:\Software\Classes\$ext\OpenWithList\JetIDE.exe" -Recurse -ErrorAction SilentlyContinue
}

# Remove desktop shortcut if exists
$desktopDir = [Environment]::GetFolderPath("Desktop")
$shortcutPath = Join-Path $desktopDir "JetIDE.lnk"
if (Test-Path $shortcutPath) {
    Remove-Item $shortcutPath -Force -ErrorAction SilentlyContinue
    Write-Host "Removed Desktop Shortcut: $shortcutPath"
}

Write-Host "JetIDE unregistered successfully." -ForegroundColor Green
