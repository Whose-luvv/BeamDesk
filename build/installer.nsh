; Removing BeamDesk also removes the task that keeps it reachable
; (app/service.js). An update reinstalls it when the new version starts.
!macro customUnInstall
  nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /TN "BeamDesk keep reachable" /F'
!macroend
