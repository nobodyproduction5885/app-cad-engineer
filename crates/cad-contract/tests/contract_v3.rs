use cad_contract::{validate_document_v3, CadDocumentV3, ErrorCode};
use std::fs;
use std::path::PathBuf;

fn fixture(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-contract/v3")
            .join(name),
    )
    .expect("document-v3 fixture should be readable")
}

fn document(name: &str) -> CadDocumentV3 {
    serde_json::from_str(&fixture(name)).expect("fixture should deserialize as document v3")
}

#[test]
fn valid_mixed_relations_round_trip_and_validate() {
    let source = document("valid-mixed-constraints.json");
    validate_document_v3(&source).expect("mixed document-v3 fixture should validate");
    let encoded = serde_json::to_string(&source).expect("document should serialize");
    let decoded: CadDocumentV3 = serde_json::from_str(&encoded).expect("document should reparse");
    assert_eq!(decoded, source);
    assert_eq!(source.sketches[0].constraints.len(), 8);
}

#[test]
fn line_reference_failures_are_typed_and_precise() {
    let cases = [
        (
            "missing-line.json",
            ErrorCode::MissingReference,
            "$.sketches[0].constraints[0].lineId",
        ),
        (
            "wrong-entity-kind.json",
            ErrorCode::InvalidReference,
            "$.sketches[0].constraints[0].lineId",
        ),
        (
            "cross-sketch-line.json",
            ErrorCode::InvalidReference,
            "$.sketches[0].constraints[0].secondLineId",
        ),
        (
            "malformed-angle.json",
            ErrorCode::InvalidNumber,
            "$.sketches[0].constraints[0].value",
        ),
        (
            "duplicate-id.json",
            ErrorCode::DuplicateId,
            "$.sketches[0].constraints[0].id",
        ),
    ];
    for (name, code, path) in cases {
        let error = validate_document_v3(&document(name)).expect_err(name);
        assert_eq!(error.code, code, "{name}");
        assert_eq!(error.path.as_deref(), Some(path), "{name}");
    }
}

#[test]
fn unknown_fields_and_variants_fail_closed_during_deserialization() {
    assert!(serde_json::from_str::<CadDocumentV3>(&fixture("unknown-field.json")).is_err());
    assert!(serde_json::from_str::<CadDocumentV3>(&fixture("unsupported-variant.json")).is_err());
}
