{
  "targets": [
    {
      "target_name": "menu_bar",
      "sources": ["menu-bar.mm"],
      "xcode_settings": {
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "MACOSX_DEPLOYMENT_TARGET": "12.0",
        "OTHER_CFLAGS": ["-arch arm64", "-arch x86_64"],
        "OTHER_LDFLAGS": ["-arch arm64", "-arch x86_64", "-framework AppKit"]
      }
    }
  ]
}
