use crate::{
    BodyResultV6, CadDocumentV3, ContractError, FeatureResultV6, SketchV3, SolverDiagnosticsV3,
};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V7: u32 = 7;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV7 {
    EvaluateDocument { document: CadDocumentV3 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV7 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV7,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedSketchResultV7 {
    pub sketch_id: String,
    pub solved_sketch: SketchV3,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<SolverDiagnosticsV3>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV7 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV7>,
        feature_results: Vec<FeatureResultV6>,
        bodies: Vec<BodyResultV6>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV7 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV7>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV7 {
    pub fn success(request_id: String, result: EngineResultV7) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V7,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V7,
            request_id,
            ok: false,
            result: None,
            error: Some(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn protocol_v7_request_is_strict_and_document_v3_only() {
        let valid = json!({"protocolVersion":7,"requestId":"v7","command":{"type":"evaluate-document","document":{"documentVersion":3,"units":"millimeter","sketches":[],"features":[]}}});
        assert!(serde_json::from_value::<EngineRequestV7>(valid.clone()).is_ok());
        let mut unknown = valid;
        unknown["command"]["extra"] = json!(true);
        assert!(serde_json::from_value::<EngineRequestV7>(unknown).is_err());
    }
}
