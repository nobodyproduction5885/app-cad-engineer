use crate::{evaluate_line_extrude, solver_adapter::solve_document_sketch};
use cad_contract::{
    inspect_document_v1_wire, CadDocumentV1, ContractError, EngineCommandV3, EngineRequestV3,
    EngineResponseV3, EngineResultV3, ErrorCode, FeatureV1, PROTOCOL_VERSION_V3,
};
use serde_json::Value;

fn request_id(value: &Value) -> String {
    value
        .get("requestId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn serialize_v3(response: &EngineResponseV3) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":3,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize_v3(&EngineResponseV3::failure(request_id, error))
}

fn json_path(path: &serde_path_to_error::Path) -> String {
    let path = path.to_string();
    if path.is_empty() || path == "." {
        "$".to_owned()
    } else {
        format!("$.{path}")
    }
}

fn invalid_protocol_type() -> ContractError {
    ContractError::new(
        ErrorCode::InvalidRequest,
        "Protocol v3 requests must provide protocolVersion as a JSON integer.",
    )
    .at_path("$.protocolVersion")
}

fn invalid_command_type() -> ContractError {
    ContractError::new(
        ErrorCode::InvalidRequest,
        "Protocol v3 requests must provide command.type as a string.",
    )
    .at_path("$.command.type")
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let Some(protocol) = value.get("protocolVersion") else {
        return Some(invalid_protocol_type());
    };
    let Some(protocol) = protocol.as_number() else {
        return Some(invalid_protocol_type());
    };
    if !protocol.is_i64() && !protocol.is_u64() {
        return Some(invalid_protocol_type());
    }
    if protocol.as_u64() != Some(PROTOCOL_VERSION_V3 as u64) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedProtocolVersion,
                format!("Protocol version '{protocol}' is unsupported; expected version 3."),
            )
            .at_path("$.protocolVersion"),
        );
    }

    let command = value.get("command")?;
    match command.get("type") {
        Some(Value::String(command_type))
            if !matches!(
                command_type.as_str(),
                "solve-sketch" | "solve-and-evaluate-extrude"
            ) =>
        {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedCommand,
                    format!("Command '{command_type}' is unsupported by protocol v3."),
                )
                .at_path("$.command.type"),
            );
        }
        Some(Value::String(_)) => {}
        Some(_) | None => return Some(invalid_command_type()),
    }
    let document = command.get("document")?;
    inspect_document_v1_wire(document, "$.command.document")
}

fn deserialize(value: Value) -> Result<EngineRequestV3, ContractError> {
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
            format!("Request does not match protocol v3: {error}"),
        )
        .at_path(json_path(error.path()))
    })
}

fn validate_id(id: &str, path: &str, label: &str) -> Result<(), ContractError> {
    if id.is_empty() || id.trim() != id {
        return Err(ContractError::new(
            ErrorCode::InvalidId,
            format!("{label} IDs must be non-empty without surrounding whitespace."),
        )
        .at_path(path));
    }
    Ok(())
}

fn solved_document(
    document: &CadDocumentV1,
    solved_sketch: &cad_contract::SketchV1,
) -> CadDocumentV1 {
    let mut solved_document = document.clone();
    let sketch_index = solved_document
        .sketches
        .iter()
        .position(|sketch| sketch.id == solved_sketch.id)
        .expect("the solved sketch came from this validated document");
    solved_document.sketches[sketch_index] = solved_sketch.clone();
    solved_document
}

fn process(request: EngineRequestV3) -> String {
    if request.protocol_version != PROTOCOL_VERSION_V3 {
        return failure(
            request.request_id,
            ContractError::new(
                ErrorCode::UnsupportedProtocolVersion,
                "Protocol v3 requests must set protocolVersion to 3.",
            )
            .at_path("$.protocolVersion"),
        );
    }
    if let Err(error) = validate_id(&request.request_id, "$.requestId", "Request") {
        return failure(request.request_id, error);
    }

    match request.command {
        EngineCommandV3::SolveSketch {
            document,
            sketch_id,
        } => {
            if let Err(error) = validate_id(&sketch_id, "$.command.sketchId", "Sketch") {
                return failure(request.request_id, error);
            }
            match solve_document_sketch(&document, &sketch_id) {
                Ok((solved_sketch, solver)) => serialize_v3(&EngineResponseV3::success(
                    request.request_id,
                    EngineResultV3::SketchSolved {
                        sketch_id,
                        solved_sketch,
                        solver,
                    },
                )),
                Err(error) => failure(request.request_id, error),
            }
        }
        EngineCommandV3::SolveAndEvaluateExtrude {
            document,
            sketch_id,
            feature_id,
        } => {
            if let Err(error) = validate_id(&sketch_id, "$.command.sketchId", "Sketch") {
                return failure(request.request_id, error);
            }
            if let Err(error) = validate_id(&feature_id, "$.command.featureId", "Feature") {
                return failure(request.request_id, error);
            }
            let (solved_sketch, solver) = match solve_document_sketch(&document, &sketch_id) {
                Ok(output) => output,
                Err(error) => return failure(request.request_id, error),
            };
            let solved_document = solved_document(&document, &solved_sketch);
            let Some((feature_index, feature)) = solved_document
                .features
                .iter()
                .enumerate()
                .find(|(_, feature)| feature.id() == feature_id)
            else {
                return failure(
                    request.request_id,
                    ContractError::new(
                        ErrorCode::FeatureNotFound,
                        format!("Feature '{feature_id}' was not found."),
                    )
                    .at_path("$.command.featureId")
                    .with_reference(feature_id),
                );
            };
            let FeatureV1::Extrude(extrude) = feature;
            if extrude.sketch_id != sketch_id {
                return failure(
                    request.request_id,
                    ContractError::new(
                        ErrorCode::InvalidReference,
                        format!(
                            "Feature '{}' references sketch '{}', not requested sketch '{}'.",
                            extrude.id, extrude.sketch_id, sketch_id
                        ),
                    )
                    .at_path(format!(
                        "$.command.document.features[{feature_index}].sketchId"
                    ))
                    .with_reference(&extrude.sketch_id),
                );
            }
            let sketch_index = solved_document
                .sketches
                .iter()
                .position(|sketch| sketch.id == sketch_id)
                .expect("solve_document_sketch found this sketch");
            let (mesh, solid) = match evaluate_line_extrude(
                &solved_document.sketches[sketch_index],
                sketch_index,
                extrude,
                feature_index,
            ) {
                Ok(output) => output,
                Err(error) => return failure(request.request_id, error),
            };
            serialize_v3(&EngineResponseV3::success(
                request.request_id,
                EngineResultV3::SketchSolvedAndExtrudeEvaluated {
                    sketch_id,
                    feature_id,
                    solved_sketch,
                    solver,
                    mesh: Box::new(mesh),
                    solid,
                },
            ))
        }
    }
}

pub(crate) fn process_v3_value(value: Value) -> String {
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

    fn rectangle_request(command_type: &str, constraints: Value) -> Value {
        let mut command = json!({
            "type": command_type,
            "sketchId": "sketch-1",
            "document": {
                "documentVersion": 1,
                "units": "millimeter",
                "sketches": [{
                    "id": "sketch-1",
                    "name": "Profile",
                    "plane": "xy",
                    "entities": [
                        {"type":"line","id":"line-1","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}},
                        {"type":"line","id":"line-2","start":{"x":4.0,"y":0.0},"end":{"x":4.0,"y":3.0}},
                        {"type":"line","id":"line-3","start":{"x":4.0,"y":3.0},"end":{"x":0.0,"y":3.0}},
                        {"type":"line","id":"line-4","start":{"x":0.0,"y":3.0},"end":{"x":0.0,"y":0.0}}
                    ],
                    "constraints": constraints
                }],
                "features": [{
                    "type": "extrude",
                    "id": "extrude-1",
                    "name": "Extrude",
                    "sketchId": "sketch-1",
                    "distance": 2.0
                }]
            }
        });
        if command_type == "solve-and-evaluate-extrude" {
            command["featureId"] = json!("extrude-1");
        }
        json!({"protocolVersion":3,"requestId":"request-1","command":command})
    }

    fn baseline_constraints() -> Value {
        json!([
            {
                "type":"fixed-point",
                "id":"constraint-1",
                "point":{"entityId":"line-1","point":"start"},
                "position":{"x":0.0,"y":0.0}
            },
            {
                "type":"distance",
                "id":"constraint-2",
                "first":{"entityId":"line-1","point":"start"},
                "second":{"entityId":"line-1","point":"end"},
                "value":4.0
            }
        ])
    }

    #[test]
    fn solve_only_preserves_ids_order_constraints_and_shared_endpoint_bits() {
        let request = rectangle_request("solve-sketch", baseline_constraints());
        let first = process_engine_request_json(&request.to_string());
        let second = process_engine_request_json(&request.to_string());
        assert_eq!(first, second);
        let response: Value = serde_json::from_str(&first).unwrap();
        assert_eq!(response["protocolVersion"], 3);
        assert_eq!(response["result"]["type"], "sketch-solved");
        assert_eq!(response["result"]["sketchId"], "sketch-1");
        assert_eq!(
            response["result"]["solvedSketch"]["entities"][0]["id"],
            "line-1"
        );
        assert_eq!(
            response["result"]["solvedSketch"]["constraints"],
            baseline_constraints()
        );
        assert_eq!(response["result"]["solver"]["pointGroupCount"], 4);
        assert_eq!(response["result"]["solver"]["equationCount"], 3);
        assert_eq!(response["result"]["solver"]["numericalRank"], 3);
        assert_eq!(response["result"]["solver"]["remainingDegreesOfFreedom"], 5);
        assert_eq!(
            response["result"]["solver"]["classification"],
            "under-constrained"
        );
        assert_eq!(
            response["result"]["solvedSketch"]["entities"][0]["end"],
            response["result"]["solvedSketch"]["entities"][1]["start"]
        );
    }

    #[test]
    fn combined_solve_and_extrude_returns_quantitative_geometry() {
        let request = rectangle_request("solve-and-evaluate-extrude", baseline_constraints());
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["ok"], true);
        assert_eq!(
            response["result"]["type"],
            "sketch-solved-and-extrude-evaluated"
        );
        assert_eq!(response["result"]["solid"]["volume"], 24.0);
        assert_eq!(response["result"]["solid"]["surfaceArea"], 52.0);
        assert_eq!(response["result"]["solid"]["topologyVertexCount"], 8);
        assert_eq!(response["result"]["solid"]["topologyEdgeCount"], 12);
        assert_eq!(response["result"]["solid"]["faceCount"], 6);
        assert_eq!(
            response["result"]["mesh"]["diagnostics"]["triangleCount"],
            12
        );
        assert_eq!(
            response["result"]["solid"]["boundingBox"],
            json!({"min":[0.0,0.0,0.0],"max":[4.0,3.0,2.0]})
        );
    }

    #[test]
    fn strict_unknown_fields_and_unsupported_point_roles_are_structured() {
        let mut unknown = rectangle_request("solve-sketch", baseline_constraints());
        unknown["command"]["extra"] = json!(true);
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&unknown.to_string())).unwrap();
        assert_eq!(response["error"]["code"], "invalid-request");
        assert!(response["error"]["path"]
            .as_str()
            .unwrap()
            .contains("command"));

        let unsupported = json!([{
            "type":"fixed-point",
            "id":"constraint-arc",
            "point":{"entityId":"arc-1","point":"start"},
            "position":{"x":0.0,"y":0.0}
        }]);
        let mut request = rectangle_request("solve-sketch", unsupported);
        request["command"]["document"]["sketches"][0]["entities"] = json!([{
            "type":"arc","id":"arc-1","center":{"x":0.0,"y":0.0},
            "radius":2.0,"startAngle":0.0,"endAngle":1.0
        }]);
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["error"]["code"], "solver-unsupported-reference");
        assert_eq!(response["error"]["referenceId"], "arc-1");
        assert_eq!(
            response["error"]["path"],
            "$.command.document.sketches[0].constraints[0].point"
        );
    }

    #[test]
    fn conflict_has_no_partial_solved_result() {
        let constraints = json!([
            {
                "type":"fixed-point","id":"fixed-a",
                "point":{"entityId":"line-1","point":"start"},
                "position":{"x":0.0,"y":0.0}
            },
            {
                "type":"fixed-point","id":"fixed-b",
                "point":{"entityId":"line-4","point":"end"},
                "position":{"x":1.0,"y":0.0}
            }
        ]);
        let request = rectangle_request("solve-sketch", constraints);
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "solver-conflicting");
        assert!(response.get("result").is_none());
    }
}
