use crate::{CadDocumentV1, ContractError, IndexedMeshV1, SketchV1, SolidDiagnosticsV2};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V4: u32 = 4;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV4 {
    EvaluateDocument { document: CadDocumentV1 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV4 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV4,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedSketchResultV4 {
    pub sketch_id: String,
    pub solved_sketch: SketchV1,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<crate::SolverDiagnosticsV3>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BodyResultV4 {
    pub body_id: String,
    pub feature_id: String,
    pub sketch_id: String,
    pub mesh: Box<IndexedMeshV1>,
    pub solid: SolidDiagnosticsV2,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV4 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV4>,
        bodies: Vec<BodyResultV4>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV4 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV4>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV4 {
    pub fn success(request_id: String, result: EngineResultV4) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V4,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V4,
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
    fn request_is_strict_and_accepts_only_evaluate_document() {
        let valid = json!({
            "protocolVersion": 4,
            "requestId": "document-1",
            "command": {
                "type": "evaluate-document",
                "document": {
                    "documentVersion": 1,
                    "units": "millimeter",
                    "sketches": [],
                    "features": []
                }
            }
        });
        assert!(serde_json::from_value::<EngineRequestV4>(valid.clone()).is_ok());

        let mut unknown = valid.clone();
        unknown["command"]["extra"] = json!(true);
        assert!(serde_json::from_value::<EngineRequestV4>(unknown).is_err());

        let mut unsupported = valid;
        unsupported["command"]["type"] = json!("evaluate-extrude");
        assert!(serde_json::from_value::<EngineRequestV4>(unsupported).is_err());
    }
}
