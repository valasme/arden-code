; Extra steps for the installer and the uninstaller. Tauri's NSIS template calls these macros.

!include "WinVer.nsh"
!include "nsDialogs.nsh"

; The terminal command (ADR 0021): a small console program, built before the installer, that is
; installed as bin\arden-code.exe next to the app.
!define D7_CLI "${__FILEDIR__}\..\..\..\..\target\release\d7-cli.exe"

Var D7PathCheckbox
; "0" when the person cleared the box. Anything else means the command goes on the PATH.
Var D7AddToPath

; A question before the installer starts: put the command on the PATH? It is not asked when nobody is
; there to answer (a silent or passive install), or when the app is being updated, which leaves the
; PATH as the person had it.
Page custom D7OptionsCreate D7OptionsLeave

Function D7OptionsCreate
  ${If} ${Silent}
    Abort
  ${EndIf}
  ${GetOptions} $CMDLINE "/P" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}
  ${GetOptions} $CMDLINE "/UPDATE" $0
  ${IfNot} ${Errors}
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "$(terminalCommandTitle)" "$(terminalCommandSubtitle)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 36u "$(terminalCommandText)"
  Pop $0
  ${NSD_CreateCheckbox} 0 44u 100% 12u "$(addCommandToPath)"
  Pop $D7PathCheckbox
  ${NSD_Check} $D7PathCheckbox
  nsDialogs::Show
FunctionEnd

Function D7OptionsLeave
  ${NSD_GetState} $D7PathCheckbox $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $D7AddToPath "1"
  ${Else}
    StrCpy $D7AddToPath "0"
  ${EndIf}
FunctionEnd

; Arden Code needs Windows 11. Windows 10 gets a message and nothing is installed.
!macro NSIS_HOOK_PREINSTALL
  ${IfNot} ${AtLeastBuild} 22000
    MessageBox MB_OK|MB_ICONSTOP "$(windows11Required)" /SD IDOK
    Abort
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$INSTDIR\bin"
  File "/oname=$INSTDIR\bin\arden-code.exe" "${D7_CLI}"

  ; On the PATH unless the box was cleared, /NOPATH was given, or this is an update.
  StrCpy $R9 1
  ${If} $D7AddToPath == "0"
    StrCpy $R9 0
  ${EndIf}
  ${GetOptions} $CMDLINE "/NOPATH" $R8
  ${IfNot} ${Errors}
    StrCpy $R9 0
  ${EndIf}
  ${If} $UpdateMode = 1
    StrCpy $R9 0
  ${EndIf}
  ; The command records the entry it adds, so the uninstaller takes off only that one (ADR 0093).
  ; When it fails, Arden Code is still installed: the person is told how to finish by hand.
  ${If} $R9 == 1
    nsExec::ExecToLog '"$INSTDIR\bin\arden-code.exe" --add-to-path'
    Pop $R8
    ${If} $R8 != "0"
      DetailPrint "arden-code --add-to-path ended with $R8"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(pathNotAdded)" /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Off the PATH, unless this is an update, which puts the new version in the same place.
  ; Only the entry the installer added, as it recorded it, comes off; one the person wrote stays.
  ${If} $UpdateMode <> 1
    nsExec::ExecToLog '"$INSTDIR\bin\arden-code.exe" --remove-from-path'
    Pop $R8
    ${If} $R8 != "0"
      DetailPrint "arden-code --remove-from-path ended with $R8"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$(pathNotRemoved)" /SD IDOK
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\bin\arden-code.exe"
  RmDir "$INSTDIR\bin"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
!macroend
