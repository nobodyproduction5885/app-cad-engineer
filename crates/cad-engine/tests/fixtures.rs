use cad_engine::process_engine_request_json;
use serde_json::{json, Value};
use std::{fs, path::PathBuf};

fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/cad-engine/v2")
        .join(name)
}

fn fixture(name: &str) -> String {
    fs::read_to_string(fixture_path(name)).expect("fixture should be readable")
}

fn fixture_v3(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-engine/v3")
            .join(name),
    )
    .expect("protocol v3 fixture should be readable")
}

fn fixture_v4(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-engine/v4")
            .join(name),
    )
    .expect("protocol v4 fixture should be readable")
}

fn fixture_v5(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-engine/v5")
            .join(name),
    )
    .expect("protocol v5 fixture should be readable")
}

fn fixture_v6(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-engine/v6")
            .join(name),
    )
    .expect("protocol v6 fixture should be readable")
}

fn fixture_v7(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-engine/v7")
            .join(name),
    )
    .expect("protocol v7 fixture should be readable")
}

fn fixture_v8(name: &str) -> String {
    fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/cad-engine/v8")
            .join(name),
    )
    .expect("protocol v8 fixture should be readable")
}

fn response(name: &str) -> Value {
    serde_json::from_str(&process_engine_request_json(&fixture(name)))
        .expect("engine response should be JSON")
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

#[test]
fn all_required_valid_fixtures_evaluate() {
    let fixtures = [
        "valid-rectangle.json",
        "valid-triangle.json",
        "valid-concave-l.json",
        "valid-rectangle-shuffled.json",
        "valid-rectangle-segments-reversed.json",
        "valid-rectangle-winding-reversed.json",
        "valid-rectangle-distance-10.json",
        "valid-rectangle-distance-20.json",
    ];
    for name in fixtures {
        let result = response(name);
        assert_eq!(result["ok"], true, "{name}: {result}");
        assert_eq!(
            result["result"]["mesh"]["diagnostics"]["boundaryEdgeCount"],
            0
        );
        assert_eq!(result["result"]["mesh"]["diagnostics"]["manifold"], true);
        assert_eq!(result["result"]["solid"]["eulerCharacteristic"], 2);
        assert_eq!(result["result"]["solid"]["closed"], true);
        assert_eq!(result["result"]["solid"]["manifold"], true);
    }
}

#[test]
fn quantitative_fixture_expectations_are_independent_constants() {
    let cases = [
        (
            "valid-rectangle.json",
            json!({
                "topologyVertexCount": 8, "topologyEdgeCount": 12, "faceCount": 6,
                "volume": 24.0, "surfaceArea": 52.0,
                "bounds": {"min":[0.0,0.0,0.0],"max":[4.0,3.0,2.0]},
                "triangles": 12
            }),
        ),
        (
            "valid-triangle.json",
            json!({
                "topologyVertexCount": 6, "topologyEdgeCount": 9, "faceCount": 5,
                "volume": 12.0, "surfaceArea": 36.0,
                "bounds": {"min":[0.0,0.0,0.0],"max":[4.0,3.0,2.0]},
                "triangles": 8
            }),
        ),
        (
            "valid-concave-l.json",
            json!({
                "topologyVertexCount": 12, "topologyEdgeCount": 18, "faceCount": 8,
                "volume": 10.0, "surfaceArea": 34.0,
                "bounds": {"min":[0.0,0.0,0.0],"max":[3.0,3.0,2.0]},
                "triangles": 20
            }),
        ),
    ];
    for (name, expected) in cases {
        let result = response(name);
        let solid = &result["result"]["solid"];
        assert_eq!(
            solid["topologyVertexCount"], expected["topologyVertexCount"],
            "{name}"
        );
        assert_eq!(
            solid["topologyEdgeCount"], expected["topologyEdgeCount"],
            "{name}"
        );
        assert_eq!(solid["faceCount"], expected["faceCount"], "{name}");
        assert_eq!(solid["volume"], expected["volume"], "{name}");
        assert_eq!(solid["surfaceArea"], expected["surfaceArea"], "{name}");
        assert_eq!(solid["boundingBox"], expected["bounds"], "{name}");
        assert_eq!(
            result["result"]["mesh"]["diagnostics"]["triangleCount"], expected["triangles"],
            "{name}"
        );
    }
}

#[test]
fn all_required_invalid_fixtures_return_expected_stable_errors() {
    let cases = [
        ("open-profile.json", "open-profile"),
        ("disconnected-profile.json", "disconnected-profile"),
        ("branched-profile.json", "open-profile"),
        ("duplicate-segment.json", "degenerate-profile"),
        ("repeated-vertex.json", "open-profile"),
        ("zero-area-profile.json", "degenerate-profile"),
        (
            "self-intersecting-bow-tie.json",
            "self-intersecting-profile",
        ),
        ("overlapping-segments.json", "degenerate-profile"),
        ("zero-distance.json", "invalid-number"),
        ("negative-distance.json", "invalid-number"),
        ("missing-feature.json", "feature-not-found"),
        ("wrong-feature-kind.json", "feature-kind-mismatch"),
        ("missing-sketch.json", "missing-reference"),
        ("unsupported-circle-profile.json", "unsupported-profile"),
        ("unsupported-arc-profile.json", "unsupported-profile"),
        ("constrained-sketch.json", "unsupported-profile"),
    ];
    for (name, code) in cases {
        let result = response(name);
        assert_eq!(result["ok"], false, "{name}: {result}");
        assert_eq!(result["error"]["code"], code, "{name}: {result}");
        assert!(result["error"]["path"].is_string(), "{name}: {result}");
    }
}

#[test]
fn raw_wire_fixtures_return_exact_protocol_codes_paths_and_request_ids() {
    let cases = [
        (
            "unsupported-plane.json",
            "raw-unsupported-plane",
            "unsupported-plane",
            "$.command.document.sketches[0].plane",
        ),
        (
            "unsupported-entity-kind.json",
            "raw-unsupported-entity",
            "unsupported-entity",
            "$.command.document.sketches[0].entities[0].type",
        ),
        (
            "unsupported-constraint-kind.json",
            "raw-unsupported-constraint",
            "unsupported-constraint",
            "$.command.document.sketches[0].constraints[0].type",
        ),
        (
            "unrelated-unsupported-feature.json",
            "raw-unrelated-feature",
            "unsupported-feature",
            "$.command.document.features[1].type",
        ),
        (
            "wrong-feature-kind.json",
            "invalid-wrong-kind",
            "feature-kind-mismatch",
            "$.command.document.features[0].type",
        ),
        (
            "invalid-protocol-type.json",
            "raw-invalid-protocol-type",
            "invalid-request",
            "$.protocolVersion",
        ),
        (
            "unsupported-protocol-version.json",
            "raw-unsupported-protocol-version",
            "unsupported-protocol-version",
            "$.protocolVersion",
        ),
    ];
    for (name, request_id, code, path) in cases {
        let result = response(name);
        assert_eq!(result["protocolVersion"], 2, "{name}: {result}");
        assert_eq!(result["requestId"], request_id, "{name}: {result}");
        assert_eq!(result["ok"], false, "{name}: {result}");
        assert_eq!(result["error"]["code"], code, "{name}: {result}");
        assert_eq!(result["error"]["path"], path, "{name}: {result}");
    }
}

#[test]
fn canonical_fixture_variants_have_byte_equivalent_results() {
    let names = [
        "valid-rectangle.json",
        "valid-rectangle-shuffled.json",
        "valid-rectangle-segments-reversed.json",
        "valid-rectangle-winding-reversed.json",
    ];
    let mut serialized = Vec::new();
    for name in names {
        let mut request: Value = serde_json::from_str(&fixture(name)).unwrap();
        request["requestId"] = json!("fixture-deterministic");
        serialized.push(process_engine_request_json(&request.to_string()));
    }
    assert!(serialized.windows(2).all(|pair| pair[0] == pair[1]));
}

#[test]
fn valid_rectangle_matches_the_starting_sha_response_bytes() {
    let serialized = process_engine_request_json(&fixture("valid-rectangle.json"));
    assert_eq!(serialized.len(), 1_216);
    assert_eq!(fnv1a64(serialized.as_bytes()), 0x3f69_31bd_3bf6_4c94);
}

#[test]
fn protocol_v3_shared_fixture_is_deterministic_and_quantitative() {
    let request = fixture_v3("valid-constrained-rectangle.json");
    let first = process_engine_request_json(&request);
    let second = process_engine_request_json(&request);
    assert_eq!(first, second);
    let response: Value = serde_json::from_str(&first).unwrap();
    assert_eq!(response["protocolVersion"], 3);
    assert_eq!(response["requestId"], "fixture-v3-rectangle");
    assert_eq!(response["ok"], true);
    assert_eq!(response["result"]["solver"]["maximumResidual"], 0.0);
    assert_eq!(response["result"]["solid"]["volume"], 24.0);
    assert_eq!(response["result"]["solid"]["surfaceArea"], 52.0);
    assert_eq!(
        response["result"]["mesh"]["diagnostics"]["triangleCount"],
        12
    );
}

#[test]
fn protocol_v3_shared_conflict_fixture_is_atomic() {
    let response: Value = serde_json::from_str(&process_engine_request_json(&fixture_v3(
        "conflicting-fixed-point.json",
    )))
    .unwrap();
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["code"], "solver-conflicting");
    assert!(response.get("result").is_none());
}

#[test]
fn protocol_v4_shared_fixture_is_deterministic_and_quantitative() {
    let request = fixture_v4("valid-two-body-document.json");
    let first = process_engine_request_json(&request);
    let second = process_engine_request_json(&request);
    assert_eq!(first, second);
    let response: Value = serde_json::from_str(&first).unwrap();
    assert_eq!(response["protocolVersion"], 4);
    assert_eq!(response["requestId"], "fixture-v4-two-body");
    assert_eq!(response["ok"], true);
    assert_eq!(
        response["result"]["solvedSketches"][0]["sketchId"],
        "sketch-a"
    );
    assert_eq!(
        response["result"]["solvedSketches"][1]["sketchId"],
        "sketch-b"
    );
    assert_eq!(response["result"]["bodies"][0]["bodyId"], "body-a");
    assert_eq!(response["result"]["bodies"][0]["solid"]["volume"], 24.0);
    assert_eq!(
        response["result"]["bodies"][0]["solid"]["surfaceArea"],
        52.0
    );
    assert_eq!(response["result"]["bodies"][1]["bodyId"], "body-b");
    assert_eq!(response["result"]["bodies"][1]["solid"]["volume"], 12.0);
    assert_eq!(
        response["result"]["bodies"][1]["solid"]["surfaceArea"],
        32.0
    );
    assert_eq!(
        response["result"]["bodies"][1]["solid"]["boundingBox"],
        json!({"min":[6.0,0.0,0.0],"max":[8.0,2.0,3.0]})
    );
}

#[test]
fn protocol_v4_shared_fixture_failure_is_atomic() {
    let mut request: Value =
        serde_json::from_str(&fixture_v4("valid-two-body-document.json")).unwrap();
    request["command"]["document"]["sketches"][0]["constraints"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "type":"fixed-point",
            "id":"constraint-conflict",
            "point":{"entityId":"line-4","point":"end"},
            "position":{"x":1.0,"y":0.0}
        }));
    let response: Value =
        serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["code"], "solver-conflicting");
    assert!(response.get("result").is_none());
}

#[test]
fn parameter_rebuild_scales_distance_terms_only() {
    let short = response("valid-rectangle-distance-10.json");
    let tall = response("valid-rectangle-distance-20.json");
    let short_solid = &short["result"]["solid"];
    let tall_solid = &tall["result"]["solid"];
    assert_eq!(
        short_solid["topologyVertexCount"],
        tall_solid["topologyVertexCount"]
    );
    assert_eq!(
        short["result"]["mesh"]["diagnostics"]["triangleCount"],
        tall["result"]["mesh"]["diagnostics"]["triangleCount"]
    );
    assert_eq!(
        tall_solid["volume"].as_f64().unwrap(),
        2.0 * short_solid["volume"].as_f64().unwrap()
    );
    let cap_area = 24.0;
    assert_eq!(
        tall_solid["surfaceArea"].as_f64().unwrap() - cap_area,
        2.0 * (short_solid["surfaceArea"].as_f64().unwrap() - cap_area)
    );
    let short_positions = short["result"]["mesh"]["positions"].as_array().unwrap();
    let tall_positions = tall["result"]["mesh"]["positions"].as_array().unwrap();
    for (short_point, tall_point) in short_positions
        .chunks_exact(3)
        .zip(tall_positions.chunks_exact(3))
    {
        assert_eq!(short_point[0], tall_point[0]);
        assert_eq!(short_point[1], tall_point[1]);
        assert!(matches!(tall_point[2].as_f64(), Some(0.0) | Some(20.0)));
    }
}

#[test]
fn protocol_v5_fixtures_cover_curved_holed_success_and_atomic_failures() {
    let request = fixture_v5("valid-curved-holed-document.json");
    let first: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    let second: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    assert_eq!(first, second);
    assert_eq!(first["ok"], true);
    assert_eq!(first["result"]["bodies"].as_array().unwrap().len(), 3);
    assert_eq!(first["result"]["bodies"][1]["profile"]["holeCount"], 1);
    assert_eq!(first["result"]["bodies"][2]["profile"]["arcEdgeCount"], 2);
    for (name, code) in [
        ("touching-hole.json", "intersecting-profile"),
        ("multiple-outer-regions.json", "multiple-outer-regions"),
    ] {
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&fixture_v5(name))).unwrap();
        assert_eq!(response["ok"], false, "{name}");
        assert_eq!(response["error"]["code"], code, "{name}");
        assert!(response.get("result").is_none(), "{name}");
    }
}

#[test]
fn protocol_v6_fixtures_cover_stable_lineage_and_atomic_failure() {
    let request = fixture_v6("valid-seed-join-cut-curved.json");
    let first: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    let second: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    assert_eq!(first, second);
    assert_eq!(first["ok"], true);
    assert_eq!(first["result"]["bodies"].as_array().unwrap().len(), 2);
    assert_eq!(first["result"]["bodies"][0]["bodyId"], "seed");
    assert_eq!(
        first["result"]["bodies"][0]["appliedFeatureIds"],
        json!(["seed", "join", "cut"])
    );
    assert_eq!(first["result"]["bodies"][0]["profile"]["area"], 13.0);
    assert_eq!(first["result"]["bodies"][0]["solid"]["volume"], 26.0);

    let failure: Value = serde_json::from_str(&process_engine_request_json(&fixture_v6(
        "cut-no-overlap.json",
    )))
    .unwrap();
    assert_eq!(failure["ok"], false);
    assert_eq!(failure["error"]["code"], "boolean-no-overlap");
    assert!(failure.get("result").is_none());
}

#[test]
fn protocol_v7_fixtures_cover_line_relations_geometry_and_atomic_conflict() {
    let request = fixture_v7("valid-fully-constrained-rectangle.json");
    let first: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    let second: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    assert_eq!(first, second);
    assert_eq!(first["protocolVersion"], 7);
    assert_eq!(first["ok"], true, "{first}");
    assert_eq!(
        first["result"]["solvedSketches"][0]["solver"]["classification"],
        "fully-constrained"
    );
    assert_eq!(
        first["result"]["solvedSketches"][0]["solver"]["remainingDegreesOfFreedom"],
        0
    );
    assert_eq!(first["result"]["bodies"][0]["bodyId"], "seed");
    assert_eq!(first["result"]["bodies"][0]["solid"]["volume"], 24.0);
    assert_eq!(first["result"]["bodies"][0]["solid"]["surfaceArea"], 52.0);

    let failure: Value = serde_json::from_str(&process_engine_request_json(&fixture_v7(
        "conflicting-horizontal-vertical.json",
    )))
    .unwrap();
    assert_eq!(failure["ok"], false);
    assert_eq!(failure["error"]["code"], "solver-conflicting");
    assert_eq!(failure["error"]["referenceId"], "vertical");
    assert!(failure.get("result").is_none());
}

#[test]
fn protocol_v8_fixtures_cover_mixed_annulus_authority_and_atomic_conflict() {
    let request = fixture_v8("valid-parametric-annulus.json");
    let first: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    let second: Value = serde_json::from_str(&process_engine_request_json(&request)).unwrap();
    assert_eq!(first, second);
    assert_eq!(first["protocolVersion"], 8);
    assert_eq!(first["requestId"], "fixture-v8-annulus");
    assert_eq!(first["ok"], true, "{first}");
    let solved = &first["result"]["solvedSketches"][0];
    assert_eq!(solved["solver"]["classification"], "fully-constrained");
    assert_eq!(solved["solver"]["pointGroupCount"], 2);
    assert_eq!(solved["solver"]["scalarGroupCount"], 2);
    assert_eq!(solved["solvedSketch"]["entities"][0]["radius"], 5.0);
    assert_eq!(solved["solvedSketch"]["entities"][1]["radius"], 2.0);
    assert_eq!(first["result"]["bodies"][0]["profile"]["holeCount"], 1);
    assert!(
        (first["result"]["bodies"][0]["solid"]["volume"]
            .as_f64()
            .unwrap()
            - 63.0 * std::f64::consts::PI)
            .abs()
            < 1.0e-9
    );

    let failure: Value = serde_json::from_str(&process_engine_request_json(&fixture_v8(
        "conflicting-radial-dimensions.json",
    )))
    .unwrap();
    assert_eq!(failure["ok"], false);
    assert_eq!(failure["error"]["code"], "solver-conflicting");
    assert!(failure.get("result").is_none());
}
