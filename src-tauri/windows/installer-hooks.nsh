; The NSIS installer's additions (bundle.windows.nsis.installerHooks in tauri.windows.conf.json).
;
; PSD files get an icon of their own in Explorer, a page with PhotoPane's mark (psd-file.ico, installed next to the
; app: bundle.resources), instead of the app's icon. The installer registers .psd (bundle.fileAssociations in
; tauri.conf.json) under the class named there, "PSD Document", with the app's icon; PhotoPane's own registration
; (Settings > Open PSD Files in PhotoPane, associate_psd in main.rs) uses the class "PhotoPane.psd". Both get the
; file icon. The uninstaller removes the "PSD Document" class, its icon with it.

!macro NSIS_HOOK_POSTINSTALL
  ; (quoted, with the icon's index, as the installer writes the app's)
  WriteRegStr SHELL_CONTEXT "Software\Classes\PSD Document\DefaultIcon" "" "$\"$INSTDIR\psd-file.ico$\",0"
  ; (PhotoPane's own class only where it was registered: its open command is there)
  Push $0
  ClearErrors
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\PhotoPane.psd\shell\open\command" ""
  IfErrors +2
    WriteRegStr SHELL_CONTEXT "Software\Classes\PhotoPane.psd\DefaultIcon" "" "$\"$INSTDIR\psd-file.ico$\",0"
  Pop $0
  ; Explorer takes the new icon at once (SHCNE_ASSOCCHANGED)
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
