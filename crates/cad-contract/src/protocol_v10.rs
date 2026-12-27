use crate::{
    BodyResultV6, CadDocumentV6, ContractError, FeatureResultV6, SketchV6, SolvedPointV9,
    SolverDiagnosticsV9,
};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V10: u32 = 10;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV10 {
    EvaluateDocument { document: CadDocumentV6 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV10 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV10,
}

pub type SolverDiagnosticsV10 = SolverDiagnosticsV9;
pub type SolvedPointV10 = SolvedPointV9;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedSketchResultV10 {
    pub sketch_id: String,
    pub solved_sketch: SketchV6,
    pub points: Vec<SolvedPointV10>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<SolverDiagnosticsV10>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV10 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV10>,
        feature_results: Vec<FeatureResultV6>,
        bodies: Vec<BodyResultV6>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV10 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV10>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV10 {
    pub fn success(request_id: String, result: EngineResultV10) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V10,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V10,
            request_id,
            ok: false,
            result: None,
            error: Some(error),
        }
    }
}
