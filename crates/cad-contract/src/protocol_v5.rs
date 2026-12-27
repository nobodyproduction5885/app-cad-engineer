use crate::{BoundingBoxV2, CadDocumentV1, ContractError, IndexedMeshV1, SketchV1};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V5: u32 = 5;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum EngineCommandV5 {
    EvaluateDocument { document: CadDocumentV1 },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV5 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV5,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolvedSketchResultV5 {
    pub sketch_id: String,
    pub solved_sketch: SketchV1,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub solver: Option<crate::SolverDiagnosticsV3>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProfileDiagnosticsV5 {
    pub area: f64,
    pub outer_perimeter: f64,
    pub inner_perimeter: f64,
    pub total_perimeter: f64,
    pub bounding_box: ProfileBoundingBoxV5,
    pub loop_count: u32,
    pub hole_count: u32,
    pub analytic_edge_count: u32,
    pub line_edge_count: u32,
    pub arc_edge_count: u32,
    pub full_circle_count: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProfileBoundingBoxV5 {
    pub min: [f64; 2],
    pub max: [f64; 2],
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TessellationDiagnosticsV5 {
    pub chordal_tolerance_mm: f64,
    pub maximum_angular_step_radians: f64,
    pub tessellated_vertex_count: u32,
    pub triangle_count: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RegionSolidDiagnosticsV5 {
    pub volume: f64,
    pub surface_area: f64,
    pub bounding_box: BoundingBoxV2,
    pub cap_face_count: u32,
    pub side_face_count: u32,
    pub face_count: u32,
    pub boundary_euler_characteristic: i32,
    pub closed: bool,
    pub manifold: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BodyResultV5 {
    pub body_id: String,
    pub feature_id: String,
    pub sketch_id: String,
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
pub enum EngineResultV5 {
    DocumentEvaluated {
        solved_sketches: Vec<SolvedSketchResultV5>,
        bodies: Vec<BodyResultV5>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV5 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<EngineResultV5>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV5 {
    pub fn success(request_id: String, result: EngineResultV5) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V5,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V5,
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
    fn protocol_v5_request_is_independently_strict() {
        let valid = json!({"protocolVersion":5,"requestId":"v5-1","command":{"type":"evaluate-document","document":{"documentVersion":1,"units":"millimeter","sketches":[],"features":[]}}});
        assert!(serde_json::from_value::<EngineRequestV5>(valid.clone()).is_ok());
        let mut unknown = valid.clone();
        unknown["command"]["extra"] = json!(true);
        assert!(serde_json::from_value::<EngineRequestV5>(unknown).is_err());
        let mut wrong = valid;
        wrong["protocolVersion"] = json!(4);
        let parsed = serde_json::from_value::<EngineRequestV5>(wrong).unwrap();
        assert_eq!(parsed.protocol_version, 4);
    }
}
