@echo off
setlocal

echo Unregistering JetIDE from Windows...

reg delete "HKCU\Software\Classes\Applications\JetIDE.exe" /f >nul 2>&1
reg delete "HKCU\Software\Classes\*\shell\JetIDE" /f >nul 2>&1
reg delete "HKCU\Software\Classes\Directory\shell\JetIDE" /f >nul 2>&1
reg delete "HKCU\Software\Classes\Directory\Background\shell\JetIDE" /f >nul 2>&1
reg delete "HKCU\Software\Classes\JetIDE.AssocFile" /f >nul 2>&1
reg delete "HKCU\Software\JetIDE" /f >nul 2>&1
reg delete "HKCU\Software\RegisteredApplications" /v "JetIDE" /f >nul 2>&1

for %%E in (.java .kt .py .js .ts .tsx .jsx .json .html .css .rs .go .c .cpp .h .cs .md .xml .yaml .yml .sql .sh .bat .ps1 .txt .properties .gradle) do (
    reg delete "HKCU\Software\Classes\%%E\OpenWithProgids" /v "JetIDE.AssocFile" /f >nul 2>&1
    reg delete "HKCU\Software\Classes\%%E\OpenWithList\JetIDE.exe" /f >nul 2>&1
)

del "%USERPROFILE%\Desktop\JetIDE.lnk" >nul 2>&1

echo JetIDE successfully unregistered.
