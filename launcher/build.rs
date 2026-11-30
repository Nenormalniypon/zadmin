// Icon and version info of the launcher exe. scripts/pack-launcher.js passes the app's
// name / version through ZL_* environment variables; rc.exe comes from the Windows SDK.
use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    for k in ["ZL_PRODUCT", "ZL_VERSION", "ZL_FILEVER", "ZL_COMPANY", "ZL_COPYRIGHT", "ZL_FILENAME", "ZL_ICON"] {
        println!("cargo:rerun-if-env-changed={k}");
    }
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let get = |k: &str, d: &str| env::var(k).unwrap_or_else(|_| d.to_string());
    let product = get("ZL_PRODUCT", "Z Admin");
    let version = get("ZL_VERSION", "0.0.0");
    let filever = get("ZL_FILEVER", "0,0,0,0");
    let icon = get("ZL_ICON", &manifest.join("..").join("assets").join("icon.ico").to_string_lossy());
    println!("cargo:rerun-if-changed={icon}");
    let esc = |s: &str| s.replace('"', "\"\"");
    let rc = format!(
        r#"#pragma code_page(65001)
1 ICON "{icon}"
1 VERSIONINFO
FILEVERSION {filever}
PRODUCTVERSION {filever}
FILEOS 0x40004
FILETYPE 0x1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "{company}"
      VALUE "FileDescription", "{product}"
      VALUE "FileVersion", "{version}"
      VALUE "LegalCopyright", "{copyright}"
      VALUE "OriginalFilename", "{filename}"
      VALUE "ProductName", "{product}"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
        icon = esc(&icon).replace('\\', "\\\\"),
        filever = filever,
        company = esc(&get("ZL_COMPANY", "zkito")),
        product = esc(&product),
        version = esc(&version),
        copyright = esc(&get("ZL_COPYRIGHT", "")),
        filename = esc(&get("ZL_FILENAME", "zlaunch.exe")),
    );
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("launcher.rc");
    fs::write(&out, rc).unwrap();
    embed_resource::compile(&out, embed_resource::NONE).manifest_optional().unwrap();
}
