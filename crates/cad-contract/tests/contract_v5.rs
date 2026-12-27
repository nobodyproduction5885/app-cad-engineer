use cad_contract::{validate_document_v5, CadDocumentV5};
#[test]
fn document_v5_shared_valid_and_invalid_fixtures() {
    let directory = format!(
        "{}/../../fixtures/cad-contract/v5",
        env!("CARGO_MANIFEST_DIR")
    );
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|v| v.to_str()) != Some("json") {
            continue;
        }
        let parsed =
            serde_json::from_str::<CadDocumentV5>(&std::fs::read_to_string(&path).unwrap());
        let valid = parsed.is_ok_and(|d| validate_document_v5(&d).is_ok());
        assert_eq!(
            valid,
            path.file_name()
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("valid-"),
            "{}",
            path.display()
        );
    }
}
