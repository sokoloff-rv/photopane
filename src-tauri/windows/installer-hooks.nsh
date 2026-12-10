; The NSIS installer's additions (bundle.windows.nsis.installerHooks in tauri.windows.conf.json).
;
; PSD files get an icon of their own in Explorer, a page with PhotoPane's mark (psd-file.ico, installed next to the
; app: bundle.resources), instead of the app's icon. The installer registers .psd (bundle.fileAssociations in
; tauri.conf.json) under the class named there, "PSD Document", with the app's icon; PhotoPane's own registration
; (Settings > Open PSD Files in PhotoPane, associate_psd in main.rs) uses the class "PhotoPane.psd". Both get the
; file icon. The uninstaller removes the "PSD Document" class, its icon with it.
;
; Uninstalling PhotoPane also removes PhotoPane's own registration where it opens this PhotoPane: the class
; "PhotoPane.psd", its entry in the "Open with" list of .psd files and .psd's default while it names the class (the
; MSI does the same, psd-icon.wxs). Another program's registration stays. Updating keeps it: the updater runs no
; uninstaller (or one with /UPDATE), and the one PhotoPane's setup runs before installing ("Uninstall before
; installing", its choice when another version is installed) knows it by PHOTOPANE_SETUP, which the setup puts in its
; own environment for the uninstaller it starts. Installed into another folder, PhotoPane takes the registration along
; (NSIS_HOOK_POSTINSTALL).

; (the setup, as its window opens: before the page that may run the uninstaller)
!define MUI_CUSTOMFUNCTION_GUIINIT PhotoPaneSetupGuiInit
Function PhotoPaneSetupGuiInit
  System::Call 'kernel32::SetEnvironmentVariable(t "PHOTOPANE_SETUP", t "1")'
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  ; (quoted, with the icon's index, as the installer writes the app's)
  WriteRegStr SHELL_CONTEXT "Software\Classes\PSD Document\DefaultIcon" "" "$\"$INSTDIR\psd-file.ico$\",0"
  ; (PhotoPane's own class only where it was registered: its open command is there)
  Push $0
  Push $1
  Push $2
  Push $3
  ClearErrors
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\PhotoPane.psd\shell\open\command" ""
  ${IfNot} ${Errors}
    WriteRegStr SHELL_CONTEXT "Software\Classes\PhotoPane.psd\DefaultIcon" "" "$\"$INSTDIR\psd-file.ico$\",0"
    ; Its open command names a PhotoPane.exe that is gone (the version this setup removed first, from another folder):
    ; it starts this one. One that is there (a portable copy, another installation) stays theirs. (As associate_psd
    ; writes it: "<the program>" "%1".)
    StrCpy $1 $0 1
    StrCpy $2 $0 "" -6
    StrLen $3 $0
    IntOp $3 $3 - 7
    ${If} $1 == "$\""
    ${AndIf} $2 == "$\" $\"%1$\""
    ${AndIf} $3 > 0
      StrCpy $1 $0 $3 1
      ${IfNot} ${FileExists} "$1"
        WriteRegStr SHELL_CONTEXT "Software\Classes\PhotoPane.psd\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  ; Explorer takes the new icon at once (SHCNE_ASSOCCHANGED)
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; (after the template's own uninstall steps: one of them puts back .psd's default from before the installation, which
; may name PhotoPane's class)
!macro NSIS_HOOK_POSTUNINSTALL
  Push $R0
  ReadEnvStr $R0 PHOTOPANE_SETUP
  ${If} $UpdateMode <> 1
  ${AndIf} $R0 != "1"
    ; (its open command as associate_psd writes it; the comparison ignores letter case)
    ReadRegStr $R0 HKCU "Software\Classes\PhotoPane.psd\shell\open\command" ""
    ${If} $R0 == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey HKCU "Software\Classes\PhotoPane.psd"
      DeleteRegValue HKCU "Software\Classes\.psd\OpenWithProgids" "PhotoPane.psd"
      ReadRegStr $R0 HKCU "Software\Classes\.psd" ""
      ${If} $R0 == "PhotoPane.psd"
        DeleteRegValue HKCU "Software\Classes\.psd" ""
      ${EndIf}
      ; (SHCNF_FLUSH: Explorer has it before the uninstaller ends)
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'
    ${EndIf}
  ${EndIf}
  Pop $R0
!macroend
