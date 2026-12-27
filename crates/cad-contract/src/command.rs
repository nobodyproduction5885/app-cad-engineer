use crate::document::CadDocumentV1;
use crate::error::{ContractError, ErrorCode};
use crate::validation::validate_request;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const PROTOCOL_VERSION: u32 = 1;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum EngineCommandV1 {
    ValidateDocument { document: CadDocumentV1 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV1 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV1,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DocumentSummaryV1 {
    pub sketch_count: u32,
    pub entity_count: u32,
    pub constraint_count: u32,
    pub feature_count: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum DocumentValidResultV1 {
    DocumentValid { summary: DocumentSummaryV1 },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV1 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<DocumentValidResultV1>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct EngineResponseV1Wire {
    protocol_version: u32,
    request_id: String,
    ok: bool,
    result: Option<DocumentValidResultV1>,
    error: Option<ContractError>,
}

impl<'de> Deserialize<'de> for EngineResponseV1 {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let wire = EngineResponseV1Wire::deserialize(deserializer)?;
        if wire
            .error
            .as_ref()
            .is_some_and(|error| !error.code.is_protocol_v1())
        {
            return Err(serde::de::Error::custom(
                "protocol v1 responses reject protocol v2 geometry error codes",
            ));
        }
        Ok(Self {
            protocol_version: wire.protocol_version,
            request_id: wire.request_id,
            ok: wire.ok,
            result: wire.result,
            error: wire.error,
        })
    }
}

impl EngineResponseV1 {
    fn success(request_id: String, summary: DocumentSummaryV1) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            request_id,
            ok: true,
            result: Some(DocumentValidResultV1::DocumentValid { summary }),
            error: None,
        }
    }

    fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION,
            request_id,
            ok: false,
            result: None,
            error: Some(error),
        }
    }
}

/// Inspect raw document-v1 discriminants before strict typed deserialization.
///
/// Returned error paths are rooted at `root_path`.
pub fn inspect_document_v1_wire(document: &Value, root_path: &str) -> Option<ContractError> {
    if let Some(version) = document.get("documentVersion").and_then(Value::as_u64) {
        if version != 1 {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedDocumentVersion,
                    format!("Document version '{version}' is unsupported; supported version is 1."),
                )
                .at_path(format!("{root_path}.documentVersion")),
            );
        }
    }

    if let Some(sketches) = document.get("sketches").and_then(Value::as_array) {
        for (sketch_index, sketch) in sketches.iter().enumerate() {
            if let Some(plane) = sketch.get("plane").and_then(Value::as_str) {
                if plane != "xy" {
                    return Some(
                        ContractError::new(
                            ErrorCode::UnsupportedPlane,
                            format!(
                                "Sketch plane '{plane}' is unsupported; v1 supports only 'xy'."
                            ),
                        )
                        .at_path(format!("{root_path}.sketches[{sketch_index}].plane")),
                    );
                }
            }

            if let Some(entities) = sketch.get("entities").and_then(Value::as_array) {
                for (entity_index, entity) in entities.iter().enumerate() {
                    if let Some(entity_type) = entity.get("type").and_then(Value::as_str) {
                        if !matches!(entity_type, "line" | "circle" | "arc") {
                            return Some(
                                ContractError::new(
                                    ErrorCode::UnsupportedEntity,
                                    format!("Entity type '{entity_type}' is unsupported."),
                                )
                                .at_path(format!(
                                    "{root_path}.sketches[{sketch_index}].entities[{entity_index}].type"
                                )),
                            );
                        }
                    }
                }
            }

            if let Some(constraints) = sketch.get("constraints").and_then(Value::as_array) {
                for (constraint_index, constraint) in constraints.iter().enumerate() {
                    if let Some(constraint_type) = constraint.get("type").and_then(Value::as_str) {
                        if !matches!(constraint_type, "distance" | "fixed-point") {
                            return Some(
                                ContractError::new(
                                    ErrorCode::UnsupportedConstraint,
                                    format!(
                                        "Constraint type '{constraint_type}' is unsupported."
                                    ),
                                )
                                .at_path(format!(
                                    "{root_path}.sketches[{sketch_index}].constraints[{constraint_index}].type"
                                )),
                            );
                        }
                    }
                }
            }
        }
    }

    if let Some(features) = document.get("features").and_then(Value::as_array) {
        for (feature_index, feature) in features.iter().enumerate() {
            if let Some(feature_type) = feature.get("type").and_then(Value::as_str) {
                if feature_type != "extrude" {
                    return Some(
                        ContractError::new(
                            ErrorCode::UnsupportedFeature,
                            format!("Feature type '{feature_type}' is unsupported."),
                        )
                        .at_path(format!("{root_path}.features[{feature_index}].type")),
                    );
                }
            }
        }
    }

    None
}

fn inspect_unsupported_variants(value: &Value) -> Option<ContractError> {
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if let Some(protocol) = protocol {
        if protocol != u64::from(PROTOCOL_VERSION) {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedProtocolVersion,
                    format!(
                        "Protocol version '{protocol}' is unsupported; supported version is 1."
                    ),
                )
                .at_path("$.protocolVersion"),
            );
        }
    }

    let command = value.get("command")?;
    if let Some(command_type) = command.get("type").and_then(Value::as_str) {
        if command_type != "validate-document" {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedCommand,
                    format!("Command '{command_type}' is unsupported."),
                )
                .at_path("$.command.type"),
            );
        }
    }

    let document = command.get("document")?;
    inspect_document_v1_wire(document, "$.command.document")
}

fn request_id_from_value(value: &Value) -> String {
    value
        .get("requestId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn json_path(path: &serde_path_to_error::Path) -> String {
    let path = path.to_string();
    if path.is_empty() || path == "." {
        "$".to_owned()
    } else {
        format!("$.{path}")
    }
}

fn deserialize_request(value: Value) -> Result<EngineRequestV1, ContractError> {
    let serialized = serde_json::to_string(&value).map_err(|error| {
        ContractError::new(
            ErrorCode::SerializationFailure,
            format!("Failed to normalize request JSON: {error}"),
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(&serialized);
    serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        let path = json_path(error.path());
        let code = if path.ends_with(".id") || path.ends_with(".requestId") {
            ErrorCode::InvalidId
        } else if path.ends_with(".point") {
            ErrorCode::InvalidReference
        } else if [
            ".x",
            ".y",
            ".radius",
            ".startAngle",
            ".endAngle",
            ".value",
            ".distance",
        ]
        .iter()
        .any(|suffix| path.ends_with(suffix))
        {
            ErrorCode::InvalidNumber
        } else {
            ErrorCode::InvalidRequest
        };
        ContractError::new(code, format!("Request does not match protocol v1: {error}"))
            .at_path(path)
    })
}

fn summary(document: &CadDocumentV1) -> Result<DocumentSummaryV1, ContractError> {
    let count = |value: usize, label: &str| {
        u32::try_from(value).map_err(|_| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Document {label} exceeds the protocol u32 count range."),
            )
            .at_path("$.command.document")
        })
    };
    let entity_count = document.sketches.iter().try_fold(0usize, |total, sketch| {
        total.checked_add(sketch.entities.len()).ok_or_else(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Document entity count overflowed the platform size.",
            )
            .at_path("$.command.document.sketches")
        })
    })?;
    let constraint_count = document.sketches.iter().try_fold(0usize, |total, sketch| {
        total.checked_add(sketch.constraints.len()).ok_or_else(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Document constraint count overflowed the platform size.",
            )
            .at_path("$.command.document.sketches")
        })
    })?;
    Ok(DocumentSummaryV1 {
        sketch_count: count(document.sketches.len(), "sketch count")?,
        entity_count: count(entity_count, "entity count")?,
        constraint_count: count(constraint_count, "constraint count")?,
        feature_count: count(document.features.len(), "feature count")?,
    })
}

fn serialize_response(response: &EngineResponseV1) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":1,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

pub fn process_engine_request_json(input: &str) -> String {
    let value: Value = match serde_json::from_str(input) {
        Ok(value) => value,
        Err(error) => {
            return serialize_response(&EngineResponseV1::failure(
                String::new(),
                ContractError::new(
                    ErrorCode::InvalidJson,
                    format!("Request is not valid JSON: {error}"),
                )
                .at_path("$"),
            ));
        }
    };

    let request_id = request_id_from_value(&value);
    if let Some(error) = inspect_unsupported_variants(&value) {
        return serialize_response(&EngineResponseV1::failure(request_id, error));
    }

    let request = match deserialize_request(value) {
        Ok(request) => request,
        Err(error) => {
            return serialize_response(&EngineResponseV1::failure(request_id, error));
        }
    };

    if let Err(error) = validate_request(&request) {
        return serialize_response(&EngineResponseV1::failure(
            request.request_id.clone(),
            error,
        ));
    }

    match request.command {
        EngineCommandV1::ValidateDocument { document } => match summary(&document) {
            Ok(summary) => {
                serialize_response(&EngineResponseV1::success(request.request_id, summary))
            }
            Err(error) => serialize_response(&EngineResponseV1::failure(request.request_id, error)),
        },
    }
}
