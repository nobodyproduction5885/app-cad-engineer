use crate::{
    protocol_v6_engine::evaluate_solved_feature_history, solver_adapter::solve_document_sketch_v7,
};
use cad_contract::{
    validate_document_v2, validate_document_v3, CadDocumentV2, ContractError, EngineCommandV7,
    EngineRequestV7, EngineResponseV7, EngineResultV7, ErrorCode, SketchConstraintV1,
    SketchConstraintV3, SketchV1, SolvedSketchResultV7, PROTOCOL_VERSION_V7,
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

fn serialize(response: &EngineResponseV7) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":7,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize(&EngineResponseV7::failure(request_id, error))
}

fn unknown_key(value: &Value, allowed: &[&str], path: &str) -> Option<ContractError> {
    value.as_object()?.keys().find_map(|key| {
        (!allowed.contains(&key.as_str())).then(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Unknown protocol v7 field '{key}'."),
            )
            .at_path(format!("{path}.{key}"))
        })
    })
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if protocol != Some(PROTOCOL_VERSION_V7 as u64) {
        return Some(
            ContractError::new(
                if protocol.is_some() {
                    ErrorCode::UnsupportedProtocolVersion
                } else {
                    ErrorCode::InvalidRequest
                },
                "Protocol v7 requests must set protocolVersion to the integer 7.",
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
                "Protocol v7 requests must provide command.",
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
                    format!("Command '{command_type}' is unsupported by protocol v7."),
                )
                .at_path("$.command.type"),
            )
        }
        _ => {
            return Some(
                ContractError::new(
                    ErrorCode::InvalidRequest,
                    "Protocol v7 command.type must be a string.",
                )
                .at_path("$.command.type"),
            )
        }
    }
    let Some(document) = command.get("document") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v7 evaluate-document requires document.",
            )
            .at_path("$.command.document"),
        );
    };
    if document.get("documentVersion").and_then(Value::as_u64) != Some(3) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedDocumentVersion,
                "Protocol v7 evaluate-document requires documentVersion 3.",
            )
            .at_path("$.command.document.documentVersion"),
        );
    }
    None
}

fn deserialize(value: Value) -> Result<EngineRequestV7, ContractError> {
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
            format!("Request does not match protocol v7: {error}"),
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

fn legacy_constraint(constraint: &SketchConstraintV3) -> Option<SketchConstraintV1> {
    match constraint {
        SketchConstraintV3::Distance(value) => Some(SketchConstraintV1::Distance(value.clone())),
        SketchConstraintV3::FixedPoint(value) => {
            Some(SketchConstraintV1::FixedPoint(value.clone()))
        }
        _ => None,
    }
}

fn process(request: EngineRequestV7) -> String {
    if let Err(error) = validate_request_id(&request.request_id) {
        return failure(request.request_id, error);
    }
    let EngineCommandV7::EvaluateDocument { document } = request.command;
    if let Err(mut error) = validate_document_v3(&document) {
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
            match solve_document_sketch_v7(&document, &sketch.id) {
                Ok((solved, diagnostics)) => (solved, Some(diagnostics)),
                Err(error) => return failure(request.request_id, error),
            }
        };
        solved_by_id.insert(solved_sketch.id.clone(), solved_sketch.clone());
        solved_sketches.push(SolvedSketchResultV7 {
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
    if let Err(mut error) = validate_document_v3(&solved_document) {
        error.code = ErrorCode::SolverInvalid;
        error.message = format!(
            "Solved document failed document-v3 validation: {}",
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
                    "Protocol v7 solved geometry projection is invalid: {}",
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
    let evaluation = match evaluate_solved_feature_history(&geometry_document, "protocol-v7") {
        Ok(evaluation) => evaluation,
        Err(error) => return failure(request.request_id, error),
    };
    serialize(&EngineResponseV7::success(
        request.request_id,
        EngineResultV7::DocumentEvaluated {
            solved_sketches,
            feature_results: evaluation.feature_results,
            bodies: evaluation.bodies,
        },
    ))
}

pub(crate) fn process_v7_value(value: Value) -> String {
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

    #[test]
    fn protocol_v7_solves_line_relations_and_keeps_request_identity() {
        let document = json!({
            "documentVersion":3,"units":"millimeter","sketches":[{
                "id":"s","name":"S","plane":"xy","entities":[
                    {"type":"line","id":"bottom","start":{"x":0.0,"y":0.0},"end":{"x":4.2,"y":0.2}},
                    {"type":"line","id":"right","start":{"x":4.2,"y":0.2},"end":{"x":4.1,"y":3.1}},
                    {"type":"line","id":"top","start":{"x":4.1,"y":3.1},"end":{"x":0.1,"y":2.9}},
                    {"type":"line","id":"left","start":{"x":0.1,"y":2.9},"end":{"x":0.0,"y":0.0}}
                ],"constraints":[
                    {"type":"fixed-point","id":"fix","point":{"entityId":"bottom","point":"start"},"position":{"x":0.0,"y":0.0}},
                    {"type":"horizontal","id":"h-bottom","lineId":"bottom"},
                    {"type":"horizontal","id":"h-top","lineId":"top"},
                    {"type":"vertical","id":"v-left","lineId":"left"},
                    {"type":"vertical","id":"v-right","lineId":"right"},
                    {"type":"distance","id":"width","first":{"entityId":"bottom","point":"start"},"second":{"entityId":"bottom","point":"end"},"value":4.0},
                    {"type":"distance","id":"height","first":{"entityId":"left","point":"start"},"second":{"entityId":"left","point":"end"},"value":3.0}
                ]
            }],"features":[]
        });
        let request = json!({
            "protocolVersion":7,
            "requestId":"v7-rectangle",
            "command":{"type":"evaluate-document","document":document}
        });
        let response: Value = serde_json::from_str(&process_v7_value(request)).unwrap();
        assert_eq!(response["requestId"], "v7-rectangle");
        assert_eq!(response["ok"], true);
        assert_eq!(
            response["result"]["solvedSketches"][0]["solver"]["classification"],
            "fully-constrained"
        );
        assert_eq!(
            response["result"]["solvedSketches"][0]["solver"]["remainingDegreesOfFreedom"],
            0
        );
    }

    #[test]
    fn protocol_v7_failure_is_atomic_and_protocol_v6_routes_unchanged() {
        let conflict = json!({"protocolVersion":7,"requestId":"conflict","command":{"type":"evaluate-document","document":{"documentVersion":3,"units":"millimeter","sketches":[{"id":"s","name":"S","plane":"xy","entities":[{"type":"line","id":"line","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":0.0}}],"constraints":[{"type":"horizontal","id":"h","lineId":"line"},{"type":"vertical","id":"v","lineId":"line"}]}],"features":[]}}});
        let response: Value = serde_json::from_str(&process_v7_value(conflict)).unwrap();
        assert_eq!(response["protocolVersion"], 7);
        assert_eq!(response["ok"], false);
        assert!(response.get("result").is_none());
        assert_eq!(response["error"]["code"], "solver-conflicting");
    }

    #[test]
    fn protocol_v7_preserves_exact_submitted_constraint_values() {
        let input = r#"{
            "protocolVersion":7,
            "requestId":"exact-value",
            "command":{"type":"evaluate-document","document":{
                "documentVersion":3,
                "units":"millimeter",
                "sketches":[{
                    "id":"s",
                    "name":"S",
                    "plane":"xy",
                    "entities":[{"type":"line","id":"line","start":{"x":0.0,"y":0.0},"end":{"x":3.95,"y":0.0}}],
                    "constraints":[{
                        "type":"distance",
                        "id":"length",
                        "first":{"entityId":"line","point":"start"},
                        "second":{"entityId":"line","point":"end"},
                        "value":3.9499999999999678
                    }]
                }],
                "features":[]
            }}
        }"#;
        let response: Value = serde_json::from_str(&process_engine_request_json(input)).unwrap();
        let returned = response["result"]["solvedSketches"][0]["solvedSketch"]["constraints"][0]
            ["value"]
            .as_f64()
            .unwrap();
        assert_eq!(returned.to_bits(), 3.9499999999999678_f64.to_bits());
    }

    #[test]
    fn protocol_v7_uses_shared_utf8_id_order() {
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../fixtures/cad-engine/protocol-id-order.json"
        ))
        .unwrap();
        let constraints = fixture["ids"]
            .as_array()
            .unwrap()
            .iter()
            .map(|id| json!({"type":"horizontal","id":id,"lineId":"line"}))
            .collect::<Vec<_>>();
        let request = json!({"protocolVersion":7,"requestId":"ordered-v7","command":{"type":"evaluate-document","document":{"documentVersion":3,"units":"millimeter","sketches":[{"id":"s","name":"S","plane":"xy","entities":[{"type":"line","id":"line","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":0.0}}],"constraints":constraints}],"features":[]}}});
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
}
