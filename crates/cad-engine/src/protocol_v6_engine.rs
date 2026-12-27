use crate::{profile_region_error, solver_adapter::solve_document_sketch_v6};
use cad_contract::{
    validate_document_v2, BodyResultV6, BoundingBoxV2, CadDocumentV1, ContractError,
    EngineCommandV6, EngineRequestV6, EngineResponseV6, EngineResultV6, ErrorCode,
    ExtrudeFeatureV2, ExtrudeOperationV2, FeatureEffectV6, FeatureResultV6, FeatureV2,
    IndexedMeshDiagnosticsV1, IndexedMeshV1, ProfileBoundingBoxV5, ProfileDiagnosticsV5,
    RegionSolidDiagnosticsV5, SolvedSketchResultV6, TessellationDiagnosticsV5, UnitV1,
    PROTOCOL_VERSION_V6,
};
use geometry_kernel::{
    prismatic_boolean::{
        boolean_profile_regions, PlanarBooleanError, PlanarBooleanErrorKind, PlanarBooleanOperation,
    },
    profile_region::{
        assemble_profile_region, extrude_profile_region, ProfileEdgeKind2, ProfileRegion2,
        ProfileSourceEdge2,
    },
};
use serde_json::Value;
use std::collections::HashMap;

fn request_id(value: &Value) -> String {
    value
        .get("requestId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn serialize(response: &EngineResponseV6) -> String {
    serde_json::to_string(response).unwrap_or_else(|_| {
        "{\"protocolVersion\":6,\"requestId\":\"\",\"ok\":false,\"error\":{\"code\":\"serialization-failure\",\"message\":\"Failed to serialize the engine response.\"}}".to_owned()
    })
}

fn failure(request_id: String, error: ContractError) -> String {
    serialize(&EngineResponseV6::failure(request_id, error))
}

fn unknown_key(value: &Value, allowed: &[&str], path: &str) -> Option<ContractError> {
    value.as_object()?.keys().find_map(|key| {
        (!allowed.contains(&key.as_str())).then(|| {
            ContractError::new(
                ErrorCode::InvalidRequest,
                format!("Unknown protocol v6 field '{key}'."),
            )
            .at_path(format!("{path}.{key}"))
        })
    })
}

fn inspect_point_fields(value: &Value, path: &str) -> Option<ContractError> {
    unknown_key(value, &["x", "y"], path)
}

fn inspect_document_fields(document: &Value, root: &str) -> Option<ContractError> {
    if let Some(error) = unknown_key(
        document,
        &["documentVersion", "units", "sketches", "features"],
        root,
    ) {
        return Some(error);
    }
    if let Some(sketches) = document.get("sketches").and_then(Value::as_array) {
        for (sketch_index, sketch) in sketches.iter().enumerate() {
            let sketch_path = format!("{root}.sketches[{sketch_index}]");
            if let Some(error) = unknown_key(
                sketch,
                &["id", "name", "plane", "entities", "constraints"],
                &sketch_path,
            ) {
                return Some(error);
            }
            if let Some(entities) = sketch.get("entities").and_then(Value::as_array) {
                for (entity_index, entity) in entities.iter().enumerate() {
                    let entity_path = format!("{sketch_path}.entities[{entity_index}]");
                    let allowed = match entity.get("type").and_then(Value::as_str) {
                        Some("line") => &["type", "id", "start", "end"][..],
                        Some("circle") => &["type", "id", "center", "radius"][..],
                        Some("arc") => {
                            &["type", "id", "center", "radius", "startAngle", "endAngle"][..]
                        }
                        _ => continue,
                    };
                    if let Some(error) = unknown_key(entity, allowed, &entity_path) {
                        return Some(error);
                    }
                    for point_key in ["start", "end", "center"] {
                        if let Some(point) = entity.get(point_key) {
                            if let Some(error) =
                                inspect_point_fields(point, &format!("{entity_path}.{point_key}"))
                            {
                                return Some(error);
                            }
                        }
                    }
                }
            }
            if let Some(constraints) = sketch.get("constraints").and_then(Value::as_array) {
                for (constraint_index, constraint) in constraints.iter().enumerate() {
                    let constraint_path = format!("{sketch_path}.constraints[{constraint_index}]");
                    let allowed = match constraint.get("type").and_then(Value::as_str) {
                        Some("distance") => &["type", "id", "first", "second", "value"][..],
                        Some("fixed-point") => &["type", "id", "point", "position"][..],
                        _ => continue,
                    };
                    if let Some(error) = unknown_key(constraint, allowed, &constraint_path) {
                        return Some(error);
                    }
                    for reference_key in ["first", "second", "point"] {
                        if let Some(reference) = constraint.get(reference_key) {
                            if let Some(error) = unknown_key(
                                reference,
                                &["entityId", "point"],
                                &format!("{constraint_path}.{reference_key}"),
                            ) {
                                return Some(error);
                            }
                        }
                    }
                    if let Some(position) = constraint.get("position") {
                        if let Some(error) =
                            inspect_point_fields(position, &format!("{constraint_path}.position"))
                        {
                            return Some(error);
                        }
                    }
                }
            }
        }
    }
    if let Some(features) = document.get("features").and_then(Value::as_array) {
        for (feature_index, feature) in features.iter().enumerate() {
            if feature.get("type").and_then(Value::as_str) == Some("extrude") {
                let path = format!("{root}.features[{feature_index}]");
                if let Some(error) = unknown_key(
                    feature,
                    &[
                        "type",
                        "id",
                        "name",
                        "sketchId",
                        "distance",
                        "operation",
                        "targetBodyId",
                    ],
                    &path,
                ) {
                    return Some(error);
                }
            }
        }
    }
    None
}

fn inspect_wire(value: &Value) -> Option<ContractError> {
    let protocol = value.get("protocolVersion").and_then(Value::as_u64);
    if protocol != Some(PROTOCOL_VERSION_V6 as u64) {
        return Some(
            ContractError::new(
                if protocol.is_some() {
                    ErrorCode::UnsupportedProtocolVersion
                } else {
                    ErrorCode::InvalidRequest
                },
                "Protocol v6 requests must set protocolVersion to the integer 6.",
            )
            .at_path("$.protocolVersion"),
        );
    }
    if let Some(error) = unknown_key(value, &["protocolVersion", "requestId", "command"], "$") {
        return Some(error);
    }
    let Some(command) = value.get("command") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v6 requests must provide command.",
            )
            .at_path("$.command"),
        );
    };
    if let Some(error) = unknown_key(command, &["type", "document"], "$.command") {
        return Some(error);
    }
    match command.get("type") {
        Some(Value::String(command_type)) if command_type == "evaluate-document" => {}
        Some(Value::String(command_type)) => {
            return Some(
                ContractError::new(
                    ErrorCode::UnsupportedCommand,
                    format!("Command '{command_type}' is unsupported by protocol v6."),
                )
                .at_path("$.command.type"),
            )
        }
        _ => {
            return Some(
                ContractError::new(
                    ErrorCode::InvalidRequest,
                    "Protocol v6 command.type must be a string.",
                )
                .at_path("$.command.type"),
            )
        }
    }
    let Some(document) = command.get("document") else {
        return Some(
            ContractError::new(
                ErrorCode::InvalidRequest,
                "Protocol v6 evaluate-document requires document.",
            )
            .at_path("$.command.document"),
        );
    };
    if document.get("documentVersion").and_then(Value::as_u64) != Some(2) {
        return Some(
            ContractError::new(
                ErrorCode::UnsupportedDocumentVersion,
                "Protocol v6 evaluate-document requires documentVersion 2.",
            )
            .at_path("$.command.document.documentVersion"),
        );
    }
    inspect_document_fields(document, "$.command.document")
}

fn deserialize(value: Value) -> Result<EngineRequestV6, ContractError> {
    let serialized = serde_json::to_string(&value).map_err(|error| {
        ContractError::new(
            ErrorCode::SerializationFailure,
            format!("Failed to normalize request JSON: {error}"),
        )
    })?;
    let mut deserializer = serde_json::Deserializer::from_str(&serialized);
    serde_path_to_error::deserialize(&mut deserializer).map_err(|error| {
        let path = error.path().to_string();
        ContractError::new(
            ErrorCode::InvalidRequest,
            format!("Request does not match protocol v6: {error}"),
        )
        .at_path(if path.is_empty() || path == "." {
            "$".to_owned()
        } else {
            format!("$.{path}")
        })
    })
}

fn validate_request_id(request_id: &str) -> Result<(), ContractError> {
    if request_id.is_empty() || request_id.trim() != request_id {
        return Err(ContractError::new(
            ErrorCode::InvalidId,
            "Request IDs must be non-empty without surrounding whitespace.",
        )
        .at_path("$.requestId"));
    }
    Ok(())
}

fn sources(sketch: &cad_contract::SketchV1) -> Vec<ProfileSourceEdge2> {
    sketch
        .entities
        .iter()
        .enumerate()
        .map(|(source_order, entity)| match entity {
            cad_contract::SketchEntityV1::Line(line) => ProfileSourceEdge2::Line {
                entity_id: line.id.clone(),
                source_order,
                start: [line.start.x, line.start.y],
                end: [line.end.x, line.end.y],
            },
            cad_contract::SketchEntityV1::Circle(circle) => ProfileSourceEdge2::FullCircle {
                entity_id: circle.id.clone(),
                source_order,
                center: [circle.center.x, circle.center.y],
                radius: circle.radius,
            },
            cad_contract::SketchEntityV1::Arc(arc) => ProfileSourceEdge2::CircularArc {
                entity_id: arc.id.clone(),
                source_order,
                center: [arc.center.x, arc.center.y],
                radius: arc.radius,
                start_angle: arc.start_angle,
                end_angle: arc.end_angle,
            },
        })
        .collect()
}

fn assemble_sketch_region(
    sketch: &cad_contract::SketchV1,
    sketch_index: usize,
) -> Result<ProfileRegion2, ContractError> {
    assemble_profile_region(&sources(sketch))
        .map_err(|error| profile_region_error(error, sketch, sketch_index))
}

fn line_only(region: &ProfileRegion2) -> bool {
    std::iter::once(&region.outer_loop)
        .chain(&region.holes)
        .flat_map(|profile_loop| &profile_loop.edges)
        .all(|edge| matches!(edge.kind, ProfileEdgeKind2::Line { .. }))
}

fn boolean_error(
    error: PlanarBooleanError,
    feature: &ExtrudeFeatureV2,
    feature_index: usize,
) -> ContractError {
    let code = match error.kind {
        PlanarBooleanErrorKind::UnsupportedCurvedProfile => ErrorCode::UnsupportedBooleanProfile,
        PlanarBooleanErrorKind::NoConnection => ErrorCode::BooleanNoConnection,
        PlanarBooleanErrorKind::NonManifoldPointContact => ErrorCode::BooleanNonManifold,
        PlanarBooleanErrorKind::NoOverlap => ErrorCode::BooleanNoOverlap,
        PlanarBooleanErrorKind::EmptyResult => ErrorCode::BooleanEmptyResult,
        PlanarBooleanErrorKind::SplitResult => ErrorCode::BooleanSplitResult,
        PlanarBooleanErrorKind::NestedResult => ErrorCode::BooleanNestedResult,
        PlanarBooleanErrorKind::InvalidSourceLoops => ErrorCode::BooleanInvalidSourceLoops,
        PlanarBooleanErrorKind::ResourceLimit => ErrorCode::BooleanResourceLimit,
        PlanarBooleanErrorKind::OperationFailed => ErrorCode::BooleanOperationFailed,
    };
    ContractError::new(code, error.message)
        .at_path(format!("$.command.document.features[{feature_index}]"))
        .with_reference(feature.target_body_id.as_deref().unwrap_or(&feature.id))
}

fn count(
    value: usize,
    label: &str,
    feature_index: usize,
    feature_id: &str,
    protocol_label: &str,
) -> Result<u32, ContractError> {
    u32::try_from(value).map_err(|_| {
        ContractError::new(
            ErrorCode::BooleanResourceLimit,
            format!("{label} exceeds the {protocol_label} u32 count range."),
        )
        .at_path(format!("$.command.document.features[{feature_index}]"))
        .with_reference(feature_id)
    })
}

struct BodyLineage {
    body_id: String,
    seed_feature_id: String,
    last_feature_id: String,
    applied_feature_ids: Vec<String>,
    source_sketch_ids: Vec<String>,
}

fn build_body_result(
    lineage: BodyLineage,
    region: &ProfileRegion2,
    distance: f64,
    feature_index: usize,
    protocol_label: &str,
) -> Result<BodyResultV6, ContractError> {
    let BodyLineage {
        body_id,
        seed_feature_id,
        last_feature_id,
        applied_feature_ids,
        source_sketch_ids,
    } = lineage;
    let output = extrude_profile_region(region, distance).map_err(|error| {
        let code = match error.kind {
            geometry_kernel::profile_region::ProfileRegionErrorKind::TopologyInvalid => {
                ErrorCode::TopologyInvalid
            }
            geometry_kernel::profile_region::ProfileRegionErrorKind::MeshInvalid => {
                ErrorCode::MeshInvalid
            }
            geometry_kernel::profile_region::ProfileRegionErrorKind::CurveTessellationFailed => {
                ErrorCode::CurveTessellationFailed
            }
            _ => ErrorCode::BooleanOperationFailed,
        };
        ContractError::new(code, error.message)
            .at_path(format!("$.command.document.features[{feature_index}]"))
            .with_reference(&last_feature_id)
    })?;
    let render_vertex_count = count(
        output.mesh.positions.len() / 3,
        "Render vertex count",
        feature_index,
        &last_feature_id,
        protocol_label,
    )?;
    let render_triangle_count = count(
        output.mesh.indices.len() / 3,
        "Render triangle count",
        feature_index,
        &last_feature_id,
        protocol_label,
    )?;
    let boundary_edge_count = count(
        output.mesh.boundary_edge_count,
        "Boundary-edge count",
        feature_index,
        &last_feature_id,
        protocol_label,
    )?;
    let mesh = IndexedMeshV1 {
        units: UnitV1::Millimeter,
        source_feature_id: last_feature_id.clone(),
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
        loop_count: count(
            output.profile.loop_count,
            "Loop count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        hole_count: count(
            output.profile.hole_count,
            "Hole count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        analytic_edge_count: count(
            output.profile.analytic_edge_count,
            "Analytic edge count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        line_edge_count: count(
            output.profile.line_edge_count,
            "Line edge count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        arc_edge_count: count(
            output.profile.arc_edge_count,
            "Arc edge count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        full_circle_count: count(
            output.profile.full_circle_count,
            "Full-circle count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
    };
    let solid = RegionSolidDiagnosticsV5 {
        volume: output.solid.volume,
        surface_area: output.solid.surface_area,
        bounding_box: BoundingBoxV2 {
            min: output.solid.bounding_box_min,
            max: output.solid.bounding_box_max,
        },
        cap_face_count: count(
            output.solid.cap_face_count,
            "Cap face count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        side_face_count: count(
            output.solid.side_face_count,
            "Side face count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        face_count: count(
            output.solid.face_count,
            "Face count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        boundary_euler_characteristic: output.solid.boundary_euler_characteristic,
        closed: output.solid.closed,
        manifold: output.solid.manifold,
    };
    let tessellation = TessellationDiagnosticsV5 {
        chordal_tolerance_mm: output.tessellation.chordal_tolerance_mm,
        maximum_angular_step_radians: output.tessellation.maximum_angular_step_radians,
        tessellated_vertex_count: count(
            output.tessellation.tessellated_vertex_count,
            "Tessellated vertex count",
            feature_index,
            &last_feature_id,
            protocol_label,
        )?,
        triangle_count: render_triangle_count,
    };
    Ok(BodyResultV6 {
        body_id,
        seed_feature_id,
        last_feature_id,
        applied_feature_ids,
        source_sketch_ids,
        profile,
        solid,
        tessellation,
        mesh: Box::new(mesh),
    })
}

struct BodyState {
    region: ProfileRegion2,
    distance: f64,
    result: BodyResultV6,
}

pub(crate) struct FeatureHistoryEvaluation {
    pub feature_results: Vec<FeatureResultV6>,
    pub bodies: Vec<BodyResultV6>,
}

pub(crate) fn evaluate_solved_feature_history(
    solved_document: &cad_contract::CadDocumentV2,
    protocol_label: &str,
) -> Result<FeatureHistoryEvaluation, ContractError> {
    let mut bodies: Vec<BodyState> = Vec::new();
    let mut feature_results = Vec::with_capacity(solved_document.features.len());
    for (feature_index, feature) in solved_document.features.iter().enumerate() {
        let FeatureV2::Extrude(extrude) = feature;
        let sketch_index = solved_document
            .sketches
            .iter()
            .position(|sketch| sketch.id == extrude.sketch_id)
            .expect("validated feature sketch reference");
        let tool_region =
            assemble_sketch_region(&solved_document.sketches[sketch_index], sketch_index)?;
        let history_position = u32::try_from(feature_index).map_err(|_| {
            ContractError::new(
                ErrorCode::BooleanResourceLimit,
                format!("Feature history position exceeds the {protocol_label} u32 range."),
            )
            .at_path(format!("$.command.document.features[{feature_index}]"))
            .with_reference(&extrude.id)
        })?;
        match extrude.operation {
            ExtrudeOperationV2::NewBody => {
                let result = build_body_result(
                    BodyLineage {
                        body_id: extrude.id.clone(),
                        seed_feature_id: extrude.id.clone(),
                        last_feature_id: extrude.id.clone(),
                        applied_feature_ids: vec![extrude.id.clone()],
                        source_sketch_ids: vec![extrude.sketch_id.clone()],
                    },
                    &tool_region,
                    extrude.distance,
                    feature_index,
                    protocol_label,
                )?;
                feature_results.push(FeatureResultV6 {
                    feature_id: extrude.id.clone(),
                    operation: extrude.operation,
                    body_id: extrude.id.clone(),
                    effect: FeatureEffectV6::Created,
                    history_position,
                });
                bodies.push(BodyState {
                    region: tool_region,
                    distance: extrude.distance,
                    result,
                });
            }
            ExtrudeOperationV2::Join | ExtrudeOperationV2::Cut => {
                let target_body_id = extrude
                    .target_body_id
                    .as_deref()
                    .expect("document-v2 validation requires targetBodyId");
                let body_index = bodies
                    .iter()
                    .position(|body| body.result.body_id == target_body_id)
                    .expect("document-v2 validation establishes target body earlier");
                if extrude.distance.to_bits() != bodies[body_index].distance.to_bits() {
                    return Err(ContractError::new(
                        ErrorCode::UnsupportedBooleanExtent,
                        format!(
                            "Feature '{}' distance {} must exactly equal target body '{}' distance {}.",
                            extrude.id,
                            extrude.distance,
                            target_body_id,
                            bodies[body_index].distance
                        ),
                    )
                    .at_path(format!("$.command.document.features[{feature_index}].distance"))
                    .with_reference(&extrude.id));
                }
                if !line_only(&bodies[body_index].region) {
                    return Err(ContractError::new(
                        ErrorCode::UnsupportedBooleanProfile,
                        format!(
                            "Target body '{target_body_id}' contains curved profile authority; modifying Booleans support line-only bodies."
                        ),
                    )
                    .at_path(format!(
                        "$.command.document.features[{feature_index}].targetBodyId"
                    ))
                    .with_reference(target_body_id));
                }
                if !line_only(&tool_region) {
                    return Err(ContractError::new(
                        ErrorCode::UnsupportedBooleanProfile,
                        format!(
                            "Feature '{}' uses a curved tool profile; modifying Booleans support line-only tools.",
                            extrude.id
                        ),
                    )
                    .at_path(format!(
                        "$.command.document.features[{feature_index}].sketchId"
                    ))
                    .with_reference(&extrude.sketch_id));
                }
                let operation = if extrude.operation == ExtrudeOperationV2::Join {
                    PlanarBooleanOperation::Union
                } else {
                    PlanarBooleanOperation::Difference
                };
                let region =
                    boolean_profile_regions(&bodies[body_index].region, &tool_region, operation)
                        .map_err(|error| boolean_error(error, extrude, feature_index))?;
                let mut applied_feature_ids = bodies[body_index].result.applied_feature_ids.clone();
                applied_feature_ids.push(extrude.id.clone());
                let mut source_sketch_ids = bodies[body_index].result.source_sketch_ids.clone();
                source_sketch_ids.push(extrude.sketch_id.clone());
                let result = build_body_result(
                    BodyLineage {
                        body_id: bodies[body_index].result.body_id.clone(),
                        seed_feature_id: bodies[body_index].result.seed_feature_id.clone(),
                        last_feature_id: extrude.id.clone(),
                        applied_feature_ids,
                        source_sketch_ids,
                    },
                    &region,
                    extrude.distance,
                    feature_index,
                    protocol_label,
                )?;
                feature_results.push(FeatureResultV6 {
                    feature_id: extrude.id.clone(),
                    operation: extrude.operation,
                    body_id: target_body_id.to_owned(),
                    effect: FeatureEffectV6::Modified,
                    history_position,
                });
                bodies[body_index] = BodyState {
                    region,
                    distance: extrude.distance,
                    result,
                };
            }
        }
    }
    Ok(FeatureHistoryEvaluation {
        feature_results,
        bodies: bodies.into_iter().map(|body| body.result).collect(),
    })
}

fn process(request: EngineRequestV6) -> String {
    if let Err(error) = validate_request_id(&request.request_id) {
        return failure(request.request_id, error);
    }
    let EngineCommandV6::EvaluateDocument { document } = request.command;
    if let Err(mut error) = validate_document_v2(&document) {
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        return failure(request.request_id, error);
    }

    let solver_document = CadDocumentV1 {
        document_version: 1,
        units: document.units,
        sketches: document.sketches.clone(),
        features: Vec::new(),
    };
    let mut solved_sketches = Vec::with_capacity(document.sketches.len());
    let mut solved_by_id = HashMap::with_capacity(document.sketches.len());
    for sketch in &document.sketches {
        let (solved_sketch, solver) = if sketch.constraints.is_empty() {
            (sketch.clone(), None)
        } else {
            match solve_document_sketch_v6(&solver_document, &sketch.id) {
                Ok((solved, diagnostics)) => (solved, Some(diagnostics)),
                Err(error) => return failure(request.request_id, error),
            }
        };
        solved_by_id.insert(solved_sketch.id.clone(), solved_sketch.clone());
        solved_sketches.push(SolvedSketchResultV6 {
            sketch_id: solved_sketch.id.clone(),
            solved_sketch,
            solver,
        });
    }
    let mut solved_document = document.clone();
    for sketch in &mut solved_document.sketches {
        *sketch = solved_by_id
            .get(&sketch.id)
            .expect("all source sketches solved or preserved")
            .clone();
    }
    if let Err(mut error) = validate_document_v2(&solved_document) {
        error.code = ErrorCode::SolverInvalid;
        error.message = format!(
            "Solved document failed document-v2 validation: {}",
            error.message
        );
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        return failure(request.request_id, error);
    }

    let evaluation = match evaluate_solved_feature_history(&solved_document, "protocol-v6") {
        Ok(evaluation) => evaluation,
        Err(error) => return failure(request.request_id, error),
    };
    serialize(&EngineResponseV6::success(
        request.request_id,
        EngineResultV6::DocumentEvaluated {
            solved_sketches,
            feature_results: evaluation.feature_results,
            bodies: evaluation.bodies,
        },
    ))
}

pub(crate) fn process_v6_value(value: Value) -> String {
    let id = request_id(&value);
    if let Some(error) = inspect_wire(&value) {
        return failure(id, error);
    }
    match deserialize(value) {
        Ok(request) => process(request),
        Err(error) => failure(id, error),
    }
}

#[cfg(test)]
mod tests {
    use crate::process_engine_request_json;
    use serde_json::{json, Value};

    fn rectangle(id: &str, min: [f64; 2], max: [f64; 2]) -> Value {
        json!({"id":id,"name":id,"plane":"xy","entities":[
            {"type":"line","id":format!("{id}-a"),"start":{"x":min[0],"y":min[1]},"end":{"x":max[0],"y":min[1]}},
            {"type":"line","id":format!("{id}-b"),"start":{"x":max[0],"y":min[1]},"end":{"x":max[0],"y":max[1]}},
            {"type":"line","id":format!("{id}-c"),"start":{"x":max[0],"y":max[1]},"end":{"x":min[0],"y":max[1]}},
            {"type":"line","id":format!("{id}-d"),"start":{"x":min[0],"y":max[1]},"end":{"x":min[0],"y":min[1]}}
        ],"constraints":[]})
    }

    fn feature(
        id: &str,
        sketch: &str,
        operation: &str,
        target: Option<&str>,
        distance: f64,
    ) -> Value {
        let mut value = json!({"type":"extrude","id":id,"name":id,"sketchId":sketch,"distance":distance,"operation":operation});
        if let Some(target) = target {
            value["targetBodyId"] = json!(target);
        }
        value
    }

    fn evaluate(sketches: Vec<Value>, features: Vec<Value>, request_id: &str) -> Value {
        let request = json!({"protocolVersion":6,"requestId":request_id,"command":{"type":"evaluate-document","document":{"documentVersion":2,"units":"millimeter","sketches":sketches,"features":features}}});
        serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap()
    }

    #[test]
    fn seed_join_cut_and_curved_body_preserve_lineage_and_exact_metrics() {
        let circle = json!({"id":"circle","name":"circle","plane":"xy","entities":[{"type":"circle","id":"circle-edge","center":{"x":10.0,"y":0.0},"radius":1.0}],"constraints":[]});
        let response = evaluate(
            vec![
                rectangle("seed-sketch", [0.0, 0.0], [4.0, 3.0]),
                rectangle("join-sketch", [3.0, 1.0], [6.0, 2.0]),
                rectangle("cut-sketch", [1.0, 1.0], [2.0, 2.0]),
                circle,
            ],
            vec![
                feature("seed", "seed-sketch", "new-body", None, 2.0),
                feature("join", "join-sketch", "join", Some("seed"), 2.0),
                feature("cut", "cut-sketch", "cut", Some("seed"), 2.0),
                feature("cylinder", "circle", "new-body", None, 2.0),
            ],
            "history",
        );
        assert_eq!(response["ok"], true);
        assert_eq!(
            response["result"]["featureResults"]
                .as_array()
                .unwrap()
                .len(),
            4
        );
        assert_eq!(response["result"]["bodies"].as_array().unwrap().len(), 2);
        let body = &response["result"]["bodies"][0];
        assert_eq!(body["bodyId"], "seed");
        assert_eq!(body["seedFeatureId"], "seed");
        assert_eq!(body["lastFeatureId"], "cut");
        assert_eq!(body["appliedFeatureIds"], json!(["seed", "join", "cut"]));
        assert_eq!(
            body["sourceSketchIds"],
            json!(["seed-sketch", "join-sketch", "cut-sketch"])
        );
        assert_eq!(body["profile"]["area"], 13.0);
        assert_eq!(body["profile"]["totalPerimeter"], 22.0);
        assert_eq!(body["solid"]["volume"], 26.0);
        assert_eq!(body["solid"]["surfaceArea"], 70.0);
        assert_eq!(body["profile"]["loopCount"], 2);
        assert_eq!(body["profile"]["holeCount"], 1);
        assert_eq!(body["mesh"]["sourceFeatureId"], "cut");
        assert_eq!(response["result"]["bodies"][1]["bodyId"], "cylinder");
    }

    #[test]
    fn failures_are_typed_atomic_and_leave_v5_dispatch_unchanged() {
        let failed = evaluate(
            vec![
                rectangle("seed-sketch", [0.0, 0.0], [4.0, 3.0]),
                rectangle("away", [5.0, 0.0], [6.0, 1.0]),
            ],
            vec![
                feature("seed", "seed-sketch", "new-body", None, 2.0),
                feature("cut", "away", "cut", Some("seed"), 2.0),
            ],
            "no-overlap",
        );
        assert_eq!(failed["ok"], false);
        assert_eq!(failed["error"]["code"], "boolean-no-overlap");
        assert!(failed.get("result").is_none());

        let unequal = evaluate(
            vec![
                rectangle("seed-sketch", [0.0, 0.0], [4.0, 3.0]),
                rectangle("tool", [3.0, 1.0], [5.0, 2.0]),
            ],
            vec![
                feature("seed", "seed-sketch", "new-body", None, 2.0),
                feature("join", "tool", "join", Some("seed"), 3.0),
            ],
            "unequal",
        );
        assert_eq!(unequal["ok"], false);
        assert_eq!(unequal["error"]["code"], "unsupported-boolean-extent");
        assert!(unequal.get("result").is_none());

        let circle = json!({"id":"circle","name":"circle","plane":"xy","entities":[{"type":"circle","id":"circle-edge","center":{"x":2.0,"y":1.0},"radius":1.0}],"constraints":[]});
        let curved = evaluate(
            vec![rectangle("seed-sketch", [0.0, 0.0], [4.0, 3.0]), circle],
            vec![
                feature("seed", "seed-sketch", "new-body", None, 2.0),
                feature("join", "circle", "join", Some("seed"), 2.0),
            ],
            "curved",
        );
        assert_eq!(curved["ok"], false);
        assert_eq!(curved["error"]["code"], "unsupported-boolean-profile");
        assert!(curved.get("result").is_none());

        let v5 = json!({"protocolVersion":5,"requestId":"v5","command":{"type":"evaluate-document","document":{"documentVersion":1,"units":"millimeter","sketches":[],"features":[]}}});
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&v5.to_string())).unwrap();
        assert_eq!(response["protocolVersion"], 5);
        assert_eq!(response["ok"], true);
    }

    #[test]
    fn unsupported_arc_reference_is_labeled_v6_and_returns_no_partial_result() {
        let request = json!({
            "protocolVersion": 6,
            "requestId": "v6-unsupported-reference",
            "command": {
                "type": "evaluate-document",
                "document": {
                    "documentVersion": 2,
                    "units": "millimeter",
                    "sketches": [{
                        "id": "arc-sketch",
                        "name": "Arc sketch",
                        "plane": "xy",
                        "entities": [{
                            "type": "arc",
                            "id": "arc-1",
                            "center": { "x": 0.0, "y": 0.0 },
                            "radius": 2.0,
                            "startAngle": 0.0,
                            "endAngle": 1.0
                        }],
                        "constraints": [{
                            "type": "fixed-point",
                            "id": "constraint-arc",
                            "point": { "entityId": "arc-1", "point": "start" },
                            "position": { "x": 2.0, "y": 0.0 }
                        }]
                    }],
                    "features": []
                }
            }
        });
        let response: Value =
            serde_json::from_str(&process_engine_request_json(&request.to_string())).unwrap();

        assert_eq!(response["ok"], false);
        assert_eq!(response["error"]["code"], "solver-unsupported-reference");
        assert_eq!(
            response["error"]["message"],
            "Entity point 'arc-1.Start' is not supported by the protocol v6 solver."
        );
        assert_eq!(
            response["error"]["path"],
            "$.command.document.sketches[0].constraints[0].point"
        );
        assert_eq!(response["error"]["referenceId"], "arc-1");
        assert!(response.get("result").is_none());
        assert!(response.pointer("/result/solvedSketches").is_none());
        assert!(response.pointer("/result/featureResults").is_none());
        assert!(response.pointer("/result/bodies").is_none());
    }

    #[test]
    fn v6_is_strict_and_byte_deterministic() {
        let request=json!({"protocolVersion":6,"requestId":"same","command":{"type":"evaluate-document","document":{"documentVersion":2,"units":"millimeter","sketches":[],"features":[]}}}).to_string();
        assert_eq!(
            process_engine_request_json(&request),
            process_engine_request_json(&request)
        );
        let unknown=json!({"protocolVersion":6,"requestId":"bad","extra":true,"command":{"type":"evaluate-document","document":{"documentVersion":2,"units":"millimeter","sketches":[],"features":[]}}}).to_string();
        let response: Value = serde_json::from_str(&process_engine_request_json(&unknown)).unwrap();
        assert_eq!(response["error"]["path"], "$.extra");

        let nested = json!({"protocolVersion":6,"requestId":"nested","command":{"type":"evaluate-document","document":{"documentVersion":2,"units":"millimeter","sketches":[rectangle("sketch", [0.0, 0.0], [4.0, 3.0])],"features":[{"type":"extrude","id":"seed","name":"seed","sketchId":"sketch","distance":2.0,"operation":"new-body","unexpected":true}]}}}).to_string();
        let response: Value = serde_json::from_str(&process_engine_request_json(&nested)).unwrap();
        assert_eq!(
            response["error"]["path"],
            "$.command.document.features[0].unexpected"
        );
    }
}
