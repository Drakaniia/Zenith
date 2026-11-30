Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetDatablockOptimize on
Name "Zenith Gecko ${VERSION}"
OutFile "ZenithGeckoSetup.exe"
AllowSkipFiles off
!include "gecko-paths.nsh"
InstallDir "${APP}"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

!macro BoundRoot
  SetShellVarContext current
  ; Never trust registry paths, /D= or the uninstaller's _?= override.
  ${If} $INSTDIR != "${APP}"
    !insertmacro Refuse "Unexpected Zenith Gecko install directory."
  ${EndIf}
  !insertmacro SafeParents "${APP}"
  !insertmacro SafeParents "$SMPROGRAMS"
!macroend

Section "Install"
  !insertmacro LockProduct
  !insertmacro BoundRoot
  !insertmacro SafePath "${LINK}" ABSENT
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "${ARP}", i 0, i 0x20019, *p .r0) i.r1'
  ${If} $1 == 0
    System::Call 'advapi32::RegCloseKey(p r0)'
  ${EndIf}
  ${If} $1 != 2
    !insertmacro Refuse "Existing or inaccessible Zenith Gecko registration. Uninstall before reinstalling."
  ${EndIf}
  ; Atomically claim a new root; never merge with even an empty pre-existing folder.
  System::Call 'kernel32::CreateDirectoryW(w "$INSTDIR", p 0) i.r0'
  ${If} $0 == 0
    !insertmacro Refuse "Cannot claim a fresh install directory. Uninstall the previous build first."
  ${EndIf}

  SetOverwrite off
  ClearErrors
  !include "put.nsh"
  SetOutPath "$INSTDIR"
  IfErrors install_failed
  File "gecko-manifest.json"
  IfErrors install_failed
  File "ZenithGecko.exe"
  IfErrors install_failed
  WriteUninstaller "$INSTDIR\uninstall.exe"
  IfErrors install_failed
  CreateShortcut "${LINK}" "$INSTDIR\ZenithGecko.exe" "" "$INSTDIR\runtime\zenith.exe"
  IfErrors install_failed
  WriteRegStr HKCU "${ARP}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${ARP}" "PackageID" "${PACKAGE_ID}"
  WriteRegStr HKCU "${ARP}" "DisplayName" "Zenith Gecko"
  WriteRegStr HKCU "${ARP}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${ARP}" "DisplayIcon" '"$INSTDIR\runtime\zenith.exe",0'
  WriteRegStr HKCU "${ARP}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  IfErrors install_failed
  Goto done
  install_failed:
    ; Roll back only our explicit inventory, never other files or the profile.
    !include "guard.nsh"
    !include "remove.nsh"
    DeleteRegKey HKCU "${ARP}"
    Delete "${LINK}"
    Delete "$INSTDIR\ZenithGecko.exe"
    Delete "$INSTDIR\gecko-manifest.json"
    Delete "$INSTDIR\uninstall.exe"
    SetOutPath "$TEMP"
    RMDir "$INSTDIR"
  remove_failed:
    !insertmacro Refuse "Zenith Gecko setup did not complete."
  done:
SectionEnd

Section "Uninstall"
  !insertmacro LockProduct
  !insertmacro BoundRoot
  ReadRegStr $0 HKCU "${ARP}" "InstallLocation"
  ReadRegStr $1 HKCU "${ARP}" "PackageID"
  ${If} $0 != $INSTDIR
  ${OrIf} $1 != "${PACKAGE_ID}"
    !insertmacro Refuse "This uninstaller does not own the registered Zenith Gecko package."
  ${EndIf}
  !insertmacro SafePath "${LINK}" FILE
  !insertmacro SafePath "$INSTDIR\ZenithGecko.exe" FILE
  !insertmacro SafePath "$INSTDIR\gecko-manifest.json" FILE
  !insertmacro SafePath "$INSTDIR\uninstall.exe" FILE
  !include "guard.nsh"
  SetOutPath "$TEMP"
  !include "remove.nsh"
  !insertmacro RemoveFile "$INSTDIR\ZenithGecko.exe"
  !insertmacro RemoveFile "$INSTDIR\gecko-manifest.json"
  !insertmacro RemoveFile "${LINK}"
  !insertmacro RemoveFile "$INSTDIR\uninstall.exe"
  ClearErrors
  DeleteRegKey HKCU "${ARP}"
  IfErrors remove_failed
  RMDir "$INSTDIR" ; Unknown files survive.
  Goto done
  remove_failed:
    !insertmacro Refuse "Could not remove Zenith Gecko. Close the browser and retry."
  done:
SectionEnd
