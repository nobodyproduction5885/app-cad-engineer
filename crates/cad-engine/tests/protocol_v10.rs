use cad_engine::process_engine_request_json;
use serde_json::{json, Value};

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../fixtures/cad-engine/v10/tangent-endpoint.json"
    ))
    .unwrap()
}

fn evaluate(request: &Value) -> Value {
    serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap()
}

fn success(request: &Value) -> Value {
    let response = evaluate(request);
    assert_eq!(response["ok"], true, "{response}");
    response
}

fn point<'a>(points: &'a [Value], entity_id: &str, role: &str) -> &'a Value {
    points
        .iter()
        .find(|point| point["entityId"] == entity_id && point["point"] == role)
        .unwrap()
}

#[test]
fn endpoint_tangent_preserves_explicit_topology_and_reports_its_residual() {
    let request = fixture();
    let response = success(&request);
    assert_eq!(response["protocolVersion"], 10);
    assert_eq!(response["requestId"], "tangent-endpoint");

    let solved = &response["result"]["solvedSketches"][0];
    let solver = &solved["solver"];
    assert_eq!(solver["pointHandleCount"], 5);
    assert_eq!(solver["pointGroupCount"], 4);
    assert_eq!(solver["topologyConstraintCount"], 1);
    assert_eq!(solver["intrinsicEquationCount"], 2);
    assert_eq!(solver["userEquationCount"], 6);
    assert_eq!(solver["remainingDegreesOfFreedom"], 1);
    assert_eq!(solver["classification"], "under-constrained");

    let residual = solver["perConstraintResiduals"]
        .as_array()
        .unwrap()
        .iter()
        .find(|value| value["constraintId"] == "tangent")
        .unwrap()["residual"]
        .as_f64()
        .unwrap();
    assert!(residual <= 1e-9, "{solver}");

    let points = solved["points"].as_array().unwrap();
    assert_eq!(
        point(points, "line", "start")["position"],
        point(points, "arc", "start")["position"]
    );
    assert_eq!(
        solved["solvedSketch"]["constraints"][4],
        request["command"]["document"]["sketches"][0]["constraints"][4]
    );
}

#[test]
fn tangent_equation_moves_the_explicit_contact_without_inventing_topology() {
    let mut request = fixture();
    request["requestId"] = json!("tangent-move");
    request["command"]["document"]["sketches"][0]["entities"][0]["end"]["x"] = json!(3.0);
    request["command"]["document"]["sketches"][0]["constraints"][1]["position"]["x"] = json!(3.0);

    let response = success(&request);
    let solved = &response["result"]["solvedSketches"][0];
    assert_eq!(solved["solver"]["topologyConstraintCount"], 1);
    let points = solved["points"].as_array().unwrap();
    let contact = &point(points, "line", "start")["position"];
    let arc_contact = &point(points, "arc", "start")["position"];
    let line_end = &point(points, "line", "end")["position"];
    let center = &point(points, "arc", "center")["position"];
    assert_eq!(contact, arc_contact);

    let px = contact["x"].as_f64().unwrap();
    let py = contact["y"].as_f64().unwrap();
    let bx = line_end["x"].as_f64().unwrap();
    let by = line_end["y"].as_f64().unwrap();
    let cx = center["x"].as_f64().unwrap();
    let cy = center["y"].as_f64().unwrap();
    let dx = bx - px;
    let dy = by - py;
    let qx = px - cx;
    let qy = py - cy;
    let normalized_dot = (dx * qx + dy * qy) / (dx.hypot(dy) * qx.hypot(qy));
    assert!(normalized_dot.abs() <= 1e-9, "{solved}");
    assert!((qx.hypot(qy) - 2.0).abs() <= 1e-9, "{solved}");
}

#[test]
fn tangent_reference_order_is_semantically_symmetric() {
    let original = success(&fixture());
    let mut reversed = fixture();
    let tangent = &mut reversed["command"]["document"]["sketches"][0]["constraints"][4];
    let first = tangent["first"].clone();
    tangent["first"] = tangent["second"].clone();
    tangent["second"] = first;
    let reversed = success(&reversed);

    assert_eq!(
        original["result"]["solvedSketches"][0]["points"],
        reversed["result"]["solvedSketches"][0]["points"]
    );
    assert_eq!(
        original["result"]["solvedSketches"][0]["solver"]["maximumResidual"],
        reversed["result"]["solvedSketches"][0]["solver"]["maximumResidual"]
    );
}

#[test]
fn tangent_without_explicit_coincident_topology_fails_before_solving() {
    let mut request = fixture();
    request["command"]["document"]["sketches"][0]["constraints"]
        .as_array_mut()
        .unwrap()
        .retain(|constraint| constraint["type"] != "coincident");
    let response = evaluate(&request);
    assert_eq!(response["ok"], false, "{response}");
    assert_eq!(response["error"]["code"], "invalid-reference");
    assert!(response.get("result").is_none());
}

#[test]
fn protocol_v10_is_strict_about_wire_shape_and_document_version() {
    let mut request = fixture();
    request["command"]["extra"] = json!(true);
    let response = evaluate(&request);
    assert_eq!(response["error"]["code"], "invalid-request");
    assert_eq!(response["error"]["path"], "$.command.extra");

    let mut request = fixture();
    request["command"]["document"]["documentVersion"] = json!(5);
    let response = evaluate(&request);
    assert_eq!(response["error"]["code"], "unsupported-document-version");
    assert_eq!(
        response["error"]["path"],
        "$.command.document.documentVersion"
    );
}

fn capsule_fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../fixtures/cad-engine/v10/tangent-capsule.json"
    ))
    .unwrap()
}

fn near(actual: &Value, expected: f64, context: &str) {
    let measured = actual.as_f64().unwrap();
    assert!(
        (measured - expected).abs() <= 1e-7,
        "{context}: measured {measured}, expected {expected}"
    );
}

fn assert_capsule(response: &Value, radius: f64) {
    assert_eq!(response["ok"], true, "{response}");
    let solved = &response["result"]["solvedSketches"][0];
    assert_eq!(solved["solver"]["remainingDegreesOfFreedom"], 0, "{solved}");
    assert_eq!(solved["solver"]["topologyConstraintCount"], 4);
    assert_eq!(solved["solver"]["pointHandleCount"], 10);
    assert_eq!(solved["solver"]["pointGroupCount"], 6);
    for residual in solved["solver"]["perConstraintResiduals"]
        .as_array()
        .unwrap()
    {
        if residual["constraintId"]
            .as_str()
            .unwrap()
            .starts_with("tangent-")
        {
            assert!(residual["residual"].as_f64().unwrap() <= 1e-9);
        }
    }
    let body = &response["result"]["bodies"][0];
    let length = 6.0;
    let area = 2.0 * length * radius + std::f64::consts::PI * radius * radius;
    let perimeter = 2.0 * length + 2.0 * std::f64::consts::PI * radius;
    near(&body["profile"]["area"], area, "area");
    near(&body["profile"]["outerPerimeter"], perimeter, "perimeter");
    near(&body["solid"]["volume"], 2.0 * area, "volume");
    near(
        &body["solid"]["surfaceArea"],
        2.0 * area + 2.0 * perimeter,
        "surface area",
    );
    assert_eq!(body["profile"]["loopCount"], 1);
    assert_eq!(body["profile"]["holeCount"], 0);
    assert_eq!(body["mesh"]["diagnostics"]["boundaryEdgeCount"], 0);
    assert_eq!(body["solid"]["manifold"], true);
    let min = body["solid"]["boundingBox"]["min"].as_array().unwrap();
    let max = body["solid"]["boundingBox"]["max"].as_array().unwrap();
    for (actual, expected) in min.iter().zip([-3.0 - radius, -radius, 0.0]) {
        near(actual, expected, "minimum bound");
    }
    for (actual, expected) in max.iter().zip([3.0 + radius, radius, 2.0]) {
        near(actual, expected, "maximum bound");
    }
    assert_eq!(body["appliedFeatureIds"], json!(["capsule-body"]));
    assert_eq!(body["sourceSketchIds"], json!(["capsule-sketch"]));
    assert_eq!(
        response["result"]["featureResults"][0]["featureId"],
        "capsule-body"
    );
}

#[test]
fn capsule_extrusion_has_exact_tangent_profile_metrics_and_stable_radius_edit() {
    let original = capsule_fixture();
    let first = success(&original);
    assert_capsule(&first, 1.0);
    let mut radius_edit = original.clone();
    radius_edit["requestId"] = json!("capsule-radius-two");
    radius_edit["command"]["document"]["sketches"][0]["constraints"][13]["value"] = json!(2.0);
    let enlarged = success(&radius_edit);
    assert_capsule(&enlarged, 2.0);
    // Compare canonically typed declarations: the native serializer emits
    // f64 coordinates as 0.0, while the authored fixture can use JSON integer 0.
    // Constraint identities, order, references, and targets must still be exact.
    let authored: cad_contract::CadDocumentV6 =
        serde_json::from_value(radius_edit["command"]["document"].clone()).unwrap();
    let canonical_constraints = serde_json::to_value(&authored.sketches[0].constraints).unwrap();
    assert_eq!(
        enlarged["result"]["solvedSketches"][0]["solvedSketch"]["constraints"],
        canonical_constraints
    );
    let mut rebuild = radius_edit;
    rebuild["requestId"] = json!("capsule-rebuild");
    rebuild["command"]["document"]["sketches"][0] =
        enlarged["result"]["solvedSketches"][0]["solvedSketch"].clone();
    let rebuilt = success(&rebuild);
    assert_capsule(&rebuilt, 2.0);
    assert_eq!(enlarged["result"]["bodies"], rebuilt["result"]["bodies"]);
}

#[test]
fn incompatible_capsule_endpoint_target_fails_without_partial_result() {
    let mut request = capsule_fixture();
    request["requestId"] = json!("capsule-conflicting-contact");
    request["command"]["document"]["sketches"][0]["constraints"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "type": "fixed-point",
            "id": "contradict-tangent",
            "point": {"entityId":"top","point":"start"},
            "position": {"x":0.0,"y":1.0}
        }));
    let response = evaluate(&request);
    assert_eq!(response["ok"], false, "{response}");
    assert!(response.get("result").is_none());
    assert!(
        matches!(
            response["error"]["code"].as_str().unwrap(),
            "solver-conflicting" | "solver-non-convergent" | "solver-degenerate"
        ),
        "{response}"
    );
}
