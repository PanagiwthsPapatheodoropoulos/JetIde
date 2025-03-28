@echo off
setlocal

set "EXE=C:\Users\Takis\Desktop\JetIDE\release\win-unpacked\JetIDE.exe"
set "ICON=C:\Users\Takis\Desktop\JetIDE\build\icon.ico"

echo Registering JetIDE in Windows...

:: 1. Applications\JetIDE.exe
reg add "HKCU\Software\Classes\Applications\JetIDE.exe" /ve /d "JetIDE" /f >nul
reg add "HKCU\Software\Classes\Applications\JetIDE.exe" /v "FriendlyAppName" /d "JetIDE" /f >nul
reg add "HKCU\Software\Classes\Applications\JetIDE.exe" /v "ApplicationCompany" /d "JetIDE" /f >nul
reg add "HKCU\Software\Classes\Applications\JetIDE.exe\DefaultIcon" /ve /d "%ICON%,0" /f >nul
reg add "HKCU\Software\Classes\Applications\JetIDE.exe\shell\open\command" /ve /d "\"%EXE%\" \"%%1\"" /f >nul
reg add "HKCU\Software\Classes\Applications\JetIDE.exe\SupportedTypes" /v "*" /d "" /f >nul

:: 2. Context Menu: Files
reg add "HKCU\Software\Classes\*\shell\JetIDE" /ve /d "Open with JetIDE" /f >nul
reg add "HKCU\Software\Classes\*\shell\JetIDE" /v "Icon" /d "%ICON%,0" /f >nul
reg add "HKCU\Software\Classes\*\shell\JetIDE\command" /ve /d "\"%EXE%\" \"%%1\"" /f >nul

:: 3. Context Menu: Folders
reg add "HKCU\Software\Classes\Directory\shell\JetIDE" /ve /d "Open with JetIDE" /f >nul
reg add "HKCU\Software\Classes\Directory\shell\JetIDE" /v "Icon" /d "%ICON%,0" /f >nul
reg add "HKCU\Software\Classes\Directory\shell\JetIDE\command" /ve /d "\"%EXE%\" \"%%V\"" /f >nul

reg add "HKCU\Software\Classes\Directory\Background\shell\JetIDE" /ve /d "Open with JetIDE" /f >nul
reg add "HKCU\Software\Classes\Directory\Background\shell\JetIDE" /v "Icon" /d "%ICON%,0" /f >nul
reg add "HKCU\Software\Classes\Directory\Background\shell\JetIDE\command" /ve /d "\"%EXE%\" \"%%V\"" /f >nul

:: 4. ProgID: JetIDE.AssocFile
reg add "HKCU\Software\Classes\JetIDE.AssocFile" /ve /d "Source Code File" /f >nul
reg add "HKCU\Software\Classes\JetIDE.AssocFile" /v "FriendlyTypeName" /d "Source Code File" /f >nul
reg add "HKCU\Software\Classes\JetIDE.AssocFile\DefaultIcon" /ve /d "%ICON%,0" /f >nul
reg add "HKCU\Software\Classes\JetIDE.AssocFile\shell\open\command" /ve /d "\"%EXE%\" \"%%1\"" /f >nul

:: 5. RegisteredApplications and Capabilities
reg add "HKCU\Software\RegisteredApplications" /v "JetIDE" /d "Software\JetIDE\Capabilities" /f >nul
reg add "HKCU\Software\JetIDE\Capabilities" /v "ApplicationName" /d "JetIDE" /f >nul
reg add "HKCU\Software\JetIDE\Capabilities" /v "ApplicationDescription" /d "Universal Desktop IDE with Monaco IntelliSense and real language servers" /f >nul

:: 6. Register file extensions
for %%E in (.java .kt .py .js .ts .tsx .jsx .json .html .css .rs .go .c .cpp .h .cs .md .xml .yaml .yml .sql .sh .bat .ps1 .txt .properties .gradle) do (
    reg add "HKCU\Software\Classes\%%E\OpenWithProgids" /v "JetIDE.AssocFile" /d "" /f >nul
    reg add "HKCU\Software\Classes\%%E\OpenWithList\JetIDE.exe" /f >nul
    reg add "HKCU\Software\JetIDE\Capabilities\FileAssociations" /v "%%E" /d "JetIDE.AssocFile" /f >nul
)

:: 7. Desktop Shortcut
powershell -NoProfile -ExecutionPolicy Bypass -File "C:\Users\Takis\Desktop\JetIDE\scripts\create-desktop-shortcut.ps1"

echo JetIDE successfully registered for 'Open with' and Explorer Context Menu!
