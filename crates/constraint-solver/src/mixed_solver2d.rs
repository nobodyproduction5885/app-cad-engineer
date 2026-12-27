use crate::{
    compare_protocol_ids,
    solver2d::{
        solve_2d, Constraint2d, ConstraintResidual2d, Point2d, PointGroup2d, SolveClassification2d,
        SolveError2d, SolveErrorKind2d, SolverConfig2d,
    },
};
use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ScalarGroup2d {
    pub id: String,
    pub seed: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ScalarDimensionMode2d {
    Radius,
    Diameter,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum ScalarConstraint2d {
    RadialDimension {
        id: String,
        scalar_group: usize,
        mode: ScalarDimensionMode2d,
        value: f64,
    },
    EqualRadius {
        id: String,
        first_group: usize,
        second_group: usize,
    },
}

impl ScalarConstraint2d {
    pub fn id(&self) -> &str {
        match self {
            Self::RadialDimension { id, .. } | Self::EqualRadius { id, .. } => id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MixedSolveDiagnostics2d {
    pub iterations: usize,
    pub point_group_count: usize,
    pub scalar_group_count: usize,
    pub active_variable_count: usize,
    pub equation_count: usize,
    pub numerical_rank: usize,
    pub remaining_degrees_of_freedom: usize,
    pub maximum_residual: f64,
    pub per_constraint_residuals: Vec<ConstraintResidual2d>,
    pub classification: SolveClassification2d,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MixedSolveOutcome2d {
    pub points: Vec<Point2d>,
    pub scalars: Vec<f64>,
    pub diagnostics: MixedSolveDiagnostics2d,
}

struct UnionFind {
    parents: Vec<usize>,
}

impl UnionFind {
    fn new(count: usize) -> Self {
        Self {
            parents: (0..count).collect(),
        }
    }

    fn find(&mut self, value: usize) -> usize {
        let parent = self.parents[value];
        if parent == value {
            value
        } else {
            let root = self.find(parent);
            self.parents[value] = root;
            root
        }
    }

    fn union(&mut self, first: usize, second: usize) {
        let first_root = self.find(first);
        let second_root = self.find(second);
        if first_root == second_root {
            return;
        }
        let (root, child) = if first_root < second_root {
            (first_root, second_root)
        } else {
            (second_root, first_root)
        };
        self.parents[child] = root;
    }
}

struct PreparedScalarProblem<'a> {
    constraints: Vec<&'a ScalarConstraint2d>,
    fixed_values: Vec<Option<f64>>,
    free_columns: Vec<Option<usize>>,
    free_variable_count: usize,
    component_roots: Vec<usize>,
}

struct ScalarSolveDiagnostics {
    iterations: usize,
    equation_count: usize,
    numerical_rank: usize,
    maximum_residual: f64,
    per_constraint_residuals: Vec<ConstraintResidual2d>,
}

struct ScalarSolveOutcome {
    values: Vec<f64>,
    diagnostics: ScalarSolveDiagnostics,
}

fn validate_config(config: SolverConfig2d) -> Result<(), SolveError2d> {
    if config.max_iterations == 0 || config.max_damping_trials == 0 {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Invalid,
            "Solver iteration and damping-trial limits must be greater than zero.",
        ));
    }
    for (name, value) in [
        ("residualTolerance", config.residual_tolerance),
        ("stepTolerance", config.step_tolerance),
        ("rankTolerance", config.rank_tolerance),
        ("initialDamping", config.initial_damping),
    ] {
        if !value.is_finite() || value <= 0.0 {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Solver {name} must be finite and greater than zero."),
            ));
        }
    }
    Ok(())
}

fn target_radius(mode: ScalarDimensionMode2d, value: f64) -> f64 {
    match mode {
        ScalarDimensionMode2d::Radius => value,
        ScalarDimensionMode2d::Diameter => value / 2.0,
    }
}

fn prepare_scalar_problem<'a>(
    scalar_groups: &[ScalarGroup2d],
    constraints: &'a [ScalarConstraint2d],
    config: SolverConfig2d,
) -> Result<PreparedScalarProblem<'a>, SolveError2d> {
    validate_config(config)?;
    let mut group_ids = HashSet::new();
    for group in scalar_groups {
        if group.id.is_empty() || group.id.trim() != group.id {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                "Scalar-group IDs must be non-empty without surrounding whitespace.",
            ));
        }
        if !group_ids.insert(group.id.as_str()) {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Duplicate scalar-group ID '{}'.", group.id),
            )
            .for_scalar_group(&group.id));
        }
        if !group.seed.is_finite() || group.seed <= 0.0 {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!(
                    "Scalar group '{}' must have a finite strictly positive seed radius.",
                    group.id
                ),
            )
            .for_scalar_group(&group.id));
        }
    }

    let mut ordered: Vec<&ScalarConstraint2d> = constraints.iter().collect();
    ordered.sort_by(|left, right| compare_protocol_ids(left.id(), right.id()));
    let mut constraint_ids = HashSet::new();
    let mut fixed_values: Vec<Option<f64>> = vec![None; scalar_groups.len()];
    let mut fixed_sources: Vec<Option<&str>> = vec![None; scalar_groups.len()];
    let mut components = UnionFind::new(scalar_groups.len());

    for constraint in &ordered {
        let id = constraint.id();
        if id.is_empty() || id.trim() != id || !constraint_ids.insert(id) {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Constraint ID '{id}' is empty, malformed, or duplicated."),
            )
            .for_constraint(id));
        }
        match constraint {
            ScalarConstraint2d::RadialDimension {
                scalar_group,
                mode,
                value,
                ..
            } => {
                if *scalar_group >= scalar_groups.len() {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!(
                            "Radial dimension constraint '{id}' references a missing scalar group."
                        ),
                    )
                    .for_constraint(id));
                }
                if !value.is_finite() || *value <= 0.0 {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!(
                            "Radial dimension constraint '{id}' must have a finite strictly positive value."
                        ),
                    )
                    .for_constraint(id)
                    .for_scalar_group(&scalar_groups[*scalar_group].id));
                }
                let target = target_radius(*mode, *value);
                if !target.is_finite() || target <= 0.0 {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!(
                            "Radial dimension constraint '{id}' produced an invalid target radius."
                        ),
                    )
                    .for_constraint(id)
                    .for_scalar_group(&scalar_groups[*scalar_group].id));
                }
                if let Some(existing) = fixed_values[*scalar_group] {
                    if existing.to_bits() != target.to_bits() {
                        let first_id = fixed_sources[*scalar_group].expect("fixed source exists");
                        return Err(SolveError2d::new(
                            SolveErrorKind2d::Conflicting,
                            format!(
                                "Radial dimensions '{first_id}' and '{id}' require incompatible exact target radii."
                            ),
                        )
                        .for_constraint(id)
                        .for_scalar_group(&scalar_groups[*scalar_group].id));
                    }
                } else {
                    fixed_values[*scalar_group] = Some(target);
                    fixed_sources[*scalar_group] = Some(id);
                }
            }
            ScalarConstraint2d::EqualRadius {
                first_group,
                second_group,
                ..
            } => {
                if *first_group >= scalar_groups.len() || *second_group >= scalar_groups.len() {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!(
                            "Equal-radius constraint '{id}' references a missing scalar group."
                        ),
                    )
                    .for_constraint(id));
                }
                if first_group == second_group {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Degenerate,
                        format!(
                            "Equal-radius constraint '{id}' must reference two distinct scalar groups."
                        ),
                    )
                    .for_constraint(id)
                    .for_scalar_group(&scalar_groups[*first_group].id));
                }
                components.union(*first_group, *second_group);
            }
        }
    }

    let mut component_targets: HashMap<usize, (f64, &str, usize)> = HashMap::new();
    for group_index in 0..scalar_groups.len() {
        let Some(target) = fixed_values[group_index] else {
            continue;
        };
        let root = components.find(group_index);
        let source = fixed_sources[group_index].expect("fixed value has source");
        if let Some((existing, first_source, first_group)) = component_targets.get(&root) {
            if existing.to_bits() != target.to_bits() {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Conflicting,
                    format!(
                        "Radial dimensions '{first_source}' and '{source}' anchor one equal-radius chain to incompatible exact radii."
                    ),
                )
                .for_constraint(source)
                .for_scalar_group(format!(
                    "{} / {}",
                    scalar_groups[*first_group].id, scalar_groups[group_index].id
                )));
            }
        } else {
            component_targets.insert(root, (target, source, group_index));
        }
    }

    let mut component_roots = Vec::with_capacity(scalar_groups.len());
    for (group_index, fixed_value) in fixed_values.iter_mut().enumerate() {
        let root = components.find(group_index);
        component_roots.push(root);
        *fixed_value = component_targets.get(&root).map(|(value, _, _)| *value);
    }

    let mut free_columns = vec![None; scalar_groups.len()];
    let mut next_column = 0;
    for (group_index, fixed) in fixed_values.iter().enumerate() {
        if fixed.is_none() {
            free_columns[group_index] = Some(next_column);
            next_column += 1;
        }
    }
    Ok(PreparedScalarProblem {
        constraints: ordered,
        fixed_values,
        free_columns,
        free_variable_count: next_column,
        component_roots,
    })
}

type ScalarGradientTerm = (usize, f64);

fn scalar_residual_and_gradient(
    scalars: &[f64],
    constraint: &ScalarConstraint2d,
) -> Result<(f64, Vec<ScalarGradientTerm>), SolveError2d> {
    let (id, residual, gradient): (&str, f64, Vec<ScalarGradientTerm>) = match constraint {
        ScalarConstraint2d::RadialDimension {
            id,
            scalar_group,
            mode,
            value,
        } => match mode {
            ScalarDimensionMode2d::Radius => (
                id,
                scalars[*scalar_group] - value,
                vec![(*scalar_group, 1.0)],
            ),
            ScalarDimensionMode2d::Diameter => (
                id,
                2.0 * scalars[*scalar_group] - value,
                vec![(*scalar_group, 2.0)],
            ),
        },
        ScalarConstraint2d::EqualRadius {
            id,
            first_group,
            second_group,
        } => (
            id,
            scalars[*first_group] - scalars[*second_group],
            vec![(*first_group, 1.0), (*second_group, -1.0)],
        ),
    };
    if !residual.is_finite() || gradient.iter().any(|(_, value)| !value.is_finite()) {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Invalid,
            format!("Scalar constraint '{id}' generated a non-finite value."),
        )
        .for_constraint(id));
    }
    Ok((residual, gradient))
}

fn build_free_scalar_system(
    scalars: &[f64],
    problem: &PreparedScalarProblem<'_>,
) -> Result<(DVector<f64>, DMatrix<f64>, f64), SolveError2d> {
    let equation_count = problem
        .constraints
        .iter()
        .filter(|constraint| matches!(constraint, ScalarConstraint2d::EqualRadius { .. }))
        .count();
    let mut residuals = DVector::zeros(equation_count);
    let mut jacobian = DMatrix::zeros(equation_count, problem.free_variable_count);
    let mut maximum_residual: f64 = 0.0;
    let mut row = 0;
    for constraint in &problem.constraints {
        if matches!(constraint, ScalarConstraint2d::RadialDimension { .. }) {
            continue;
        }
        let (residual, gradient) = scalar_residual_and_gradient(scalars, constraint)?;
        residuals[row] = residual;
        maximum_residual = maximum_residual.max(residual.abs());
        for (group, value) in gradient {
            if let Some(column) = problem.free_columns[group] {
                jacobian[(row, column)] += value;
            }
        }
        row += 1;
    }
    Ok((residuals, jacobian, maximum_residual))
}

fn apply_scalar_step(
    scalars: &[f64],
    free_columns: &[Option<usize>],
    step: &DVector<f64>,
) -> Result<Option<Vec<f64>>, SolveError2d> {
    let mut trial = scalars.to_vec();
    for (group_index, column) in free_columns.iter().enumerate() {
        let Some(column) = column else { continue };
        trial[group_index] += step[*column];
        if !trial[group_index].is_finite() {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                "The solver generated a non-finite scalar trial state.",
            ));
        }
        if trial[group_index] <= 0.0 {
            return Ok(None);
        }
    }
    Ok(Some(trial))
}

fn damped_minimum_norm_step(
    jacobian: &DMatrix<f64>,
    residuals: &DVector<f64>,
    damping: f64,
    rank_tolerance: f64,
) -> Result<DVector<f64>, SolveError2d> {
    let rows = jacobian.nrows();
    let columns = jacobian.ncols();
    if columns == 0 {
        return Ok(DVector::zeros(0));
    }
    let mut augmented = DMatrix::zeros(rows + columns, columns);
    augmented
        .view_mut((0, 0), (rows, columns))
        .copy_from(jacobian);
    let root_damping = damping.sqrt();
    for column in 0..columns {
        augmented[(rows + column, column)] = root_damping;
    }
    let mut right_hand_side = DVector::zeros(rows + columns);
    for row in 0..rows {
        right_hand_side[row] = -residuals[row];
    }
    augmented
        .svd(true, true)
        .solve(&right_hand_side, rank_tolerance)
        .map_err(|message| {
            SolveError2d::new(
                SolveErrorKind2d::NonConvergent,
                format!("Failed to compute the deterministic scalar minimum-norm step: {message}"),
            )
        })
}

fn scalar_constraint_residuals(
    scalars: &[f64],
    constraints: &[&ScalarConstraint2d],
) -> Result<Vec<ConstraintResidual2d>, SolveError2d> {
    constraints
        .iter()
        .map(|constraint| {
            let (residual, _) = scalar_residual_and_gradient(scalars, constraint)?;
            Ok(ConstraintResidual2d {
                constraint_id: constraint.id().to_owned(),
                residual: residual.abs(),
            })
        })
        .collect()
}

fn scalar_full_jacobian(
    scalars: &[f64],
    constraints: &[&ScalarConstraint2d],
) -> Result<DMatrix<f64>, SolveError2d> {
    let mut jacobian = DMatrix::zeros(constraints.len(), scalars.len());
    for (row, constraint) in constraints.iter().enumerate() {
        let (_, gradient) = scalar_residual_and_gradient(scalars, constraint)?;
        for (group, value) in gradient {
            jacobian[(row, group)] += value;
        }
    }
    Ok(jacobian)
}

fn numerical_rank(matrix: DMatrix<f64>, relative_tolerance: f64) -> usize {
    if matrix.nrows() == 0 || matrix.ncols() == 0 {
        return 0;
    }
    let scale = matrix.nrows().max(matrix.ncols()) as f64;
    let singular_values = matrix.svd(false, false).singular_values;
    let maximum = singular_values.iter().copied().fold(0.0_f64, f64::max);
    if maximum == 0.0 {
        return 0;
    }
    let threshold = relative_tolerance * scale * maximum;
    singular_values
        .iter()
        .filter(|value| **value > threshold)
        .count()
}

fn canonicalize_equal_components(
    scalars: &mut [f64],
    scalar_groups: &[ScalarGroup2d],
    problem: &PreparedScalarProblem<'_>,
) {
    let mut members: HashMap<usize, Vec<usize>> = HashMap::new();
    for (group_index, root) in problem.component_roots.iter().copied().enumerate() {
        members.entry(root).or_default().push(group_index);
    }
    for component in members.values() {
        if component.len() < 2 || problem.fixed_values[component[0]].is_some() {
            continue;
        }
        let mut mean = scalar_groups[component[0]].seed;
        for (offset, group_index) in component.iter().copied().enumerate().skip(1) {
            mean += (scalar_groups[group_index].seed - mean) / (offset + 1) as f64;
        }
        for group_index in component {
            scalars[*group_index] = mean;
        }
    }
}

fn finish_scalar_solve(
    mut scalars: Vec<f64>,
    scalar_groups: &[ScalarGroup2d],
    problem: &PreparedScalarProblem<'_>,
    iterations: usize,
    config: SolverConfig2d,
) -> Result<ScalarSolveOutcome, SolveError2d> {
    canonicalize_equal_components(&mut scalars, scalar_groups, problem);
    if scalars
        .iter()
        .any(|value| !value.is_finite() || *value <= 0.0)
    {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Invalid,
            "The solver generated a non-finite or non-positive successful radius.",
        ));
    }
    let per_constraint_residuals = scalar_constraint_residuals(&scalars, &problem.constraints)?;
    let maximum_residual = per_constraint_residuals
        .iter()
        .map(|item| item.residual)
        .fold(0.0_f64, f64::max);
    if !maximum_residual.is_finite() || maximum_residual > config.residual_tolerance {
        let mut error = SolveError2d::new(
            SolveErrorKind2d::Conflicting,
            format!(
                "The scalar system is stationary with maximum residual {maximum_residual:e}, above tolerance {:e}.",
                config.residual_tolerance
            ),
        );
        if let Some(residual) = per_constraint_residuals
            .iter()
            .max_by(|left, right| left.residual.total_cmp(&right.residual))
        {
            error = error.for_constraint(&residual.constraint_id);
        }
        return Err(error);
    }
    let equation_count = problem.constraints.len();
    let numerical_rank = numerical_rank(
        scalar_full_jacobian(&scalars, &problem.constraints)?,
        config.rank_tolerance,
    );
    Ok(ScalarSolveOutcome {
        values: scalars,
        diagnostics: ScalarSolveDiagnostics {
            iterations,
            equation_count,
            numerical_rank,
            maximum_residual,
            per_constraint_residuals,
        },
    })
}

fn solve_scalars(
    scalar_groups: &[ScalarGroup2d],
    constraints: &[ScalarConstraint2d],
    config: SolverConfig2d,
) -> Result<ScalarSolveOutcome, SolveError2d> {
    let problem = prepare_scalar_problem(scalar_groups, constraints, config)?;
    let mut scalars: Vec<f64> = scalar_groups.iter().map(|group| group.seed).collect();
    for (group_index, fixed) in problem.fixed_values.iter().enumerate() {
        if let Some(value) = fixed {
            scalars[group_index] = *value;
        }
    }

    let (mut residuals, mut jacobian, mut maximum_residual) =
        build_free_scalar_system(&scalars, &problem)?;
    if maximum_residual <= config.residual_tolerance {
        return finish_scalar_solve(scalars, scalar_groups, &problem, 0, config);
    }
    if problem.free_variable_count == 0 || jacobian.iter().all(|value| *value == 0.0) {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Conflicting,
            "The scalar system has a nonzero residual and no movable direction.",
        ));
    }

    let mut damping = config.initial_damping;
    for iteration in 1..=config.max_iterations {
        let current_cost = residuals.norm_squared();
        let mut accepted = None;
        let mut rejected_nonpositive = false;
        for _ in 0..config.max_damping_trials {
            let step =
                damped_minimum_norm_step(&jacobian, &residuals, damping, config.rank_tolerance)?;
            if step.iter().any(|value| !value.is_finite()) {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Invalid,
                    "The solver generated a non-finite scalar step.",
                ));
            }
            if step.norm() <= config.step_tolerance {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Conflicting,
                    "The scalar system is stationary above the residual tolerance.",
                ));
            }
            let Some(trial) = apply_scalar_step(&scalars, &problem.free_columns, &step)? else {
                rejected_nonpositive = true;
                damping *= 10.0;
                continue;
            };
            let (trial_residuals, trial_jacobian, trial_maximum) =
                build_free_scalar_system(&trial, &problem)?;
            if trial_residuals.norm_squared() < current_cost {
                accepted = Some((trial, trial_residuals, trial_jacobian, trial_maximum));
                damping = (damping * 0.25).max(1.0e-15);
                break;
            }
            damping *= 10.0;
            if !damping.is_finite() {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::NonConvergent,
                    "Scalar solver damping became non-finite.",
                ));
            }
        }
        let Some((next_scalars, next_residuals, next_jacobian, next_maximum)) = accepted else {
            return Err(SolveError2d::new(
                if rejected_nonpositive {
                    SolveErrorKind2d::NonConvergent
                } else {
                    SolveErrorKind2d::Conflicting
                },
                if rejected_nonpositive {
                    "Every deterministic damped scalar trial reached or crossed zero radius."
                } else {
                    "No deterministic damped scalar step reduced the residual."
                },
            ));
        };
        scalars = next_scalars;
        residuals = next_residuals;
        jacobian = next_jacobian;
        maximum_residual = next_maximum;
        if maximum_residual <= config.residual_tolerance {
            return finish_scalar_solve(scalars, scalar_groups, &problem, iteration, config);
        }
    }

    Err(SolveError2d::new(
        SolveErrorKind2d::NonConvergent,
        format!(
            "Scalar solver did not converge within {} iterations; maximum residual is {maximum_residual:e}.",
            config.max_iterations
        ),
    ))
}

/// Solve the versioned mixed 2D point/radius problem atomically.
///
/// Point variables retain the established deterministic solver behavior.
/// Radius variables form an independent positive scalar block. The combined
/// diagnostics describe the full block-diagonal Jacobian before exact fixed
/// point and radial-target elimination.
pub fn solve_mixed_2d(
    point_groups: &[PointGroup2d],
    scalar_groups: &[ScalarGroup2d],
    point_constraints: &[Constraint2d],
    scalar_constraints: &[ScalarConstraint2d],
    config: SolverConfig2d,
) -> Result<MixedSolveOutcome2d, SolveError2d> {
    let mut ids = HashSet::new();
    for id in point_constraints
        .iter()
        .map(Constraint2d::id)
        .chain(scalar_constraints.iter().map(ScalarConstraint2d::id))
    {
        if !ids.insert(id) {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Constraint ID '{id}' is duplicated across mixed variable blocks."),
            )
            .for_constraint(id));
        }
    }

    let point_outcome = solve_2d(point_groups, point_constraints, config)?;
    let scalar_outcome = solve_scalars(scalar_groups, scalar_constraints, config)?;
    let point_diagnostics = point_outcome.diagnostics;
    let scalar_diagnostics = scalar_outcome.diagnostics;
    let point_group_count = point_groups.len();
    let scalar_group_count = scalar_groups.len();
    let active_variable_count = point_group_count * 2 + scalar_group_count;
    let equation_count = point_diagnostics.equation_count + scalar_diagnostics.equation_count;
    let numerical_rank = point_diagnostics.numerical_rank + scalar_diagnostics.numerical_rank;
    let remaining_degrees_of_freedom = active_variable_count.saturating_sub(numerical_rank);
    let classification = if equation_count > numerical_rank {
        SolveClassification2d::RedundantCompatible
    } else if remaining_degrees_of_freedom > 0 {
        SolveClassification2d::UnderConstrained
    } else {
        SolveClassification2d::FullyConstrained
    };
    let mut per_constraint_residuals = point_diagnostics.per_constraint_residuals;
    per_constraint_residuals.extend(scalar_diagnostics.per_constraint_residuals);
    per_constraint_residuals
        .sort_by(|left, right| compare_protocol_ids(&left.constraint_id, &right.constraint_id));
    let maximum_residual = point_diagnostics
        .maximum_residual
        .max(scalar_diagnostics.maximum_residual);
    if !maximum_residual.is_finite() {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Invalid,
            "The mixed solver produced a non-finite diagnostic residual.",
        ));
    }
    Ok(MixedSolveOutcome2d {
        points: point_outcome.points,
        scalars: scalar_outcome.values,
        diagnostics: MixedSolveDiagnostics2d {
            iterations: point_diagnostics
                .iterations
                .max(scalar_diagnostics.iterations),
            point_group_count,
            scalar_group_count,
            active_variable_count,
            equation_count,
            numerical_rank,
            remaining_degrees_of_freedom,
            maximum_residual,
            per_constraint_residuals,
            classification,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scalar(id: &str, seed: f64) -> ScalarGroup2d {
        ScalarGroup2d {
            id: id.to_owned(),
            seed,
        }
    }

    #[test]
    fn solves_fully_constrained_annulus_authority_exactly() {
        let points = vec![
            PointGroup2d {
                id: "outer-center".to_owned(),
                seed: Point2d { x: 0.0, y: 0.0 },
            },
            PointGroup2d {
                id: "inner-center".to_owned(),
                seed: Point2d { x: 0.25, y: -0.2 },
            },
        ];
        let point_constraints = vec![
            Constraint2d::FixedPoint {
                id: "fixed".to_owned(),
                point_group: 0,
                position: Point2d { x: 0.0, y: 0.0 },
            },
            Constraint2d::Concentric {
                id: "concentric".to_owned(),
                first_center_group: 0,
                second_center_group: 1,
            },
        ];
        let scalars = vec![scalar("outer-radius", 2.8), scalar("inner-radius", 1.2)];
        let scalar_constraints = vec![
            ScalarConstraint2d::RadialDimension {
                id: "outer-diameter".to_owned(),
                scalar_group: 0,
                mode: ScalarDimensionMode2d::Diameter,
                value: 6.0,
            },
            ScalarConstraint2d::RadialDimension {
                id: "inner-radius".to_owned(),
                scalar_group: 1,
                mode: ScalarDimensionMode2d::Radius,
                value: 1.0,
            },
        ];
        let outcome = solve_mixed_2d(
            &points,
            &scalars,
            &point_constraints,
            &scalar_constraints,
            SolverConfig2d::default(),
        )
        .unwrap();
        assert_eq!(outcome.points[0], Point2d { x: 0.0, y: 0.0 });
        assert_eq!(outcome.points[1], Point2d { x: 0.0, y: 0.0 });
        assert_eq!(outcome.scalars[0].to_bits(), 3.0_f64.to_bits());
        assert_eq!(outcome.scalars[1].to_bits(), 1.0_f64.to_bits());
        assert_eq!(outcome.diagnostics.point_group_count, 2);
        assert_eq!(outcome.diagnostics.scalar_group_count, 2);
        assert_eq!(outcome.diagnostics.active_variable_count, 6);
        assert_eq!(outcome.diagnostics.equation_count, 6);
        assert_eq!(outcome.diagnostics.remaining_degrees_of_freedom, 0);
        assert_eq!(
            outcome.diagnostics.classification,
            SolveClassification2d::FullyConstrained
        );
    }

    #[test]
    fn unanchored_equal_radius_moves_coherently_and_is_bit_consistent() {
        let groups = vec![scalar("first", 1.0), scalar("second", 3.0)];
        let constraints = vec![ScalarConstraint2d::EqualRadius {
            id: "equal".to_owned(),
            first_group: 0,
            second_group: 1,
        }];
        let first =
            solve_mixed_2d(&[], &groups, &[], &constraints, SolverConfig2d::default()).unwrap();
        let second =
            solve_mixed_2d(&[], &groups, &[], &constraints, SolverConfig2d::default()).unwrap();
        assert_eq!(first.scalars[0].to_bits(), 2.0_f64.to_bits());
        assert_eq!(first.scalars[0].to_bits(), first.scalars[1].to_bits());
        assert_eq!(first, second);
    }

    #[test]
    fn compatible_and_conflicting_radial_authority_are_distinct() {
        let groups = vec![scalar("radius", 2.5)];
        let compatible = vec![
            ScalarConstraint2d::RadialDimension {
                id: "diameter".to_owned(),
                scalar_group: 0,
                mode: ScalarDimensionMode2d::Diameter,
                value: 6.0,
            },
            ScalarConstraint2d::RadialDimension {
                id: "radius".to_owned(),
                scalar_group: 0,
                mode: ScalarDimensionMode2d::Radius,
                value: 3.0,
            },
        ];
        let outcome =
            solve_mixed_2d(&[], &groups, &[], &compatible, SolverConfig2d::default()).unwrap();
        assert_eq!(outcome.scalars[0].to_bits(), 3.0_f64.to_bits());
        assert_eq!(
            outcome.diagnostics.classification,
            SolveClassification2d::RedundantCompatible
        );

        let mut conflicting = compatible;
        let ScalarConstraint2d::RadialDimension { value, .. } = &mut conflicting[0] else {
            unreachable!()
        };
        *value = 8.0;
        let error =
            solve_mixed_2d(&[], &groups, &[], &conflicting, SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Conflicting);
        assert_eq!(error.constraint_id.as_deref(), Some("radius"));
        assert!(error.message.contains("incompatible exact target radii"));
    }

    #[test]
    fn incompatible_anchored_equal_radius_chain_fails_atomically() {
        let groups = vec![scalar("first", 1.0), scalar("second", 2.0)];
        let constraints = vec![
            ScalarConstraint2d::RadialDimension {
                id: "anchor-a".to_owned(),
                scalar_group: 0,
                mode: ScalarDimensionMode2d::Radius,
                value: 1.0,
            },
            ScalarConstraint2d::RadialDimension {
                id: "anchor-b".to_owned(),
                scalar_group: 1,
                mode: ScalarDimensionMode2d::Radius,
                value: 2.0,
            },
            ScalarConstraint2d::EqualRadius {
                id: "equal".to_owned(),
                first_group: 0,
                second_group: 1,
            },
        ];
        let error =
            solve_mixed_2d(&[], &groups, &[], &constraints, SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Conflicting);
        assert!(error.message.contains("equal-radius chain"));
    }

    #[test]
    fn invalid_scalar_sources_and_references_fail_closed() {
        let invalid = solve_mixed_2d(
            &[],
            &[scalar("bad", 0.0)],
            &[],
            &[],
            SolverConfig2d::default(),
        )
        .unwrap_err();
        assert_eq!(invalid.kind, SolveErrorKind2d::Invalid);

        let missing = solve_mixed_2d(
            &[],
            &[scalar("only", 1.0)],
            &[],
            &[ScalarConstraint2d::EqualRadius {
                id: "missing".to_owned(),
                first_group: 0,
                second_group: 1,
            }],
            SolverConfig2d::default(),
        )
        .unwrap_err();
        assert_eq!(missing.kind, SolveErrorKind2d::Invalid);

        let self_reference = solve_mixed_2d(
            &[],
            &[scalar("only", 1.0)],
            &[],
            &[ScalarConstraint2d::EqualRadius {
                id: "self".to_owned(),
                first_group: 0,
                second_group: 0,
            }],
            SolverConfig2d::default(),
        )
        .unwrap_err();
        assert_eq!(self_reference.kind, SolveErrorKind2d::Degenerate);
    }

    #[test]
    fn analytic_scalar_jacobians_match_finite_differences_at_positive_scales() {
        let epsilon = 1.0e-7;
        for values in [vec![0.25, 4.0], vec![3.0, 3.5], vec![1250.0, 0.5]] {
            let constraints = [
                ScalarConstraint2d::RadialDimension {
                    id: "radius".to_owned(),
                    scalar_group: 0,
                    mode: ScalarDimensionMode2d::Radius,
                    value: 2.0,
                },
                ScalarConstraint2d::RadialDimension {
                    id: "diameter".to_owned(),
                    scalar_group: 1,
                    mode: ScalarDimensionMode2d::Diameter,
                    value: 6.0,
                },
                ScalarConstraint2d::EqualRadius {
                    id: "equal".to_owned(),
                    first_group: 0,
                    second_group: 1,
                },
            ];
            for constraint in &constraints {
                let (_, gradient) = scalar_residual_and_gradient(&values, constraint).unwrap();
                for group in 0..values.len() {
                    let mut plus = values.clone();
                    let mut minus = values.clone();
                    plus[group] += epsilon;
                    minus[group] -= epsilon;
                    let plus_residual = scalar_residual_and_gradient(&plus, constraint).unwrap().0;
                    let minus_residual =
                        scalar_residual_and_gradient(&minus, constraint).unwrap().0;
                    let finite_difference = (plus_residual - minus_residual) / (2.0 * epsilon);
                    let analytic = gradient
                        .iter()
                        .filter(|(index, _)| *index == group)
                        .map(|(_, value)| *value)
                        .sum::<f64>();
                    assert!((finite_difference - analytic).abs() < 1.0e-5);
                }
            }
        }
    }
}
