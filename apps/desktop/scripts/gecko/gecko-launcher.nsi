Unicode true
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
Name "Zenith Gecko"
OutFile "ZenithGecko.exe"
!include "gecko-paths.nsh"

Section
  SetShellVarContext current
  !insertmacro LockProduct
  !insertmacro SafeParents "${APP}\runtime"
  ${If} $EXEDIR != "${APP}"
    !insertmacro Refuse "Run the installed Zenith Gecko launcher."
  ${EndIf}
  !insertmacro SafePath "${APP}\runtime\zenith.exe" FILE
  !insertmacro SafePath "${PROFILE}" DIR
  !insertmacro SafePath "${PROFILE}\.zenith-gecko-profile" FILE
  System::Call 'kernel32::CreateDirectoryW(w "${PROFILE}", p 0) i.r0 ?e'
  Pop $1
  ${If} $0 != 0
    FileOpen $0 "${PROFILE}\.zenith-gecko-profile" w
    IfErrors failed
    FileWrite $0 "Zenith-Gecko-Profile-v1"
    FileClose $0
    IfErrors failed
  ${ElseIf} $1 != 183
    Goto failed
  ${EndIf}
  FileOpen $0 "${PROFILE}\.zenith-gecko-profile" r
  IfErrors failed
  FileRead $0 $1
  FileClose $0
  StrCmp $1 "Zenith-Gecko-Profile-v1" 0 failed
  ; Never forward caller arguments or fall back to an implicit Zen/Firefox profile.
  SetOutPath "${APP}\runtime"
  ExecWait '"${APP}\runtime\zenith.exe" -no-remote -profile "${PROFILE}"' $0
  IfErrors failed
  SetErrorLevel $0
  Goto done
  failed:
    !insertmacro Refuse "Cannot use the dedicated Zenith Gecko profile or start the browser."
  done:
SectionEnd
