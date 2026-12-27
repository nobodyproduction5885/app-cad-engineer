use crate::{CadDocumentV1, ContractError, IndexedMeshV1};
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION_V2: u32 = 2;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum EngineCommandV2 {
    EvaluateExtrude {
        document: CadDocumentV1,
        #[serde(rename = "featureId")]
        feature_id: String,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineRequestV2 {
    pub protocol_version: u32,
    pub request_id: String,
    pub command: EngineCommandV2,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BoundingBoxV2 {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolidDiagnosticsV2 {
    pub topology_vertex_count: u32,
    pub topology_edge_count: u32,
    pub face_count: u32,
    pub euler_characteristic: i32,
    pub closed: bool,
    pub manifold: bool,
    pub volume: f64,
    pub surface_area: f64,
    pub bounding_box: BoundingBoxV2,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum ExtrudeEvaluatedResultV2 {
    ExtrudeEvaluated {
        feature_id: String,
        mesh: IndexedMeshV1,
        solid: SolidDiagnosticsV2,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EngineResponseV2 {
    pub protocol_version: u32,
    pub request_id: String,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<ExtrudeEvaluatedResultV2>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ContractError>,
}

impl EngineResponseV2 {
    pub fn success(request_id: String, result: ExtrudeEvaluatedResultV2) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V2,
            request_id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(request_id: String, error: ContractError) -> Self {
        Self {
            protocol_version: PROTOCOL_VERSION_V2,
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
    use crate::{ErrorCode, IndexedMeshDiagnosticsV1, UnitV1};
    use serde_json::json;

    #[test]
    fn v2_request_and_success_response_have_stable_wire_shapes() {
        let request: EngineRequestV2 = serde_json::from_value(json!({
            "protocolVersion": 2,
            "requestId": "r",
            "command": {
                "type": "evaluate-extrude",
                "document": {
                    "documentVersion": 1,
                    "units": "millimeter",
                    "sketches": [],
                    "features": []
                },
                "featureId": "f"
            }
        }))
        .expect("request shape");
        assert_eq!(request.protocol_version, 2);

        let result = ExtrudeEvaluatedResultV2::ExtrudeEvaluated {
            feature_id: "f".to_owned(),
            mesh: IndexedMeshV1 {
                units: UnitV1::Millimeter,
                source_feature_id: "f".to_owned(),
                positions: vec![0.0; 9],
                normals: vec![0.0; 9],
                indices: vec![0, 1, 2],
                diagnostics: IndexedMeshDiagnosticsV1 {
                    vertex_count: 3,
                    triangle_count: 1,
                    boundary_edge_count: 3,
                    manifold: false,
                },
            },
            solid: SolidDiagnosticsV2 {
                topology_vertex_count: 6,
                topology_edge_count: 9,
                face_count: 5,
                euler_characteristic: 2,
                closed: true,
                manifold: true,
                volume: 1.0,
                surface_area: 2.0,
                bounding_box: BoundingBoxV2 {
                    min: [0.0, 0.0, 0.0],
                    max: [1.0, 1.0, 1.0],
                },
            },
        };
        let value =
            serde_json::to_value(EngineResponseV2::success("r".to_owned(), result)).unwrap();
        assert_eq!(value["protocolVersion"], 2);
        assert_eq!(value["result"]["type"], "extrude-evaluated");
        assert_eq!(value["result"]["featureId"], "f");
    }

    #[test]
    fn all_v2_geometry_error_codes_round_trip() {
        let codes = [
            ErrorCode::FeatureNotFound,
            ErrorCode::FeatureKindMismatch,
            ErrorCode::UnsupportedProfile,
            ErrorCode::OpenProfile,
            ErrorCode::DisconnectedProfile,
            ErrorCode::SelfIntersectingProfile,
            ErrorCode::DegenerateProfile,
            ErrorCode::TopologyInvalid,
            ErrorCode::MeshInvalid,
            ErrorCode::FeatureEvaluationFailed,
        ];
        for code in codes {
            let response = EngineResponseV2::failure(
                "error-round-trip".to_owned(),
                ContractError::new(code, "round trip"),
            );
            let encoded = serde_json::to_string(&response).unwrap();
            let decoded: EngineResponseV2 = serde_json::from_str(&encoded).unwrap();
            assert_eq!(decoded, response);
        }
    }

    #[test]
    fn v2_types_reject_unknown_fields_and_variants() {
        let extra = json!({
            "protocolVersion": 2,
            "requestId": "r",
            "command": {
                "type": "evaluate-extrude",
                "document": {
                    "documentVersion": 1,
                    "units": "millimeter",
                    "sketches": [],
                    "features": []
                },
                "featureId": "f",
                "extra": true
            }
        });
        assert!(serde_json::from_value::<EngineRequestV2>(extra).is_err());
        assert!(serde_json::from_value::<EngineRequestV2>(json!({
            "protocolVersion": 2,
            "requestId": "r",
            "command": {"type": "revolve"}
        }))
        .is_err());
    }
}
