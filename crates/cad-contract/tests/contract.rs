use cad_contract::{
    inspect_document_v1_wire, process_engine_request_json, validate_document, ArcEntityV1,
    CadDocumentV1, CircleEntityV1, ContractError, EngineResponseV1, ErrorCode, FeatureV1, PlaneV1,
    Point2V1, SketchEntityV1, SketchV1, UnitV1,
};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

const VALID_FIXTURES: &[&str] = &[
    "valid-empty-document.json",
    "valid-primitives.json",
    "valid-constraints.json",
    "valid-extrude-declaration.json",
];

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/cad-contract/v1")
        .join(name)
}

fn fixture_text(name: &str) -> String {
    fs::read_to_string(fixture_path(name)).expect("shared fixture should be readable")
}

fn fixture_document(name: &str) -> CadDocumentV1 {
    serde_json::from_str(&fixture_text(name)).expect("fixture should deserialize")
}

fn request_for(document: Value, request_id: &str) -> String {
    serde_json::to_string(&json!({
        "protocolVersion": 1,
        "requestId": request_id,
        "command": {
            "type": "validate-document",
            "document": document
        }
    }))
    .expect("test request should serialize")
}

fn response(input: &str) -> EngineResponseV1 {
    serde_json::from_str(&process_engine_request_json(input))
        .expect("processor must always return a serialized response")
}

fn response_error(input: &str) -> ContractError {
    response(input)
        .error
        .expect("request should produce a structured error")
}

#[test]
fn valid_shared_fixtures_round_trip_deterministically() {
    for fixture in VALID_FIXTURES {
        let original = fixture_document(fixture);
        validate_document(&original).expect("valid fixture should validate");

        let first = serde_json::to_string(&original).expect("document should serialize");
        let reparsed: CadDocumentV1 =
            serde_json::from_str(&first).expect("serialized document should deserialize");
        assert_eq!(reparsed, original);
        assert_eq!(
            serde_json::to_string(&reparsed).expect("document should serialize repeatedly"),
            first
        );
    }
}

#[test]
fn valid_request_returns_typed_summary() {
    let document: Value =
        serde_json::from_str(&fixture_text("valid-primitives.json")).expect("fixture JSON");
    let response = response(&request_for(document, "request-summary"));
    assert!(response.ok);
    assert_eq!(response.protocol_version, 1);
    assert_eq!(response.request_id, "request-summary");
    let serialized = serde_json::to_value(response.result).expect("result should serialize");
    assert_eq!(
        serialized,
        json!({
            "type": "document-valid",
            "summary": {
                "sketchCount": 1,
                "entityCount": 3,
                "constraintCount": 0,
                "featureCount": 0
            }
        })
    );
}

#[test]
fn invalid_document_version_is_structured() {
    let document: Value =
        serde_json::from_str(&fixture_text("invalid-document-version.json")).expect("fixture JSON");
    let error = response_error(&request_for(document, "request-version"));
    assert_eq!(error.code, ErrorCode::UnsupportedDocumentVersion);
    assert_eq!(
        error.path.as_deref(),
        Some("$.command.document.documentVersion")
    );
}

#[test]
fn duplicate_ids_are_rejected_document_wide() {
    let document = fixture_document("duplicate-id.json");
    let error = validate_document(&document).expect_err("duplicate should fail");
    assert_eq!(error.code, ErrorCode::DuplicateId);
    assert_eq!(error.reference_id.as_deref(), Some("duplicate"));
}

#[test]
fn missing_references_include_path_and_reference_id() {
    let document: Value =
        serde_json::from_str(&fixture_text("missing-reference.json")).expect("fixture JSON");
    let error = response_error(&request_for(document, "request-reference"));
    assert_eq!(error.code, ErrorCode::MissingReference);
    assert_eq!(error.reference_id.as_deref(), Some("sketch-1"));
    assert_eq!(
        error.path.as_deref(),
        Some("$.command.document.features[0].sketchId")
    );
}

#[test]
fn cross_sketch_references_are_invalid_references() {
    let document: Value =
        serde_json::from_str(&fixture_text("cross-sketch-reference.json")).expect("fixture JSON");
    let error = response_error(&request_for(document, "request-cross-sketch"));
    assert_eq!(error.code, ErrorCode::InvalidReference);
    assert_eq!(
        error.path.as_deref(),
        Some("$.command.document.sketches[0].constraints[0].second.entityId")
    );
    assert_eq!(error.reference_id.as_deref(), Some("line-b"));
    assert!(error.message.contains("same sketch"));
}

#[test]
fn invalid_entity_point_roles_are_rejected() {
    let mut document: Value =
        serde_json::from_str(&fixture_text("valid-constraints.json")).expect("fixture JSON");
    document["sketches"][0]["constraints"][0]["first"]["point"] = json!("center");
    let error = response_error(&request_for(document, "request-point-role"));
    assert_eq!(error.code, ErrorCode::InvalidReference);
    assert_eq!(
        error.path.as_deref(),
        Some("$.command.document.sketches[0].constraints[0].first.point")
    );
    assert_eq!(error.reference_id.as_deref(), Some("line-constrained"));
}

#[test]
fn invalid_radius_is_rejected() {
    let document = fixture_document("invalid-radius.json");
    let error = validate_document(&document).expect_err("zero radius should fail");
    assert_eq!(error.code, ErrorCode::InvalidNumber);
    assert_eq!(
        error.path.as_deref(),
        Some("$.sketches[0].entities[0].radius")
    );
}

#[test]
fn unsupported_command_fixture_is_structured() {
    let error = response_error(&fixture_text("unsupported-command.json"));
    assert_eq!(error.code, ErrorCode::UnsupportedCommand);
    assert_eq!(error.path.as_deref(), Some("$.command.type"));
}

#[test]
fn invalid_json_still_returns_an_envelope() {
    let response = response("{not-json");
    assert!(!response.ok);
    assert_eq!(response.protocol_version, 1);
    assert_eq!(response.request_id, "");
    assert_eq!(response.error.expect("error").code, ErrorCode::InvalidJson);
}

#[test]
fn unsupported_variants_have_specific_codes() {
    let cases = [
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [{"id":"s","name":"S","plane":"xz","entities":[],"constraints":[]}],
                "features": []
            }),
            ErrorCode::UnsupportedPlane,
            "$.command.document.sketches[0].plane",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [{"id":"s","name":"S","plane":"xy","entities":[{"type":"spline","id":"e"}],"constraints":[]}],
                "features": []
            }),
            ErrorCode::UnsupportedEntity,
            "$.command.document.sketches[0].entities[0].type",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [{"id":"s","name":"S","plane":"xy","entities":[],"constraints":[{"type":"parallel","id":"c"}]}],
                "features": []
            }),
            ErrorCode::UnsupportedConstraint,
            "$.command.document.sketches[0].constraints[0].type",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [], "features": [{"type":"revolve","id":"f"}]
            }),
            ErrorCode::UnsupportedFeature,
            "$.command.document.features[0].type",
        ),
    ];

    for (index, (document, expected_code, expected_path)) in cases.into_iter().enumerate() {
        let request_id = format!("variant-{index}");
        let result = response(&request_for(document, &request_id));
        assert_eq!(result.request_id, request_id);
        let error = result.error.expect("request should fail");
        assert_eq!(error.code, expected_code);
        assert_eq!(error.path.as_deref(), Some(expected_path));
    }
}

#[test]
fn raw_document_inspection_uses_the_caller_root() {
    let cases = [
        (
            json!({
                "documentVersion": 2, "units": "millimeter", "sketches": [], "features": []
            }),
            ErrorCode::UnsupportedDocumentVersion,
            "$.embedded.documentVersion",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [{"id":"s","name":"S","plane":"xz","entities":[],"constraints":[]}],
                "features": []
            }),
            ErrorCode::UnsupportedPlane,
            "$.embedded.sketches[0].plane",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [{"id":"s","name":"S","plane":"xy","entities":[{"type":"spline","id":"e"}],"constraints":[]}],
                "features": []
            }),
            ErrorCode::UnsupportedEntity,
            "$.embedded.sketches[0].entities[0].type",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [{"id":"s","name":"S","plane":"xy","entities":[],"constraints":[{"type":"parallel","id":"c"}]}],
                "features": []
            }),
            ErrorCode::UnsupportedConstraint,
            "$.embedded.sketches[0].constraints[0].type",
        ),
        (
            json!({
                "documentVersion": 1, "units": "millimeter",
                "sketches": [], "features": [{"type":"revolve","id":"f"}]
            }),
            ErrorCode::UnsupportedFeature,
            "$.embedded.features[0].type",
        ),
    ];

    for (document, expected_code, expected_path) in cases {
        let error =
            inspect_document_v1_wire(&document, "$.embedded").expect("wire variant should fail");
        assert_eq!(error.code, expected_code);
        assert_eq!(error.path.as_deref(), Some(expected_path));
    }
}

#[test]
fn unsupported_protocol_is_structured_and_preserves_request_id() {
    let input = json!({
        "protocolVersion": 2,
        "requestId": "request-protocol",
        "command": {"type": "validate-document", "document": {
            "documentVersion": 1, "units": "millimeter", "sketches": [], "features": []
        }}
    })
    .to_string();
    let response = response(&input);
    assert_eq!(response.request_id, "request-protocol");
    assert_eq!(
        response.error.expect("error").code,
        ErrorCode::UnsupportedProtocolVersion
    );
}

#[test]
fn unknown_fields_are_rejected() {
    let document = json!({
        "documentVersion": 1,
        "units": "millimeter",
        "sketches": [],
        "features": [],
        "unexpected": true
    });
    let error = response_error(&request_for(document, "request-unknown"));
    assert_eq!(error.code, ErrorCode::InvalidRequest);
}

#[test]
fn non_finite_numbers_are_rejected_without_panicking() {
    let document = CadDocumentV1 {
        document_version: 1,
        units: UnitV1::Millimeter,
        sketches: vec![SketchV1 {
            id: "sketch".to_owned(),
            name: "Non-finite".to_owned(),
            plane: PlaneV1::Xy,
            entities: vec![SketchEntityV1::Circle(CircleEntityV1 {
                id: "circle".to_owned(),
                center: Point2V1 {
                    x: f64::NAN,
                    y: 0.0,
                },
                radius: f64::INFINITY,
            })],
            constraints: vec![],
        }],
        features: vec![],
    };
    let error = validate_document(&document).expect_err("non-finite point should fail");
    assert_eq!(error.code, ErrorCode::InvalidNumber);
}

#[test]
fn zero_length_lines_and_arcs_are_rejected() {
    let mut line_document = fixture_document("valid-primitives.json");
    if let SketchEntityV1::Line(line) = &mut line_document.sketches[0].entities[0] {
        line.end = line.start;
    }
    assert_eq!(
        validate_document(&line_document)
            .expect_err("coincident line should fail")
            .code,
        ErrorCode::InvalidNumber
    );

    let arc_document = CadDocumentV1 {
        document_version: 1,
        units: UnitV1::Millimeter,
        sketches: vec![SketchV1 {
            id: "sketch".to_owned(),
            name: "Zero arc".to_owned(),
            plane: PlaneV1::Xy,
            entities: vec![SketchEntityV1::Arc(ArcEntityV1 {
                id: "arc".to_owned(),
                center: Point2V1 { x: 0.0, y: 0.0 },
                radius: 1.0,
                start_angle: 0.5,
                end_angle: 0.5,
            })],
            constraints: vec![],
        }],
        features: Vec::<FeatureV1>::new(),
    };
    assert_eq!(
        validate_document(&arc_document)
            .expect_err("zero arc span should fail")
            .code,
        ErrorCode::InvalidNumber
    );
}

#[test]
fn protocol_v1_response_reader_rejects_protocol_v2_error_codes() {
    let value = json!({
        "protocolVersion": 1,
        "requestId": "strict-v1",
        "ok": false,
        "error": {
            "code": "open-profile",
            "message": "Not a protocol v1 error."
        }
    });
    assert!(serde_json::from_value::<EngineResponseV1>(value).is_err());
}
