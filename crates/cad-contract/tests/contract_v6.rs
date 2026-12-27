use cad_contract::{validate_document_v6, CadDocumentV6};

#[test]
fn document_v6_shared_valid_and_invalid_fixtures() {
    let directory = format!(
        "{}/../../fixtures/cad-contract/v6",
        env!("CARGO_MANIFEST_DIR")
    );
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let parsed =
            serde_json::from_str::<CadDocumentV6>(&std::fs::read_to_string(&path).unwrap());
        let valid = parsed.is_ok_and(|document| validate_document_v6(&document).is_ok());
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
