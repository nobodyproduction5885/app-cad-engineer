//! Document-v6 tangent solving on the persistent v9 handle topology.
use cad_contract::*;
use constraint_solver::coupled_solver2d::*;
use constraint_solver::{compare_protocol_ids, Constraint2d, SolveErrorKind2d};
use std::collections::HashMap;
use std::f64::consts::{PI, TAU};

fn role(p: EntityPointV1) -> u8 {
    match p {
        EntityPointV1::Start => 0,
        EntityPointV1::End => 1,
        EntityPointV1::Center => 2,
    }
}

fn root(p: &[usize], mut i: usize) -> usize {
    while p[i] != i {
        i = p[i];
    }
    i
}

fn branch_error(id: &str) -> ContractError {
    ContractError::new(
        ErrorCode::SolverArcBranch,
        "Arc endpoint reconstruction requires a continuous nonzero positive sweep below one full turn; reversal, ambiguous half-turn motion, collapse and unsupported spans fail.",
    )
    .at_path("$.sketch.entities")
    .with_reference(id)
}

fn unwrap_near(angle: f64, seed: f64, id: &str) -> Result<f64, ContractError> {
    let delta = (angle - seed + PI).rem_euclid(TAU) - PI;
    if !delta.is_finite() || (delta.abs() - PI).abs() <= 1e-10 {
        return Err(branch_error(id));
    }
    Ok(seed + delta)
}

fn arc_angles(
    a: &ArcEntityV1,
    start: Point2V1,
    end: Point2V1,
    center: Point2V1,
) -> Result<(f64, f64), ContractError> {
    let raw = a.end_angle - a.start_angle;
    let sweep = raw.rem_euclid(TAU);
    if !raw.is_finite() || raw.abs() > TAU || sweep <= 1e-10 || sweep >= TAU - 1e-10 {
        return Err(branch_error(&a.id));
    }
    let first = unwrap_near(
        (start.y - center.y).atan2(start.x - center.x),
        a.start_angle,
        &a.id,
    )?;
    let last = unwrap_near(
        (end.y - center.y).atan2(end.x - center.x),
        a.start_angle + sweep,
        &a.id,
    )?;
    let next = last - first;
    if !next.is_finite() || next <= 1e-10 || next >= TAU - 1e-10 {
        return Err(branch_error(&a.id));
    }
    let first = if (first - a.start_angle).abs() <= 1e-14 {
        a.start_angle
    } else {
        first
    };
    let last = if (last - a.end_angle).abs() <= 1e-14 {
        a.end_angle
    } else {
        last
    };
    Ok((first, last))
}

pub(crate) fn solve_document_sketch_v10(
    sketch: &SketchV6,
) -> Result<(SketchV6, SolverDiagnosticsV9, Vec<SolvedPointV9>), ContractError> {
    let mut handles: Vec<(String, EntityPointV1, Point2V1)> = Vec::new();
    let mut curves = Vec::new();
    for entity in &sketch.entities {
        match entity {
            SketchEntityV1::Line(line) => {
                handles.push((line.id.clone(), EntityPointV1::Start, line.start));
                handles.push((line.id.clone(), EntityPointV1::End, line.end));
            }
            SketchEntityV1::Circle(circle) => {
                handles.push((circle.id.clone(), EntityPointV1::Center, circle.center));
                curves.push((circle.id.clone(), circle.radius));
            }
            SketchEntityV1::Arc(arc) => {
                let endpoint = |angle: f64| Point2V1 {
                    x: arc.center.x + arc.radius * angle.cos(),
                    y: arc.center.y + arc.radius * angle.sin(),
                };
                arc_angles(
                    arc,
                    endpoint(arc.start_angle),
                    endpoint(arc.end_angle),
                    arc.center,
                )?;
                handles.push((arc.id.clone(), EntityPointV1::Center, arc.center));
                for (point_role, angle) in [
                    (EntityPointV1::Start, arc.start_angle),
                    (EntityPointV1::End, arc.end_angle),
                ] {
                    handles.push((
                        arc.id.clone(),
                        point_role,
                        Point2V1 {
                            x: arc.center.x + arc.radius * angle.cos(),
                            y: arc.center.y + arc.radius * angle.sin(),
                        },
                    ));
                }
                curves.push((arc.id.clone(), arc.radius));
            }
        }
    }

    let user_count: usize = sketch
        .constraints
        .iter()
        .map(|constraint| match constraint {
            SketchConstraintV6::Coincident(_) => 0,
            SketchConstraintV6::FixedPoint(_) | SketchConstraintV6::Concentric(_) => 2,
            _ => 1,
        })
        .sum();
    let intrinsic_count = sketch
        .entities
        .iter()
        .filter(|entity| matches!(entity, SketchEntityV1::Arc(_)))
        .count()
        * 2;
    let limit = || {
        ContractError::new(
            ErrorCode::SolverResourceLimit,
            "Protocol v10 supports at most 96 point handles, 32 scalar groups, 64 intrinsic equations, 192 user equations and 224 variables per sketch.",
        )
        .at_path("$.sketch")
        .with_reference(&sketch.id)
    };
    if !within_budget(
        handles.len(),
        curves.len(),
        intrinsic_count,
        user_count,
        2 * handles.len() + curves.len(),
    ) {
        return Err(limit());
    }

    let indices: HashMap<_, _> = handles
        .iter()
        .enumerate()
        .map(|(index, (id, point_role, _))| ((id.as_str(), role(*point_role)), index))
        .collect();
    let handle = |reference: &EntityPointReferenceV1| {
        indices[&(reference.entity_id.as_str(), role(reference.point))]
    };

    let mut parents: Vec<_> = (0..handles.len()).collect();
    for constraint in &sketch.constraints {
        if let SketchConstraintV6::Coincident(coincident) = constraint {
            let first = root(&parents, handle(&coincident.first));
            let second = root(&parents, handle(&coincident.second));
            parents[first.max(second)] = first.min(second);
        }
    }

    let mut roots = Vec::new();
    let mut group_for = Vec::new();
    let mut initial = Vec::new();
    for index in 0..handles.len() {
        let canonical = root(&parents, index);
        let group = if let Some(group) = roots.iter().position(|value| *value == canonical) {
            group
        } else {
            roots.push(canonical);
            initial.extend([handles[canonical].2.x, handles[canonical].2.y]);
            roots.len() - 1
        };
        group_for.push(group);
    }
    let point_count = roots.len();
    let point = |id: &str, point_role: EntityPointV1| group_for[indices[&(id, role(point_role))]];
    let reference = |value: &EntityPointReferenceV1| point(&value.entity_id, value.point);

    let scalar_indices: HashMap<_, _> = curves
        .iter()
        .enumerate()
        .map(|(index, (id, _))| (id.as_str(), 2 * point_count + index))
        .collect();
    let radius = |id: &str| scalar_indices[id];
    initial.extend(curves.iter().map(|(_, value)| *value));

    let entities: HashMap<_, _> = sketch
        .entities
        .iter()
        .map(|entity| (entity.id(), entity))
        .collect();

    let mut problem = CoupledProblem {
        point_handle_count: handles.len(),
        point_group_count: point_count,
        scalar_group_count: curves.len(),
        owned: vec![false; initial.len()],
        initial,
        equations: Vec::new(),
        aliases: Vec::new(),
        fixed: Vec::new(),
        passive_circle_points: Vec::new(),
    };

    for constraint in &sketch.constraints {
        let id = constraint.id().to_owned();
        let mut add = |kind| {
            problem.equations.push(Equation {
                id: id.clone(),
                intrinsic: false,
                kind,
            })
        };
        match constraint {
            SketchConstraintV6::Coincident(value) => {
                let group = reference(&value.first);
                problem.owned[2 * group] = true;
                problem.owned[2 * group + 1] = true;
            }
            SketchConstraintV6::Distance(value) => {
                add(EquationKind::Legacy(Constraint2d::Distance {
                    id: id.clone(),
                    first_group: reference(&value.first),
                    second_group: reference(&value.second),
                    value: value.value,
                }))
            }
            SketchConstraintV6::FixedPoint(value) => {
                let group = reference(&value.point);
                for (column, target) in [
                    (2 * group, value.position.x),
                    (2 * group + 1, value.position.y),
                ] {
                    add(EquationKind::Linear {
                        terms: vec![(column, 1.0)],
                        target,
                    });
                    problem.fixed.push((column, target, value.id.clone()));
                }
            }
            SketchConstraintV6::PointOnLine(value) => add(EquationKind::PointOnLine {
                point: reference(&value.point),
                start: point(&value.line_id, EntityPointV1::Start),
                end: point(&value.line_id, EntityPointV1::End),
            }),
            SketchConstraintV6::PointOnCircle(value) => add(EquationKind::Circle {
                point: reference(&value.point),
                center: point(&value.circle_id, EntityPointV1::Center),
                radius_column: radius(&value.circle_id),
            }),
            SketchConstraintV6::RadialDimension(value) => {
                let column = radius(&value.curve_id);
                let target = match value.mode {
                    RadialDimensionModeV4::Radius => value.value,
                    RadialDimensionModeV4::Diameter => value.value / 2.0,
                };
                add(EquationKind::Linear {
                    terms: vec![(
                        column,
                        if matches!(value.mode, RadialDimensionModeV4::Diameter) {
                            2.0
                        } else {
                            1.0
                        },
                    )],
                    target: value.value,
                });
                problem.fixed.push((column, target, value.id.clone()));
            }
            SketchConstraintV6::EqualRadius(value) => {
                let first = radius(&value.first_curve_id);
                let second = radius(&value.second_curve_id);
                add(EquationKind::Linear {
                    terms: vec![(first, 1.0), (second, -1.0)],
                    target: 0.0,
                });
                problem.aliases.push((first, second));
            }
            SketchConstraintV6::Concentric(value) => {
                let first = point(&value.first_curve_id, EntityPointV1::Center);
                let second = point(&value.second_curve_id, EntityPointV1::Center);
                for offset in 0..2 {
                    add(EquationKind::Linear {
                        terms: vec![(2 * first + offset, 1.0), (2 * second + offset, -1.0)],
                        target: 0.0,
                    });
                    problem
                        .aliases
                        .push((2 * first + offset, 2 * second + offset));
                }
            }
            SketchConstraintV6::Horizontal(value) => {
                add(EquationKind::Legacy(Constraint2d::Horizontal {
                    id: id.clone(),
                    start_group: point(&value.line_id, EntityPointV1::Start),
                    end_group: point(&value.line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV6::Vertical(value) => {
                add(EquationKind::Legacy(Constraint2d::Vertical {
                    id: id.clone(),
                    start_group: point(&value.line_id, EntityPointV1::Start),
                    end_group: point(&value.line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV6::Parallel(value) => {
                add(EquationKind::Legacy(Constraint2d::Parallel {
                    id: id.clone(),
                    first_start_group: point(&value.first_line_id, EntityPointV1::Start),
                    first_end_group: point(&value.first_line_id, EntityPointV1::End),
                    second_start_group: point(&value.second_line_id, EntityPointV1::Start),
                    second_end_group: point(&value.second_line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV6::Perpendicular(value) => {
                add(EquationKind::Legacy(Constraint2d::Perpendicular {
                    id: id.clone(),
                    first_start_group: point(&value.first_line_id, EntityPointV1::Start),
                    first_end_group: point(&value.first_line_id, EntityPointV1::End),
                    second_start_group: point(&value.second_line_id, EntityPointV1::Start),
                    second_end_group: point(&value.second_line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV6::EqualLength(value) => {
                add(EquationKind::Legacy(Constraint2d::EqualLength {
                    id: id.clone(),
                    first_start_group: point(&value.first_line_id, EntityPointV1::Start),
                    first_end_group: point(&value.first_line_id, EntityPointV1::End),
                    second_start_group: point(&value.second_line_id, EntityPointV1::Start),
                    second_end_group: point(&value.second_line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV6::Angle(value) => add(EquationKind::Legacy(Constraint2d::Angle {
                id: id.clone(),
                first_start_group: point(&value.first_line_id, EntityPointV1::Start),
                first_end_group: point(&value.first_line_id, EntityPointV1::End),
                second_start_group: point(&value.second_line_id, EntityPointV1::Start),
                second_end_group: point(&value.second_line_id, EntityPointV1::End),
                value: value.value,
            })),
            SketchConstraintV6::Tangent(value) => {
                let first_entity = entities.get(value.first.entity_id.as_str()).copied();
                let second_entity = entities.get(value.second.entity_id.as_str()).copied();
                let (line_reference, arc_reference) = match (first_entity, second_entity) {
                    (Some(SketchEntityV1::Line(_)), Some(SketchEntityV1::Arc(_))) => {
                        (&value.first, &value.second)
                    }
                    (Some(SketchEntityV1::Arc(_)), Some(SketchEntityV1::Line(_))) => {
                        (&value.second, &value.first)
                    }
                    _ => {
                        return Err(ContractError::new(
                            ErrorCode::SolverInvalid,
                            "Validated tangent must resolve to exactly one line endpoint and one arc endpoint.",
                        )
                        .at_path("$.sketch.constraints")
                        .with_reference(&value.id));
                    }
                };
                let contact = reference(line_reference);
                if contact != reference(arc_reference) {
                    return Err(ContractError::new(
                        ErrorCode::SolverInvalid,
                        "Validated tangent endpoints are not in one explicit Coincident component.",
                    )
                    .at_path("$.sketch.constraints")
                    .with_reference(&value.id));
                }
                add(EquationKind::Legacy(Constraint2d::Perpendicular {
                    id: id.clone(),
                    first_start_group: point(&line_reference.entity_id, EntityPointV1::Start),
                    first_end_group: point(&line_reference.entity_id, EntityPointV1::End),
                    second_start_group: point(&arc_reference.entity_id, EntityPointV1::Center),
                    second_end_group: contact,
                }));
            }
        }
    }

    // Ownership follows declared references, including derivatives that happen to be zero at the seed.
    for equation in &problem.equations {
        let mut columns = Vec::new();
        match &equation.kind {
            EquationKind::Linear { terms, .. } => {
                columns.extend(terms.iter().map(|(column, _)| *column));
            }
            EquationKind::Circle {
                point,
                center,
                radius_column,
            } => columns.extend([
                2 * point,
                2 * point + 1,
                2 * center,
                2 * center + 1,
                *radius_column,
            ]),
            EquationKind::PointOnLine { point, start, end } => columns.extend([
                2 * point,
                2 * point + 1,
                2 * start,
                2 * start + 1,
                2 * end,
                2 * end + 1,
            ]),
            EquationKind::Legacy(_) => {
                let (_, terms) =
                    equation_terms(equation, &problem.initial, point_count).map_err(|error| {
                        ContractError::new(ErrorCode::SolverDegenerate, error.message)
                            .with_reference(&equation.id)
                    })?;
                columns.extend(terms.into_iter().map(|(column, _)| column));
            }
        }
        for column in columns {
            problem.owned[column] = true;
        }
    }

    for entity in &sketch.entities {
        if let SketchEntityV1::Arc(arc) = entity {
            let center = point(&arc.id, EntityPointV1::Center);
            let radius_column = radius(&arc.id);
            for point_role in [EntityPointV1::Start, EntityPointV1::End] {
                let endpoint = point(&arc.id, point_role);
                if !problem.owned[2 * endpoint]
                    && !problem.owned[2 * endpoint + 1]
                    && (problem.owned[2 * center]
                        || problem.owned[2 * center + 1]
                        || problem.owned[radius_column])
                {
                    problem
                        .passive_circle_points
                        .push((endpoint, center, radius_column));
                }
            }
        }
    }

    for entity in &sketch.entities {
        if let SketchEntityV1::Arc(arc) = entity {
            let center = point(&arc.id, EntityPointV1::Center);
            let start = point(&arc.id, EntityPointV1::Start);
            let end = point(&arc.id, EntityPointV1::End);
            let radius_column = radius(&arc.id);
            let columns = [
                2 * center,
                2 * center + 1,
                2 * start,
                2 * start + 1,
                2 * end,
                2 * end + 1,
                radius_column,
            ];
            if columns.iter().any(|column| problem.owned[*column]) {
                for column in columns {
                    problem.owned[column] = true;
                }
            }
            for endpoint in [start, end] {
                problem.equations.push(Equation {
                    id: arc.id.clone(),
                    intrinsic: true,
                    kind: EquationKind::Circle {
                        point: endpoint,
                        center,
                        radius_column,
                    },
                });
            }
        }
    }

    problem.equations.sort_by(|left, right| {
        left.intrinsic
            .cmp(&right.intrinsic)
            .then_with(|| compare_protocol_ids(&left.id, &right.id))
    });

    let outcome = solve_coupled_2d(&problem).map_err(|error| {
        let code = match error.kind {
            SolveErrorKind2d::Invalid => ErrorCode::SolverInvalid,
            SolveErrorKind2d::Conflicting => ErrorCode::SolverConflicting,
            SolveErrorKind2d::Degenerate => ErrorCode::SolverDegenerate,
            SolveErrorKind2d::NonConvergent => ErrorCode::SolverNonConvergent,
        };
        let mut contract_error =
            ContractError::new(code, error.message).at_path("$.sketch.constraints");
        if let Some(id) = error.constraint_id {
            if let Some(index) = sketch
                .constraints
                .iter()
                .position(|constraint| constraint.id() == id)
            {
                contract_error.path = Some(format!("$.sketch.constraints[{index}]"));
                if let SketchConstraintV6::RadialDimension(constraint) = &sketch.constraints[index]
                {
                    contract_error.message = format!(
                        "{} Curve '{}'.",
                        contract_error.message, constraint.curve_id
                    );
                    contract_error.path = Some(format!("$.sketch.constraints[{index}].value"));
                }
                if let SketchConstraintV6::FixedPoint(constraint) = &sketch.constraints[index] {
                    contract_error.message = format!(
                        "{} Fixed handle '{}' {:?}.",
                        contract_error.message, constraint.point.entity_id, constraint.point.point
                    );
                    contract_error.path = Some(format!("$.sketch.constraints[{index}].point"));
                }
            }
            contract_error.reference_id = Some(id);
        }
        contract_error
    })?;

    let position = |group: usize| Point2V1 {
        x: outcome.values[2 * group],
        y: outcome.values[2 * group + 1],
    };
    let points: Vec<_> = handles
        .iter()
        .enumerate()
        .map(|(index, (id, point_role, _))| SolvedPointV9 {
            entity_id: id.clone(),
            point: *point_role,
            position: position(group_for[index]),
        })
        .collect();

    let mut solved = sketch.clone();
    for entity in &mut solved.entities {
        match entity {
            SketchEntityV1::Line(line) => {
                line.start = position(point(&line.id, EntityPointV1::Start));
                line.end = position(point(&line.id, EntityPointV1::End));
            }
            SketchEntityV1::Circle(circle) => {
                circle.center = position(point(&circle.id, EntityPointV1::Center));
                circle.radius = outcome.values[radius(&circle.id)];
            }
            SketchEntityV1::Arc(arc) => {
                let center = point(&arc.id, EntityPointV1::Center);
                let start = point(&arc.id, EntityPointV1::Start);
                let end = point(&arc.id, EntityPointV1::End);
                let radius_column = radius(&arc.id);
                if [2 * center, 2 * start, 2 * end, radius_column]
                    .iter()
                    .any(|column| problem.owned[*column])
                {
                    let (first, last) =
                        arc_angles(arc, position(start), position(end), position(center))?;
                    arc.center = position(center);
                    arc.radius = outcome.values[radius_column];
                    arc.start_angle = first;
                    arc.end_angle = last;
                }
            }
        }
    }

    let mut per_constraint: HashMap<String, f64> = sketch
        .constraints
        .iter()
        .map(|constraint| (constraint.id().to_owned(), 0.0))
        .collect();
    for (id, residual) in outcome.residuals {
        let value = per_constraint
            .get_mut(&id)
            .expect("user equation has declaration");
        *value = value.max(residual);
    }
    let mut per_constraint: Vec<_> = per_constraint
        .into_iter()
        .map(|(constraint_id, residual)| SolverConstraintResidualV3 {
            constraint_id,
            residual,
        })
        .collect();
    per_constraint
        .sort_by(|left, right| compare_protocol_ids(&left.constraint_id, &right.constraint_id));

    let variables = problem.initial.len();
    let degrees_of_freedom = variables - outcome.rank;
    let classification = if problem.equations.len() > outcome.rank {
        SolverClassificationV3::RedundantCompatible
    } else if degrees_of_freedom > 0 {
        SolverClassificationV3::UnderConstrained
    } else {
        SolverClassificationV3::FullyConstrained
    };
    let diagnostics = SolverDiagnosticsV9 {
        point_handle_count: handles.len() as u32,
        point_group_count: point_count as u32,
        scalar_group_count: curves.len() as u32,
        topology_constraint_count: sketch
            .constraints
            .iter()
            .filter(|constraint| matches!(constraint, SketchConstraintV6::Coincident(_)))
            .count() as u32,
        intrinsic_equation_count: intrinsic_count as u32,
        user_equation_count: user_count as u32,
        active_variable_count: variables as u32,
        equation_count: problem.equations.len() as u32,
        numerical_rank: outcome.rank as u32,
        remaining_degrees_of_freedom: degrees_of_freedom as u32,
        iterations: outcome.iterations as u32,
        maximum_residual: outcome.maximum_residual,
        per_constraint_residuals: per_constraint,
        classification,
    };

    Ok((solved, diagnostics, points))
}
