!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define APP "$LOCALAPPDATA\ZenithGecko"
!define PROFILE "$LOCALAPPDATA\ZenithGeckoProfile"
!define LINK "$SMPROGRAMS\Zenith Gecko.lnk"
!define ARP "Software\Microsoft\Windows\CurrentVersion\Uninstall\ZenithGecko"

!macro Refuse reason
  DetailPrint "${reason}"
  MessageBox MB_OK|MB_ICONSTOP "${reason}" /SD IDOK
  SetErrorLevel 1
  Abort
!macroend

; Serialize setup, removal and the supported launch path, including silent runs.
!macro LockProduct
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\ZenithGecko-Package-v1") p.r8 ?e'
  Pop $9
  ${If} $8 == 0
  ${OrIf} $9 == 183
    !insertmacro Refuse "Close Zenith Gecko or its setup first."
  ${EndIf}
!macroend

; DIR and FILE accept a missing entry but reject reparse points and wrong types.
; ABSENT requires a genuine not-found, not e.g. access denied.
!macro SafePath path kind
  System::Call 'kernel32::GetFileAttributesW(w "${path}") i.r8 ?e'
  Pop $9
  ${If} $8 == -1
    ${If} $9 != 2
    ${AndIf} $9 != 3
      !insertmacro Refuse "Cannot inspect ${path}"
    ${EndIf}
  ${Else}
    !if "${kind}" == "ABSENT"
      !insertmacro Refuse "Already exists: ${path}"
    !else
      IntOp $8 $8 & 0x410 ; DIRECTORY | REPARSE_POINT
      !if "${kind}" == "DIR"
        ${If} $8 != 16
      !else
        ${If} $8 != 0
      !endif
        !insertmacro Refuse "Unsafe path: ${path}"
      ${EndIf}
    !endif
  ${EndIf}
!macroend

!macro RemoveFile path
  ClearErrors
  Delete "${path}"
  IfFileExists "${path}" 0 +2
    Goto remove_failed
!macroend

!macro SafeParents dir
  ${If} $LOCALAPPDATA == ""
    !insertmacro Refuse "Missing Local AppData folder."
  ${EndIf}
  StrCpy $6 "${dir}"
  ${If} $6 == ""
    !insertmacro Refuse "Missing per-user shell folder."
  ${EndIf}
  ${Do}
    !insertmacro SafePath "$6" DIR
    ${GetParent} "$6" $7
    ${If} $7 == ""
    ${OrIf} $7 == $6
      ${ExitDo}
    ${EndIf}
    ; GetParent returns C: for a folder at the drive root. Inspect C:\, not
    ; the per-drive working directory represented by C:.
    StrCpy $8 $7 1 -1
    ${If} $8 == ":"
      !insertmacro SafePath "$7\" DIR
      ${ExitDo}
    ${EndIf}
    StrCpy $6 $7
  ${Loop}
!macroend
