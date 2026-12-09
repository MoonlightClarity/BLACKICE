; Validate the destination before uninstalling anything, then use one
; installation-scoped process check for both install and uninstall. Never
; fall back to terminating every process with the same executable name.
!macro blackicePreflight options
  Push $0
  Push $1
  InitPluginsDir
  File /oname=$PLUGINSDIR\blackice-upgrade-preflight.ps1 "${BUILD_RESOURCES_DIR}\upgrade-preflight.ps1"
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\blackice-upgrade-preflight.ps1" -InstallRoot "$INSTDIR" ${options}'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "BLACKICE installation check failed: $1"
    MessageBox MB_OK|MB_ICONSTOP "BLACKICE installation check failed. No successful installation has been confirmed. $1" /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customInit
  !insertmacro blackicePreflight "-ValidateOnly"
!macroend

!macro customCheckAppRunning
  !insertmacro blackicePreflight ""
!macroend

!macro customUnInit
  !insertmacro blackicePreflight "-ValidateOnly"
!macroend

!macro customInstall
  !insertmacro blackicePreflight '-VerifyVersion "${VERSION}"'
!macroend
