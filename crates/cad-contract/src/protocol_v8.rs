use crate::{
    BodyResultV6, CadDocumentV4, ContractError, FeatureResultV6, SketchV4, SolverClassificationV3,
    SolverConstraintResidualV3,
};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V8: u32 = 8;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV8 {
    EvaluateDocument { document: CadDocumentV4 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV8 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV8,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolverDiagnosticsV8 {
    pub iterations: u32,
    pub point_group_count: u32,
    pub scalar_group_count: u32,
    pub active_variable_count: u32,
    pub equation_count: u32,
    pub numerical_rank: u32,
    pub remaining_degrees_of_freedom: u32,
    pub maximum_residual: f64,
    pub per_constraint_residuals: Vec<SolverConstraintResidualV3>,
    pub classification: SolverClassificationV3,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedSketchResultV8 {
    pub sketch_id: String,
    pub solved_sketch: SketchV4,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<SolverDiagnosticsV8>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV8 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV8>,
        feature_results: Vec<FeatureResultV6>,
        bodies: Vec<BodyResultV6>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV8 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV8 {
    pub fn success(request_id: String, result: EngineResultV8) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V8,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V8,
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
    fn protocol_v8_request_is_strict_and_document_v4_only() {
        let valid = json!({"protocolVersion":8,"requestId":"v8","command":{"type":"evaluate-document","document":{"documentVersion":4,"units":"millimeter","sketches":[],"features":[]}}});
        assert!(serde_json::from_value::<EngineRequestV8>(valid.clone()).is_ok());
        let mut unknown = valid;
        unknown["command"]["extra"] = json!(true);
        assert!(serde_json::from_value::<EngineRequestV8>(unknown).is_err());
    }
}
