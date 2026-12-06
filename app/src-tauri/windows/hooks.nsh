; Toolshed (called Music Encoder until 0.2): what the Windows installer and uninstaller do besides
; the program (docs/justification/app.md sections 38 and 50). Tauri includes this file near the
; top of its NSIS template (bundle > windows > nsis > installerHooks) and inserts the macros into
; `Section Install` and `Section Uninstall`.
;
; Installing: an install under the old name is uninstalled first (NSIS_HOOK_PREINSTALL). Its data
; is this app's data (those folders are named after the identifier, dev.musicencoder.app, which
; did not change), but its program folder, shortcuts and Apps entry are named after the product:
; left alone it would stay installed beside Toolshed, and ticking "delete app data" in its
; uninstaller later would delete the engine Toolshed uses. Its own uninstaller runs silently, and
; a silent uninstall never deletes app data: the box is unticked, and the separated tracks are
; only ever deleted after a question (below). ME_OLD_PRODUCTNAME can be set with makensis -D for
; a test (scripts/migrate-check.mjs).
;
; Uninstalling:
; - Always, unless the uninstaller runs for an update (/UPDATE): the registry key
;   HKCU\Software\musicencoder\<product name> (the install folder and the installer's language),
;   which Tauri's template removes only when its "delete app data" box is ticked.
; - The box (its label is in English.nsh), or /DELETEAPPDATA: the engine the app set up
;   (%LOCALAPPDATA%\dev.musicencoder.app: engine, Python, FFmpeg, uv, WebView2's data), the
;   settings, and the models the engine downloaded into the user's caches. Tauri's own handling
;   of the box would also delete %APPDATA%\dev.musicencoder.app recursively, with the user's
;   separated tracks in it, so the hooks take the box's state over and clear it.
; - The separated tracks (%APPDATA%\dev.musicencoder.app\runs) only after a question whose
;   default answer is No, asked in an interactive uninstall only. A silent (/S) or passive (/P)
;   uninstall never deletes them, /DELETEAPPDATA or not.
; - Development builds' runs and settings (dev-runs, dev-settings) are never touched.
;
; Template names used here: $DeleteAppDataCheckboxState, $UpdateMode, $PassiveMode, BUNDLEID,
; MANUKEY, MANUPRODUCTKEY (scripts/nsisStrings.test.mjs checks the Tauri CLI still has them).
;
; ME_UNINSTALL_TEST_ROOT (makensis -D, never set by the release build) points every deleted
; folder into a test folder: <root>\Roaming, <root>\Local and <root>\Profile stand for %APPDATA%,
; %LOCALAPPDATA% and %USERPROFILE%, and the HF_HOME / HF_HUB_CACHE variables are ignored, so the
; deletion paths can be run for real without touching this machine's own data.

!ifndef ME_OLD_PRODUCTNAME
  !define ME_OLD_PRODUCTNAME "Music Encoder"
!endif

Var MeOldDir         ; the old install's folder, from its uninstall entry
Var MeOldResult

!macro NSIS_HOOK_PREINSTALL
  !if "${PRODUCTNAME}" != "${ME_OLD_PRODUCTNAME}"
    ClearErrors
    ReadRegStr $MeOldDir HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ME_OLD_PRODUCTNAME}" "InstallLocation"
    ${IfNot} ${Errors}
    ${AndIf} $MeOldDir != ""
      ; Written with quotes around it.
      StrCpy $MeOldResult $MeOldDir 1
      ${If} $MeOldResult == '"'
        StrCpy $MeOldDir $MeOldDir "" 1
        StrCpy $MeOldDir $MeOldDir -1
      ${EndIf}
      ${If} ${FileExists} "$MeOldDir\uninstall.exe"
        DetailPrint "Removing ${ME_OLD_PRODUCTNAME}, this app's earlier name (your tracks and settings stay)"
        ; _?= runs the uninstaller in place, so ExecWait waits for it; it cannot delete itself.
        ExecWait '"$MeOldDir\uninstall.exe" /S _?=$MeOldDir' $MeOldResult
        DetailPrint "${ME_OLD_PRODUCTNAME}'s uninstaller returned $MeOldResult"
        Delete "$MeOldDir\uninstall.exe"
        RMDir "$MeOldDir"
      ${EndIf}
    ${EndIf}
  !endif
!macroend

Var MeDeleteEngine   ; 1: delete the engine, the model caches and the settings
Var MeDeleteRuns     ; 1: delete the separated tracks
Var MeRoaming        ; %APPDATA%\dev.musicencoder.app
Var MeLocal          ; %LOCALAPPDATA%\dev.musicencoder.app
Var MeProfile        ; %USERPROFILE%
Var MeHfHub          ; the Hugging Face hub cache the engine downloads Demucs and Whisper into
Var MeRunsCount
Var MeRunsSize       ; in KiB
Var MeRunsSizeText

!macro ME_SET_PATHS
  SetShellVarContext current
  !ifdef ME_UNINSTALL_TEST_ROOT
    StrCpy $MeRoaming "${ME_UNINSTALL_TEST_ROOT}\Roaming\${BUNDLEID}"
    StrCpy $MeLocal "${ME_UNINSTALL_TEST_ROOT}\Local\${BUNDLEID}"
    StrCpy $MeProfile "${ME_UNINSTALL_TEST_ROOT}\Profile"
    StrCpy $MeHfHub "$MeProfile\.cache\huggingface\hub"
  !else
    StrCpy $MeRoaming "$APPDATA\${BUNDLEID}"
    StrCpy $MeLocal "$LOCALAPPDATA\${BUNDLEID}"
    StrCpy $MeProfile "$PROFILE"
    ; Where huggingface_hub puts its cache: HF_HUB_CACHE, else HF_HOME\hub, else ~\.cache.
    ReadEnvStr $MeHfHub "HF_HUB_CACHE"
    ${If} $MeHfHub == ""
      ReadEnvStr $MeHfHub "HF_HOME"
      ${If} $MeHfHub != ""
        StrCpy $MeHfHub "$MeHfHub\hub"
      ${Else}
        StrCpy $MeHfHub "$MeProfile\.cache\huggingface\hub"
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro ME_SET_PATHS
  ; Take over the box: the template's own block would delete $MeRoaming with the runs in it.
  StrCpy $MeDeleteEngine $DeleteAppDataCheckboxState
  StrCpy $DeleteAppDataCheckboxState 0
  ${If} $UpdateMode = 1
    StrCpy $MeDeleteEngine 0
  ${EndIf}
  StrCpy $MeDeleteRuns 0

  ; The runs: asked about only when a person is there to answer, and only if there are some.
  ${If} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
  ${AndIfNot} ${Silent}
  ${AndIf} ${FileExists} "$MeRoaming\runs\*.*"
    ClearErrors
    ${GetSize} "$MeRoaming\runs" "/S=0K /G=0" $0 $1 $MeRunsCount
    ${GetSize} "$MeRoaming\runs" "/S=0K /G=1" $MeRunsSize $1 $2
    ${IfNot} ${Errors}
    ${AndIf} $MeRunsCount > 0
      ${If} $MeRunsSize >= 1048576
        IntOp $0 $MeRunsSize / 1048576
        IntOp $1 $MeRunsSize % 1048576
        IntOp $1 $1 * 10
        IntOp $1 $1 / 1048576
        StrCpy $MeRunsSizeText "$0.$1 GB"
      ${Else}
        IntOp $0 $MeRunsSize / 1024
        ${If} $0 < 1
          StrCpy $0 1
        ${EndIf}
        StrCpy $MeRunsSizeText "$0 MB"
      ${EndIf}
      ${If} $MeRunsCount = 1
        StrCpy $0 "1 separated track ($MeRunsSizeText) is in"
      ${Else}
        StrCpy $0 "$MeRunsCount separated tracks ($MeRunsSizeText) are in"
      ${EndIf}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 \
        "Delete your separated tracks too?$\r$\n$\r$\n$0$\r$\n$MeRoaming\runs$\r$\n$\r$\nYes deletes them. They cannot be recovered.$\r$\nNo keeps them, and ${PRODUCTNAME} lists them again if you install it later." \
        /SD IDNO IDNO me_keep_runs
        StrCpy $MeDeleteRuns 1
      me_keep_runs:
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    ; The template writes the install folder (SHCTX) and the installer's language (HKCU) here.
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
    DeleteRegKey HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"
  ${EndIf}

  ${If} $MeDeleteEngine = 1
    DetailPrint "Deleting the engine: $MeLocal"
    RMDir /r /REBOOTOK "$MeLocal"
    Delete "$MeRoaming\settings.json"
    ; The engine's own model cache (weights.py), at its default place only: a folder set with
    ; MUSIC_ENCODER_CACHE is the user's own and is left alone.
    RMDir /r "$MeProfile\.cache\music-encoder\models"
    RMDir "$MeProfile\.cache\music-encoder"
    ; The Hugging Face cache is shared with other programs: only the three model repositories
    ; the engine downloads (demucs_separator.py, playalong/lyrics.py) are deleted.
    RMDir /r "$MeHfHub\models--adefossez--HTDemucs-6s"
    RMDir /r "$MeHfHub\models--adefossez--HTDemucs-ft"
    RMDir /r "$MeHfHub\models--Systran--faster-whisper-small"
  ${EndIf}

  ${If} $MeDeleteRuns = 1
    DetailPrint "Deleting the separated tracks: $MeRoaming\runs"
    RMDir /r "$MeRoaming\runs"
  ${EndIf}

  ${If} $MeDeleteEngine = 1
  ${OrIf} $MeDeleteRuns = 1
    ; Only if nothing is left in it (a development build's dev-runs, for example).
    RMDir "$MeRoaming"
  ${EndIf}
!macroend
