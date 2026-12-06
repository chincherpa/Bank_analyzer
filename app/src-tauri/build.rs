use std::path::Path;

fn main() {
    stage_private_seed();
    tauri_build::build()
}

/// `seed/transaktionen.csv` holds the user's real booking history and is
/// deliberately not committed. `include_str!` needs a file at compile time, so
/// stage either the real file or an empty, header-only placeholder in OUT_DIR:
/// a fresh clone (or CI) then builds and simply seeds no transactions.
fn stage_private_seed() {
    let source = Path::new("seed/transaktionen.csv");
    println!("cargo:rerun-if-changed={}", source.display());
    let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR is set by cargo");
    let target = Path::new(&out_dir).join("transaktionen.csv");
    if source.is_file() {
        std::fs::copy(source, &target).expect("copy seed/transaktionen.csv");
    } else {
        std::fs::write(&target, "").expect("write empty seed placeholder");
    }
}
