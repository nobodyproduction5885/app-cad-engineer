//! Application-level native and WebAssembly CAD engine processor.

mod protocol_v10_engine;
mod protocol_v3_engine;
mod protocol_v4_engine;
mod protocol_v5_engine;
mod protocol_v6_engine;
mod protocol_v7_engine;
mod protocol_v8_engine;
mod protocol_v9_engine;
mod solver_adapter;
mod solver_adapter_v10;
mod solver_adapter_v9;

use cad_contract::{
    inspect_document_v1_wire, process_engine_request_json as process_v1_request, validate_document,
    BoundingBoxV2, ContractError, EngineCommandV2, EngineRequestV2, EngineResponseV2, ErrorCode,
    ExtrudeEvaluatedResultV2, ExtrudeFeatureV1, FeatureV1, IndexedMeshDiagnosticsV1, IndexedMeshV1,
    ProfileBoundingBoxV5, ProfileDiagnosticsV5, RegionSolidDiagnosticsV5, SketchEntityV1, SketchV1,
    SolidDiagnosticsV2, TessellationDiagnosticsV5, UnitV1,
};
use geometry_kernel::extrusion::{
    assemble_polygon_profile, extrude_polygon, ExtrusionError, LinearExtrusionInput,
};
use geometry_kernel::profile_region::{
    assemble_profile_region, extrude_profile_region, ProfileRegionError, ProfileRegionErrorKind,
    ProfileSourceEdge2,
};
use serde_json::Value;
use wasm_bindgen::prelude::*;

fn request_id(value: &Value) -> String {
    value
        .get("requestId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn serialize_v2(response: &EngineResponseV2) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":2,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn v2_failure(request_id: String, error: ContractError) -> String {
    serialize_v2(&EngineResponseV2::failure(request_id, error))
}

fn prefixed_document_error(mut error: ContractError) -> ContractError {
    error.path = error
        .path
        .map(|path| path.replacen('$', "$.command.document", 1));
    error
}

fn json_path(path: &serde_path_to_error::Path) -> String {
    let path = path.to_string();
    if path.is_empty() || path == "." {
        "$".to_owned()
    } else {
        format!("$.{path}")
    }
}

fn invalid_v2_protocol_type() -> ContractError {
    ContractError::new(
        ErrorCode::InvalidRequest,
        "Protocol v2 requests must provide protocolVersion as a JSON integer.",
    )
    .at_path("$.protocolVersion")
}

fn invalid_v2_command_type() -> ContractError {
    ContractError::new(
        ErrorCode::InvalidRequest,
        "Protocol v2 requests must provide command.type as a string.",
    )
    .at_path("$.command.type")
}

fn selected_feature_wire_error(command: &Value, error: ContractError) -> ContractError {
    if error.code != ErrorCode::UnsupportedFeature {
        return error;
    }
    let Some(feature_id) = command.get("featureId").and_then(Value::as_str) else {
        return error;
    };
    let Some(features) = command
        .get("document")
        .and_then(|document| document.get("features"))
        .and_then(Value::as_array)
    else {
        return error;
    };
    for (index, feature) in features.iter().enumerate() {
        let path = format!("$.command.document.features[{index}].type");
        if error.path.as_deref() != Some(path.as_str())
            || feature.get("id").and_then(Value::as_str) != Some(feature_id)
        {
            continue;
        }
        let Some(kind) = feature.get("type").and_then(Value::as_str) else {
            return error;
        };
        if kind == "extrude" {
            return error;
        }
        return ContractError::new(
            ErrorCode::FeatureKindMismatch,
            format!("Feature '{feature_id}' has kind '{kind}', expected 'extrude'."),
        )
        .at_path(path)
        .with_reference(feature_id);
    }
    error
}

fn inspect_v2_wire(value: &Value) -> Option<ContractError> {
    let Some(protocol) = value.get("protocolVersion") else {
        return Some(invalid_v2_protocol_type());
    };
    let Some(protocol) = protocol.as_number() else {
        return Some(invalid_v2_protocol_type());
    };
    if !protocol.is_i64() && !protocol.is_u64() {
        return Some(invalid_v2_protocol_type());
    }
    if protocol.as_u64() != Some(2) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedProtocolVersion,
                format!("Protocol version '{protocol}' is unsupported; expected version 2."),
            )
            .at_path("$.protocolVersion"),
        );
    }

    let command = value.get("command")?;
    match command.get("type") {
        Some(Value::String(command_type)) if command_type != "evaluate-extrude" => {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedCommand,
                    format!("Command '{command_type}' is unsupported by protocol v2."),
                )
                .at_path("$.command.type"),
            );
        }
        Some(Value::String(_)) => {}
        Some(_) | None => return Some(invalid_v2_command_type()),
    }
    let document = command.get("document")?;
    if let Some(error) = inspect_document_v1_wire(document, "$.command.document") {
        return Some(selected_feature_wire_error(command, error));
    }
    None
}

fn deserialize_v2(value: Value) -> Result<EngineRequestV2, ContractError> {
    let serialized = serde_json::to_string(&value).map_err(|error| {
        ContractError::new(
            ErrorCode::SerializationFailure,
            format!("Failed to normalize request JSON: {error}"),
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(&serialized);
    serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        ContractError::new(
            ErrorCode::InvalidRequest,
            format!("Request does not match protocol v2: {error}"),
        )
        .at_path(json_path(error.path()))
    })
}

fn geometry_error(error: ExtrusionError, path: &str, reference: &str) -> ContractError {
    let code = match error {
        ExtrusionError::OpenProfile(_) => ErrorCode::OpenProfile,
        ExtrusionError::DisconnectedProfile(_) => ErrorCode::DisconnectedProfile,
        ExtrusionError::SelfIntersectingProfile(_) => ErrorCode::SelfIntersectingProfile,
        ExtrusionError::DegenerateProfile(_) => ErrorCode::DegenerateProfile,
        ExtrusionError::TopologyInvalid(_) => ErrorCode::TopologyInvalid,
        ExtrusionError::MeshInvalid(_) => ErrorCode::MeshInvalid,
        ExtrusionError::FeatureEvaluationFailed(_) => ErrorCode::FeatureEvaluationFailed,
    };
    ContractError::new(code, error.to_string())
        .at_path(path)
        .with_reference(reference)
}

pub(crate) fn evaluate_line_extrude(
    sketch: &SketchV1,
    sketch_index: usize,
    extrude: &ExtrudeFeatureV1,
    feature_index: usize,
) -> Result<(IndexedMeshV1, SolidDiagnosticsV2), ContractError> {
    let mut segments = Vec::with_capacity(sketch.entities.len());
    for (entity_index, entity) in sketch.entities.iter().enumerate() {
        match entity {
            SketchEntityV1::Line(line) => {
                segments.push([[line.start.x, line.start.y], [line.end.x, line.end.y]]);
            }
            SketchEntityV1::Circle(circle) => {
                return Err(ContractError::new(
                    ErrorCode::UnsupportedProfile,
                    "Protocol extrusion supports line entities only.",
                )
                .at_path(format!(
                    "$.command.document.sketches[{sketch_index}].entities[{entity_index}].type"
                ))
                .with_reference(&circle.id));
            }
            SketchEntityV1::Arc(arc) => {
                return Err(ContractError::new(
                    ErrorCode::UnsupportedProfile,
                    "Protocol extrusion supports line entities only.",
                )
                .at_path(format!(
                    "$.command.document.sketches[{sketch_index}].entities[{entity_index}].type"
                ))
                .with_reference(&arc.id));
            }
        }
    }

    let profile_path = format!("$.command.document.sketches[{sketch_index}].entities");
    let profile = assemble_polygon_profile(&segments)
        .map_err(|error| geometry_error(error, &profile_path, &sketch.id))?;
    let output = extrude_polygon(&LinearExtrusionInput {
        profile,
        distance: extrude.distance,
    })
    .map_err(|error| {
        geometry_error(
            error,
            &format!("$.command.document.features[{feature_index}]"),
            &extrude.id,
        )
    })?;
    let feature_path = format!("$.command.document.features[{feature_index}]");
    let count = |value: usize, label: &str| {
        u32::try_from(value).map_err(|_| {
            ContractError::new(
                ErrorCode::MeshInvalid,
                format!("{label} exceeds the protocol u32 count range."),
            )
            .at_path(&feature_path)
            .with_reference(&extrude.id)
        })
    };
    let topology_vertex_count = count(output.solid.vertices.len(), "Topology vertex count")?;
    let topology_edge_count = count(output.solid.edges.len(), "Topology edge count")?;
    let face_count = count(output.solid.faces.len(), "Face count")?;
    let euler_value = i64::from(topology_vertex_count)
        .checked_sub(i64::from(topology_edge_count))
        .and_then(|value| value.checked_add(i64::from(face_count)))
        .ok_or_else(|| {
            ContractError::new(
                ErrorCode::TopologyInvalid,
                "Euler characteristic overflowed.",
            )
            .at_path(&feature_path)
            .with_reference(&extrude.id)
        })?;
    let euler_characteristic = i32::try_from(euler_value).map_err(|_| {
        ContractError::new(
            ErrorCode::TopologyInvalid,
            "Euler characteristic exceeds the protocol i32 range.",
        )
        .at_path(&feature_path)
        .with_reference(&extrude.id)
    })?;
    let render_vertex_count = count(output.mesh.positions.len() / 3, "Render vertex count")?;
    let render_triangle_count = count(output.mesh.indices.len() / 3, "Render triangle count")?;
    let boundary_edge_count = count(output.mesh.boundary_edge_count, "Boundary-edge count")?;
    let mesh = IndexedMeshV1 {
        units: UnitV1::Millimeter,
        source_feature_id: extrude.id.clone(),
        positions: output.mesh.positions,
        normals: output.mesh.normals,
        indices: output.mesh.indices,
        diagnostics: IndexedMeshDiagnosticsV1 {
            vertex_count: render_vertex_count,
            triangle_count: render_triangle_count,
            boundary_edge_count,
            manifold: output.mesh.manifold,
        },
    };
    let solid = SolidDiagnosticsV2 {
        topology_vertex_count,
        topology_edge_count,
        face_count,
        euler_characteristic,
        closed: true,
        manifold: true,
        volume: output.metrics.volume,
        surface_area: output.metrics.surface_area,
        bounding_box: BoundingBoxV2 {
            min: output.metrics.bounding_box_min,
            max: output.metrics.bounding_box_max,
        },
    };
    Ok((mesh, solid))
}

pub(crate) fn profile_region_error(
    error: ProfileRegionError,
    sketch: &SketchV1,
    sketch_index: usize,
) -> ContractError {
    let code = match error.kind {
        ProfileRegionErrorKind::UnsupportedProfileRegion => ErrorCode::UnsupportedProfileRegion,
        ProfileRegionErrorKind::OpenProfile => ErrorCode::OpenProfile,
        ProfileRegionErrorKind::MultipleOuterRegions => ErrorCode::MultipleOuterRegions,
        ProfileRegionErrorKind::InvalidHole => ErrorCode::InvalidHole,
        ProfileRegionErrorKind::IntersectingProfile => ErrorCode::IntersectingProfile,
        ProfileRegionErrorKind::AmbiguousCurveConnectivity => ErrorCode::AmbiguousCurveConnectivity,
        ProfileRegionErrorKind::CurveTessellationFailed => ErrorCode::CurveTessellationFailed,
        ProfileRegionErrorKind::TopologyInvalid => ErrorCode::TopologyInvalid,
        ProfileRegionErrorKind::MeshInvalid => ErrorCode::MeshInvalid,
    };
    let reference = error.reference_id.unwrap_or_else(|| sketch.id.clone());
    let path = sketch
        .entities
        .iter()
        .position(|entity| entity.id() == reference)
        .map(|entity_index| {
            format!("$.command.document.sketches[{sketch_index}].entities[{entity_index}]")
        })
        .unwrap_or_else(|| format!("$.command.document.sketches[{sketch_index}].entities"));
    ContractError::new(code, error.message)
        .at_path(path)
        .with_reference(reference)
}

fn v5_count(value: usize, label: &str, path: &str, reference: &str) -> Result<u32, ContractError> {
    u32::try_from(value).map_err(|_| {
        ContractError::new(
            ErrorCode::CurveTessellationFailed,
            format!("{label} exceeds the protocol-v5 u32 count range."),
        )
        .at_path(path)
        .with_reference(reference)
    })
}

pub(crate) fn evaluate_region_extrude(
    sketch: &SketchV1,
    sketch_index: usize,
    extrude: &ExtrudeFeatureV1,
    feature_index: usize,
) -> Result<
    (
        IndexedMeshV1,
        ProfileDiagnosticsV5,
        TessellationDiagnosticsV5,
        RegionSolidDiagnosticsV5,
    ),
    ContractError,
> {
    let sources: Vec<ProfileSourceEdge2> = sketch
        .entities
        .iter()
        .enumerate()
        .map(|(source_order, entity)| match entity {
            SketchEntityV1::Line(line) => ProfileSourceEdge2::Line {
                entity_id: line.id.clone(),
                source_order,
                start: [line.start.x, line.start.y],
                end: [line.end.x, line.end.y],
            },
            SketchEntityV1::Circle(circle) => ProfileSourceEdge2::FullCircle {
                entity_id: circle.id.clone(),
                source_order,
                center: [circle.center.x, circle.center.y],
                radius: circle.radius,
            },
            SketchEntityV1::Arc(arc) => ProfileSourceEdge2::CircularArc {
                entity_id: arc.id.clone(),
                source_order,
                center: [arc.center.x, arc.center.y],
                radius: arc.radius,
                start_angle: arc.start_angle,
                end_angle: arc.end_angle,
            },
        })
        .collect();
    let region = assemble_profile_region(&sources)
        .map_err(|error| profile_region_error(error, sketch, sketch_index))?;
    let output = extrude_profile_region(&region, extrude.distance).map_err(|error| {
        let mut mapped = profile_region_error(error, sketch, sketch_index);
        if mapped.reference_id.as_deref() == Some(&sketch.id) {
            mapped.path = Some(format!("$.command.document.features[{feature_index}]"));
            mapped.reference_id = Some(extrude.id.clone());
        }
        mapped
    })?;
    let sketch_path = format!("$.command.document.sketches[{sketch_index}].entities");
    let feature_path = format!("$.command.document.features[{feature_index}]");
    let render_vertex_count = v5_count(
        output.mesh.positions.len() / 3,
        "Render vertex count",
        &feature_path,
        &extrude.id,
    )?;
    let render_triangle_count = v5_count(
        output.mesh.indices.len() / 3,
        "Render triangle count",
        &feature_path,
        &extrude.id,
    )?;
    let boundary_edge_count = v5_count(
        output.mesh.boundary_edge_count,
        "Render boundary-edge count",
        &feature_path,
        &extrude.id,
    )?;
    let loop_count = v5_count(
        output.profile.loop_count,
        "Loop count",
        &sketch_path,
        &sketch.id,
    )?;
    let hole_count = v5_count(
        output.profile.hole_count,
        "Hole count",
        &sketch_path,
        &sketch.id,
    )?;
    let analytic_edge_count = v5_count(
        output.profile.analytic_edge_count,
        "Analytic edge count",
        &sketch_path,
        &sketch.id,
    )?;
    let line_edge_count = v5_count(
        output.profile.line_edge_count,
        "Line edge count",
        &sketch_path,
        &sketch.id,
    )?;
    let arc_edge_count = v5_count(
        output.profile.arc_edge_count,
        "Arc edge count",
        &sketch_path,
        &sketch.id,
    )?;
    let full_circle_count = v5_count(
        output.profile.full_circle_count,
        "Full-circle count",
        &sketch_path,
        &sketch.id,
    )?;
    let tessellated_vertex_count = v5_count(
        output.tessellation.tessellated_vertex_count,
        "Tessellated boundary vertex count",
        &feature_path,
        &extrude.id,
    )?;
    let cap_face_count = v5_count(
        output.solid.cap_face_count,
        "Cap face count",
        &feature_path,
        &extrude.id,
    )?;
    let side_face_count = v5_count(
        output.solid.side_face_count,
        "Side face count",
        &feature_path,
        &extrude.id,
    )?;
    let face_count = v5_count(
        output.solid.face_count,
        "Face count",
        &feature_path,
        &extrude.id,
    )?;
    let mesh = IndexedMeshV1 {
        units: UnitV1::Millimeter,
        source_feature_id: extrude.id.clone(),
        positions: output.mesh.positions,
        normals: output.mesh.normals,
        indices: output.mesh.indices,
        diagnostics: IndexedMeshDiagnosticsV1 {
            vertex_count: render_vertex_count,
            triangle_count: render_triangle_count,
            boundary_edge_count,
            manifold: output.mesh.manifold,
        },
    };
    let profile = ProfileDiagnosticsV5 {
        area: output.profile.net_area,
        outer_perimeter: output.profile.outer_perimeter,
        inner_perimeter: output.profile.inner_perimeter,
        total_perimeter: output.profile.total_perimeter,
        bounding_box: ProfileBoundingBoxV5 {
            min: output.profile.bounds_min,
            max: output.profile.bounds_max,
        },
        loop_count,
        hole_count,
        analytic_edge_count,
        line_edge_count,
        arc_edge_count,
        full_circle_count,
    };
    let tessellation = TessellationDiagnosticsV5 {
        chordal_tolerance_mm: output.tessellation.chordal_tolerance_mm,
        maximum_angular_step_radians: output.tessellation.maximum_angular_step_radians,
        tessellated_vertex_count,
        triangle_count: render_triangle_count,
    };
    let solid = RegionSolidDiagnosticsV5 {
        volume: output.solid.volume,
        surface_area: output.solid.surface_area,
        bounding_box: BoundingBoxV2 {
            min: output.solid.bounding_box_min,
            max: output.solid.bounding_box_max,
        },
        cap_face_count,
        side_face_count,
        face_count,
        boundary_euler_characteristic: output.solid.boundary_euler_characteristic,
        closed: output.solid.closed,
        manifold: output.solid.manifold,
    };
    Ok((mesh, profile, tessellation, solid))
}

fn process_v2(request: EngineRequestV2) -> String {
    if request.protocol_version != 2 {
        return v2_failure(
            request.request_id,
            ContractError::new(
                ErrorCode::UnsupportedProtocolVersion,
                "Protocol v2 requests must set protocolVersion to 2.",
            )
            .at_path("$.protocolVersion"),
        );
    }
    if request.request_id.is_empty() || request.request_id.trim() != request.request_id {
        return v2_failure(
            request.request_id,
            ContractError::new(
                ErrorCode::InvalidId,
                "Request IDs must be non-empty without surrounding whitespace.",
            )
            .at_path("$.requestId"),
        );
    }

    let EngineCommandV2::EvaluateExtrude {
        document,
        feature_id,
    } = request.command;
    if feature_id.is_empty() || feature_id.trim() != feature_id {
        return v2_failure(
            request.request_id,
            ContractError::new(
                ErrorCode::InvalidId,
                "Feature IDs must be non-empty without surrounding whitespace.",
            )
            .at_path("$.command.featureId"),
        );
    }
    if let Err(error) = validate_document(&document) {
        return v2_failure(request.request_id, prefixed_document_error(error));
    }

    let Some((feature_index, feature)) = document
        .features
        .iter()
        .enumerate()
        .find(|(_, feature)| feature.id() == feature_id)
    else {
        return v2_failure(
            request.request_id,
            ContractError::new(
                ErrorCode::FeatureNotFound,
                format!("Feature '{feature_id}' was not found."),
            )
            .at_path("$.command.featureId")
            .with_reference(feature_id),
        );
    };
    let FeatureV1::Extrude(extrude) = feature;
    let Some((sketch_index, sketch)) = document
        .sketches
        .iter()
        .enumerate()
        .find(|(_, sketch)| sketch.id == extrude.sketch_id)
    else {
        return v2_failure(
            request.request_id,
            ContractError::new(
                ErrorCode::MissingReference,
                format!(
                    "Feature '{}' references missing sketch '{}'.",
                    extrude.id, extrude.sketch_id
                ),
            )
            .at_path(format!(
                "$.command.document.features[{feature_index}].sketchId"
            ))
            .with_reference(&extrude.sketch_id),
        );
    };
    if !sketch.constraints.is_empty() {
        return v2_failure(
            request.request_id,
            ContractError::new(
                ErrorCode::UnsupportedProfile,
                "Protocol v2 extrusion supports only sketches without constraints.",
            )
            .at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints"
            ))
            .with_reference(&sketch.id),
        );
    }

    let (mesh, solid) = match evaluate_line_extrude(sketch, sketch_index, extrude, feature_index) {
        Ok(output) => output,
        Err(mut error) => {
            if error.message == "Protocol extrusion supports line entities only." {
                error.message = "Protocol v2 extrusion supports line entities only.".to_owned();
            }
            return v2_failure(request.request_id, error);
        }
    };
    serialize_v2(&EngineResponseV2::success(
        request.request_id,
        ExtrudeEvaluatedResultV2::ExtrudeEvaluated {
            feature_id: extrude.id.clone(),
            mesh,
            solid,
        },
    ))
}

/// Process a versioned engine JSON request. Caller-controlled input never
/// crosses a panic boundary.
pub fn process_engine_request_json(input: &str) -> String {
    let value: Value = match serde_json::from_str(input) {
        Ok(value) => value,
        Err(_) => return process_v1_request(input),
    };
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if protocol == Some(1) {
        return process_v1_request(input);
    }
    let command_type = value
        .get("command")
        .and_then(|command| command.get("type"))
        .and_then(Value::as_str);
    let is_v3_command = matches!(
        command_type,
        Some("solve-sketch" | "solve-and-evaluate-extrude")
    );
    let is_v3_wire =
        is_v3_command || (protocol == Some(3) && command_type != Some("evaluate-extrude"));
    let is_v5_wire = protocol == Some(5);
    let is_v6_wire = protocol == Some(6);
    let is_v7_wire = protocol == Some(7);
    if protocol == Some(10) {
        return protocol_v10_engine::process_v10_value(value);
    }
    if protocol == Some(9) {
        return protocol_v9_engine::process_v9_value(value);
    }
    let is_v8_wire = protocol == Some(8);
    if is_v8_wire {
        return protocol_v8_engine::process_v8_value(value);
    }
    if is_v7_wire {
        return protocol_v7_engine::process_v7_value(value);
    }
    if is_v6_wire {
        return protocol_v6_engine::process_v6_value(value);
    }
    if is_v5_wire {
        return protocol_v5_engine::process_v5_value(value);
    }
    let is_v4_wire = protocol == Some(4) || command_type == Some("evaluate-document");
    if is_v4_wire {
        return protocol_v4_engine::process_v4_value(value);
    }
    if is_v3_wire {
        return protocol_v3_engine::process_v3_value(value);
    }
    let is_v2_wire = protocol == Some(2) || command_type == Some("evaluate-extrude");
    if !is_v2_wire {
        return process_v1_request(input);
    }

    let id = request_id(&value);
    if let Some(error) = inspect_v2_wire(&value) {
        return v2_failure(id, error);
    }
    match deserialize_v2(value) {
        Ok(request) => process_v2(request),
        Err(error) => v2_failure(id, error),
    }
}

#[wasm_bindgen(js_name = processEngineRequest)]
pub fn process_engine_request_wasm(input: &str) -> String {
    process_engine_request_json(input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn rectangle_request(lines: Value, distance: f64, request_id: &str) -> String {
        json!({
            "protocolVersion": 2,
            "requestId": request_id,
            "command": {
                "type": "evaluate-extrude",
                "featureId": "extrude-1",
                "document": {
                    "documentVersion": 1,
                    "units": "millimeter",
                    "sketches": [{
                        "id": "sketch-1",
                        "name": "Profile",
                        "plane": "xy",
                        "entities": lines,
                        "constraints": []
                    }],
                    "features": [{
                        "type": "extrude",
                        "id": "extrude-1",
                        "name": "Extrude",
                        "sketchId": "sketch-1",
                        "distance": distance
                    }]
                }
            }
        })
        .to_string()
    }

    fn lines() -> Value {
        json!([
            {"type":"line","id":"a","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}},
            {"type":"line","id":"b","start":{"x":4.0,"y":0.0},"end":{"x":4.0,"y":3.0}},
            {"type":"line","id":"c","start":{"x":4.0,"y":3.0},"end":{"x":0.0,"y":3.0}},
            {"type":"line","id":"d","start":{"x":0.0,"y":3.0},"end":{"x":0.0,"y":0.0}}
        ])
    }

    #[test]
    fn v1_delegation_is_byte_identical() {
        let input = json!({
            "protocolVersion": 1,
            "requestId": "v1",
            "command": {"type":"validate-document","document":{
                "documentVersion":1,"units":"millimeter","sketches":[],"features":[]
            }}
        })
        .to_string();
        assert_eq!(
            process_engine_request_json(&input),
            process_v1_request(&input)
        );

        let unsupported_command = json!({
            "protocolVersion": 1,
            "requestId": "v1-evaluate",
            "command": {
                "type": "evaluate-extrude",
                "featureId": "f",
                "document": {
                    "documentVersion": 1,
                    "units": "millimeter",
                    "sketches": [],
                    "features": []
                }
            }
        })
        .to_string();
        assert_eq!(
            process_engine_request_json(&unsupported_command),
            process_v1_request(&unsupported_command)
        );
    }

    #[test]
    fn rectangle_response_has_required_quantitative_evidence() {
        let response: Value = serde_json::from_str(&process_engine_request_json(
            &rectangle_request(lines(), 2.0, "rectangle"),
        ))
        .unwrap();
        assert_eq!(response["protocolVersion"], 2);
        assert_eq!(response["requestId"], "rectangle");
        assert_eq!(response["ok"], true);
        assert_eq!(response["result"]["solid"]["topologyVertexCount"], 8);
        assert_eq!(response["result"]["solid"]["topologyEdgeCount"], 12);
        assert_eq!(response["result"]["solid"]["faceCount"], 6);
        assert_eq!(response["result"]["solid"]["eulerCharacteristic"], 2);
        assert_eq!(response["result"]["solid"]["volume"], 24.0);
        assert_eq!(response["result"]["solid"]["surfaceArea"], 52.0);
        assert_eq!(
            response["result"]["mesh"]["diagnostics"]["triangleCount"],
            12
        );
        assert_eq!(
            response["result"]["solid"]["boundingBox"],
            json!({"min":[0.0,0.0,0.0],"max":[4.0,3.0,2.0]})
        );
    }

    #[test]
    fn shuffled_and_reversed_segments_serialize_identically() {
        let original = lines();
        let array = original.as_array().unwrap();
        let shuffled = json!([array[2], array[0], array[3], array[1]]);
        let reversed = Value::Array(
            array
                .iter()
                .rev()
                .map(|line| {
                    let mut line = line.clone();
                    let start = line["start"].clone();
                    line["start"] = line["end"].clone();
                    line["end"] = start;
                    line
                })
                .collect(),
        );
        let expected = process_engine_request_json(&rectangle_request(original, 2.0, "same"));
        assert_eq!(
            process_engine_request_json(&rectangle_request(shuffled, 2.0, "same")),
            expected
        );
        assert_eq!(
            process_engine_request_json(&rectangle_request(reversed, 2.0, "same")),
            expected
        );
    }

    #[test]
    fn open_profile_and_missing_feature_are_structured() {
        let mut open = lines().as_array().unwrap().clone();
        open.pop();
        let response: Value = serde_json::from_str(&process_engine_request_json(
            &rectangle_request(Value::Array(open), 2.0, "open"),
        ))
        .unwrap();
        assert_eq!(response["error"]["code"], "open-profile");

        let mut missing: Value =
            serde_json::from_str(&rectangle_request(lines(), 2.0, "missing")).unwrap();
        missing["command"]["featureId"] = json!("absent");
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&missing.to_string())).unwrap();
        assert_eq!(response["error"]["code"], "feature-not-found");
    }

    #[test]
    fn unknown_fields_and_wrong_feature_kind_are_rejected_specifically() {
        let mut unknown: Value =
            serde_json::from_str(&rectangle_request(lines(), 2.0, "unknown")).unwrap();
        unknown["extra"] = json!(true);
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&unknown.to_string())).unwrap();
        assert_eq!(response["error"]["code"], "invalid-request");

        let mut wrong: Value =
            serde_json::from_str(&rectangle_request(lines(), 2.0, "wrong")).unwrap();
        wrong["command"]["document"]["features"][0]["type"] = json!("revolve");
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&wrong.to_string())).unwrap();
        assert_eq!(response["error"]["code"], "feature-kind-mismatch");
    }

    #[test]
    fn protocol_v2_preflight_classifies_types_and_versions_before_commands() {
        let cases = [
            (json!("2"), "protocol-string", "invalid-request"),
            (Value::Null, "protocol-null", "invalid-request"),
            (json!(3), "protocol-version", "unsupported-protocol-version"),
        ];
        for (protocol, id, code) in cases {
            let mut request: Value =
                serde_json::from_str(&rectangle_request(lines(), 2.0, id)).unwrap();
            request["protocolVersion"] = protocol;
            let response: Value =
                serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
            assert_eq!(response["protocolVersion"], 2, "{id}: {response}");
            assert_eq!(response["requestId"], id, "{id}: {response}");
            assert_eq!(response["error"]["code"], code, "{id}: {response}");
            assert_eq!(
                response["error"]["path"], "$.protocolVersion",
                "{id}: {response}"
            );
        }
    }

    #[test]
    fn document_wire_errors_precede_selected_feature_kind_semantics() {
        let mut request: Value =
            serde_json::from_str(&rectangle_request(lines(), 2.0, "document-first")).unwrap();
        request["command"]["document"]["sketches"][0]["plane"] = json!("xz");
        request["command"]["document"]["features"][0]["type"] = json!("revolve");
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["requestId"], "document-first");
        assert_eq!(response["error"]["code"], "unsupported-plane");
        assert_eq!(
            response["error"]["path"],
            "$.command.document.sketches[0].plane"
        );

        request["command"]["type"] = Value::Null;
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();
        assert_eq!(response["error"]["code"], "invalid-request");
        assert_eq!(response["error"]["path"], "$.command.type");
    }

    #[test]
    fn caller_controlled_non_finite_runtime_values_do_not_panic() {
        let request = EngineRequestV2 {
            protocol_version: 2,
            request_id: "nan".to_owned(),
            command: EngineCommandV2::EvaluateExtrude {
                document: cad_contract::CadDocumentV1 {
                    document_version: 1,
                    units: UnitV1::Millimeter,
                    sketches: vec![cad_contract::SketchV1 {
                        id: "s".to_owned(),
                        name: "Non-finite".to_owned(),
                        plane: cad_contract::PlaneV1::Xy,
                        entities: vec![SketchEntityV1::Line(cad_contract::LineEntityV1 {
                            id: "line".to_owned(),
                            start: cad_contract::Point2V1 {
                                x: f64::NAN,
                                y: 0.0,
                            },
                            end: cad_contract::Point2V1 {
                                x: 1.0,
                                y: f64::INFINITY,
                            },
                        })],
                        constraints: vec![],
                    }],
                    features: vec![FeatureV1::Extrude(cad_contract::ExtrudeFeatureV1 {
                        id: "f".to_owned(),
                        name: "Extrude".to_owned(),
                        sketch_id: "s".to_owned(),
                        distance: 1.0,
                    })],
                },
                feature_id: "f".to_owned(),
            },
        };
        let response: Value = serde_json::from_str(&process_v2(request)).unwrap();
        assert_eq!(response["error"]["code"], "invalid-number");
    }
}
