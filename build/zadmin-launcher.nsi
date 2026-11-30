; Z Admin portable launcher.
; First start (or new version): small window with the app icon on the left and a
; progress bar on the right while the app is unpacked to %TEMP%\zacache.
; Next starts: the cached copy is launched right away, no window.

!include "LogicLib.nsh"
!include "WinMessages.nsh"
!include "FileFunc.nsh"

RequestExecutionLevel user
; NSIS itself unpacks the app (Unicode-safe paths, e.g. a Cyrillic user name);
; the Nsis7z plugin failed on such paths
SetCompressor /SOLID zlib
LoadLanguageFile "${NSISDIR}\Contrib\Language files\Russian.nlf"
!include "${PROJECT_DIR}\build\files-info.nsh"   ; ZA_NEED_MB, generated at build time
Icon "${MUI_ICON}"
XPStyle on
ShowInstDetails nevershow
AutoCloseWindow true
CRCCheck on
Caption "Z Admin"
BrandingText " "
SubCaption 3 " "
SubCaption 4 " "

Var dpi
Var cacheRoot
Var sub
Var hwTitle
Var hwIcon
Var hFontTitle

Page instfiles "" instShow

!macro SCALE OUT VALUE
  IntOp ${OUT} ${VALUE} * $dpi
  IntOp ${OUT} ${OUT} / 96
!macroend

Function .onInit
  StrCpy $cacheRoot "$TEMP\zacache"
  StrCpy $INSTDIR "$cacheRoot"
  ClearErrors
  FileOpen $0 "$cacheRoot\current.txt" r
  ${IfNot} ${Errors}
    FileRead $0 $sub
    FileClose $0
    StrCpy $INSTDIR "$cacheRoot\$sub"
    ClearErrors
    FileOpen $0 "$INSTDIR\zacache.version" r
    ${IfNot} ${Errors}
      FileRead $0 $1
      FileClose $0
      ${If} $1 == "${VERSION}-${APP_64_HASH}"
      ${AndIf} ${FileExists} "$INSTDIR\${APP_PRODUCT_FILENAME}.exe"
        Call RunApp
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

; Push "text" / Call Log  ->  appends a line to %TEMP%\zadmin-launcher.log (for support)
Function Log
  Exch $R0
  Push $R1
  FileOpen $R1 "$TEMP\zadmin-launcher.log" a
  FileSeek $R1 0 END
  FileWriteUTF16LE $R1 "$R0$\r$\n"
  FileClose $R1
  Pop $R1
  Pop $R0
FunctionEnd

Function RunApp
  ${GetParameters} $R0
  System::Call 'Kernel32::SetEnvironmentVariable(t "PORTABLE_EXECUTABLE_DIR", t "$EXEDIR")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "PORTABLE_EXECUTABLE_FILE", t "$EXEPATH")'
  Exec '"$INSTDIR\${APP_PRODUCT_FILENAME}.exe" $R0'
FunctionEnd

; hide every child window of $0 except the controls with ids $1 and $4
Function HideChildrenExcept
  StrCpy $2 0
  loop:
    System::Call 'user32::FindWindowEx(p r0, p r2, p 0, p 0) p .r2'
    StrCmp $2 0 done
    System::Call 'user32::GetDlgCtrlID(p r2) i .r3'
    ${If} $3 != $1
    ${AndIf} $3 != $4
      ShowWindow $2 ${SW_HIDE}
    ${EndIf}
    Goto loop
  done:
FunctionEnd

Function instShow
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i .r0'
  StrCpy $dpi $0
  ${If} $dpi < 96
    StrCpy $dpi 96
  ${EndIf}

  ; window size and position (centered)
  !insertmacro SCALE $5 460
  !insertmacro SCALE $6 150
  System::Call 'user32::GetSystemMetrics(i 0) i .r7'
  System::Call 'user32::GetSystemMetrics(i 1) i .r8'
  IntOp $7 $7 - $5
  IntOp $7 $7 / 2
  IntOp $8 $8 - $6
  IntOp $8 $8 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r7, i r8, i r5, i r6, i 0x0004)'

  ; parent: keep only the inner page dialog
  StrCpy $0 $HWNDPARENT
  StrCpy $1 -1
  StrCpy $4 -1
  Call HideChildrenExcept
  System::Call 'user32::FindWindowEx(p $HWNDPARENT, p 0, t "#32770", p 0) p .r9'
  ShowWindow $9 ${SW_SHOW}
  System::Call '*(i 0, i 0, i 0, i 0) p .r1'
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p r1)'
  System::Call '*$1(i, i, i .r5, i .r6)'
  System::Free $1
  System::Call 'user32::SetWindowPos(p r9, p 0, i 0, i 0, i r5, i r6, i 0x0004)'

  ; inner page: keep status text + progress bar
  StrCpy $0 $9
  StrCpy $1 1004
  StrCpy $4 1006
  Call HideChildrenExcept

  ; icon on the left
  !insertmacro SCALE $1 22
  !insertmacro SCALE $2 26
  !insertmacro SCALE $3 56
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "", i 0x50000003, i r1, i r2, i r3, i r3, p r9, p 0, p 0, p 0) p .s'
  Pop $hwIcon
  System::Call 'kernel32::GetModuleHandle(p 0) p .r4'
  System::Call 'user32::LoadImage(p r4, i 103, i 1, i r3, i r3, i 0) p .r4'
  SendMessage $hwIcon 0x0170 $4 0 ; STM_SETICON

  ; title on the right
  !insertmacro SCALE $1 96
  !insertmacro SCALE $2 22
  !insertmacro SCALE $3 330
  !insertmacro SCALE $4 26
  System::Call 'user32::CreateWindowEx(i 0, t "STATIC", t "Z Admin", i 0x50000000, i r1, i r2, i r3, i r4, p r9, p 0, p 0, p 0) p .s'
  Pop $hwTitle
  !insertmacro SCALE $5 20
  IntOp $5 0 - $5
  System::Call 'gdi32::CreateFont(i r5, i 0, i 0, i 0, i 600, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, t "Segoe UI") p .s'
  Pop $hFontTitle
  SendMessage $hwTitle ${WM_SETFONT} $hFontTitle 1

  ; status text + progress bar under the title
  GetDlgItem $0 $9 1006
  !insertmacro SCALE $1 96
  !insertmacro SCALE $2 52
  !insertmacro SCALE $3 330
  !insertmacro SCALE $4 20
  System::Call 'user32::SetWindowPos(p r0, p 0, i r1, i r2, i r3, i r4, i 0x0004)'
  SendMessage $0 ${WM_SETTEXT} 0 "STR:Первый запуск: распаковка библиотек…"
  GetDlgItem $0 $9 1004
  !insertmacro SCALE $2 78
  !insertmacro SCALE $4 18
  System::Call 'user32::SetWindowPos(p r0, p 0, i r1, i r2, i r3, i r4, i 0x0004)'
  ; repaint everything after the re-layout (RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW)
  System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x0185)'
FunctionEnd


Section
  SetDetailsPrint textonly
  DetailPrint "Первый запуск: распаковка библиотек…"
  SetDetailsPrint none
  Delete "$TEMP\zadmin-launcher.log"
  Push "Z Admin ${VERSION} launcher, TEMP=$TEMP"
  Call Log

  ; enough free space?
  System::Call 'kernel32::GetDiskFreeSpaceExW(w "$TEMP", *l .r1, *l .r2, *l .r3) i .r0'
  ${If} $0 != 0
    System::Int64Op $1 / 1048576
    Pop $1
    Push "free MB: $1, need: ${ZA_NEED_MB}"
    Call Log
    ${If} $1 < ${ZA_NEED_MB}
      MessageBox MB_OK|MB_ICONEXCLAMATION "На диске не хватает места для Z Admin.$\n$\nНужно примерно ${ZA_NEED_MB} МБ, свободно $1 МБ.$\nПапка: $TEMP$\n$\nОсвободите место и запустите программу снова."
      Quit
    ${EndIf}
  ${EndIf}

  ; a fresh folder for this build; if leftovers of a failed attempt can't be removed, use another one
  StrCpy $sub "${APP_64_HASH}" 12
  StrCpy $INSTDIR "$cacheRoot\$sub"
  RMDir /r "$INSTDIR"
  ${If} ${FileExists} "$INSTDIR\*.*"
    System::Call 'kernel32::GetTickCount() i .r0'
    StrCpy $sub "$sub-$0"
    StrCpy $INSTDIR "$cacheRoot\$sub"
    Push "old folder busy, using $INSTDIR"
    Call Log
  ${EndIf}
  CreateDirectory "$INSTDIR"
  Push "unpacking to $INSTDIR"
  Call Log
  SetOutPath "$INSTDIR"
  ; one File per file + the overall percentage in between (generated at build time)
  !include "${PROJECT_DIR}\build\files.nsh"
  ${IfNot} ${FileExists} "$INSTDIR\${APP_PRODUCT_FILENAME}.exe"
    Push "exe missing after unpacking"
    Call Log
    MessageBox MB_OK|MB_ICONSTOP "Не удалось распаковать Z Admin в $INSTDIR$\n$\nПроверьте, что на диске есть место и что антивирус не удалил файлы программы. Подробности: $TEMP\zadmin-launcher.log"
    Quit
  ${EndIf}
  FileOpen $0 "$INSTDIR\zacache.version" w
  FileWrite $0 "${VERSION}-${APP_64_HASH}"
  FileClose $0
  FileOpen $0 "$cacheRoot\current.txt" w
  FileWrite $0 "$sub"
  FileClose $0
  Push "unpacked OK"
  Call Log

  ; clean older copies (best effort: busy files simply stay until next time)
  SetOutPath "$cacheRoot"
  FindFirst $0 $1 "$cacheRoot\*.*"
  cleanup:
    StrCmp $1 "" cleanup_done
    StrCmp $1 "." cleanup_next
    StrCmp $1 ".." cleanup_next
    StrCmp $1 "current.txt" cleanup_next
    StrCmp $1 "$sub" cleanup_next
    ${If} ${FileExists} "$cacheRoot\$1\*.*"
      RMDir /r "$cacheRoot\$1"
    ${Else}
      Delete "$cacheRoot\$1"
    ${EndIf}
  cleanup_next:
    FindNext $0 $1
    Goto cleanup
  cleanup_done:
  FindClose $0
  SetOutPath "$INSTDIR"
  DetailPrint "Запуск…"
  Call RunApp
SectionEnd
