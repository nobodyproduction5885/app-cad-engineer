use crate::{evaluate_region_extrude, solver_adapter::solve_document_sketch_v5};
use cad_contract::{
    inspect_document_v1_wire, validate_document, BodyResultV5, ContractError, EngineCommandV5,
    EngineRequestV5, EngineResponseV5, EngineResultV5, ErrorCode, FeatureV1, SolvedSketchResultV5,
    PROTOCOL_VERSION_V5,
};
use serde_json::Value;
use std::collections::HashMap;

fn request_id(value: &Value) -> String {
    value
        .get("requestId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn serialize(response: &EngineResponseV5) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":5,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize(&EngineResponseV5::failure(request_id, error))
}

fn unknown_key(value: &Value, allowed: &[&str], path: &str) -> Option<ContractError> {
    value.as_object()?.keys().find_map(|key| {
        (!allowed.contains(&key.as_str())).then(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Unknown protocol v5 field '{key}'."),
            )
            .at_path(format!("{path}.{key}"))
        })
    })
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if protocol != Some(PROTOCOL_VERSION_V5 as u64) {
        return Some(
            ContractError::new(
                if protocol.is_some() {
                    ErrorCode::UnsupportedProtocolVersion
                } else {
                    ErrorCode::InvalidRequest
                },
                "Protocol v5 requests must set protocolVersion to the integer 5.",
            )
            .at_path("$.protocolVersion"),
        );
    }
    if let Some(error) = unknown_key(value, &["protocolVersion", "requestId", "command"], "$") {
        return Some(error);
    }
    let Some(command) = value.get("command") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v5 requests must provide command.",
            )
            .at_path("$.command"),
        );
    };
    if let Some(error) = unknown_key(command, &["type", "document"], "$.command") {
        return Some(error);
    }
    match command.get("type") {
        Some(Value::String(command_type)) if command_type == "evaluate-document" => {}
        Some(Value::String(command_type)) => {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedCommand,
                    format!("Command '{command_type}' is unsupported by protocol v5."),
                )
                .at_path("$.command.type"),
            )
        }
        _ => {
            return Some(
                ContractError::new(
                    ErrorCode::InvalidRequest,
                    "Protocol v5 command.type must be a string.",
                )
                .at_path("$.command.type"),
            )
        }
    }
    let Some(document) = command.get("document") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v5 evaluate-document requires document.",
            )
            .at_path("$.command.document"),
        );
    };
    inspect_document_v1_wire(document, "$.command.document")
}

fn deserialize(value: Value) -> Result<EngineRequestV5, ContractError> {
    let serialized = serde_json::to_string(&value).map_err(|error| {
        ContractError::new(
            ErrorCode::SerializationFailure,
            format!("Failed to normalize request JSON: {error}"),
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(&serialized);
    serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        let path = error.path().to_string();
        ContractError::new(
            ErrorCode::InvalidRequest,
            format!("Request does not match protocol v5: {error}"),
        )
        .at_path(if path.is_empty() || path == "." {
            "$".to_owned()
        } else {
            format!("$.{path}")
        })
    })
}

fn validate_request_id(request_id: &str) -> Result<(), ContractError> {
    if request_id.is_empty() || request_id.trim() != request_id {
        return Err(ContractError::new(
            ErrorCode::InvalidId,
            "Request IDs must be non-empty without surrounding whitespace.",
        )
        .at_path("$.requestId"));
    }
    Ok(())
}

fn process(request: EngineRequestV5) -> String {
    if let Err(error) = validate_request_id(&request.request_id) {
        return failure(request.request_id, error);
    }
    let EngineCommandV5::EvaluateDocument { document } = request.command;
    if let Err(mut error) = validate_document(&document) {
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        return failure(request.request_id, error);
    }

    let mut solved_sketches = Vec::with_capacity(document.sketches.len());
    let mut solved_by_id = HashMap::with_capacity(document.sketches.len());
    for sketch in &document.sketches {
        let (solved_sketch, solver) = if sketch.constraints.is_empty() {
            (sketch.clone(), None)
        } else {
            match solve_document_sketch_v5(&document, &sketch.id) {
                Ok((solved, diagnostics)) => (solved, Some(diagnostics)),
                Err(error) => return failure(request.request_id, error),
            }
        };
        solved_by_id.insert(solved_sketch.id.clone(), solved_sketch.clone());
        solved_sketches.push(SolvedSketchResultV5 {
            sketch_id: solved_sketch.id.clone(),
            solved_sketch,
            solver,
        });
    }
    let mut solved_document = document.clone();
    for sketch in &mut solved_document.sketches {
        *sketch = solved_by_id
            .get(&sketch.id)
            .expect("all source sketches solved or preserved")
            .clone();
    }
    if let Err(error) = validate_document(&solved_document) {
        return failure(
            request.request_id,
            ContractError::new(
                ErrorCode::SolverInvalid,
                format!(
                    "Solved document failed document-v1 validation: {}",
                    error.message
                ),
            )
            .at_path(
                error
                    .path
                    .unwrap_or_else(|| "$.sketches".to_owned())
                    .replacen('$', "$.command.document", 1),
            ),
        );
    }

    let mut bodies = Vec::with_capacity(solved_document.features.len());
    for (feature_index, feature) in solved_document.features.iter().enumerate() {
        let FeatureV1::Extrude(extrude) = feature;
        let sketch_index = solved_document
            .sketches
            .iter()
            .position(|sketch| sketch.id == extrude.sketch_id)
            .expect("validated feature sketch reference");
        let (mesh, profile, tessellation, solid) = match evaluate_region_extrude(
            &solved_document.sketches[sketch_index],
            sketch_index,
            extrude,
            feature_index,
        ) {
            Ok(output) => output,
            Err(error) => return failure(request.request_id, error),
        };
        bodies.push(BodyResultV5 {
            body_id: extrude.id.clone(),
            feature_id: extrude.id.clone(),
            sketch_id: extrude.sketch_id.clone(),
            profile,
            solid,
            tessellation,
            mesh: Box::new(mesh),
        });
    }
    serialize(&EngineResponseV5::success(
        request.request_id,
        EngineResultV5::DocumentEvaluated {
            solved_sketches,
            bodies,
        },
    ))
}

pub(crate) fn process_v5_value(value: Value) -> String {
    let id = request_id(&value);
    if let Some(error) = inspect_wire(&value) {
        return failure(id, error);
    }
    match deserialize(value) {
        Ok(request) => process(request),
        Err(error) => failure(id, error),
    }
}

#[cfg(test)]
mod tests {
    use crate::process_engine_request_json;
    use serde_json::{json, Value};
    use std::f64::consts::PI;

    fn evaluate(document: Value, request_id: &str) -> Value {
        serde_json::from_str(&process_engine_request_json(&json!({"protocolVersion":5,"requestId":request_id,"command":{"type":"evaluate-document","document":document}}).to_string())).unwrap()
    }

    fn document(sketches: Vec<Value>, features: Vec<Value>) -> Value {
        json!({"documentVersion":1,"units":"millimeter","sketches":sketches,"features":features})
    }

    fn sketch(id: &str, entities: Vec<Value>) -> Value {
        json!({"id":id,"name":id,"plane":"xy","entities":entities,"constraints":[]})
    }

    fn extrude(id: &str, sketch_id: &str, distance: f64) -> Value {
        json!({"type":"extrude","id":id,"name":id,"sketchId":sketch_id,"distance":distance})
    }

    #[test]
    fn v5_evaluates_rectangle_cylinder_annulus_and_mixed_slot_atomically() {
        let rectangle = sketch(
            "rectangle",
            vec![
                json!({"type":"line","id":"r1","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}}),
                json!({"type":"line","id":"r2","start":{"x":4.0,"y":0.0},"end":{"x":4.0,"y":3.0}}),
                json!({"type":"line","id":"r3","start":{"x":4.0,"y":3.0},"end":{"x":0.0,"y":3.0}}),
                json!({"type":"line","id":"r4","start":{"x":0.0,"y":3.0},"end":{"x":0.0,"y":0.0}}),
            ],
        );
        let cylinder = sketch(
            "cylinder",
            vec![json!({"type":"circle","id":"circle","center":{"x":8.0,"y":0.0},"radius":2.0})],
        );
        let annulus = sketch(
            "annulus",
            vec![
                json!({"type":"circle","id":"outer","center":{"x":0.0,"y":0.0},"radius":3.0}),
                json!({"type":"circle","id":"inner","center":{"x":0.0,"y":0.0},"radius":1.0}),
            ],
        );
        let slot = sketch(
            "slot",
            vec![
                json!({"type":"arc","id":"right","center":{"x":4.0,"y":1.0},"radius":1.0,"startAngle":-PI/2.0,"endAngle":PI/2.0}),
                json!({"type":"line","id":"bottom","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}}),
                json!({"type":"arc","id":"left","center":{"x":0.0,"y":1.0},"radius":1.0,"startAngle":PI/2.0,"endAngle":3.0*PI/2.0}),
                json!({"type":"line","id":"top","start":{"x":4.0,"y":2.0},"end":{"x":0.0,"y":2.0}}),
            ],
        );
        let response = evaluate(
            document(
                vec![rectangle, cylinder, annulus, slot],
                vec![
                    extrude("body-a", "rectangle", 2.0),
                    extrude("body-b", "cylinder", 3.0),
                    extrude("body-c", "annulus", 2.0),
                    extrude("body-d", "slot", 2.0),
                ],
            ),
            "profiles",
        );
        assert_eq!(response["ok"], true);
        let bodies = response["result"]["bodies"].as_array().unwrap();
        assert_eq!(bodies.len(), 4);
        assert_eq!(bodies[0]["solid"]["volume"], 24.0);
        assert_eq!(bodies[0]["solid"]["surfaceArea"], 52.0);
        assert!((bodies[1]["solid"]["volume"].as_f64().unwrap() - 12.0 * PI).abs() < 1.0e-12);
        assert_eq!(bodies[1]["profile"]["fullCircleCount"], 1);
        assert!((bodies[2]["profile"]["area"].as_f64().unwrap() - 8.0 * PI).abs() < 1.0e-12);
        assert_eq!(bodies[2]["profile"]["holeCount"], 1);
        assert!((bodies[3]["profile"]["area"].as_f64().unwrap() - (8.0 + PI)).abs() < 1.0e-12);
        assert_eq!(bodies[3]["profile"]["arcEdgeCount"], 2);
        assert!(bodies
            .iter()
            .all(|body| body["mesh"]["diagnostics"]["manifold"] == true
                && body["mesh"]["diagnostics"]["boundaryEdgeCount"] == 0));
    }

    #[test]
    fn v5_failure_is_atomic_and_v4_remains_unchanged() {
        let touching = sketch(
            "touching",
            vec![
                json!({"type":"circle","id":"outer","center":{"x":0.0,"y":0.0},"radius":3.0}),
                json!({"type":"circle","id":"hole","center":{"x":2.0,"y":0.0},"radius":1.0}),
            ],
        );
        let failed = evaluate(
            document(vec![touching], vec![extrude("bad", "touching", 2.0)]),
            "bad",
        );
        assert_eq!(failed["ok"], false);
        assert_eq!(failed["error"]["code"], "intersecting-profile");
        assert_eq!(failed["error"]["referenceId"], "hole");
        assert_eq!(
            failed["error"]["path"],
            "$.command.document.sketches[0].entities[1]"
        );
        assert!(failed.get("result").is_none());
        let v4_circle = process_engine_request_json(&json!({"protocolVersion":4,"requestId":"v4","command":{"type":"evaluate-document","document":document(vec![sketch("circle",vec![json!({"type":"circle","id":"c","center":{"x":0.0,"y":0.0},"radius":1.0})])],vec![extrude("body","circle",1.0)])}}).to_string());
        let v4: Value = serde_json::from_str(&v4_circle).unwrap();
        assert_eq!(v4["protocolVersion"], 4);
        assert_eq!(v4["error"]["code"], "unsupported-profile");
    }

    #[test]
    fn v5_serialization_is_byte_deterministic_and_strict() {
        let doc = document(
            vec![sketch(
                "circle",
                vec![json!({"type":"circle","id":"c","center":{"x":0.0,"y":0.0},"radius":1.0})],
            )],
            vec![extrude("body", "circle", 1.0)],
        );
        let request = json!({"protocolVersion":5,"requestId":"same","command":{"type":"evaluate-document","document":doc}}).to_string();
        assert_eq!(
            process_engine_request_json(&request),
            process_engine_request_json(&request)
        );
        let unknown: Value = serde_json::from_str(&process_engine_request_json(&json!({"protocolVersion":5,"requestId":"strict","extra":true,"command":{"type":"evaluate-document","document":document(vec![],vec![])}}).to_string())).unwrap();
        assert_eq!(unknown["error"]["code"], "invalid-request");
        assert_eq!(unknown["error"]["path"], "$.extra");
    }

    #[test]
    fn v5_solves_a_reused_constrained_sketch_once_and_preserves_feature_order() {
        let constrained = json!({
            "id":"shared","name":"Shared","plane":"xy",
            "entities":[
                {"type":"line","id":"a","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}},
                {"type":"line","id":"b","start":{"x":4.0,"y":0.0},"end":{"x":4.0,"y":3.0}},
                {"type":"line","id":"c","start":{"x":4.0,"y":3.0},"end":{"x":0.0,"y":3.0}},
                {"type":"line","id":"d","start":{"x":0.0,"y":3.0},"end":{"x":0.0,"y":0.0}}
            ],
            "constraints":[
                {"type":"fixed-point","id":"fixed","point":{"entityId":"a","point":"start"},"position":{"x":0.0,"y":0.0}},
                {"type":"distance","id":"width","first":{"entityId":"a","point":"start"},"second":{"entityId":"a","point":"end"},"value":4.0}
            ]
        });
        let response = evaluate(
            document(
                vec![constrained],
                vec![
                    extrude("first", "shared", 2.0),
                    extrude("second", "shared", 3.0),
                ],
            ),
            "shared-once",
        );
        assert_eq!(response["ok"], true);
        assert_eq!(
            response["result"]["solvedSketches"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert!(response["result"]["solvedSketches"][0]["solver"].is_object());
        assert_eq!(response["result"]["bodies"][0]["bodyId"], "first");
        assert_eq!(response["result"]["bodies"][1]["bodyId"], "second");
        assert_eq!(response["result"]["bodies"][0]["solid"]["volume"], 24.0);
        assert_eq!(response["result"]["bodies"][1]["solid"]["volume"], 36.0);
    }

    #[test]
    fn v5_unsupported_arc_endpoint_reference_has_v5_label_and_no_partial_result() {
        let constrained_arc = json!({
            "id":"arc-sketch","name":"Arc sketch","plane":"xy",
            "entities":[{
                "type":"arc","id":"arc-1","center":{"x":0.0,"y":0.0},
                "radius":2.0,"startAngle":0.0,"endAngle":1.0
            }],
            "constraints":[{
                "type":"fixed-point","id":"constraint-arc",
                "point":{"entityId":"arc-1","point":"start"},
                "position":{"x":2.0,"y":0.0}
            }]
        });
        let response = evaluate(document(vec![constrained_arc], vec![]), "v5-arc-reference");
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "solver-unsupported-reference");
        assert_eq!(
            response["error"]["message"],
            "Entity point 'arc-1.Start' is not supported by the protocol v5 solver."
        );
        assert_eq!(
            response["error"]["path"],
            "$.command.document.sketches[0].constraints[0].point"
        );
        assert_eq!(response["error"]["referenceId"], "arc-1");
        assert!(response.get("result").is_none());
    }

    #[test]
    fn v5_near_boundary_annulus_is_analytic_and_successfully_refines_rendering() {
        let center = [-2.8831189746726245, 0.3030280150129282];
        let near_boundary = sketch(
            "near-boundary",
            vec![
                json!({"type":"circle","id":"outer","center":{"x":0.0,"y":0.0},"radius":3.0}),
                json!({"type":"circle","id":"hole","center":{"x":center[0],"y":center[1]},"radius":0.1}),
            ],
        );
        let response = evaluate(
            document(
                vec![near_boundary],
                vec![extrude("near-boundary-body", "near-boundary", 2.0)],
            ),
            "near-boundary",
        );
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["bodies"][0]["profile"]["loopCount"], 2);
        assert_eq!(response["result"]["bodies"][0]["profile"]["holeCount"], 1);
        assert!(
            response["result"]["bodies"][0]["tessellation"]["tessellatedVertexCount"]
                .as_u64()
                .unwrap()
                > 72
        );
        assert_eq!(
            response["result"]["solvedSketches"][0]["solvedSketch"]["entities"][1]["center"],
            json!({"x":center[0],"y":center[1]})
        );
    }

    #[test]
    fn v5_huge_finite_curve_is_rejected_before_mesh_allocation() {
        let huge = sketch(
            "huge",
            vec![
                json!({"type":"circle","id":"huge-circle","center":{"x":0.0,"y":0.0},"radius":1.0e12}),
            ],
        );
        let response = evaluate(
            document(vec![huge], vec![extrude("huge-body", "huge", 1.0)]),
            "huge",
        );
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "curve-tessellation-failed");
        assert_eq!(response["error"]["referenceId"], "huge-circle");
        assert_eq!(
            response["error"]["path"],
            "$.command.document.sketches[0].entities[0]"
        );
        assert!(response.get("result").is_none());
    }

    #[test]
    fn v5_signed_zero_preserves_source_and_canonicalizes_derived_results() {
        let make = |x: f64, y: f64| {
            document(
                vec![sketch(
                    "zero",
                    vec![
                        json!({"type":"circle","id":"circle","center":{"x":x,"y":y},"radius":2.0}),
                    ],
                )],
                vec![extrude("zero-body", "zero", 2.0)],
            )
        };
        let positive = evaluate(make(0.0, 0.0), "positive-zero");
        let negative = evaluate(make(-0.0, -0.0), "negative-zero");
        assert_eq!(positive["ok"], true);
        assert_eq!(negative["ok"], true);
        assert_eq!(positive["result"]["bodies"], negative["result"]["bodies"]);
        let solved =
            &negative["result"]["solvedSketches"][0]["solvedSketch"]["entities"][0]["center"];
        assert_eq!(solved["x"].as_f64().unwrap().to_bits(), (-0.0f64).to_bits());
        assert_eq!(solved["y"].as_f64().unwrap().to_bits(), (-0.0f64).to_bits());
    }
}
