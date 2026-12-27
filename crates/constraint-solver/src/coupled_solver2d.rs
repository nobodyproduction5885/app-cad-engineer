//! Bounded v9 coupled equations. No coordinate-based topology discovery.
use crate::solver2d::{damped_minimum_norm_step, numerical_rank, scalar_residual_and_gradient};
use crate::{Constraint2d, Point2d, SolveError2d, SolveErrorKind2d, SolverConfig2d};
use nalgebra::{DMatrix, DVector};
use std::collections::HashMap;

pub const MAX_POINT_HANDLES: usize = 96;
pub const MAX_SCALAR_GROUPS: usize = 32;
pub const MAX_INTRINSIC_EQUATIONS: usize = 64;
pub const MAX_USER_EQUATIONS: usize = 192;
pub const MAX_VARIABLES: usize = 224;

#[derive(Clone, Debug)]
pub enum EquationKind {
    Legacy(Constraint2d),
    Linear {
        terms: Vec<(usize, f64)>,
        target: f64,
    },
    PointOnLine {
        point: usize,
        start: usize,
        end: usize,
    },
    Circle {
        point: usize,
        center: usize,
        radius_column: usize,
    },
}
#[derive(Clone, Debug)]
pub struct Equation {
    pub id: String,
    pub intrinsic: bool,
    pub kind: EquationKind,
}
#[derive(Clone, Debug)]
pub struct CoupledProblem {
    pub point_handle_count: usize,
    pub point_group_count: usize,
    pub scalar_group_count: usize,
    pub initial: Vec<f64>,
    pub owned: Vec<bool>,
    pub equations: Vec<Equation>,
    /// Exact linear identities still have explicit diagnostic equations.
    pub aliases: Vec<(usize, usize)>,
    pub fixed: Vec<(usize, f64, String)>,
    /// Seed unreferenced arc endpoints after exact center/radius targets; these stay free variables.
    pub passive_circle_points: Vec<(usize, usize, usize)>,
}
#[derive(Debug)]
pub struct CoupledOutcome {
    pub values: Vec<f64>,
    pub iterations: usize,
    pub rank: usize,
    pub maximum_residual: f64,
    pub residuals: Vec<(String, f64)>,
}

pub fn within_budget(
    handles: usize,
    scalars: usize,
    intrinsic: usize,
    user: usize,
    variables: usize,
) -> bool {
    handles <= MAX_POINT_HANDLES
        && scalars <= MAX_SCALAR_GROUPS
        && intrinsic <= MAX_INTRINSIC_EQUATIONS
        && user <= MAX_USER_EQUATIONS
        && variables <= MAX_VARIABLES
}
fn invalid(message: &str) -> SolveError2d {
    SolveError2d::new(SolveErrorKind2d::Invalid, message)
}

/// Analytic scalar residual and sparse Jacobian in full source variable order.
pub fn equation_terms(
    e: &Equation,
    x: &[f64],
    point_count: usize,
) -> Result<(f64, Vec<(usize, f64)>), SolveError2d> {
    if point_count > MAX_POINT_HANDLES || x.len() < 2 * point_count || x.len() > MAX_VARIABLES {
        return Err(invalid("Invalid coupled equation variable shape.").for_constraint(&e.id));
    }
    let groups: Vec<usize> = match &e.kind {
        EquationKind::Linear { terms, target } => {
            if !target.is_finite() || terms.iter().any(|(i, c)| *i >= x.len() || !c.is_finite()) {
                return Err(invalid("Invalid linear equation column.").for_constraint(&e.id));
            }
            vec![]
        }
        EquationKind::Circle {
            point,
            center,
            radius_column,
        } => {
            if *radius_column < 2 * point_count || *radius_column >= x.len() {
                return Err(invalid("Invalid circle radius column.").for_constraint(&e.id));
            }
            vec![*point, *center]
        }
        EquationKind::PointOnLine { point, start, end } => vec![*point, *start, *end],
        EquationKind::Legacy(c) => match c {
            Constraint2d::Distance {
                first_group,
                second_group,
                ..
            } => vec![*first_group, *second_group],
            Constraint2d::Horizontal {
                start_group,
                end_group,
                ..
            }
            | Constraint2d::Vertical {
                start_group,
                end_group,
                ..
            } => vec![*start_group, *end_group],
            Constraint2d::Parallel {
                first_start_group,
                first_end_group,
                second_start_group,
                second_end_group,
                ..
            }
            | Constraint2d::Perpendicular {
                first_start_group,
                first_end_group,
                second_start_group,
                second_end_group,
                ..
            }
            | Constraint2d::EqualLength {
                first_start_group,
                first_end_group,
                second_start_group,
                second_end_group,
                ..
            }
            | Constraint2d::Angle {
                first_start_group,
                first_end_group,
                second_start_group,
                second_end_group,
                ..
            } => vec![
                *first_start_group,
                *first_end_group,
                *second_start_group,
                *second_end_group,
            ],
            _ => {
                return Err(
                    invalid("Multi-row relations require explicit scalar equations.")
                        .for_constraint(&e.id),
                )
            }
        },
    };
    if groups.iter().any(|i| *i >= point_count) {
        return Err(invalid("Invalid coupled point group.").for_constraint(&e.id));
    }
    let coordinate = |p: usize| (x[2 * p], x[2 * p + 1]);
    let answer = match &e.kind {
        EquationKind::Linear { terms, target } => (
            terms.iter().map(|(i, c)| x[*i] * c).sum::<f64>() - target,
            terms.clone(),
        ),
        EquationKind::Legacy(c) => {
            let points: Vec<_> = (0..point_count)
                .map(|i| Point2d {
                    x: x[2 * i],
                    y: x[2 * i + 1],
                })
                .collect();
            let (r, g) = scalar_residual_and_gradient(&points, c, 1e-12)?;
            (
                r,
                g.into_iter()
                    .flat_map(|(i, a, b)| [(2 * i, a), (2 * i + 1, b)])
                    .collect(),
            )
        }
        EquationKind::Circle {
            point,
            center,
            radius_column,
        } => {
            let (px, py) = coordinate(*point);
            let (cx, cy) = coordinate(*center);
            let dx = px - cx;
            let dy = py - cy;
            let length = dx.hypot(dy);
            if length <= 1e-12 {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Degenerate,
                    "Circle incidence has a collapsed endpoint/center direction.",
                )
                .for_constraint(&e.id));
            }
            (
                length - x[*radius_column],
                vec![
                    (2 * point, dx / length),
                    (2 * point + 1, dy / length),
                    (2 * center, -dx / length),
                    (2 * center + 1, -dy / length),
                    (*radius_column, -1.0),
                ],
            )
        }
        EquationKind::PointOnLine { point, start, end } => {
            let (px, py) = coordinate(*point);
            let (ax, ay) = coordinate(*start);
            let (bx, by) = coordinate(*end);
            let dx = bx - ax;
            let dy = by - ay;
            let ux = px - ax;
            let uy = py - ay;
            let length = dx.hypot(dy);
            if length <= 1e-12 {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Degenerate,
                    "Point-on-line references a collapsed supporting line.",
                )
                .for_constraint(&e.id));
            }
            let r = (dx * uy - dy * ux) / length;
            let ex = uy / length - r * dx / (length * length);
            let ey = -ux / length - r * dy / (length * length);
            let pxg = -dy / length;
            let pyg = dx / length;
            (
                r,
                vec![
                    (2 * point, pxg),
                    (2 * point + 1, pyg),
                    (2 * end, ex),
                    (2 * end + 1, ey),
                    (2 * start, -pxg - ex),
                    (2 * start + 1, -pyg - ey),
                ],
            )
        }
    };
    if !answer.0.is_finite() || answer.1.iter().any(|(_, v)| !v.is_finite()) {
        return Err(invalid("Non-finite coupled equation.").for_constraint(&e.id));
    }
    Ok(answer)
}
fn root(parents: &[usize], mut i: usize) -> usize {
    while parents[i] != i {
        i = parents[i];
    }
    i
}
fn system(
    problem: &CoupledProblem,
    x: &[f64],
    columns: &[Option<usize>],
    count: usize,
) -> Result<(DVector<f64>, DMatrix<f64>), SolveError2d> {
    let mut r = DVector::zeros(problem.equations.len());
    let mut j = DMatrix::zeros(problem.equations.len(), count);
    for (row, e) in problem.equations.iter().enumerate() {
        let (residual, terms) = equation_terms(e, x, problem.point_group_count)?;
        r[row] = residual;
        for (col, value) in terms {
            if let Some(mapped) = columns[col] {
                j[(row, mapped)] += value;
            }
        }
    }
    Ok((r, j))
}
fn conflict(problem: &CoupledProblem, residual: &DVector<f64>, message: &str) -> SolveError2d {
    let mut e = SolveError2d::new(SolveErrorKind2d::Conflicting, message);
    if let Some((i, _)) = residual
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.abs().total_cmp(&b.1.abs()))
    {
        e = e.for_constraint(&problem.equations[i].id);
    }
    e
}

pub fn solve_coupled_2d(problem: &CoupledProblem) -> Result<CoupledOutcome, SolveError2d> {
    let intrinsic = problem.equations.iter().filter(|e| e.intrinsic).count();
    let n = problem.initial.len();
    if !within_budget(
        problem.point_handle_count,
        problem.scalar_group_count,
        intrinsic,
        problem.equations.len() - intrinsic,
        n,
    ) {
        return Err(invalid(
            "Coupled solver resource limit exceeded before matrix allocation.",
        ));
    }
    if problem.point_group_count > problem.point_handle_count
        || n != 2 * problem.point_group_count + problem.scalar_group_count
        || problem.owned.len() != n
        || problem.initial.iter().any(|v| !v.is_finite())
        || problem.initial[2 * problem.point_group_count..]
            .iter()
            .any(|v| *v <= 0.0)
    {
        return Err(invalid("Invalid coupled source variables."));
    }
    let mut parents: Vec<_> = (0..n).collect();
    for &(a, b) in &problem.aliases {
        if a >= n || b >= n {
            return Err(invalid("Invalid coupled identity column."));
        }
        let a = root(&parents, a);
        let b = root(&parents, b);
        parents[a.max(b)] = a.min(b);
    }
    let roots: Vec<_> = (0..n).map(|i| root(&parents, i)).collect();
    let mut targets: HashMap<usize, (f64, &str)> = HashMap::new();
    for (i, value, id) in &problem.fixed {
        if *i >= n || !value.is_finite() || (*i >= 2 * problem.point_group_count && *value <= 0.0) {
            return Err(invalid("Invalid coupled exact target."));
        }
        if let Some((previous, _)) = targets.get(&roots[*i]) {
            if previous != value {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Conflicting,
                    "Incompatible exact targets in one authoritative component.",
                )
                .for_constraint(id));
            }
        }
        targets.insert(roots[*i], (*value, id));
    }
    let mut means = vec![0.0; n];
    let mut counts = vec![0; n];
    let mut owned = vec![false; n];
    for (i, &r) in roots.iter().enumerate() {
        counts[r] += 1;
        means[r] += (problem.initial[i] - means[r]) / f64::from(counts[r]);
        owned[r] |= problem.owned[i];
    }
    let mut columns = vec![None; n];
    let mut free = 0;
    for i in 0..n {
        if roots[i] == i && owned[i] && !targets.contains_key(&i) {
            columns[i] = Some(free);
            free += 1;
        }
    }
    for i in 0..n {
        columns[i] = columns[roots[i]];
    }
    let mut x: Vec<_> = (0..n)
        .map(|i| targets.get(&roots[i]).map_or(means[roots[i]], |v| v.0))
        .collect();
    for &(point, center, radius) in &problem.passive_circle_points {
        if point >= problem.point_group_count
            || center >= problem.point_group_count
            || radius < 2 * problem.point_group_count
            || radius >= n
        {
            return Err(invalid("Invalid passive arc seed reference."));
        }
        let dx = problem.initial[2 * point] - problem.initial[2 * center];
        let dy = problem.initial[2 * point + 1] - problem.initial[2 * center + 1];
        let length = dx.hypot(dy);
        if length <= 1e-12 {
            return Err(invalid("Collapsed passive arc seed."));
        }
        x[2 * point] = x[2 * center] + x[radius] * dx / length;
        x[2 * point + 1] = x[2 * center + 1] + x[radius] * dy / length;
    }
    let config = SolverConfig2d::default();
    let mut damping = config.initial_damping;
    let mut iterations = 0;
    let (mut residual, mut jacobian) = system(problem, &x, &columns, free)?;
    while residual.amax() > config.residual_tolerance {
        if iterations == config.max_iterations {
            return Err(SolveError2d::new(
                SolveErrorKind2d::NonConvergent,
                "Coupled solve exceeded 64 iterations.",
            ));
        }
        if free == 0 {
            return Err(conflict(
                problem,
                &residual,
                "Exact targets leave no movable direction for incidence.",
            ));
        }
        let cost = residual.norm_squared();
        let mut accepted = None;
        for _ in 0..config.max_damping_trials {
            let step =
                damped_minimum_norm_step(&jacobian, &residual, damping, config.rank_tolerance)?;
            if step.iter().any(|v| !v.is_finite()) {
                return Err(invalid("Non-finite coupled step."));
            }
            if step.norm() <= config.step_tolerance {
                return Err(conflict(
                    problem,
                    &residual,
                    "Coupled solve is stationary above tolerance.",
                ));
            }
            let trial: Vec<_> = x
                .iter()
                .enumerate()
                .map(|(i, v)| v + columns[i].map_or(0.0, |c| step[c]))
                .collect();
            if trial.iter().all(|v| v.is_finite())
                && trial[2 * problem.point_group_count..]
                    .iter()
                    .all(|v| *v > 0.0)
            {
                if let Ok((r, j)) = system(problem, &trial, &columns, free) {
                    if r.norm_squared() < cost {
                        accepted = Some((trial, r, j));
                        break;
                    }
                }
            }
            damping *= 10.0;
        }
        let Some((trial, r, j)) = accepted else {
            return Err(conflict(
                problem,
                &residual,
                "No admissible decreasing coupled step within 12 damping trials.",
            ));
        };
        x = trial;
        residual = r;
        jacobian = j;
        iterations += 1;
        damping = (damping * 0.1).max(1e-15);
    }
    let full_columns: Vec<_> = (0..n).map(Some).collect();
    let (_, full) = system(problem, &x, &full_columns, n)?;
    let rank = if full.nrows() == 0 || full.ncols() == 0 {
        0
    } else {
        numerical_rank(full, config.rank_tolerance)
    };
    let residuals = problem
        .equations
        .iter()
        .zip(residual.iter())
        .filter(|(e, _)| !e.intrinsic)
        .map(|(e, r)| (e.id.clone(), r.abs()))
        .collect();
    Ok(CoupledOutcome {
        values: x,
        iterations,
        rank,
        maximum_residual: residual.amax(),
        residuals,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incidence_jacobians_match_finite_differences_at_oblique_scales() {
        for scale in [0.01, 1.0, 100.0] {
            let x = vec![
                0.4 * scale,
                0.7 * scale,
                -0.3 * scale,
                0.1 * scale,
                0.9 * scale,
                1.4 * scale,
                1.2 * scale,
            ];
            for kind in [
                EquationKind::PointOnLine {
                    point: 0,
                    start: 1,
                    end: 2,
                },
                EquationKind::Circle {
                    point: 0,
                    center: 1,
                    radius_column: 6,
                },
            ] {
                let e = Equation {
                    id: "equation".into(),
                    intrinsic: false,
                    kind,
                };
                let (_, g) = equation_terms(&e, &x, 3).unwrap();
                let mut analytic = vec![0.0; x.len()];
                for (i, v) in g {
                    analytic[i] += v;
                }
                for i in 0..x.len() {
                    let h = scale * 1e-5;
                    let mut a = x.clone();
                    let mut b = x.clone();
                    a[i] += h;
                    b[i] -= h;
                    let numeric = (equation_terms(&e, &a, 3).unwrap().0
                        - equation_terms(&e, &b, 3).unwrap().0)
                        / (2.0 * h);
                    assert!(
                        (analytic[i] - numeric).abs() < 1e-7,
                        "column {i}: {} vs {numeric}",
                        analytic[i]
                    );
                }
            }
        }
    }
    #[test]
    fn resource_limits_reject_before_matrix_allocation() {
        assert!(within_budget(96, 32, 64, 192, 224));
        for (p, s, i, u, v) in [
            (97, 0, 0, 0, 0),
            (0, 33, 0, 0, 0),
            (0, 0, 65, 0, 0),
            (0, 0, 0, 193, 0),
            (0, 0, 0, 0, 225),
        ] {
            assert!(!within_budget(p, s, i, u, v));
        }
    }
}
