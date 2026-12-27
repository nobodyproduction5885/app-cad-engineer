use crate::{CadDocumentV1, ContractError, IndexedMeshV1, SketchV1, SolidDiagnosticsV2};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V3: u32 = 3;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV3 {
    SolveSketch {
        document: CadDocumentV1,
        sketch_id: String,
    },
    SolveAndEvaluateExtrude {
        document: CadDocumentV1,
        sketch_id: String,
        feature_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV3 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV3,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SolverClassificationV3 {
    UnderConstrained,
    FullyConstrained,
    RedundantCompatible,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolverConstraintResidualV3 {
    pub constraint_id: String,
    pub residual: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolverDiagnosticsV3 {
    pub iterations: u32,
    pub point_group_count: u32,
    pub active_variable_count: u32,
    pub equation_count: u32,
    pub numerical_rank: u32,
    pub remaining_degrees_of_freedom: u32,
    pub maximum_residual: f64,
    pub per_constraint_residuals: Vec<SolverConstraintResidualV3>,
    pub classification: SolverClassificationV3,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineResultV3 {
    SketchSolved {
        sketch_id: String,
        solved_sketch: SketchV1,
        solver: SolverDiagnosticsV3,
    },
    SketchSolvedAndExtrudeEvaluated {
        sketch_id: String,
        feature_id: String,
        solved_sketch: SketchV1,
        solver: SolverDiagnosticsV3,
        mesh: Box<IndexedMeshV1>,
        solid: SolidDiagnosticsV2,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV3 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV3>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV3 {
    pub fn success(request_id: String, result: EngineResultV3) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V3,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V3,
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
    fn v3_request_types_reject_unknown_fields_and_variants() {
        let document = json!({
            "documentVersion": 1,
            "units": "millimeter",
            "sketches": [],
            "features": []
        });
        let valid = json!({
            "protocolVersion": 3,
            "requestId": "solve-1",
            "command": {
                "type": "solve-sketch",
                "document": document,
                "sketchId": "sketch-1"
            }
        });
        assert!(serde_json::from_value::<EngineRequestV3>(valid.clone()).is_ok());

        let mut unknown = valid.clone();
        unknown["command"]["extra"] = json!(true);
        assert!(serde_json::from_value::<EngineRequestV3>(unknown).is_err());

        let mut unsupported = valid;
        unsupported["command"]["type"] = json!("evaluate-extrude");
        assert!(serde_json::from_value::<EngineRequestV3>(unsupported).is_err());
    }

    #[test]
    fn v3_success_response_has_stable_wire_shape() {
        let response = EngineResponseV3::success(
            "request".to_owned(),
            EngineResultV3::SketchSolved {
                sketch_id: "sketch-1".to_owned(),
                solved_sketch: SketchV1 {
                    id: "sketch-1".to_owned(),
                    name: "Sketch".to_owned(),
                    plane: crate::PlaneV1::Xy,
                    entities: vec![],
                    constraints: vec![],
                },
                solver: SolverDiagnosticsV3 {
                    iterations: 0,
                    point_group_count: 0,
                    active_variable_count: 0,
                    equation_count: 0,
                    numerical_rank: 0,
                    remaining_degrees_of_freedom: 0,
                    maximum_residual: 0.0,
                    per_constraint_residuals: vec![],
                    classification: SolverClassificationV3::FullyConstrained,
                },
            },
        );
        let value = serde_json::to_value(response).unwrap();
        assert_eq!(value["protocolVersion"], 3);
        assert_eq!(value["result"]["type"], "sketch-solved");
        assert_eq!(value["result"]["solvedSketch"]["id"], "sketch-1");
    }
}
