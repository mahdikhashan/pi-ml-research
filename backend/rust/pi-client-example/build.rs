// Generate the pi.v1 client from the repository's contract. protoc comes from protoc-bin-vendored,
// so no system protoc is needed.
fn main() -> Result<(), Box<dyn std::error::Error>> {
    std::env::set_var("PROTOC", protoc_bin_vendored::protoc_bin_path()?);
    let proto = "../../../proto/pi/v1/pi.proto";
    println!("cargo:rerun-if-changed={proto}");
    tonic_prost_build::configure()
        .build_server(false)
        .compile_protos(&[proto], &["../../../proto"])?;
    Ok(())
}
