; BeamDesk additions to the Windows installer (electron-builder NSIS).
;
; The installer is per machine (Program Files, administrator approval), as
; the BeamDesk service has to be: it runs BeamDesk as SYSTEM, so its files
; must not be writable by normal users. See app/winhost.js and
; native/winservice/beamdesk-service.c.

; Close this person's BeamDesk windows. The service's SYSTEM host is stopped
; with the service (customInit, customUnInit), not here: at this point the
; uninstaller does not have administrator rights yet.
!macro customCheckAppRunning
  nsExec::Exec `"$SYSDIR\cmd.exe" /C taskkill /F /IM "BeamDesk.exe" /FI "USERNAME eq %USERNAME%"`
  Pop $0
  Sleep 500
!macroend

; Installing or updating: stop the service first, so its files are free.
!macro customInit
  nsExec::Exec `"$SYSDIR\net.exe" stop BeamDesk`
  Pop $0
!macroend

!macro customInstall
  ; Machine-wide data (the host's ID and settings, link.json): only SYSTEM
  ; and administrators; the host grants the signed-in person read access to
  ; link.json alone.
  ReadEnvStr $0 ProgramData
  CreateDirectory "$0\BeamDesk"
  nsExec::Exec `"$SYSDIR\icacls.exe" "$0\BeamDesk" /inheritance:r /grant:r *S-1-5-18:(OI)(CI)F /grant:r *S-1-5-32-544:(OI)(CI)F`
  Pop $1

  ; The service. A new one starts automatically; an existing one keeps the
  ; choice made in Settings ("Also at the sign-in and lock screen").
  nsExec::Exec `"$SYSDIR\sc.exe" create BeamDesk binPath= "\"$INSTDIR\resources\beamdesk-service.exe\"" start= auto DisplayName= "BeamDesk"`
  Pop $1
  nsExec::Exec `"$SYSDIR\sc.exe" config BeamDesk binPath= "\"$INSTDIR\resources\beamdesk-service.exe\""`
  Pop $1
  nsExec::Exec `"$SYSDIR\sc.exe" description BeamDesk "Lets BeamDesk reach this computer at the sign-in screen, the lock screen and administrator prompts."`
  Pop $1
  nsExec::Exec `"$SYSDIR\sc.exe" failure BeamDesk reset= 86400 actions= restart/5000/restart/10000/restart/30000`
  Pop $1

  ; Ctrl+Alt+Del from a viewer: Windows lets services send it only when this
  ; policy allows (1 = services). Left alone if already set.
  ReadRegDWORD $1 HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" "SoftwareSASGeneration"
  ${If} $1 == ""
  ${OrIf} $1 == "0"
    WriteRegDWORD HKLM "SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" "SoftwareSASGeneration" 1
  ${EndIf}

  nsExec::Exec `"$SYSDIR\sc.exe" start BeamDesk`
  Pop $1
!macroend

; Uninstalling: stop the service (and its SYSTEM host) before files go.
!macro customUnInit
  nsExec::Exec `"$SYSDIR\net.exe" stop BeamDesk`
  Pop $0
!macroend

!macro customUnInstall
  ; The task that keeps the window running (app/service.js).
  nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /TN "BeamDesk keep reachable" /F'
  Pop $0
  ; Removed for good, not when an update replaces the files.
  ${ifNot} ${isUpdated}
    nsExec::Exec `"$SYSDIR\sc.exe" delete BeamDesk`
    Pop $0
  ${endIf}
!macroend
