use crate::{
    protocol_v6_engine::evaluate_solved_feature_history, solver_adapter::solve_document_sketch_v8,
};
use cad_contract::{
    validate_document_v2, validate_document_v4, CadDocumentV2, ContractError, EngineCommandV8,
    EngineRequestV8, EngineResponseV8, EngineResultV8, ErrorCode, SketchConstraintV1,
    SketchConstraintV4, SketchV1, SolvedSketchResultV8, PROTOCOL_VERSION_V8,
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

fn serialize(response: &EngineResponseV8) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":8,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize(&EngineResponseV8::failure(request_id, error))
}

fn unknown_key(value: &Value, allowed: &[&str], path: &str) -> Option<ContractError> {
    value.as_object()?.keys().find_map(|key| {
        (!allowed.contains(&key.as_str())).then(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Unknown protocol v8 field '{key}'."),
            )
            .at_path(format!("{path}.{key}"))
        })
    })
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if protocol != Some(PROTOCOL_VERSION_V8 as u64) {
        return Some(
            ContractError::new(
                if protocol.is_some() {
                    ErrorCode::UnsupportedProtocolVersion
                } else {
                    ErrorCode::InvalidRequest
                },
                "Protocol v8 requests must set protocolVersion to the integer 8.",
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
                "Protocol v8 requests must provide command.",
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
                    format!("Command '{command_type}' is unsupported by protocol v8."),
                )
                .at_path("$.command.type"),
            )
        }
        _ => {
            return Some(
                ContractError::new(
                    ErrorCode::InvalidRequest,
                    "Protocol v8 command.type must be a string.",
                )
                .at_path("$.command.type"),
            )
        }
    }
    let Some(document) = command.get("document") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v8 evaluate-document requires document.",
            )
            .at_path("$.command.document"),
        );
    };
    if document.get("documentVersion").and_then(Value::as_u64) != Some(4) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedDocumentVersion,
                "Protocol v8 evaluate-document requires documentVersion 4.",
            )
            .at_path("$.command.document.documentVersion"),
        );
    }
    None
}

fn deserialize(value: Value) -> Result<EngineRequestV8, ContractError> {
    let serialized = serde_json::to_string(&value).map_err(|error| {
        ContractError::new(
            ErrorCode::SerializationFailure,
            format!("Failed to normalize request JSON: {error}"),
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(&serialized);
    serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        let raw_path = error.path().to_string();
        let detail = error.inner().to_string();
        let mut path = if raw_path.is_empty() || raw_path == "." {
            "$".to_owned()
        } else {
            format!("$.{raw_path}")
        };
        if let Some(field) = detail
            .strip_prefix("unknown field `")
            .and_then(|rest| rest.split('`').next())
        {
            path.push('.');
            path.push_str(field);
        }
        ContractError::new(
            ErrorCode::InvalidRequest,
            format!("Request does not match protocol v8: {detail}"),
        )
        .at_path(path)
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

fn legacy_constraint(constraint: &SketchConstraintV4) -> Option<SketchConstraintV1> {
    match constraint {
        SketchConstraintV4::Distance(value) => Some(SketchConstraintV1::Distance(value.clone())),
        SketchConstraintV4::FixedPoint(value) => {
            Some(SketchConstraintV1::FixedPoint(value.clone()))
        }
        _ => None,
    }
}

fn process(request: EngineRequestV8) -> String {
    if let Err(error) = validate_request_id(&request.request_id) {
        return failure(request.request_id, error);
    }
    let EngineCommandV8::EvaluateDocument { document } = request.command;
    if let Err(mut error) = validate_document_v4(&document) {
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
            match solve_document_sketch_v8(&document, &sketch.id) {
                Ok((solved, diagnostics)) => (solved, Some(diagnostics)),
                Err(error) => return failure(request.request_id, error),
            }
        };
        solved_by_id.insert(solved_sketch.id.clone(), solved_sketch.clone());
        solved_sketches.push(SolvedSketchResultV8 {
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
    if let Err(mut error) = validate_document_v4(&solved_document) {
        error.code = ErrorCode::SolverInvalid;
        error.message = format!(
            "Solved document failed document-v4 validation: {}",
            error.message
        );
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        return failure(request.request_id, error);
    }

    let geometry_document = CadDocumentV2 {
        document_version: 2,
        units: solved_document.units,
        sketches: solved_document
            .sketches
            .iter()
            .map(|sketch| SketchV1 {
                id: sketch.id.clone(),
                name: sketch.name.clone(),
                plane: sketch.plane,
                entities: sketch.entities.clone(),
                constraints: sketch
                    .constraints
                    .iter()
                    .filter_map(legacy_constraint)
                    .collect(),
            })
            .collect(),
        features: solved_document.features.clone(),
    };
    if let Err(error) = validate_document_v2(&geometry_document) {
        return failure(
            request.request_id,
            ContractError::new(
                ErrorCode::SolverInvalid,
                format!(
                    "Protocol v8 solved geometry projection is invalid: {}",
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

    let evaluation = match evaluate_solved_feature_history(&geometry_document, "protocol-v8") {
        Ok(evaluation) => evaluation,
        Err(error) => return failure(request.request_id, error),
    };
    serialize(&EngineResponseV8::success(
        request.request_id,
        EngineResultV8::DocumentEvaluated {
            solved_sketches,
            feature_results: evaluation.feature_results,
            bodies: evaluation.bodies,
        },
    ))
}

pub(crate) fn process_v8_value(value: Value) -> String {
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
    use super::*;
    use crate::process_engine_request_json;
    use serde_json::json;

    fn annulus_request(request_id: &str) -> Value {
        json!({
            "protocolVersion":8,
            "requestId":request_id,
            "command":{"type":"evaluate-document","document":{
                "documentVersion":4,"units":"millimeter",
                "sketches":[{
                    "id":"annulus","name":"Parametric annulus","plane":"xy",
                    "entities":[
                        {"type":"circle","id":"outer","center":{"x":0.0,"y":0.0},"radius":4.8},
                        {"type":"circle","id":"inner","center":{"x":0.2,"y":-0.1},"radius":1.9}
                    ],
                    "constraints":[
                        {"type":"fixed-point","id":"origin","point":{"entityId":"outer","point":"center"},"position":{"x":0.0,"y":0.0}},
                        {"type":"concentric","id":"shared-center","firstCurveId":"outer","secondCurveId":"inner"},
                        {"type":"radial-dimension","id":"outer-radius","curveId":"outer","mode":"radius","value":5.0},
                        {"type":"radial-dimension","id":"inner-diameter","curveId":"inner","mode":"diameter","value":4.0}
                    ]
                }],
                "features":[{"type":"extrude","id":"ring","name":"Ring","sketchId":"annulus","distance":3.0,"operation":"new-body"}]
            }}
        })
    }

    #[test]
    fn protocol_v8_solves_annulus_atomically_and_evaluates_exact_geometry() {
        let response: Value =
            serde_json::from_str(&process_v8_value(annulus_request("v8-annulus"))).unwrap();
        assert_eq!(response["protocolVersion"], 8);
        assert_eq!(response["requestId"], "v8-annulus");
        assert_eq!(response["ok"], true);
        let solved = &response["result"]["solvedSketches"][0];
        assert_eq!(solved["solver"]["classification"], "fully-constrained");
        assert_eq!(solved["solver"]["pointGroupCount"], 2);
        assert_eq!(solved["solver"]["scalarGroupCount"], 2);
        assert_eq!(solved["solver"]["remainingDegreesOfFreedom"], 0);
        assert_eq!(solved["solvedSketch"]["entities"][0]["radius"], 5.0);
        assert_eq!(solved["solvedSketch"]["entities"][1]["radius"], 2.0);
        assert_eq!(
            solved["solvedSketch"]["entities"][1]["center"],
            json!({"x":0.0,"y":0.0})
        );
        let body = &response["result"]["bodies"][0];
        assert_eq!(body["profile"]["holeCount"], 1);
        assert!(
            (body["profile"]["area"].as_f64().unwrap() - 21.0 * std::f64::consts::PI).abs()
                < 1.0e-9
        );
        assert!(
            (body["solid"]["volume"].as_f64().unwrap() - 63.0 * std::f64::consts::PI).abs()
                < 1.0e-9
        );
    }

    #[test]
    fn protocol_v8_equal_radius_spans_circle_and_arc_without_changing_arc_angles() {
        let request = json!({"protocolVersion":8,"requestId":"equal-radius","command":{"type":"evaluate-document","document":{"documentVersion":4,"units":"millimeter","sketches":[{"id":"s","name":"S","plane":"xy","entities":[{"type":"circle","id":"circle","center":{"x":0.0,"y":0.0},"radius":2.5},{"type":"arc","id":"arc","center":{"x":4.0,"y":0.0},"radius":1.5,"startAngle":0.25,"endAngle":2.75}],"constraints":[{"type":"radial-dimension","id":"circle-radius","curveId":"circle","mode":"radius","value":3.0},{"type":"equal-radius","id":"equal","firstCurveId":"circle","secondCurveId":"arc"}]}],"features":[]}}});
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["ok"], true);
        let entities = response["result"]["solvedSketches"][0]["solvedSketch"]["entities"]
            .as_array()
            .unwrap();
        assert_eq!(entities[0]["radius"], 3.0);
        assert_eq!(entities[1]["radius"], 3.0);
        assert_eq!(entities[1]["startAngle"], 0.25);
        assert_eq!(entities[1]["endAngle"], 2.75);
    }

    #[test]
    fn protocol_v8_failure_is_atomic_and_v7_dispatch_is_unchanged() {
        let conflict = json!({"protocolVersion":8,"requestId":"conflict","command":{"type":"evaluate-document","document":{"documentVersion":4,"units":"millimeter","sketches":[{"id":"s","name":"S","plane":"xy","entities":[{"type":"circle","id":"circle","center":{"x":0.0,"y":0.0},"radius":2.0}],"constraints":[{"type":"radial-dimension","id":"radius","curveId":"circle","mode":"radius","value":2.0},{"type":"radial-dimension","id":"diameter","curveId":"circle","mode":"diameter","value":6.0}]}],"features":[]}}});
        let response: Value = serde_json::from_str(&process_v8_value(conflict)).unwrap();
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "solver-conflicting");
        assert!(response.get("result").is_none());
        assert!(response.pointer("/result/solvedSketches").is_none());
        assert!(response.pointer("/result/bodies").is_none());

        let v7 = json!({"protocolVersion":7,"requestId":"v7","command":{"type":"evaluate-document","document":{"documentVersion":3,"units":"millimeter","sketches":[],"features":[]}}});
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&v7.to_string())).unwrap();
        assert_eq!(response["protocolVersion"], 7);
        assert_eq!(response["ok"], true);
    }

    #[test]
    fn protocol_v8_is_strict_and_byte_deterministic() {
        let request = annulus_request("same").to_string();
        assert_eq!(
            process_engine_request_json(&request),
            process_engine_request_json(&request)
        );
        let mut unknown = annulus_request("unknown");
        unknown["command"]["document"]["sketches"][0]["constraints"][0]["extra"] = json!(true);
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&unknown.to_string())).unwrap();
        assert_eq!(response["ok"], false);
        assert!(response["error"]["path"]
            .as_str()
            .unwrap()
            .contains("extra"));
    }

    #[test]
    fn protocol_v8_uses_shared_utf8_id_order() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../fixtures/cad-engine/protocol-id-order.json"
        ))
        .unwrap();
        let ids = fixture["ids"].as_array().unwrap();
        let constraints = ids
            .iter()
            .map(|id| {
                json!({
                    "type":"radial-dimension",
                    "id":id,
                    "curveId":"circle",
                    "mode":"radius",
                    "value":2.0
                })
            })
            .collect::<Vec<_>>();
        let request = json!({"protocolVersion":8,"requestId":"ordered-v8","command":{"type":"evaluate-document","document":{"documentVersion":4,"units":"millimeter","sketches":[{"id":"s","name":"S","plane":"xy","entities":[{"type":"circle","id":"circle","center":{"x":0.0,"y":0.0},"radius":2.0}],"constraints":constraints}],"features":[]}}});
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["ok"], true);
        let actual = response["result"]["solvedSketches"][0]["solver"]["perConstraintResiduals"]
            .as_array()
            .unwrap()
            .iter()
            .map(|residual| residual["constraintId"].clone())
            .collect::<Vec<_>>();
        assert_eq!(actual, fixture["expected"].as_array().unwrap().clone());
    }

    #[test]
    fn protocol_v8_matches_shared_equal_radius_component_fixture() {
        let request: Value = serde_json::from_str(include_str!(
            "../../../fixtures/cad-engine/v8/equal-radius-components.json"
        ))
        .unwrap();
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["ok"], true);
        let sketches = response["result"]["solvedSketches"].as_array().unwrap();
        let radii = |sketch_index: usize| {
            sketches[sketch_index]["solvedSketch"]["entities"]
                .as_array()
                .unwrap()
                .iter()
                .map(|entity| entity["radius"].as_f64().unwrap())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            radii(0),
            vec![
                4.666_666_666_666_666,
                4.666_666_666_666_666,
                4.666_666_666_666_666
            ]
        );
        assert_eq!(radii(1), vec![2.0, 2.0, 4.0, 4.0]);
        assert_eq!(radii(2), vec![3.0, 3.0, 3.0]);
    }
}
