# The PoE2-Trader.exe wrapper. Not an installer: it unpacks the app into
# %LOCALAPPDATA%\poe2trader\<hash of the contents> the first time, starts it and
# exits. Exiting matters: a running exe keeps its file locked, and the app
# replaces this file when it updates itself (src/updater.js).
!include "common.nsh"
!include "FileFunc.nsh"

Icon "${MUI_ICON}"
RequestExecutionLevel user
SilentInstall silent

!macro fail TEXT
  MessageBox MB_OK|MB_ICONSTOP "PoE2 Trader could not start: ${TEXT}"
  SetErrorLevel 1
  Quit
!macroend

Section
  ${IfNot} ${RunningX64}
    !insertmacro fail "it needs 64-bit Windows."
  ${EndIf}

  StrCpy $1 "$LOCALAPPDATA\poe2trader"
  StrCpy $0 "${APP_64_HASH}" 16
  StrCpy $INSTDIR "$1\$0"

  ${IfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    # Unpack next to the final folder and rename, so a half-unpacked app never runs.
    CreateDirectory "$1"
    GetTempFileName $2 "$1"
    Delete "$2"
    InitPluginsDir
    File "/oname=$PLUGINSDIR\app.7z" "${APP_64}"
    SetOutPath "$2"
    Nsis7z::Extract "$PLUGINSDIR\app.7z"
    SetOutPath "$1"
    ${GetSize} "$2" "/S=0K" $3 $4 $5
    IntOp $3 $3 + 1024
    ${If} $3 < ${APP_64_UNPACKED_SIZE}
      RMDir /r "$2"
      !insertmacro fail "unpacking failed. Is the disk full?"
    ${EndIf}
    # Virus scanners can hold the new files for a moment.
    ${For} $6 1 20
      ClearErrors
      Rename "$2" "$INSTDIR"
      ${IfNot} ${Errors}
        ${Break}
      ${EndIf}
      ${If} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        RMDir /r "$2" # another start of the same exe was faster
        ${Break}
      ${EndIf}
      Sleep 500
    ${Next}
  ${EndIf}

  SetOutPath "$1"
  System::Call 'Kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_FILE", "$EXEPATH").r0'
  ClearErrors
  Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  ${If} ${Errors}
    !insertmacro fail "the app file could not be run from $INSTDIR."
  ${EndIf}
SectionEnd
