use crate::{
    protocol_v6_engine::evaluate_solved_feature_history,
    solver_adapter_v9::solve_document_sketch_v9,
};
use cad_contract::{
    validate_document_v2, validate_document_v5, CadDocumentV2, ContractError, EngineCommandV9,
    EngineRequestV9, EngineResponseV9, EngineResultV9, ErrorCode, SketchConstraintV1,
    SketchConstraintV5, SketchV1, SolvedSketchResultV9, PROTOCOL_VERSION_V9,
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

fn serialize(response: &EngineResponseV9) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":9,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize(&EngineResponseV9::failure(request_id, error))
}

fn unknown_key(value: &Value, allowed: &[&str], path: &str) -> Option<ContractError> {
    value.as_object()?.keys().find_map(|key| {
        (!allowed.contains(&key.as_str())).then(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Unknown protocol v9 field '{key}'."),
            )
            .at_path(format!("{path}.{key}"))
        })
    })
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if protocol != Some(PROTOCOL_VERSION_V9 as u64) {
        return Some(
            ContractError::new(
                if protocol.is_some() {
                    ErrorCode::UnsupportedProtocolVersion
                } else {
                    ErrorCode::InvalidRequest
                },
                "Protocol v9 requests must set protocolVersion to the integer 9.",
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
                "Protocol v9 requests must provide command.",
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
                    format!("Command '{command_type}' is unsupported by protocol v9."),
                )
                .at_path("$.command.type"),
            )
        }
        _ => {
            return Some(
                ContractError::new(
                    ErrorCode::InvalidRequest,
                    "Protocol v9 command.type must be a string.",
                )
                .at_path("$.command.type"),
            )
        }
    }
    let Some(document) = command.get("document") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v9 evaluate-document requires document.",
            )
            .at_path("$.command.document"),
        );
    };
    if document.get("documentVersion").and_then(Value::as_u64) != Some(5) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedDocumentVersion,
                "Protocol v9 evaluate-document requires documentVersion 5.",
            )
            .at_path("$.command.document.documentVersion"),
        );
    }
    None
}

fn deserialize(value: Value) -> Result<EngineRequestV9, ContractError> {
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
            format!("Request does not match protocol v9: {detail}"),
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

fn legacy_constraint(constraint: &SketchConstraintV5) -> Option<SketchConstraintV1> {
    match constraint {
        SketchConstraintV5::Distance(value) => Some(SketchConstraintV1::Distance(value.clone())),
        SketchConstraintV5::FixedPoint(value) => {
            Some(SketchConstraintV1::FixedPoint(value.clone()))
        }
        _ => None,
    }
}

fn process(request: EngineRequestV9) -> String {
    if let Err(error) = validate_request_id(&request.request_id) {
        return failure(request.request_id, error);
    }
    let EngineCommandV9::EvaluateDocument { document } = request.command;
    if let Err(mut error) = validate_document_v5(&document) {
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        return failure(request.request_id, error);
    }

    let mut solved_sketches = Vec::with_capacity(document.sketches.len());
    let mut solved_by_id = HashMap::with_capacity(document.sketches.len());
    for sketch in &document.sketches {
        let (solved_sketch, diagnostics, points) = match solve_document_sketch_v9(sketch) {
            Ok(value) => value,
            Err(mut error) => {
                if let Some(path) = error.path.as_mut() {
                    let index = solved_sketches.len();
                    *path = path.replacen(
                        "$.sketch",
                        &format!("$.command.document.sketches[{index}]"),
                        1,
                    );
                }
                return failure(request.request_id, error);
            }
        };
        let solver = (!sketch.constraints.is_empty()).then_some(diagnostics);
        solved_by_id.insert(solved_sketch.id.clone(), solved_sketch.clone());
        solved_sketches.push(SolvedSketchResultV9 {
            sketch_id: solved_sketch.id.clone(),
            solved_sketch,
            points,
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
    if let Err(mut error) = validate_document_v5(&solved_document) {
        error.code = ErrorCode::SolverInvalid;
        error.message = format!(
            "Solved document failed document-v5 validation: {}",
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
                    "Protocol v9 solved geometry projection is invalid: {}",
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

    let evaluation = match evaluate_solved_feature_history(&geometry_document, "protocol-v9") {
        Ok(evaluation) => evaluation,
        Err(error) => return failure(request.request_id, error),
    };
    serialize(&EngineResponseV9::success(
        request.request_id,
        EngineResultV9::DocumentEvaluated {
            solved_sketches,
            feature_results: evaluation.feature_results,
            bodies: evaluation.bodies,
        },
    ))
}

pub(crate) fn process_v9_value(value: Value) -> String {
    let id = request_id(&value);
    if let Some(error) = inspect_wire(&value) {
        return failure(id, error);
    }
    match deserialize(value) {
        Ok(request) => process(request),
        Err(error) => failure(id, error),
    }
}
