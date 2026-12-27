use cad_engine::process_engine_request_json;
use serde_json::{json, Value};
fn fixture(name: &str) -> Value {
    serde_json::from_str(
        &std::fs::read_to_string(format!(
            "{}/../../fixtures/cad-engine/v9/{name}.json",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap(),
    )
    .unwrap()
}
fn evaluate(request: &Value) -> Value {
    serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap()
}
fn success(request: &Value) -> Value {
    let result = evaluate(request);
    assert_eq!(result["ok"], true, "{result}");
    result
}
#[test]
fn d_profile_radius_edit_and_committed_source_are_stable() {
    for (name, radius, area) in [("valid-d-profile", 2.0, 2.0), ("radius-three", 3.0, 4.5)] {
        let mut request = fixture(name);
        let first = success(&request);
        let result = &first["result"];
        let s = &result["solvedSketches"][0];
        assert_eq!(s["solver"]["classification"], "fully-constrained");
        assert_eq!(s["solver"]["remainingDegreesOfFreedom"], 0);
        assert_eq!(s["solver"]["pointHandleCount"], 5);
        assert_eq!(s["solver"]["pointGroupCount"], 3);
        assert_eq!(s["solver"]["intrinsicEquationCount"], 2);
        assert_eq!(s["solvedSketch"]["entities"][1]["radius"], radius);
        assert!(
            (result["bodies"][0]["profile"]["area"].as_f64().unwrap()
                - area * std::f64::consts::PI)
                .abs()
                < 1e-8
        );
        assert_eq!(s["points"][0]["position"], s["points"][4]["position"]);
        assert_eq!(s["points"][1]["position"], s["points"][3]["position"]);
        request["command"]["document"]["sketches"][0] = s["solvedSketch"].clone();
        let reparsed: Value = serde_json::from_str(&request.to_string()).unwrap();
        let second = success(&reparsed);
        let s2 = &second["result"]["solvedSketches"][0];
        for key in [
            "pointGroupCount",
            "numericalRank",
            "remainingDegreesOfFreedom",
            "classification",
            "equationCount",
        ] {
            assert_eq!(s["solver"][key], s2["solver"][key], "{key}");
        }
        assert!(
            (result["bodies"][0]["profile"]["area"].as_f64().unwrap()
                - second["result"]["bodies"][0]["profile"]["area"]
                    .as_f64()
                    .unwrap())
            .abs()
                < 1e-8
        );
    }
}
#[test]
fn incidence_determines_equal_radius_instead_of_v8_seed_mean() {
    let response = success(&fixture("incidence-driven-radius"));
    let e = &response["result"]["solvedSketches"][0]["solvedSketch"]["entities"];
    assert_eq!(e[0]["radius"], e[1]["radius"]);
    assert!((e[0]["radius"].as_f64().unwrap() - 5.0).abs() < 1e-9);
}
#[test]
fn oblique_and_wrapped_arc_endpoints_reparse_and_resolve() {
    for name in ["oblique-arc", "wrapped-arc", "arc-distance-fixed"] {
        let mut request = fixture(name);
        let first = success(&request);
        let s = &first["result"]["solvedSketches"][0];
        request["command"]["document"]["sketches"][0] = s["solvedSketch"].clone();
        let second = success(&request);
        assert_eq!(
            s["solver"]["numericalRank"],
            second["result"]["solvedSketches"][0]["solver"]["numericalRank"]
        );
        if name == "wrapped-arc" {
            assert!(
                s["solvedSketch"]["entities"][0]["startAngle"]
                    .as_f64()
                    .unwrap()
                    > std::f64::consts::PI
            );
        }
    }
}
#[test]
fn conflicting_component_targets_fail_atomically_with_constraint_identity() {
    let response = evaluate(&fixture("conflicting-component-targets"));
    assert_eq!(response["ok"], false);
    assert_eq!(response["error"]["code"], "solver-conflicting");
    assert!(response.get("result").is_none());
    assert!(response["error"]["referenceId"]
        .as_str()
        .unwrap()
        .contains("fixed"));
}
#[test]
fn circle_incidence_reports_remaining_rotation_dof() {
    let response = success(&fixture("point-on-circle-dof"));
    let s = &response["result"]["solvedSketches"][0];
    assert_eq!(s["solver"]["remainingDegreesOfFreedom"], 1);
    assert_eq!(s["solver"]["classification"], "under-constrained");
}
#[test]
fn v9_strict_empty_and_resource_boundary() {
    let empty = json!({"protocolVersion":9,"requestId":"empty","command":{"type":"evaluate-document","document":{"documentVersion":5,"units":"millimeter","sketches":[],"features":[]}}});
    success(&empty);
    let mut r = fixture("valid-d-profile");
    r["command"]["extra"] = json!(true);
    assert_eq!(evaluate(&r)["ok"], false);
    let mut r = fixture("valid-d-profile");
    r["command"]["document"]["sketches"][0]["entities"]=json!((0..49).map(|i|json!({"type":"line","id":format!("line-{i}"),"start":{"x":0,"y":i},"end":{"x":1,"y":i}})).collect::<Vec<_>>());
    r["command"]["document"]["sketches"][0]["constraints"] = json!([]);
    r["command"]["document"]["features"] = json!([]);
    assert_eq!(evaluate(&r)["error"]["code"], "solver-resource-limit");
}

#[test]
fn exact_coordinates_never_create_topology_and_direct_targets_remain_exact() {
    let mut request: serde_json::Value = serde_json::from_str(include_str!(
        "../../../fixtures/cad-engine/v9/incidence-driven-radius.json"
    ))
    .unwrap();
    let sketch = &mut request["command"]["document"]["sketches"][0];
    sketch["constraints"] = serde_json::json!([
      {"type":"fixed-point","id":"a","point":{"entityId":"c1","point":"center"},"position":{"x":0.0,"y":0.0}},
      {"type":"fixed-point","id":"b","point":{"entityId":"c2","point":"center"},"position":{"x":0.0,"y":0.0}}
    ]);
    let result: serde_json::Value = serde_json::from_str(&cad_engine::process_engine_request_json(
        &request.to_string(),
    ))
    .unwrap();
    assert_eq!(result["ok"], true, "{result}");
    assert_eq!(
        result["result"]["solvedSketches"][0]["solver"]["pointGroupCount"],
        4
    );
    request["command"]["document"]["sketches"][0]["constraints"] = serde_json::json!([
      {"type":"equal-radius","id":"equal","firstCurveId":"c1","secondCurveId":"c2"},
      {"type":"radial-dimension","id":"a","curveId":"c1","mode":"radius","value":2.0},
      {"type":"radial-dimension","id":"b","curveId":"c2","mode":"radius","value":2.0000000000001}
    ]);
    let result: serde_json::Value = serde_json::from_str(&cad_engine::process_engine_request_json(
        &request.to_string(),
    ))
    .unwrap();
    assert_eq!(result["ok"], false, "{result}");
    assert_eq!(result["error"]["code"], "solver-conflicting");
}

#[test]
fn unsupported_arc_branches_fail_even_without_authored_constraints() {
    for (start, end) in [(0.0, std::f64::consts::TAU), (0.0, 7.0), (0.0, 1e-12)] {
        let request = serde_json::json!({"protocolVersion":9,"requestId":"branch","command":{"type":"evaluate-document","document":{"documentVersion":5,"units":"millimeter","sketches":[{"id":"s","name":"S","plane":"xy","entities":[{"type":"arc","id":"arc","center":{"x":0.0,"y":0.0},"radius":2.0,"startAngle":start,"endAngle":end}],"constraints":[]}],"features":[]}}});
        let result: serde_json::Value = serde_json::from_str(
            &cad_engine::process_engine_request_json(&request.to_string()),
        )
        .unwrap();
        assert_eq!(result["ok"], false, "{result}");
        assert_eq!(result["error"]["code"], "solver-arc-branch");
    }
}
