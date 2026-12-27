use crate::{
    CadDocumentV2, ContractError, ExtrudeOperationV2, IndexedMeshV1, ProfileDiagnosticsV5,
    RegionSolidDiagnosticsV5, SketchV1, SolverDiagnosticsV3, TessellationDiagnosticsV5,
};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V6: u32 = 6;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV6 {
    EvaluateDocument { document: CadDocumentV2 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV6 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV6,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedSketchResultV6 {
    pub sketch_id: String,
    pub solved_sketch: SketchV1,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<SolverDiagnosticsV3>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FeatureEffectV6 {
    Created,
    Modified,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FeatureResultV6 {
    pub feature_id: String,
    pub operation: ExtrudeOperationV2,
    pub body_id: String,
    pub effect: FeatureEffectV6,
    pub history_position: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BodyResultV6 {
    pub body_id: String,
    pub seed_feature_id: String,
    pub last_feature_id: String,
    pub applied_feature_ids: Vec<String>,
    pub source_sketch_ids: Vec<String>,
    pub profile: ProfileDiagnosticsV5,
    pub solid: RegionSolidDiagnosticsV5,
    pub tessellation: TessellationDiagnosticsV5,
    pub mesh: Box<IndexedMeshV1>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV6 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV6>,
        feature_results: Vec<FeatureResultV6>,
        bodies: Vec<BodyResultV6>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV6 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV6>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV6 {
    pub fn success(request_id: String, result: EngineResultV6) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V6,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V6,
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
    fn protocol_v6_request_is_independently_strict() {
        let valid = json!({"protocolVersion":6,"requestId":"v6","command":{"type":"evaluate-document","document":{"documentVersion":2,"units":"millimeter","sketches":[],"features":[]}}});
        assert!(serde_json::from_value::<EngineRequestV6>(valid.clone()).is_ok());
        let mut unknown = valid;
        unknown["command"]["extra"] = json!(true);
        assert!(serde_json::from_value::<EngineRequestV6>(unknown).is_err());
    }
}
