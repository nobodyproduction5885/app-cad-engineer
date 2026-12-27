use crate::{evaluate_line_extrude, solver_adapter::solve_document_sketch_v4};
use cad_contract::{
    inspect_document_v1_wire, validate_document, BodyResultV4, ContractError, EngineCommandV4,
    EngineRequestV4, EngineResponseV4, EngineResultV4, ErrorCode, FeatureV1, SolvedSketchResultV4,
    PROTOCOL_VERSION_V4,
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

fn serialize(response: &EngineResponseV4) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":4,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize(&EngineResponseV4::failure(request_id, error))
}

fn json_path(path: &serde_path_to_error::Path) -> String {
    let path = path.to_string();
    if path.is_empty() || path == "." {
        "$".to_owned()
    } else {
        format!("$.{path}")
    }
}

fn unknown_key(value: &Value, allowed: &[&str], path: &str) -> Option<ContractError> {
    value.as_object()?.keys().find_map(|key| {
        (!allowed.contains(&key.as_str())).then(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Unknown protocol v4 field '{key}'."),
            )
            .at_path(format!("{path}.{key}"))
        })
    })
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let Some(protocol) = value.get("protocolVersion") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v4 requests must provide protocolVersion as a JSON integer.",
            )
            .at_path("$.protocolVersion"),
        );
    };
    let Some(protocol) = protocol.as_number() else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v4 requests must provide protocolVersion as a JSON integer.",
            )
            .at_path("$.protocolVersion"),
        );
    };
    if !protocol.is_i64() && !protocol.is_u64() {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v4 requests must provide protocolVersion as a JSON integer.",
            )
            .at_path("$.protocolVersion"),
        );
    }
    if protocol.as_u64() != Some(PROTOCOL_VERSION_V4 as u64) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedProtocolVersion,
                format!("Protocol version '{protocol}' is unsupported; expected version 4."),
            )
            .at_path("$.protocolVersion"),
        );
    }
    if let Some(error) = unknown_key(value, &["protocolVersion", "requestId", "command"], "$") {
        return Some(error);
    }

    let command = value.get("command")?;
    if let Some(error) = unknown_key(command, &["type", "document"], "$.command") {
        return Some(error);
    }
    match command.get("type") {
        Some(Value::String(command_type)) if command_type != "evaluate-document" => {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedCommand,
                    format!("Command '{command_type}' is unsupported by protocol v4."),
                )
                .at_path("$.command.type"),
            );
        }
        Some(Value::String(_)) => {}
        Some(_) | None => {
            return Some(
                ContractError::new(
                    ErrorCode::InvalidRequest,
                    "Protocol v4 requests must provide command.type as a string.",
                )
                .at_path("$.command.type"),
            );
        }
    }
    inspect_document_v1_wire(command.get("document")?, "$.command.document")
}

fn deserialize(value: Value) -> Result<EngineRequestV4, ContractError> {
    let serialized = serde_json::to_string(&value).map_err(|error| {
        ContractError::new(
            ErrorCode::SerializationFailure,
            format!("Failed to normalize request JSON: {error}"),
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(&serialized);
    serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        ContractError::new(
            ErrorCode::InvalidRequest,
            format!("Request does not match protocol v4: {error}"),
        )
        .at_path(json_path(error.path()))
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

fn process(request: EngineRequestV4) -> String {
    if request.protocol_version != PROTOCOL_VERSION_V4 {
        return failure(
            request.request_id,
            ContractError::new(
                ErrorCode::UnsupportedProtocolVersion,
                "Protocol v4 requests must set protocolVersion to 4.",
            )
            .at_path("$.protocolVersion"),
        );
    }
    if let Err(error) = validate_request_id(&request.request_id) {
        return failure(request.request_id, error);
    }

    let EngineCommandV4::EvaluateDocument { document } = request.command;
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
            match solve_document_sketch_v4(&document, &sketch.id) {
                Ok((solved, diagnostics)) => (solved, Some(diagnostics)),
                Err(error) => return failure(request.request_id, error),
            }
        };
        solved_by_id.insert(solved_sketch.id.clone(), solved_sketch.clone());
        solved_sketches.push(SolvedSketchResultV4 {
            sketch_id: solved_sketch.id.clone(),
            solved_sketch,
            solver,
        });
    }

    let mut solved_document = document.clone();
    for sketch in &mut solved_document.sketches {
        *sketch = solved_by_id
            .get(&sketch.id)
            .expect("every validated source sketch was solved or preserved")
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
            .expect("document-v1 validation resolved the feature sketch");
        let (mesh, solid) = match evaluate_line_extrude(
            &solved_document.sketches[sketch_index],
            sketch_index,
            extrude,
            feature_index,
        ) {
            Ok(output) => output,
            Err(error) => return failure(request.request_id, error),
        };
        bodies.push(BodyResultV4 {
            body_id: extrude.id.clone(),
            feature_id: extrude.id.clone(),
            sketch_id: extrude.sketch_id.clone(),
            mesh: Box::new(mesh),
            solid,
        });
    }

    serialize(&EngineResponseV4::success(
        request.request_id,
        EngineResultV4::DocumentEvaluated {
            solved_sketches,
            bodies,
        },
    ))
}

pub(crate) fn process_v4_value(value: Value) -> String {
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

    fn two_body_request() -> Value {
        json!({
            "protocolVersion": 4,
            "requestId": "document-1",
            "command": {"type":"evaluate-document","document":{
                "documentVersion":1,"units":"millimeter",
                "sketches":[
                    {"id":"sketch-a","name":"A","plane":"xy","entities":[
                        {"type":"line","id":"a1","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}},
                        {"type":"line","id":"a2","start":{"x":4.0,"y":0.0},"end":{"x":4.0,"y":3.0}},
                        {"type":"line","id":"a3","start":{"x":4.0,"y":3.0},"end":{"x":0.0,"y":3.0}},
                        {"type":"line","id":"a4","start":{"x":0.0,"y":3.0},"end":{"x":0.0,"y":0.0}}
                    ],"constraints":[
                        {"type":"fixed-point","id":"fixed-a","point":{"entityId":"a1","point":"start"},"position":{"x":0.0,"y":0.0}},
                        {"type":"distance","id":"distance-a","first":{"entityId":"a1","point":"start"},"second":{"entityId":"a1","point":"end"},"value":4.0}
                    ]},
                    {"id":"sketch-b","name":"B","plane":"xy","entities":[
                        {"type":"line","id":"b1","start":{"x":6.0,"y":0.0},"end":{"x":8.0,"y":0.0}},
                        {"type":"line","id":"b2","start":{"x":8.0,"y":0.0},"end":{"x":8.0,"y":2.0}},
                        {"type":"line","id":"b3","start":{"x":8.0,"y":2.0},"end":{"x":6.0,"y":2.0}},
                        {"type":"line","id":"b4","start":{"x":6.0,"y":2.0},"end":{"x":6.0,"y":0.0}}
                    ],"constraints":[]}
                ],
                "features":[
                    {"type":"extrude","id":"body-a","name":"Body A","sketchId":"sketch-a","distance":2.0},
                    {"type":"extrude","id":"body-b","name":"Body B","sketchId":"sketch-b","distance":3.0}
                ]
            }}
        })
    }

    #[test]
    fn evaluates_two_bodies_in_document_order_with_exact_metrics() {
        let response: Value = serde_json::from_str(&process_engine_request_json(
            &two_body_request().to_string(),
        ))
        .unwrap();
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["type"], "document-evaluated");
        assert_eq!(
            response["result"]["solvedSketches"][0]["sketchId"],
            "sketch-a"
        );
        assert_eq!(
            response["result"]["solvedSketches"][1]["sketchId"],
            "sketch-b"
        );
        assert!(response["result"]["solvedSketches"][0]
            .get("solver")
            .is_some());
        assert!(response["result"]["solvedSketches"][1]
            .get("solver")
            .is_none());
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
            response["result"]["bodies"][1]["solid"]["boundingBox"]["min"],
            json!([6.0, 0.0, 0.0])
        );
        assert_eq!(
            response["result"]["bodies"][1]["solid"]["boundingBox"]["max"],
            json!([8.0, 2.0, 3.0])
        );
    }

    #[test]
    fn shared_sketch_is_returned_once_and_drives_multiple_bodies() {
        let mut request = two_body_request();
        request["command"]["document"]["features"][1]["sketchId"] = json!("sketch-a");
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["ok"], true);
        assert_eq!(
            response["result"]["solvedSketches"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(response["result"]["bodies"][1]["sketchId"], "sketch-a");
    }

    #[test]
    fn failure_is_atomic_and_strict_unknown_fields_are_rejected() {
        let mut conflict = two_body_request();
        conflict["command"]["document"]["sketches"][0]["constraints"].as_array_mut().unwrap().push(json!({
            "type":"fixed-point","id":"fixed-conflict","point":{"entityId":"a4","point":"end"},"position":{"x":1.0,"y":0.0}
        }));
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&conflict.to_string())).unwrap();
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "solver-conflicting");
        assert!(response.get("result").is_none());

        let mut unknown = two_body_request();
        unknown["command"]["extra"] = json!(true);
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&unknown.to_string())).unwrap();
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "invalid-request");
    }

    #[test]
    fn repeated_execution_is_byte_identical() {
        let request = two_body_request().to_string();
        assert_eq!(
            process_engine_request_json(&request),
            process_engine_request_json(&request)
        );
    }
}
