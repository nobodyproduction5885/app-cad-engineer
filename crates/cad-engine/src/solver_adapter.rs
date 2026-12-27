use cad_contract::{
    validate_document, validate_document_v3, validate_document_v4, CadDocumentV1, CadDocumentV3,
    CadDocumentV4, ContractError, EntityPointReferenceV1, EntityPointV1, ErrorCode,
    RadialDimensionModeV4, SketchConstraintV1, SketchConstraintV3, SketchConstraintV4,
    SketchEntityV1, SketchV1, SketchV3, SketchV4, SolverClassificationV3,
    SolverConstraintResidualV3, SolverDiagnosticsV3, SolverDiagnosticsV8,
};
use constraint_solver::{
    solve_2d, solve_mixed_2d, Constraint2d, MixedSolveDiagnostics2d, Point2d, PointGroup2d,
    ScalarConstraint2d, ScalarDimensionMode2d, ScalarGroup2d, SolveClassification2d, SolveError2d,
    SolveErrorKind2d, SolverConfig2d,
};
use std::collections::HashMap;

#[derive(Clone, Copy)]
enum PointMember {
    LineStart(usize),
    LineEnd(usize),
    CircleCenter(usize),
    ArcCenter(usize),
}

struct PointGroupBuild {
    point: Point2d,
    members: Vec<PointMember>,
}

#[derive(Clone, Copy)]
enum ScalarMember {
    Circle(usize),
    Arc(usize),
}

struct ScalarGroupBuild {
    radius: f64,
    member: ScalarMember,
}

fn role_key(point: EntityPointV1) -> u8 {
    match point {
        EntityPointV1::Start => 0,
        EntityPointV1::End => 1,
        EntityPointV1::Center => 2,
    }
}

fn exact_key(point: Point2d) -> (u64, u64) {
    (point.x.to_bits(), point.y.to_bits())
}

fn unsupported_reference(
    message: impl Into<String>,
    path: String,
    reference: &EntityPointReferenceV1,
) -> ContractError {
    ContractError::new(ErrorCode::SolverUnsupportedReference, message)
        .at_path(path)
        .with_reference(&reference.entity_id)
}

fn point_group_for_reference(
    reference: &EntityPointReferenceV1,
    reference_map: &HashMap<(String, u8), usize>,
    path: String,
    protocol_label: &str,
) -> Result<usize, ContractError> {
    reference_map
        .get(&(reference.entity_id.clone(), role_key(reference.point)))
        .copied()
        .ok_or_else(|| {
            unsupported_reference(
                format!(
                    "Entity point '{}.{:?}' is not supported by the {protocol_label} solver.",
                    reference.entity_id, reference.point,
                ),
                path,
                reference,
            )
        })
}

fn line_groups(
    line_id: &str,
    reference_map: &HashMap<(String, u8), usize>,
    path: String,
    protocol_label: &str,
) -> Result<(usize, usize), ContractError> {
    let start = reference_map
        .get(&(line_id.to_owned(), role_key(EntityPointV1::Start)))
        .copied();
    let end = reference_map
        .get(&(line_id.to_owned(), role_key(EntityPointV1::End)))
        .copied();
    match (start, end) {
        (Some(start), Some(end)) => Ok((start, end)),
        _ => Err(ContractError::new(
            ErrorCode::SolverUnsupportedReference,
            format!("Line '{line_id}' is not supported by the {protocol_label} solver."),
        )
        .at_path(path)
        .with_reference(line_id)),
    }
}

fn solver_error(error: SolveError2d, sketch: &SketchV1, sketch_index: usize) -> ContractError {
    let code = match error.kind {
        SolveErrorKind2d::Invalid => ErrorCode::SolverInvalid,
        SolveErrorKind2d::Conflicting => ErrorCode::SolverConflicting,
        SolveErrorKind2d::Degenerate => ErrorCode::SolverDegenerate,
        SolveErrorKind2d::NonConvergent => ErrorCode::SolverNonConvergent,
    };
    let mut contract = ContractError::new(code, error.message);
    if let Some(constraint_id) = error.constraint_id {
        if let Some(constraint_index) = sketch
            .constraints
            .iter()
            .position(|constraint| constraint.id() == constraint_id)
        {
            contract = contract.at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints[{constraint_index}]"
            ));
        }
        contract = contract.with_reference(constraint_id);
    } else {
        contract = contract
            .at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints"
            ))
            .with_reference(&sketch.id);
    }
    contract
}

fn diagnostics_to_contract(
    diagnostics: constraint_solver::SolveDiagnostics2d,
) -> Result<SolverDiagnosticsV3, ContractError> {
    let count = |value: usize, label: &str| {
        u32::try_from(value).map_err(|_| {
            ContractError::new(
                ErrorCode::SolverInvalid,
                format!("Solver {label} exceeds the protocol u32 count range."),
            )
            .at_path("$.command.document.sketches")
        })
    };
    Ok(SolverDiagnosticsV3 {
        iterations: count(diagnostics.iterations, "iteration count")?,
        point_group_count: count(diagnostics.point_group_count, "point-group count")?,
        active_variable_count: count(diagnostics.active_variable_count, "active-variable count")?,
        equation_count: count(diagnostics.equation_count, "equation count")?,
        numerical_rank: count(diagnostics.numerical_rank, "numerical rank")?,
        remaining_degrees_of_freedom: count(
            diagnostics.remaining_degrees_of_freedom,
            "remaining degrees of freedom",
        )?,
        maximum_residual: diagnostics.maximum_residual,
        per_constraint_residuals: diagnostics
            .per_constraint_residuals
            .into_iter()
            .map(|residual| SolverConstraintResidualV3 {
                constraint_id: residual.constraint_id,
                residual: residual.residual,
            })
            .collect(),
        classification: match diagnostics.classification {
            SolveClassification2d::UnderConstrained => SolverClassificationV3::UnderConstrained,
            SolveClassification2d::FullyConstrained => SolverClassificationV3::FullyConstrained,
            SolveClassification2d::RedundantCompatible => {
                SolverClassificationV3::RedundantCompatible
            }
        },
    })
}

fn mixed_diagnostics_to_contract(
    diagnostics: MixedSolveDiagnostics2d,
) -> Result<SolverDiagnosticsV8, ContractError> {
    let count = |value: usize, label: &str| {
        u32::try_from(value).map_err(|_| {
            ContractError::new(
                ErrorCode::SolverInvalid,
                format!("Solver {label} exceeds the protocol u32 count range."),
            )
            .at_path("$.command.document.sketches")
        })
    };
    Ok(SolverDiagnosticsV8 {
        iterations: count(diagnostics.iterations, "iteration count")?,
        point_group_count: count(diagnostics.point_group_count, "point-group count")?,
        scalar_group_count: count(diagnostics.scalar_group_count, "scalar-group count")?,
        active_variable_count: count(diagnostics.active_variable_count, "active-variable count")?,
        equation_count: count(diagnostics.equation_count, "equation count")?,
        numerical_rank: count(diagnostics.numerical_rank, "numerical rank")?,
        remaining_degrees_of_freedom: count(
            diagnostics.remaining_degrees_of_freedom,
            "remaining degrees of freedom",
        )?,
        maximum_residual: diagnostics.maximum_residual,
        per_constraint_residuals: diagnostics
            .per_constraint_residuals
            .into_iter()
            .map(|residual| SolverConstraintResidualV3 {
                constraint_id: residual.constraint_id,
                residual: residual.residual,
            })
            .collect(),
        classification: match diagnostics.classification {
            SolveClassification2d::UnderConstrained => SolverClassificationV3::UnderConstrained,
            SolveClassification2d::FullyConstrained => SolverClassificationV3::FullyConstrained,
            SolveClassification2d::RedundantCompatible => {
                SolverClassificationV3::RedundantCompatible
            }
        },
    })
}

fn build_groups(
    entities: &[SketchEntityV1],
) -> (Vec<PointGroupBuild>, HashMap<(String, u8), usize>) {
    let mut groups: Vec<PointGroupBuild> = Vec::new();
    let mut endpoint_groups: HashMap<(u64, u64), usize> = HashMap::new();
    let mut reference_map: HashMap<(String, u8), usize> = HashMap::new();
    for (entity_index, entity) in entities.iter().enumerate() {
        match entity {
            SketchEntityV1::Line(line) => {
                for (point, role, member) in [
                    (
                        Point2d {
                            x: line.start.x,
                            y: line.start.y,
                        },
                        EntityPointV1::Start,
                        PointMember::LineStart(entity_index),
                    ),
                    (
                        Point2d {
                            x: line.end.x,
                            y: line.end.y,
                        },
                        EntityPointV1::End,
                        PointMember::LineEnd(entity_index),
                    ),
                ] {
                    let key = exact_key(point);
                    let group_index = match endpoint_groups.get(&key) {
                        Some(index) => *index,
                        None => {
                            let index = groups.len();
                            groups.push(PointGroupBuild {
                                point,
                                members: vec![],
                            });
                            endpoint_groups.insert(key, index);
                            index
                        }
                    };
                    groups[group_index].members.push(member);
                    reference_map.insert((line.id.clone(), role_key(role)), group_index);
                }
            }
            SketchEntityV1::Circle(circle) => {
                let group_index = groups.len();
                groups.push(PointGroupBuild {
                    point: Point2d {
                        x: circle.center.x,
                        y: circle.center.y,
                    },
                    members: vec![PointMember::CircleCenter(entity_index)],
                });
                reference_map.insert(
                    (circle.id.clone(), role_key(EntityPointV1::Center)),
                    group_index,
                );
            }
            SketchEntityV1::Arc(arc) => {
                let group_index = groups.len();
                groups.push(PointGroupBuild {
                    point: Point2d {
                        x: arc.center.x,
                        y: arc.center.y,
                    },
                    members: vec![PointMember::ArcCenter(entity_index)],
                });
                reference_map.insert(
                    (arc.id.clone(), role_key(EntityPointV1::Center)),
                    group_index,
                );
            }
        }
    }
    (groups, reference_map)
}

fn write_solved_entities(
    entities: &mut [SketchEntityV1],
    groups: &[PointGroupBuild],
    points: &[Point2d],
) {
    for (group_index, group) in groups.iter().enumerate() {
        let solved = points[group_index];
        for member in &group.members {
            match member {
                PointMember::LineStart(entity_index) => {
                    let SketchEntityV1::Line(line) = &mut entities[*entity_index] else {
                        unreachable!("point-member kind is derived from the source entity")
                    };
                    line.start.x = solved.x;
                    line.start.y = solved.y;
                }
                PointMember::LineEnd(entity_index) => {
                    let SketchEntityV1::Line(line) = &mut entities[*entity_index] else {
                        unreachable!("point-member kind is derived from the source entity")
                    };
                    line.end.x = solved.x;
                    line.end.y = solved.y;
                }
                PointMember::CircleCenter(entity_index) => {
                    let SketchEntityV1::Circle(circle) = &mut entities[*entity_index] else {
                        unreachable!("point-member kind is derived from the source entity")
                    };
                    circle.center.x = solved.x;
                    circle.center.y = solved.y;
                }
                PointMember::ArcCenter(entity_index) => {
                    let SketchEntityV1::Arc(arc) = &mut entities[*entity_index] else {
                        unreachable!("point-member kind is derived from the source entity")
                    };
                    arc.center.x = solved.x;
                    arc.center.y = solved.y;
                }
            }
        }
    }
}

fn build_scalar_groups(
    entities: &[SketchEntityV1],
) -> (Vec<ScalarGroupBuild>, HashMap<String, usize>) {
    let mut groups = Vec::new();
    let mut reference_map = HashMap::new();
    for (entity_index, entity) in entities.iter().enumerate() {
        let (id, radius, member) = match entity {
            SketchEntityV1::Circle(circle) => (
                &circle.id,
                circle.radius,
                ScalarMember::Circle(entity_index),
            ),
            SketchEntityV1::Arc(arc) => (&arc.id, arc.radius, ScalarMember::Arc(entity_index)),
            SketchEntityV1::Line(_) => continue,
        };
        let group_index = groups.len();
        groups.push(ScalarGroupBuild { radius, member });
        reference_map.insert(id.clone(), group_index);
    }
    (groups, reference_map)
}

fn scalar_group_for_curve(
    curve_id: &str,
    reference_map: &HashMap<String, usize>,
    path: String,
) -> Result<usize, ContractError> {
    reference_map.get(curve_id).copied().ok_or_else(|| {
        ContractError::new(
            ErrorCode::SolverUnsupportedReference,
            format!(
                "Curve '{curve_id}' does not provide radius authority supported by the protocol v8 solver."
            ),
        )
        .at_path(path)
        .with_reference(curve_id)
    })
}

fn center_group_for_curve(
    curve_id: &str,
    reference_map: &HashMap<(String, u8), usize>,
    path: String,
) -> Result<usize, ContractError> {
    reference_map
        .get(&(curve_id.to_owned(), role_key(EntityPointV1::Center)))
        .copied()
        .ok_or_else(|| {
            ContractError::new(
                ErrorCode::SolverUnsupportedReference,
                format!(
                    "Curve '{curve_id}' does not provide center authority supported by the protocol v8 solver."
                ),
            )
            .at_path(path)
            .with_reference(curve_id)
        })
}

fn write_solved_scalars(
    entities: &mut [SketchEntityV1],
    groups: &[ScalarGroupBuild],
    scalars: &[f64],
) {
    for (group_index, group) in groups.iter().enumerate() {
        let solved = scalars[group_index];
        match group.member {
            ScalarMember::Circle(entity_index) => {
                let SketchEntityV1::Circle(circle) = &mut entities[entity_index] else {
                    unreachable!("scalar-member kind is derived from the source entity")
                };
                circle.radius = solved;
            }
            ScalarMember::Arc(entity_index) => {
                let SketchEntityV1::Arc(arc) = &mut entities[entity_index] else {
                    unreachable!("scalar-member kind is derived from the source entity")
                };
                arc.radius = solved;
            }
        }
    }
}

pub(crate) fn solve_document_sketch(
    document: &CadDocumentV1,
    sketch_id: &str,
) -> Result<(SketchV1, SolverDiagnosticsV3), ContractError> {
    solve_document_sketch_for_protocol(document, sketch_id, "protocol v3")
}

pub(crate) fn solve_document_sketch_v4(
    document: &CadDocumentV1,
    sketch_id: &str,
) -> Result<(SketchV1, SolverDiagnosticsV3), ContractError> {
    solve_document_sketch_for_protocol(document, sketch_id, "protocol v4")
}

pub(crate) fn solve_document_sketch_v5(
    document: &CadDocumentV1,
    sketch_id: &str,
) -> Result<(SketchV1, SolverDiagnosticsV3), ContractError> {
    solve_document_sketch_for_protocol(document, sketch_id, "protocol v5")
}

pub(crate) fn solve_document_sketch_v6(
    document: &CadDocumentV1,
    sketch_id: &str,
) -> Result<(SketchV1, SolverDiagnosticsV3), ContractError> {
    solve_document_sketch_for_protocol(document, sketch_id, "protocol v6")
}

fn solve_document_sketch_for_protocol(
    document: &CadDocumentV1,
    sketch_id: &str,
    protocol_label: &str,
) -> Result<(SketchV1, SolverDiagnosticsV3), ContractError> {
    validate_document(document).map_err(|mut error| {
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        error
    })?;
    let (sketch_index, sketch) = document
        .sketches
        .iter()
        .enumerate()
        .find(|(_, sketch)| sketch.id == sketch_id)
        .ok_or_else(|| {
            ContractError::new(
                ErrorCode::MissingReference,
                format!("Sketch '{sketch_id}' was not found."),
            )
            .at_path("$.command.sketchId")
            .with_reference(sketch_id)
        })?;

    let (groups, reference_map) = build_groups(&sketch.entities);

    let point_groups: Vec<PointGroup2d> = groups
        .iter()
        .enumerate()
        .map(|(index, group)| PointGroup2d {
            id: format!("point-group-{}", index + 1),
            seed: group.point,
        })
        .collect();
    let mut solver_constraints = Vec::with_capacity(sketch.constraints.len());
    for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
        let constraint_path =
            format!("$.command.document.sketches[{sketch_index}].constraints[{constraint_index}]");
        match constraint {
            SketchConstraintV1::Distance(distance) => {
                let first_group = point_group_for_reference(
                    &distance.first,
                    &reference_map,
                    format!("{constraint_path}.first"),
                    protocol_label,
                )?;
                let second_group = point_group_for_reference(
                    &distance.second,
                    &reference_map,
                    format!("{constraint_path}.second"),
                    protocol_label,
                )?;
                solver_constraints.push(Constraint2d::Distance {
                    id: distance.id.clone(),
                    first_group,
                    second_group,
                    value: distance.value,
                });
            }
            SketchConstraintV1::FixedPoint(fixed) => {
                let point_group = point_group_for_reference(
                    &fixed.point,
                    &reference_map,
                    format!("{constraint_path}.point"),
                    protocol_label,
                )?;
                solver_constraints.push(Constraint2d::FixedPoint {
                    id: fixed.id.clone(),
                    point_group,
                    position: Point2d {
                        x: fixed.position.x,
                        y: fixed.position.y,
                    },
                });
            }
        }
    }

    let outcome = solve_2d(
        &point_groups,
        &solver_constraints,
        SolverConfig2d::default(),
    )
    .map_err(|error| solver_error(error, sketch, sketch_index))?;
    let mut solved_sketch = sketch.clone();
    write_solved_entities(&mut solved_sketch.entities, &groups, &outcome.points);

    let mut solved_document = document.clone();
    solved_document.sketches[sketch_index] = solved_sketch.clone();
    validate_document(&solved_document).map_err(|error| {
        ContractError::new(
            ErrorCode::SolverInvalid,
            format!(
                "Solved sketch failed document-v1 validation: {}",
                error.message
            ),
        )
        .at_path(
            error
                .path
                .unwrap_or_else(|| format!("$.sketches[{sketch_index}]"))
                .replacen('$', "$.command.document", 1),
        )
        .with_reference(&solved_sketch.id)
    })?;
    Ok((solved_sketch, diagnostics_to_contract(outcome.diagnostics)?))
}

fn relation_line_ids(constraint: &SketchConstraintV3) -> Vec<&str> {
    match constraint {
        SketchConstraintV3::Horizontal(value) => vec![&value.line_id],
        SketchConstraintV3::Vertical(value) => vec![&value.line_id],
        SketchConstraintV3::Parallel(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV3::Perpendicular(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV3::EqualLength(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV3::Angle(value) => vec![&value.first_line_id, &value.second_line_id],
        SketchConstraintV3::Distance(_) | SketchConstraintV3::FixedPoint(_) => Vec::new(),
    }
}

fn solver_error_v7(error: SolveError2d, sketch: &SketchV3, sketch_index: usize) -> ContractError {
    let code = match error.kind {
        SolveErrorKind2d::Invalid => ErrorCode::SolverInvalid,
        SolveErrorKind2d::Conflicting => ErrorCode::SolverConflicting,
        SolveErrorKind2d::Degenerate => ErrorCode::SolverDegenerate,
        SolveErrorKind2d::NonConvergent => ErrorCode::SolverNonConvergent,
    };
    let mut message = error.message;
    let mut contract = ContractError::new(code, "");
    if let Some(constraint_id) = error.constraint_id {
        if let Some((constraint_index, constraint)) = sketch
            .constraints
            .iter()
            .enumerate()
            .find(|(_, constraint)| constraint.id() == constraint_id)
        {
            let line_ids = relation_line_ids(constraint);
            if !line_ids.is_empty() {
                message.push_str(&format!(" Referenced line IDs: {}.", line_ids.join(", ")));
            }
            contract = contract.at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints[{constraint_index}]"
            ));
        }
        contract = contract.with_reference(constraint_id);
    } else {
        contract = contract
            .at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints"
            ))
            .with_reference(&sketch.id);
    }
    contract.message = message;
    contract
}

pub(crate) fn solve_document_sketch_v7(
    document: &CadDocumentV3,
    sketch_id: &str,
) -> Result<(SketchV3, SolverDiagnosticsV3), ContractError> {
    validate_document_v3(document).map_err(|mut error| {
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        error
    })?;
    let (sketch_index, sketch) = document
        .sketches
        .iter()
        .enumerate()
        .find(|(_, sketch)| sketch.id == sketch_id)
        .ok_or_else(|| {
            ContractError::new(
                ErrorCode::MissingReference,
                format!("Sketch '{sketch_id}' was not found."),
            )
            .at_path("$.command.sketchId")
            .with_reference(sketch_id)
        })?;
    let (groups, reference_map) = build_groups(&sketch.entities);
    let point_groups: Vec<PointGroup2d> = groups
        .iter()
        .enumerate()
        .map(|(index, group)| PointGroup2d {
            id: format!("point-group-{}", index + 1),
            seed: group.point,
        })
        .collect();
    let mut solver_constraints = Vec::with_capacity(sketch.constraints.len());
    let mut participating_groups = vec![false; groups.len()];
    let mut fixed_targets: Vec<Option<Point2d>> = vec![None; groups.len()];
    for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
        let path =
            format!("$.command.document.sketches[{sketch_index}].constraints[{constraint_index}]");
        match constraint {
            SketchConstraintV3::Distance(value) => {
                let first_group = point_group_for_reference(
                    &value.first,
                    &reference_map,
                    format!("{path}.first"),
                    "protocol v7",
                )?;
                let second_group = point_group_for_reference(
                    &value.second,
                    &reference_map,
                    format!("{path}.second"),
                    "protocol v7",
                )?;
                participating_groups[first_group] = true;
                participating_groups[second_group] = true;
                solver_constraints.push(Constraint2d::Distance {
                    id: value.id.clone(),
                    first_group,
                    second_group,
                    value: value.value,
                });
            }
            SketchConstraintV3::FixedPoint(value) => {
                let point_group = point_group_for_reference(
                    &value.point,
                    &reference_map,
                    format!("{path}.point"),
                    "protocol v7",
                )?;
                let position = Point2d {
                    x: value.position.x,
                    y: value.position.y,
                };
                if let Some(existing) = fixed_targets[point_group] {
                    if exact_key(existing) != exact_key(position) {
                        return Err(ContractError::new(
                            ErrorCode::SolverConflicting,
                            format!(
                                "Fixed-point constraint '{}' conflicts with another exact target for the same source point group.",
                                value.id
                            ),
                        )
                        .at_path(format!("{path}.position"))
                        .with_reference(&value.id));
                    }
                }
                participating_groups[point_group] = true;
                fixed_targets[point_group] = Some(position);
                solver_constraints.push(Constraint2d::FixedPoint {
                    id: value.id.clone(),
                    point_group,
                    position,
                });
            }
            SketchConstraintV3::Horizontal(value) => {
                let (start_group, end_group) = line_groups(
                    &value.line_id,
                    &reference_map,
                    format!("{path}.lineId"),
                    "protocol v7",
                )?;
                participating_groups[start_group] = true;
                participating_groups[end_group] = true;
                solver_constraints.push(Constraint2d::Horizontal {
                    id: value.id.clone(),
                    start_group,
                    end_group,
                });
            }
            SketchConstraintV3::Vertical(value) => {
                let (start_group, end_group) = line_groups(
                    &value.line_id,
                    &reference_map,
                    format!("{path}.lineId"),
                    "protocol v7",
                )?;
                participating_groups[start_group] = true;
                participating_groups[end_group] = true;
                solver_constraints.push(Constraint2d::Vertical {
                    id: value.id.clone(),
                    start_group,
                    end_group,
                });
            }
            SketchConstraintV3::Parallel(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v7",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v7",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_groups[group] = true;
                }
                solver_constraints.push(Constraint2d::Parallel {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                });
            }
            SketchConstraintV3::Perpendicular(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v7",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v7",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_groups[group] = true;
                }
                solver_constraints.push(Constraint2d::Perpendicular {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                });
            }
            SketchConstraintV3::EqualLength(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v7",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v7",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_groups[group] = true;
                }
                solver_constraints.push(Constraint2d::EqualLength {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                });
            }
            SketchConstraintV3::Angle(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v7",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v7",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_groups[group] = true;
                }
                solver_constraints.push(Constraint2d::Angle {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                    value: value.value,
                });
            }
        }
    }

    let outcome = solve_2d(
        &point_groups,
        &solver_constraints,
        SolverConfig2d::default(),
    )
    .map_err(|error| solver_error_v7(error, sketch, sketch_index))?;
    let mut authoritative_points = outcome.points.clone();
    for (group_index, point) in authoritative_points.iter_mut().enumerate() {
        if let Some(fixed_target) = fixed_targets[group_index] {
            *point = fixed_target;
        } else if !participating_groups[group_index] {
            *point = groups[group_index].point;
        }
    }
    let mut solved_sketch = sketch.clone();
    write_solved_entities(&mut solved_sketch.entities, &groups, &authoritative_points);
    let mut solved_document = document.clone();
    solved_document.sketches[sketch_index] = solved_sketch.clone();
    validate_document_v3(&solved_document).map_err(|error| {
        ContractError::new(
            ErrorCode::SolverInvalid,
            format!(
                "Solved sketch failed document-v3 validation: {}",
                error.message
            ),
        )
        .at_path(
            error
                .path
                .unwrap_or_else(|| format!("$.sketches[{sketch_index}]"))
                .replacen('$', "$.command.document", 1),
        )
        .with_reference(&solved_sketch.id)
    })?;
    Ok((solved_sketch, diagnostics_to_contract(outcome.diagnostics)?))
}

fn constraint_reference_ids_v4(constraint: &SketchConstraintV4) -> Vec<&str> {
    match constraint {
        SketchConstraintV4::Horizontal(value) => vec![&value.line_id],
        SketchConstraintV4::Vertical(value) => vec![&value.line_id],
        SketchConstraintV4::Parallel(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV4::Perpendicular(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV4::EqualLength(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV4::Angle(value) => {
            vec![&value.first_line_id, &value.second_line_id]
        }
        SketchConstraintV4::RadialDimension(value) => vec![&value.curve_id],
        SketchConstraintV4::EqualRadius(value) => {
            vec![&value.first_curve_id, &value.second_curve_id]
        }
        SketchConstraintV4::Concentric(value) => {
            vec![&value.first_curve_id, &value.second_curve_id]
        }
        SketchConstraintV4::Distance(_) | SketchConstraintV4::FixedPoint(_) => Vec::new(),
    }
}

fn solver_error_v8(error: SolveError2d, sketch: &SketchV4, sketch_index: usize) -> ContractError {
    let code = match error.kind {
        SolveErrorKind2d::Invalid => ErrorCode::SolverInvalid,
        SolveErrorKind2d::Conflicting => ErrorCode::SolverConflicting,
        SolveErrorKind2d::Degenerate => ErrorCode::SolverDegenerate,
        SolveErrorKind2d::NonConvergent => ErrorCode::SolverNonConvergent,
    };
    let mut message = error.message;
    let mut contract = ContractError::new(code, "");
    if let Some(constraint_id) = error.constraint_id {
        if let Some((constraint_index, constraint)) = sketch
            .constraints
            .iter()
            .enumerate()
            .find(|(_, constraint)| constraint.id() == constraint_id)
        {
            let reference_ids = constraint_reference_ids_v4(constraint);
            if !reference_ids.is_empty() {
                message.push_str(&format!(
                    " Referenced entity IDs: {}.",
                    reference_ids.join(", ")
                ));
            }
            contract = contract.at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints[{constraint_index}]"
            ));
        }
        contract = contract.with_reference(constraint_id);
    } else {
        contract = contract
            .at_path(format!(
                "$.command.document.sketches[{sketch_index}].constraints"
            ))
            .with_reference(&sketch.id);
    }
    contract.message = message;
    contract
}

pub(crate) fn solve_document_sketch_v8(
    document: &CadDocumentV4,
    sketch_id: &str,
) -> Result<(SketchV4, SolverDiagnosticsV8), ContractError> {
    validate_document_v4(document).map_err(|mut error| {
        error.path = error
            .path
            .map(|path| path.replacen('$', "$.command.document", 1));
        error
    })?;
    let (sketch_index, sketch) = document
        .sketches
        .iter()
        .enumerate()
        .find(|(_, sketch)| sketch.id == sketch_id)
        .ok_or_else(|| {
            ContractError::new(
                ErrorCode::MissingReference,
                format!("Sketch '{sketch_id}' was not found."),
            )
            .at_path("$.command.sketchId")
            .with_reference(sketch_id)
        })?;

    let (point_group_builds, point_reference_map) = build_groups(&sketch.entities);
    let point_groups: Vec<PointGroup2d> = point_group_builds
        .iter()
        .enumerate()
        .map(|(index, group)| PointGroup2d {
            id: format!("point-group-{}", index + 1),
            seed: group.point,
        })
        .collect();
    let (scalar_group_builds, scalar_reference_map) = build_scalar_groups(&sketch.entities);
    let scalar_groups: Vec<ScalarGroup2d> = scalar_group_builds
        .iter()
        .enumerate()
        .map(|(index, group)| ScalarGroup2d {
            id: format!("scalar-group-{}", index + 1),
            seed: group.radius,
        })
        .collect();

    let mut point_constraints = Vec::with_capacity(sketch.constraints.len());
    let mut scalar_constraints = Vec::with_capacity(sketch.constraints.len());
    let mut participating_points = vec![false; point_group_builds.len()];
    let mut participating_scalars = vec![false; scalar_group_builds.len()];
    let mut fixed_targets: Vec<Option<Point2d>> = vec![None; point_group_builds.len()];
    let mut radial_targets: Vec<Option<f64>> = vec![None; scalar_group_builds.len()];

    for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
        let path =
            format!("$.command.document.sketches[{sketch_index}].constraints[{constraint_index}]");
        match constraint {
            SketchConstraintV4::Distance(value) => {
                let first_group = point_group_for_reference(
                    &value.first,
                    &point_reference_map,
                    format!("{path}.first"),
                    "protocol v8",
                )?;
                let second_group = point_group_for_reference(
                    &value.second,
                    &point_reference_map,
                    format!("{path}.second"),
                    "protocol v8",
                )?;
                participating_points[first_group] = true;
                participating_points[second_group] = true;
                point_constraints.push(Constraint2d::Distance {
                    id: value.id.clone(),
                    first_group,
                    second_group,
                    value: value.value,
                });
            }
            SketchConstraintV4::FixedPoint(value) => {
                let point_group = point_group_for_reference(
                    &value.point,
                    &point_reference_map,
                    format!("{path}.point"),
                    "protocol v8",
                )?;
                let position = Point2d {
                    x: value.position.x,
                    y: value.position.y,
                };
                if let Some(existing) = fixed_targets[point_group] {
                    if exact_key(existing) != exact_key(position) {
                        return Err(ContractError::new(
                            ErrorCode::SolverConflicting,
                            format!(
                                "Fixed-point constraint '{}' conflicts with another exact target for the same source point group.",
                                value.id
                            ),
                        )
                        .at_path(format!("{path}.position"))
                        .with_reference(&value.id));
                    }
                }
                participating_points[point_group] = true;
                fixed_targets[point_group] = Some(position);
                point_constraints.push(Constraint2d::FixedPoint {
                    id: value.id.clone(),
                    point_group,
                    position,
                });
            }
            SketchConstraintV4::Horizontal(value) => {
                let (start_group, end_group) = line_groups(
                    &value.line_id,
                    &point_reference_map,
                    format!("{path}.lineId"),
                    "protocol v8",
                )?;
                participating_points[start_group] = true;
                participating_points[end_group] = true;
                point_constraints.push(Constraint2d::Horizontal {
                    id: value.id.clone(),
                    start_group,
                    end_group,
                });
            }
            SketchConstraintV4::Vertical(value) => {
                let (start_group, end_group) = line_groups(
                    &value.line_id,
                    &point_reference_map,
                    format!("{path}.lineId"),
                    "protocol v8",
                )?;
                participating_points[start_group] = true;
                participating_points[end_group] = true;
                point_constraints.push(Constraint2d::Vertical {
                    id: value.id.clone(),
                    start_group,
                    end_group,
                });
            }
            SketchConstraintV4::Parallel(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &point_reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v8",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &point_reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v8",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_points[group] = true;
                }
                point_constraints.push(Constraint2d::Parallel {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                });
            }
            SketchConstraintV4::Perpendicular(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &point_reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v8",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &point_reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v8",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_points[group] = true;
                }
                point_constraints.push(Constraint2d::Perpendicular {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                });
            }
            SketchConstraintV4::EqualLength(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &point_reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v8",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &point_reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v8",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_points[group] = true;
                }
                point_constraints.push(Constraint2d::EqualLength {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                });
            }
            SketchConstraintV4::Angle(value) => {
                let (first_start_group, first_end_group) = line_groups(
                    &value.first_line_id,
                    &point_reference_map,
                    format!("{path}.firstLineId"),
                    "protocol v8",
                )?;
                let (second_start_group, second_end_group) = line_groups(
                    &value.second_line_id,
                    &point_reference_map,
                    format!("{path}.secondLineId"),
                    "protocol v8",
                )?;
                for group in [
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                ] {
                    participating_points[group] = true;
                }
                point_constraints.push(Constraint2d::Angle {
                    id: value.id.clone(),
                    first_start_group,
                    first_end_group,
                    second_start_group,
                    second_end_group,
                    value: value.value,
                });
            }
            SketchConstraintV4::RadialDimension(value) => {
                let scalar_group = scalar_group_for_curve(
                    &value.curve_id,
                    &scalar_reference_map,
                    format!("{path}.curveId"),
                )?;
                let mode = match value.mode {
                    RadialDimensionModeV4::Radius => ScalarDimensionMode2d::Radius,
                    RadialDimensionModeV4::Diameter => ScalarDimensionMode2d::Diameter,
                };
                participating_scalars[scalar_group] = true;
                radial_targets[scalar_group] = Some(match value.mode {
                    RadialDimensionModeV4::Radius => value.value,
                    RadialDimensionModeV4::Diameter => value.value / 2.0,
                });
                scalar_constraints.push(ScalarConstraint2d::RadialDimension {
                    id: value.id.clone(),
                    scalar_group,
                    mode,
                    value: value.value,
                });
            }
            SketchConstraintV4::EqualRadius(value) => {
                let first_group = scalar_group_for_curve(
                    &value.first_curve_id,
                    &scalar_reference_map,
                    format!("{path}.firstCurveId"),
                )?;
                let second_group = scalar_group_for_curve(
                    &value.second_curve_id,
                    &scalar_reference_map,
                    format!("{path}.secondCurveId"),
                )?;
                participating_scalars[first_group] = true;
                participating_scalars[second_group] = true;
                scalar_constraints.push(ScalarConstraint2d::EqualRadius {
                    id: value.id.clone(),
                    first_group,
                    second_group,
                });
            }
            SketchConstraintV4::Concentric(value) => {
                let first_group = center_group_for_curve(
                    &value.first_curve_id,
                    &point_reference_map,
                    format!("{path}.firstCurveId"),
                )?;
                let second_group = center_group_for_curve(
                    &value.second_curve_id,
                    &point_reference_map,
                    format!("{path}.secondCurveId"),
                )?;
                participating_points[first_group] = true;
                participating_points[second_group] = true;
                point_constraints.push(Constraint2d::Concentric {
                    id: value.id.clone(),
                    first_center_group: first_group,
                    second_center_group: second_group,
                });
            }
        }
    }

    let outcome = solve_mixed_2d(
        &point_groups,
        &scalar_groups,
        &point_constraints,
        &scalar_constraints,
        SolverConfig2d::default(),
    )
    .map_err(|error| solver_error_v8(error, sketch, sketch_index))?;

    let mut authoritative_points = outcome.points.clone();
    for (group_index, point) in authoritative_points.iter_mut().enumerate() {
        if let Some(fixed_target) = fixed_targets[group_index] {
            *point = fixed_target;
        } else if !participating_points[group_index] {
            *point = point_group_builds[group_index].point;
        }
    }
    let mut authoritative_scalars = outcome.scalars.clone();
    for (group_index, scalar) in authoritative_scalars.iter_mut().enumerate() {
        if let Some(radial_target) = radial_targets[group_index] {
            *scalar = radial_target;
        } else if !participating_scalars[group_index] {
            *scalar = scalar_group_builds[group_index].radius;
        }
    }

    let mut solved_sketch = sketch.clone();
    write_solved_entities(
        &mut solved_sketch.entities,
        &point_group_builds,
        &authoritative_points,
    );
    write_solved_scalars(
        &mut solved_sketch.entities,
        &scalar_group_builds,
        &authoritative_scalars,
    );

    let mut solved_document = document.clone();
    solved_document.sketches[sketch_index] = solved_sketch.clone();
    validate_document_v4(&solved_document).map_err(|error| {
        ContractError::new(
            ErrorCode::SolverInvalid,
            format!(
                "Solved sketch failed document-v4 validation: {}",
                error.message
            ),
        )
        .at_path(
            error
                .path
                .unwrap_or_else(|| format!("$.sketches[{sketch_index}]"))
                .replacen('$', "$.command.document", 1),
        )
        .with_reference(&solved_sketch.id)
    })?;

    Ok((
        solved_sketch,
        mixed_diagnostics_to_contract(outcome.diagnostics)?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unsupported_reference_diagnostics_keep_protocol_specific_labels() {
        let document: CadDocumentV1 = serde_json::from_value(json!({
            "documentVersion":1,"units":"millimeter",
            "sketches":[{
                "id":"arc-sketch","name":"Arc sketch","plane":"xy",
                "entities":[{"type":"arc","id":"arc-1","center":{"x":0.0,"y":0.0},"radius":2.0,"startAngle":0.0,"endAngle":1.0}],
                "constraints":[{"type":"fixed-point","id":"constraint-arc","point":{"entityId":"arc-1","point":"start"},"position":{"x":2.0,"y":0.0}}]
            }],
            "features":[]
        }))
        .unwrap();
        for (error, label) in [
            (
                solve_document_sketch(&document, "arc-sketch").unwrap_err(),
                "protocol v3",
            ),
            (
                solve_document_sketch_v4(&document, "arc-sketch").unwrap_err(),
                "protocol v4",
            ),
            (
                solve_document_sketch_v5(&document, "arc-sketch").unwrap_err(),
                "protocol v5",
            ),
            (
                solve_document_sketch_v6(&document, "arc-sketch").unwrap_err(),
                "protocol v6",
            ),
        ] {
            assert_eq!(error.code, ErrorCode::SolverUnsupportedReference);
            assert_eq!(
                error.message,
                format!("Entity point 'arc-1.Start' is not supported by the {label} solver.")
            );
            assert_eq!(
                error.path.as_deref(),
                Some("$.command.document.sketches[0].constraints[0].point")
            );
            assert_eq!(error.reference_id.as_deref(), Some("arc-1"));
        }
    }

    #[test]
    fn protocol_v7_writeback_preserves_unreferenced_and_exact_fixed_groups() {
        let fixed_x = 0.1234567890123456_f64;
        let fixed_y = -0.25_f64;
        let document: CadDocumentV3 = serde_json::from_value(json!({
            "documentVersion":3,"units":"millimeter",
            "sketches":[{
                "id":"authority","name":"Authority","plane":"xy",
                "entities":[
                    {"type":"line","id":"line-1","start":{"x":0.0,"y":0.0},"end":{"x":4.0,"y":0.0}},
                    {"type":"line","id":"line-2","start":{"x":4.0,"y":0.0},"end":{"x":4.0,"y":3.0}},
                    {"type":"line","id":"line-3","start":{"x":4.0,"y":3.0},"end":{"x":0.0,"y":3.0}},
                    {"type":"line","id":"line-4","start":{"x":0.0,"y":3.0},"end":{"x":0.0,"y":0.0}},
                    {"type":"circle","id":"fixed-circle","center":{"x":9.0,"y":9.0},"radius":1.0},
                    {"type":"circle","id":"free-circle","center":{"x":11.0,"y":12.0},"radius":1.0},
                    {"type":"arc","id":"free-arc","center":{"x":13.0,"y":14.0},"radius":1.0,"startAngle":0.0,"endAngle":1.0}
                ],
                "constraints":[
                    {"type":"angle","id":"angle","firstLineId":"line-1","secondLineId":"line-2","value":1.0},
                    {"type":"fixed-point","id":"fixed","point":{"entityId":"fixed-circle","point":"center"},"position":{"x":fixed_x,"y":fixed_y}}
                ]
            }],
            "features":[]
        }))
        .unwrap();

        let (solved, _) = solve_document_sketch_v7(&document, "authority").unwrap();
        let point_bits = |point: Point2d| (point.x.to_bits(), point.y.to_bits());
        let entity_point = |id: &str, role: EntityPointV1| {
            let entity = solved
                .entities
                .iter()
                .find(|entity| entity.id() == id)
                .unwrap();
            match (entity, role) {
                (SketchEntityV1::Line(line), EntityPointV1::Start) => Point2d {
                    x: line.start.x,
                    y: line.start.y,
                },
                (SketchEntityV1::Line(line), EntityPointV1::End) => Point2d {
                    x: line.end.x,
                    y: line.end.y,
                },
                (SketchEntityV1::Circle(circle), EntityPointV1::Center) => Point2d {
                    x: circle.center.x,
                    y: circle.center.y,
                },
                (SketchEntityV1::Arc(arc), EntityPointV1::Center) => Point2d {
                    x: arc.center.x,
                    y: arc.center.y,
                },
                _ => panic!("unexpected entity point"),
            }
        };

        assert_eq!(
            point_bits(entity_point("line-1", EntityPointV1::End)),
            point_bits(entity_point("line-2", EntityPointV1::Start))
        );
        assert_eq!(
            point_bits(entity_point("line-3", EntityPointV1::End)),
            (0.0_f64.to_bits(), 3.0_f64.to_bits())
        );
        assert_eq!(
            point_bits(entity_point("line-4", EntityPointV1::Start)),
            (0.0_f64.to_bits(), 3.0_f64.to_bits())
        );
        assert_eq!(
            point_bits(entity_point("fixed-circle", EntityPointV1::Center)),
            (fixed_x.to_bits(), fixed_y.to_bits())
        );
        assert_eq!(
            point_bits(entity_point("free-circle", EntityPointV1::Center)),
            (11.0_f64.to_bits(), 12.0_f64.to_bits())
        );
        assert_eq!(
            point_bits(entity_point("free-arc", EntityPointV1::Center)),
            (13.0_f64.to_bits(), 14.0_f64.to_bits())
        );
    }

    #[test]
    fn protocol_v7_rejects_conflicting_fixed_group_targets_before_solving() {
        let document: CadDocumentV3 = serde_json::from_value(json!({
            "documentVersion":3,"units":"millimeter",
            "sketches":[{
                "id":"conflict","name":"Conflict","plane":"xy",
                "entities":[{"type":"line","id":"line-1","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":0.0}}],
                "constraints":[
                    {"type":"fixed-point","id":"first","point":{"entityId":"line-1","point":"start"},"position":{"x":0.0,"y":0.0}},
                    {"type":"fixed-point","id":"second","point":{"entityId":"line-1","point":"start"},"position":{"x":1.0,"y":0.0}}
                ]
            }],
            "features":[]
        }))
        .unwrap();

        let error = solve_document_sketch_v7(&document, "conflict").unwrap_err();
        assert_eq!(error.code, ErrorCode::SolverConflicting);
        assert_eq!(error.reference_id.as_deref(), Some("second"));
        assert_eq!(
            error.path.as_deref(),
            Some("$.command.document.sketches[0].constraints[1].position")
        );
    }
}
