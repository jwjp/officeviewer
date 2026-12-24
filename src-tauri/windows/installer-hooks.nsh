!define OFFICEVIEW_PROGID "Officeview.Document"
!define OFFICEVIEW_APP "Software\Classes\Applications\${MAINBINARYNAME}.exe"

; Offer Officeview in "Open with" without replacing anyone's default app.
!macro OFFICEVIEW_REGISTER EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${OFFICEVIEW_PROGID}" ""
  WriteRegStr SHCTX "${OFFICEVIEW_APP}\SupportedTypes" ".${EXT}" ""
!macroend

!macro OFFICEVIEW_UNREGISTER EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${OFFICEVIEW_PROGID}"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\${OFFICEVIEW_PROGID}" "" "Officeview document"
  WriteRegStr SHCTX "Software\Classes\${OFFICEVIEW_PROGID}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\${OFFICEVIEW_PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr SHCTX "${OFFICEVIEW_APP}" "FriendlyAppName" "Officeview"
  WriteRegStr SHCTX "${OFFICEVIEW_APP}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  !insertmacro OFFICEVIEW_REGISTER "pdf"
  !insertmacro OFFICEVIEW_REGISTER "hwp"
  !insertmacro OFFICEVIEW_REGISTER "hwpx"
  !insertmacro OFFICEVIEW_REGISTER "docx"
  !insertmacro OFFICEVIEW_REGISTER "docm"
  !insertmacro OFFICEVIEW_REGISTER "dotx"
  !insertmacro OFFICEVIEW_REGISTER "pptx"
  !insertmacro OFFICEVIEW_REGISTER "pptm"
  !insertmacro OFFICEVIEW_REGISTER "ppsx"
  !insertmacro OFFICEVIEW_REGISTER "potx"
  !insertmacro OFFICEVIEW_REGISTER "odt"
  !insertmacro OFFICEVIEW_REGISTER "ott"
  !insertmacro OFFICEVIEW_REGISTER "rtf"
  !insertmacro OFFICEVIEW_REGISTER "odp"
  !insertmacro OFFICEVIEW_REGISTER "otp"
  !insertmacro OFFICEVIEW_REGISTER "epub"
  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !insertmacro OFFICEVIEW_UNREGISTER "pdf"
  !insertmacro OFFICEVIEW_UNREGISTER "hwp"
  !insertmacro OFFICEVIEW_UNREGISTER "hwpx"
  !insertmacro OFFICEVIEW_UNREGISTER "docx"
  !insertmacro OFFICEVIEW_UNREGISTER "docm"
  !insertmacro OFFICEVIEW_UNREGISTER "dotx"
  !insertmacro OFFICEVIEW_UNREGISTER "pptx"
  !insertmacro OFFICEVIEW_UNREGISTER "pptm"
  !insertmacro OFFICEVIEW_UNREGISTER "ppsx"
  !insertmacro OFFICEVIEW_UNREGISTER "potx"
  !insertmacro OFFICEVIEW_UNREGISTER "odt"
  !insertmacro OFFICEVIEW_UNREGISTER "ott"
  !insertmacro OFFICEVIEW_UNREGISTER "rtf"
  !insertmacro OFFICEVIEW_UNREGISTER "odp"
  !insertmacro OFFICEVIEW_UNREGISTER "otp"
  !insertmacro OFFICEVIEW_UNREGISTER "epub"
  DeleteRegKey SHCTX "Software\Classes\${OFFICEVIEW_PROGID}"
  DeleteRegKey SHCTX "${OFFICEVIEW_APP}"
  !insertmacro UPDATEFILEASSOC
!macroend
