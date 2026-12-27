use cad_contract::{
    validate_document, validate_document_v2, validate_document_v3, validate_document_v4,
    CadDocumentV1, CadDocumentV2, CadDocumentV3, CadDocumentV4, ErrorCode, SketchConstraintV4,
};
use std::fs;
use std::path::PathBuf;

fn fixture(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-contract/v4")
            .join(name),
    )
    .expect("document-v4 fixture should be readable")
}

fn document(name: &str) -> CadDocumentV4 {
    serde_json::from_str(&fixture(name)).expect("fixture should deserialize as document v4")
}

#[test]
fn radial_constraints_round_trip_and_validate() {
    let source = document("valid-radial-constraints.json");
    validate_document_v4(&source).expect("document-v4 fixture should validate");
    let encoded = serde_json::to_string(&source).expect("document should serialize");
    let decoded: CadDocumentV4 = serde_json::from_str(&encoded).expect("document should reparse");
    assert_eq!(decoded, source);
    assert_eq!(source.sketches[0].constraints.len(), 7);
}

#[test]
fn radial_reference_failures_are_typed_and_precise() {
    let cases = [
        (
            "missing-curve.json",
            ErrorCode::MissingReference,
            "$.sketches[0].constraints[0].curveId",
        ),
        (
            "wrong-entity-kind.json",
            ErrorCode::InvalidReference,
            "$.sketches[0].constraints[0].curveId",
        ),
        (
            "cross-sketch-curve.json",
            ErrorCode::InvalidReference,
            "$.sketches[0].constraints[0].secondCurveId",
        ),
        (
            "self-reference-equal-radius.json",
            ErrorCode::InvalidReference,
            "$.sketches[0].constraints[0].secondCurveId",
        ),
        (
            "self-reference-concentric.json",
            ErrorCode::InvalidReference,
            "$.sketches[0].constraints[0].secondCurveId",
        ),
        (
            "nonpositive-value.json",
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
        let error = validate_document_v4(&document(name)).expect_err(name);
        assert_eq!(error.code, code, "{name}");
        assert_eq!(error.path.as_deref(), Some(path), "{name}");
    }
}

#[test]
fn unknown_fields_modes_and_variants_fail_closed() {
    for name in [
        "invalid-mode.json",
        "unknown-field.json",
        "unsupported-variant.json",
    ] {
        assert!(
            serde_json::from_str::<CadDocumentV4>(&fixture(name)).is_err(),
            "{name}"
        );
    }
}

#[test]
fn nonfinite_radial_values_fail_validation() {
    let mut source = document("valid-radial-constraints.json");
    let SketchConstraintV4::RadialDimension(value) = &mut source.sketches[0].constraints[2] else {
        unreachable!()
    };
    value.value = f64::INFINITY;
    let error = validate_document_v4(&source).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidNumber);
    assert_eq!(
        error.path.as_deref(),
        Some("$.sketches[0].constraints[2].value")
    );
}

#[test]
fn legacy_document_versions_remain_independently_valid() {
    let v1: CadDocumentV1 = serde_json::from_str(
        r#"{"documentVersion":1,"units":"millimeter","sketches":[],"features":[]}"#,
    )
    .unwrap();
    let v2: CadDocumentV2 = serde_json::from_str(
        r#"{"documentVersion":2,"units":"millimeter","sketches":[],"features":[]}"#,
    )
    .unwrap();
    let v3: CadDocumentV3 = serde_json::from_str(
        r#"{"documentVersion":3,"units":"millimeter","sketches":[],"features":[]}"#,
    )
    .unwrap();
    validate_document(&v1).unwrap();
    validate_document_v2(&v2).unwrap();
    validate_document_v3(&v3).unwrap();
}
