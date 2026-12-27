use crate::{
    BodyResultV6, CadDocumentV5, ContractError, FeatureResultV6, SketchV5, SolverClassificationV3,
    SolverConstraintResidualV3,
};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V9: u32 = 9;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV9 {
    EvaluateDocument { document: CadDocumentV5 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV9 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV9,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolverDiagnosticsV9 {
    pub point_handle_count: u32,
    pub topology_constraint_count: u32,
    pub intrinsic_equation_count: u32,
    pub user_equation_count: u32,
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
pub struct SolvedSketchResultV9 {
    pub sketch_id: String,
    pub solved_sketch: SketchV5,
    pub points: Vec<SolvedPointV9>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<SolverDiagnosticsV9>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV9 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV9>,
        feature_results: Vec<FeatureResultV6>,
        bodies: Vec<BodyResultV6>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV9 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV9>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV9 {
    pub fn success(request_id: String, result: EngineResultV9) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V9,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V9,
            request_id,
            ok: false,
            result: None,
            error: Some(error),
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedPointV9 {
    pub entity_id: String,
    pub point: crate::EntityPointV1,
    pub position: crate::Point2V1,
}
