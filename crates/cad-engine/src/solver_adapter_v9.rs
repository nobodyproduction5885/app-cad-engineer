//! Persistent handle topology and authoritative endpoint writeback for v9 only.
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
    ContractError::new(ErrorCode::SolverArcBranch,"Arc endpoint reconstruction requires a continuous nonzero positive sweep below one full turn; reversal, ambiguous half-turn motion, collapse and unsupported spans fail.").at_path("$.sketch.entities").with_reference(id)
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
    // Preserve an already equivalent source representation without requiring trig bit identity.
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

pub(crate) fn solve_document_sketch_v9(
    sketch: &SketchV5,
) -> Result<(SketchV5, SolverDiagnosticsV9, Vec<SolvedPointV9>), ContractError> {
    let mut handles: Vec<(String, EntityPointV1, Point2V1)> = Vec::new();
    let mut curves = Vec::new();
    for e in &sketch.entities {
        match e {
            SketchEntityV1::Line(l) => {
                handles.push((l.id.clone(), EntityPointV1::Start, l.start));
                handles.push((l.id.clone(), EntityPointV1::End, l.end));
            }
            SketchEntityV1::Circle(c) => {
                handles.push((c.id.clone(), EntityPointV1::Center, c.center));
                curves.push((c.id.clone(), c.radius));
            }
            SketchEntityV1::Arc(a) => {
                let endpoint = |angle: f64| Point2V1 {
                    x: a.center.x + a.radius * angle.cos(),
                    y: a.center.y + a.radius * angle.sin(),
                };
                arc_angles(a, endpoint(a.start_angle), endpoint(a.end_angle), a.center)?;
                handles.push((a.id.clone(), EntityPointV1::Center, a.center));
                for (r, angle) in [
                    (EntityPointV1::Start, a.start_angle),
                    (EntityPointV1::End, a.end_angle),
                ] {
                    handles.push((
                        a.id.clone(),
                        r,
                        Point2V1 {
                            x: a.center.x + a.radius * angle.cos(),
                            y: a.center.y + a.radius * angle.sin(),
                        },
                    ));
                }
                curves.push((a.id.clone(), a.radius));
            }
        }
    }
    let user_count: usize = sketch
        .constraints
        .iter()
        .map(|c| match c {
            SketchConstraintV5::Coincident(_) => 0,
            SketchConstraintV5::FixedPoint(_) | SketchConstraintV5::Concentric(_) => 2,
            _ => 1,
        })
        .sum();
    let intrinsic_count = sketch
        .entities
        .iter()
        .filter(|e| matches!(e, SketchEntityV1::Arc(_)))
        .count()
        * 2;
    let limit = || {
        ContractError::new(ErrorCode::SolverResourceLimit,"Protocol v9 supports at most 96 point handles, 32 scalar groups, 64 intrinsic equations, 192 user equations and 224 variables per sketch.").at_path("$.sketch").with_reference(&sketch.id)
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
        .map(|(i, (id, r, _))| ((id.as_str(), role(*r)), i))
        .collect();
    let handle = |r: &EntityPointReferenceV1| indices[&(r.entity_id.as_str(), role(r.point))];
    let mut parents: Vec<_> = (0..handles.len()).collect();
    for c in &sketch.constraints {
        if let SketchConstraintV5::Coincident(c) = c {
            let a = root(&parents, handle(&c.first));
            let b = root(&parents, handle(&c.second));
            parents[a.max(b)] = a.min(b);
        }
    }
    let mut roots = Vec::new();
    let mut group_for = Vec::new();
    let mut initial = Vec::new();
    for i in 0..handles.len() {
        let r = root(&parents, i);
        let g = if let Some(g) = roots.iter().position(|v| *v == r) {
            g
        } else {
            roots.push(r);
            initial.extend([handles[r].2.x, handles[r].2.y]);
            roots.len() - 1
        };
        group_for.push(g);
    }
    let point_count = roots.len();
    let point = |id: &str, r: EntityPointV1| group_for[indices[&(id, role(r))]];
    let reference = |r: &EntityPointReferenceV1| point(&r.entity_id, r.point);
    let scalar_indices: HashMap<_, _> = curves
        .iter()
        .enumerate()
        .map(|(i, (id, _))| (id.as_str(), 2 * point_count + i))
        .collect();
    let radius = |id: &str| scalar_indices[id];
    initial.extend(curves.iter().map(|(_, r)| *r));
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
    for c in &sketch.constraints {
        let id = c.id().to_owned();
        let mut add = |kind| {
            problem.equations.push(Equation {
                id: id.clone(),
                intrinsic: false,
                kind,
            })
        };
        match c {
            SketchConstraintV5::Coincident(v) => {
                let g = reference(&v.first);
                problem.owned[2 * g] = true;
                problem.owned[2 * g + 1] = true;
            }
            SketchConstraintV5::Distance(v) => add(EquationKind::Legacy(Constraint2d::Distance {
                id: id.clone(),
                first_group: reference(&v.first),
                second_group: reference(&v.second),
                value: v.value,
            })),
            SketchConstraintV5::FixedPoint(v) => {
                let p = reference(&v.point);
                for (col, target) in [(2 * p, v.position.x), (2 * p + 1, v.position.y)] {
                    add(EquationKind::Linear {
                        terms: vec![(col, 1.0)],
                        target,
                    });
                    problem.fixed.push((col, target, v.id.clone()));
                }
            }
            SketchConstraintV5::PointOnLine(v) => add(EquationKind::PointOnLine {
                point: reference(&v.point),
                start: point(&v.line_id, EntityPointV1::Start),
                end: point(&v.line_id, EntityPointV1::End),
            }),
            SketchConstraintV5::PointOnCircle(v) => add(EquationKind::Circle {
                point: reference(&v.point),
                center: point(&v.circle_id, EntityPointV1::Center),
                radius_column: radius(&v.circle_id),
            }),
            SketchConstraintV5::RadialDimension(v) => {
                let col = radius(&v.curve_id);
                let target = match v.mode {
                    RadialDimensionModeV4::Radius => v.value,
                    RadialDimensionModeV4::Diameter => v.value / 2.0,
                };
                add(EquationKind::Linear {
                    terms: vec![(
                        col,
                        if matches!(v.mode, RadialDimensionModeV4::Diameter) {
                            2.0
                        } else {
                            1.0
                        },
                    )],
                    target: v.value,
                });
                problem.fixed.push((col, target, v.id.clone()));
            }
            SketchConstraintV5::EqualRadius(v) => {
                let a = radius(&v.first_curve_id);
                let b = radius(&v.second_curve_id);
                add(EquationKind::Linear {
                    terms: vec![(a, 1.0), (b, -1.0)],
                    target: 0.0,
                });
                problem.aliases.push((a, b));
            }
            SketchConstraintV5::Concentric(v) => {
                let a = point(&v.first_curve_id, EntityPointV1::Center);
                let b = point(&v.second_curve_id, EntityPointV1::Center);
                for k in 0..2 {
                    add(EquationKind::Linear {
                        terms: vec![(2 * a + k, 1.0), (2 * b + k, -1.0)],
                        target: 0.0,
                    });
                    problem.aliases.push((2 * a + k, 2 * b + k));
                }
            }
            SketchConstraintV5::Horizontal(v) => {
                add(EquationKind::Legacy(Constraint2d::Horizontal {
                    id: id.clone(),
                    start_group: point(&v.line_id, EntityPointV1::Start),
                    end_group: point(&v.line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV5::Vertical(v) => add(EquationKind::Legacy(Constraint2d::Vertical {
                id: id.clone(),
                start_group: point(&v.line_id, EntityPointV1::Start),
                end_group: point(&v.line_id, EntityPointV1::End),
            })),
            SketchConstraintV5::Parallel(v) => add(EquationKind::Legacy(Constraint2d::Parallel {
                id: id.clone(),
                first_start_group: point(&v.first_line_id, EntityPointV1::Start),
                first_end_group: point(&v.first_line_id, EntityPointV1::End),
                second_start_group: point(&v.second_line_id, EntityPointV1::Start),
                second_end_group: point(&v.second_line_id, EntityPointV1::End),
            })),
            SketchConstraintV5::Perpendicular(v) => {
                add(EquationKind::Legacy(Constraint2d::Perpendicular {
                    id: id.clone(),
                    first_start_group: point(&v.first_line_id, EntityPointV1::Start),
                    first_end_group: point(&v.first_line_id, EntityPointV1::End),
                    second_start_group: point(&v.second_line_id, EntityPointV1::Start),
                    second_end_group: point(&v.second_line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV5::EqualLength(v) => {
                add(EquationKind::Legacy(Constraint2d::EqualLength {
                    id: id.clone(),
                    first_start_group: point(&v.first_line_id, EntityPointV1::Start),
                    first_end_group: point(&v.first_line_id, EntityPointV1::End),
                    second_start_group: point(&v.second_line_id, EntityPointV1::Start),
                    second_end_group: point(&v.second_line_id, EntityPointV1::End),
                }))
            }
            SketchConstraintV5::Angle(v) => add(EquationKind::Legacy(Constraint2d::Angle {
                id: id.clone(),
                first_start_group: point(&v.first_line_id, EntityPointV1::Start),
                first_end_group: point(&v.first_line_id, EntityPointV1::End),
                second_start_group: point(&v.second_line_id, EntityPointV1::Start),
                second_end_group: point(&v.second_line_id, EntityPointV1::End),
                value: v.value,
            })),
        }
    }
    // Ownership follows declared references, including zero derivatives at the seed.
    for e in &problem.equations {
        let mut columns = Vec::new();
        match &e.kind {
            EquationKind::Linear { terms, .. } => columns.extend(terms.iter().map(|(i, _)| *i)),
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
                    equation_terms(e, &problem.initial, point_count).map_err(|err| {
                        ContractError::new(ErrorCode::SolverDegenerate, err.message)
                            .with_reference(&e.id)
                    })?;
                columns.extend(terms.into_iter().map(|(i, _)| i));
            }
        }
        for col in columns {
            problem.owned[col] = true;
        }
    }
    for e in &sketch.entities {
        if let SketchEntityV1::Arc(a) = e {
            let center = point(&a.id, EntityPointV1::Center);
            let r = radius(&a.id);
            for role in [EntityPointV1::Start, EntityPointV1::End] {
                let p = point(&a.id, role);
                if !problem.owned[2 * p]
                    && !problem.owned[2 * p + 1]
                    && (problem.owned[2 * center]
                        || problem.owned[2 * center + 1]
                        || problem.owned[r])
                {
                    problem.passive_circle_points.push((p, center, r));
                }
            }
        }
    }
    for e in &sketch.entities {
        if let SketchEntityV1::Arc(a) = e {
            let center = point(&a.id, EntityPointV1::Center);
            let start = point(&a.id, EntityPointV1::Start);
            let end = point(&a.id, EntityPointV1::End);
            let r = radius(&a.id);
            let cols = [
                2 * center,
                2 * center + 1,
                2 * start,
                2 * start + 1,
                2 * end,
                2 * end + 1,
                r,
            ];
            if cols.iter().any(|i| problem.owned[*i]) {
                for col in cols {
                    problem.owned[col] = true;
                }
            }
            for p in [start, end] {
                problem.equations.push(Equation {
                    id: a.id.clone(),
                    intrinsic: true,
                    kind: EquationKind::Circle {
                        point: p,
                        center,
                        radius_column: r,
                    },
                });
            }
        }
    }
    problem.equations.sort_by(|a, b| {
        a.intrinsic
            .cmp(&b.intrinsic)
            .then_with(|| compare_protocol_ids(&a.id, &b.id))
    });
    let outcome = solve_coupled_2d(&problem).map_err(|e| {
        let code = match e.kind {
            SolveErrorKind2d::Invalid => ErrorCode::SolverInvalid,
            SolveErrorKind2d::Conflicting => ErrorCode::SolverConflicting,
            SolveErrorKind2d::Degenerate => ErrorCode::SolverDegenerate,
            SolveErrorKind2d::NonConvergent => ErrorCode::SolverNonConvergent,
        };
        let mut err = ContractError::new(code, e.message).at_path("$.sketch.constraints");
        if let Some(id) = e.constraint_id {
            if let Some(i) = sketch.constraints.iter().position(|c| c.id() == id) {
                err.path = Some(format!("$.sketch.constraints[{i}]"));
                if let SketchConstraintV5::RadialDimension(c) = &sketch.constraints[i] {
                    err.message = format!("{} Curve '{}'.", err.message, c.curve_id);
                    err.path = Some(format!("$.sketch.constraints[{i}].value"));
                }
                if let SketchConstraintV5::FixedPoint(c) = &sketch.constraints[i] {
                    err.message = format!(
                        "{} Fixed handle '{}' {:?}.",
                        err.message, c.point.entity_id, c.point.point
                    );
                    err.path = Some(format!("$.sketch.constraints[{i}].point"));
                }
            }
            err.reference_id = Some(id);
        }
        err
    })?;
    let pos = |g: usize| Point2V1 {
        x: outcome.values[2 * g],
        y: outcome.values[2 * g + 1],
    };
    let points: Vec<_> = handles
        .iter()
        .enumerate()
        .map(|(i, (id, role, _))| SolvedPointV9 {
            entity_id: id.clone(),
            point: *role,
            position: pos(group_for[i]),
        })
        .collect();
    let mut solved = sketch.clone();
    for entity in &mut solved.entities {
        match entity {
            SketchEntityV1::Line(l) => {
                l.start = pos(point(&l.id, EntityPointV1::Start));
                l.end = pos(point(&l.id, EntityPointV1::End));
            }
            SketchEntityV1::Circle(c) => {
                c.center = pos(point(&c.id, EntityPointV1::Center));
                c.radius = outcome.values[radius(&c.id)];
            }
            SketchEntityV1::Arc(a) => {
                let center = point(&a.id, EntityPointV1::Center);
                let start = point(&a.id, EntityPointV1::Start);
                let end = point(&a.id, EntityPointV1::End);
                let r = radius(&a.id);
                if [2 * center, 2 * start, 2 * end, r]
                    .iter()
                    .any(|i| problem.owned[*i])
                {
                    let (first, last) = arc_angles(a, pos(start), pos(end), pos(center))?;
                    a.center = pos(center);
                    a.radius = outcome.values[r];
                    a.start_angle = first;
                    a.end_angle = last;
                }
            }
        }
    }
    let mut per: HashMap<String, f64> = sketch
        .constraints
        .iter()
        .map(|c| (c.id().to_owned(), 0.0))
        .collect();
    for (id, r) in outcome.residuals {
        let v = per.get_mut(&id).expect("user equation has declaration");
        *v = v.max(r);
    }
    let mut per: Vec<_> = per
        .into_iter()
        .map(|(constraint_id, residual)| SolverConstraintResidualV3 {
            constraint_id,
            residual,
        })
        .collect();
    per.sort_by(|a, b| compare_protocol_ids(&a.constraint_id, &b.constraint_id));
    let variables = problem.initial.len();
    let dof = variables - outcome.rank;
    let classification = if problem.equations.len() > outcome.rank {
        SolverClassificationV3::RedundantCompatible
    } else if dof > 0 {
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
            .filter(|c| matches!(c, SketchConstraintV5::Coincident(_)))
            .count() as u32,
        intrinsic_equation_count: intrinsic_count as u32,
        user_equation_count: user_count as u32,
        active_variable_count: variables as u32,
        equation_count: problem.equations.len() as u32,
        numerical_rank: outcome.rank as u32,
        remaining_degrees_of_freedom: dof as u32,
        iterations: outcome.iterations as u32,
        maximum_residual: outcome.maximum_residual,
        per_constraint_residuals: per,
        classification,
    };
    Ok((solved, diagnostics, points))
}
