use nalgebra::{DMatrix, DVector};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use crate::compare_protocol_ids;

/// Default scalar residual tolerance in document units.
pub const DEFAULT_RESIDUAL_TOLERANCE: f64 = 1.0e-9;
/// Default minimum accepted step length in document units.
pub const DEFAULT_STEP_TOLERANCE: f64 = 1.0e-12;
/// Relative threshold applied to singular values for numerical rank.
pub const DEFAULT_RANK_TOLERANCE: f64 = 1.0e-10;
/// Initial Levenberg-Marquardt damping factor.
pub const DEFAULT_INITIAL_DAMPING: f64 = 1.0e-6;
/// Maximum accepted nonlinear iterations.
pub const DEFAULT_MAX_ITERATIONS: usize = 64;
/// Maximum damping increases attempted for one nonlinear iteration.
pub const DEFAULT_MAX_DAMPING_TRIALS: usize = 12;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Point2d {
    pub x: f64,
    pub y: f64,
}

impl Point2d {
    fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }

    fn exactly_equals(self, other: Self) -> bool {
        self.x.to_bits() == other.x.to_bits() && self.y.to_bits() == other.y.to_bits()
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointGroup2d {
    pub id: String,
    pub seed: Point2d,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(
    deny_unknown_fields,
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    tag = "type"
)]
pub enum Constraint2d {
    Distance {
        id: String,
        first_group: usize,
        second_group: usize,
        value: f64,
    },
    FixedPoint {
        id: String,
        point_group: usize,
        position: Point2d,
    },
    Horizontal {
        id: String,
        start_group: usize,
        end_group: usize,
    },
    Vertical {
        id: String,
        start_group: usize,
        end_group: usize,
    },
    Parallel {
        id: String,
        first_start_group: usize,
        first_end_group: usize,
        second_start_group: usize,
        second_end_group: usize,
    },
    Perpendicular {
        id: String,
        first_start_group: usize,
        first_end_group: usize,
        second_start_group: usize,
        second_end_group: usize,
    },
    EqualLength {
        id: String,
        first_start_group: usize,
        first_end_group: usize,
        second_start_group: usize,
        second_end_group: usize,
    },
    Angle {
        id: String,
        first_start_group: usize,
        first_end_group: usize,
        second_start_group: usize,
        second_end_group: usize,
        value: f64,
    },
    Concentric {
        id: String,
        first_center_group: usize,
        second_center_group: usize,
    },
}

impl Constraint2d {
    pub fn id(&self) -> &str {
        match self {
            Self::Distance { id, .. }
            | Self::FixedPoint { id, .. }
            | Self::Horizontal { id, .. }
            | Self::Vertical { id, .. }
            | Self::Parallel { id, .. }
            | Self::Perpendicular { id, .. }
            | Self::EqualLength { id, .. }
            | Self::Angle { id, .. }
            | Self::Concentric { id, .. } => id,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolverConfig2d {
    pub max_iterations: usize,
    pub residual_tolerance: f64,
    pub step_tolerance: f64,
    pub rank_tolerance: f64,
    pub initial_damping: f64,
    pub max_damping_trials: usize,
}

impl Default for SolverConfig2d {
    fn default() -> Self {
        Self {
            max_iterations: DEFAULT_MAX_ITERATIONS,
            residual_tolerance: DEFAULT_RESIDUAL_TOLERANCE,
            step_tolerance: DEFAULT_STEP_TOLERANCE,
            rank_tolerance: DEFAULT_RANK_TOLERANCE,
            initial_damping: DEFAULT_INITIAL_DAMPING,
            max_damping_trials: DEFAULT_MAX_DAMPING_TRIALS,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SolveClassification2d {
    UnderConstrained,
    FullyConstrained,
    RedundantCompatible,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ConstraintResidual2d {
    pub constraint_id: String,
    pub residual: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolveDiagnostics2d {
    pub iterations: usize,
    pub point_group_count: usize,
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
pub struct SolveOutcome2d {
    pub points: Vec<Point2d>,
    pub diagnostics: SolveDiagnostics2d,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SolveErrorKind2d {
    Invalid,
    Conflicting,
    Degenerate,
    NonConvergent,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SolveError2d {
    pub kind: SolveErrorKind2d,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub constraint_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub point_group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scalar_group_id: Option<String>,
}

impl SolveError2d {
    pub(crate) fn new(kind: SolveErrorKind2d, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            constraint_id: None,
            point_group_id: None,
            scalar_group_id: None,
        }
    }

    pub(crate) fn for_constraint(mut self, id: impl Into<String>) -> Self {
        self.constraint_id = Some(id.into());
        self
    }

    pub(crate) fn for_group(mut self, id: impl Into<String>) -> Self {
        self.point_group_id = Some(id.into());
        self
    }

    pub(crate) fn for_scalar_group(mut self, id: impl Into<String>) -> Self {
        self.scalar_group_id = Some(id.into());
        self
    }
}

impl std::fmt::Display for SolveError2d {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for SolveError2d {}

struct PreparedProblem<'a> {
    constraints: Vec<&'a Constraint2d>,
    fixed_positions: Vec<Option<Point2d>>,
    free_columns: Vec<Option<usize>>,
    free_variable_count: usize,
    component_roots: Vec<usize>,
}

struct PointUnionFind {
    parents: Vec<usize>,
}

impl PointUnionFind {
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

fn scalar_equation_count(constraint: &Constraint2d) -> usize {
    if matches!(
        constraint,
        Constraint2d::FixedPoint { .. } | Constraint2d::Concentric { .. }
    ) {
        2
    } else {
        1
    }
}

fn referenced_groups(constraint: &Constraint2d) -> Vec<usize> {
    match constraint {
        Constraint2d::Distance {
            first_group,
            second_group,
            ..
        } => vec![*first_group, *second_group],
        Constraint2d::FixedPoint { point_group, .. } => vec![*point_group],
        Constraint2d::Concentric {
            first_center_group,
            second_center_group,
            ..
        } => vec![*first_center_group, *second_center_group],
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
    }
}

fn canonical_line_pair(start_group: usize, end_group: usize) -> (usize, usize) {
    if start_group <= end_group {
        (start_group, end_group)
    } else {
        (end_group, start_group)
    }
}

fn prepare_problem<'a>(
    point_groups: &[PointGroup2d],
    constraints: &'a [Constraint2d],
    config: SolverConfig2d,
) -> Result<PreparedProblem<'a>, SolveError2d> {
    validate_config(config)?;
    let mut group_ids = HashSet::new();
    for group in point_groups {
        if group.id.is_empty() || group.id.trim() != group.id {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                "Point-group IDs must be non-empty without surrounding whitespace.",
            ));
        }
        if !group_ids.insert(group.id.as_str()) {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Duplicate point-group ID '{}'.", group.id),
            )
            .for_group(&group.id));
        }
        if !group.seed.is_finite() {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!(
                    "Point group '{}' has a non-finite seed coordinate.",
                    group.id
                ),
            )
            .for_group(&group.id));
        }
    }

    let mut constraint_ids = HashSet::new();
    let mut ordered: Vec<&Constraint2d> = constraints.iter().collect();
    ordered.sort_by(|left, right| compare_protocol_ids(left.id(), right.id()));
    let mut fixed_positions: Vec<Option<Point2d>> = vec![None; point_groups.len()];
    let mut fixed_sources: HashMap<usize, &str> = HashMap::new();
    let mut axial_relations: HashMap<(usize, usize), (&str, bool)> = HashMap::new();
    let mut components = PointUnionFind::new(point_groups.len());

    for constraint in &ordered {
        let id = constraint.id();
        if id.is_empty() || id.trim() != id || !constraint_ids.insert(id) {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Constraint ID '{id}' is empty, malformed, or duplicated."),
            )
            .for_constraint(id));
        }
        if referenced_groups(constraint)
            .into_iter()
            .any(|group| group >= point_groups.len())
        {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                format!("Constraint '{id}' references a missing point group."),
            )
            .for_constraint(id));
        }
        match constraint {
            Constraint2d::Distance {
                first_group,
                second_group,
                value,
                ..
            } => {
                if !value.is_finite() || *value < 0.0 {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!(
                            "Distance constraint '{id}' must have a finite non-negative value."
                        ),
                    )
                    .for_constraint(id));
                }
                if first_group == second_group && *value > config.residual_tolerance {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Degenerate,
                        format!(
                            "Distance constraint '{id}' requires nonzero distance within one canonical point group."
                        ),
                    )
                    .for_constraint(id)
                    .for_group(&point_groups[*first_group].id));
                }
            }
            Constraint2d::FixedPoint {
                point_group,
                position,
                ..
            } => {
                if !position.is_finite() {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!("Fixed-point constraint '{id}' has a non-finite target."),
                    )
                    .for_constraint(id));
                }
                if let Some(existing) = fixed_positions[*point_group] {
                    if !existing.exactly_equals(*position) {
                        let first_id = fixed_sources[point_group];
                        return Err(SolveError2d::new(
                            SolveErrorKind2d::Conflicting,
                            format!(
                                "Fixed-point constraints '{first_id}' and '{id}' require incompatible exact positions."
                            ),
                        )
                        .for_constraint(id)
                        .for_group(&point_groups[*point_group].id));
                    }
                } else {
                    fixed_positions[*point_group] = Some(*position);
                    fixed_sources.insert(*point_group, id);
                }
            }
            Constraint2d::Horizontal {
                start_group,
                end_group,
                ..
            }
            | Constraint2d::Vertical {
                start_group,
                end_group,
                ..
            } => {
                let horizontal = matches!(constraint, Constraint2d::Horizontal { .. });
                let pair = canonical_line_pair(*start_group, *end_group);
                if let Some((other_id, other_horizontal)) = axial_relations.get(&pair) {
                    if *other_horizontal != horizontal {
                        return Err(SolveError2d::new(
                            SolveErrorKind2d::Conflicting,
                            format!(
                                "Constraints '{other_id}' and '{id}' require one non-degenerate line to be both horizontal and vertical."
                            ),
                        )
                        .for_constraint(id));
                    }
                } else {
                    axial_relations.insert(pair, (id, horizontal));
                }
            }
            Constraint2d::Angle { value, .. } => {
                if !value.is_finite()
                    || *value <= -std::f64::consts::PI
                    || *value >= std::f64::consts::PI
                {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Invalid,
                        format!(
                            "Angle constraint '{id}' must be finite radians strictly inside -pi < value < pi."
                        ),
                    )
                    .for_constraint(id));
                }
            }
            Constraint2d::Parallel { .. }
            | Constraint2d::Perpendicular { .. }
            | Constraint2d::EqualLength { .. } => {}
            Constraint2d::Concentric {
                first_center_group,
                second_center_group,
                ..
            } => {
                if first_center_group == second_center_group {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Degenerate,
                        format!(
                            "Concentric constraint '{id}' must reference two distinct center groups."
                        ),
                    )
                    .for_constraint(id)
                    .for_group(&point_groups[*first_center_group].id));
                }
                components.union(*first_center_group, *second_center_group);
            }
        }
    }

    let mut component_targets: HashMap<usize, (Point2d, &str, usize)> = HashMap::new();
    for group_index in 0..point_groups.len() {
        let Some(target) = fixed_positions[group_index] else {
            continue;
        };
        let root = components.find(group_index);
        let source = fixed_sources[&group_index];
        if let Some((existing, first_source, first_group)) = component_targets.get(&root) {
            if !existing.exactly_equals(target) {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Conflicting,
                    format!(
                        "Fixed-point constraints '{first_source}' and '{source}' anchor one concentric center chain to incompatible exact positions."
                    ),
                )
                .for_constraint(source)
                .for_group(format!(
                    "{} / {}",
                    point_groups[*first_group].id, point_groups[group_index].id
                )));
            }
        } else {
            component_targets.insert(root, (target, source, group_index));
        }
    }

    let mut component_roots = Vec::with_capacity(point_groups.len());
    for (group_index, fixed_position) in fixed_positions.iter_mut().enumerate() {
        let root = components.find(group_index);
        component_roots.push(root);
        if let Some((target, _, _)) = component_targets.get(&root) {
            *fixed_position = Some(*target);
        }
    }

    let mut free_columns = vec![None; point_groups.len()];
    let mut next_column = 0;
    for (group_index, fixed) in fixed_positions.iter().enumerate() {
        if fixed.is_none() {
            free_columns[group_index] = Some(next_column);
            next_column += 2;
        }
    }
    Ok(PreparedProblem {
        constraints: ordered,
        fixed_positions,
        free_columns,
        free_variable_count: next_column,
        component_roots,
    })
}

type GradientTerm = (usize, f64, f64);

fn line_vector(
    points: &[Point2d],
    start_group: usize,
    end_group: usize,
    constraint_id: &str,
    tolerance: f64,
) -> Result<(f64, f64, f64), SolveError2d> {
    let dx = points[end_group].x - points[start_group].x;
    let dy = points[end_group].y - points[start_group].y;
    let length = dx.hypot(dy);
    if !dx.is_finite() || !dy.is_finite() || !length.is_finite() {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Invalid,
            format!("Constraint '{constraint_id}' generated a non-finite line vector."),
        )
        .for_constraint(constraint_id));
    }
    if length <= tolerance {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Degenerate,
            format!("Constraint '{constraint_id}' references a zero or near-zero line vector."),
        )
        .for_constraint(constraint_id));
    }
    Ok((dx, dy, length))
}

fn vector_gradient_terms(
    start_group: usize,
    end_group: usize,
    gradient_x: f64,
    gradient_y: f64,
) -> [GradientTerm; 2] {
    [
        (start_group, -gradient_x, -gradient_y),
        (end_group, gradient_x, gradient_y),
    ]
}

fn wrapped_angle(value: f64) -> f64 {
    let two_pi = std::f64::consts::TAU;
    let mut wrapped = value;
    while wrapped <= -std::f64::consts::PI {
        wrapped += two_pi;
    }
    while wrapped > std::f64::consts::PI {
        wrapped -= two_pi;
    }
    wrapped
}

pub(crate) fn scalar_residual_and_gradient(
    points: &[Point2d],
    constraint: &Constraint2d,
    line_tolerance: f64,
) -> Result<(f64, Vec<GradientTerm>), SolveError2d> {
    match constraint {
        Constraint2d::Distance {
            id,
            first_group,
            second_group,
            value,
        } => {
            let dx = points[*second_group].x - points[*first_group].x;
            let dy = points[*second_group].y - points[*first_group].y;
            let length = dx.hypot(dy);
            let residual = length - value;
            if !residual.is_finite() || !dx.is_finite() || !dy.is_finite() {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Invalid,
                    format!("Constraint '{id}' generated a non-finite intermediate value."),
                )
                .for_constraint(id));
            }
            if length <= line_tolerance {
                if residual.abs() > DEFAULT_RESIDUAL_TOLERANCE {
                    return Err(SolveError2d::new(
                        SolveErrorKind2d::Degenerate,
                        format!(
                            "Distance constraint '{id}' has zero gradient at coincident points."
                        ),
                    )
                    .for_constraint(id));
                }
                return Ok((residual, Vec::new()));
            }
            Ok((
                residual,
                vector_gradient_terms(*first_group, *second_group, dx / length, dy / length)
                    .to_vec(),
            ))
        }
        Constraint2d::Horizontal {
            id,
            start_group,
            end_group,
        } => {
            let (_, dy, _) = line_vector(points, *start_group, *end_group, id, line_tolerance)?;
            Ok((
                dy,
                vector_gradient_terms(*start_group, *end_group, 0.0, 1.0).to_vec(),
            ))
        }
        Constraint2d::Vertical {
            id,
            start_group,
            end_group,
        } => {
            let (dx, _, _) = line_vector(points, *start_group, *end_group, id, line_tolerance)?;
            Ok((
                dx,
                vector_gradient_terms(*start_group, *end_group, 1.0, 0.0).to_vec(),
            ))
        }
        Constraint2d::Parallel {
            id,
            first_start_group,
            first_end_group,
            second_start_group,
            second_end_group,
        }
        | Constraint2d::Perpendicular {
            id,
            first_start_group,
            first_end_group,
            second_start_group,
            second_end_group,
        }
        | Constraint2d::EqualLength {
            id,
            first_start_group,
            first_end_group,
            second_start_group,
            second_end_group,
        }
        | Constraint2d::Angle {
            id,
            first_start_group,
            first_end_group,
            second_start_group,
            second_end_group,
            ..
        } => {
            let (ax, ay, first_length) = line_vector(
                points,
                *first_start_group,
                *first_end_group,
                id,
                line_tolerance,
            )?;
            let (bx, by, second_length) = line_vector(
                points,
                *second_start_group,
                *second_end_group,
                id,
                line_tolerance,
            )?;
            let scale = first_length * second_length;
            let cross = ax * by - ay * bx;
            let dot = ax * bx + ay * by;
            let (residual, first_gradient, second_gradient) = match constraint {
                Constraint2d::Parallel { .. } => {
                    let residual = cross / scale;
                    let first = (
                        by / scale - residual * ax / first_length.powi(2),
                        -bx / scale - residual * ay / first_length.powi(2),
                    );
                    let second = (
                        -ay / scale - residual * bx / second_length.powi(2),
                        ax / scale - residual * by / second_length.powi(2),
                    );
                    (residual, first, second)
                }
                Constraint2d::Perpendicular { .. } => {
                    let residual = dot / scale;
                    let first = (
                        bx / scale - residual * ax / first_length.powi(2),
                        by / scale - residual * ay / first_length.powi(2),
                    );
                    let second = (
                        ax / scale - residual * bx / second_length.powi(2),
                        ay / scale - residual * by / second_length.powi(2),
                    );
                    (residual, first, second)
                }
                Constraint2d::EqualLength { .. } => (
                    first_length - second_length,
                    (ax / first_length, ay / first_length),
                    (-bx / second_length, -by / second_length),
                ),
                Constraint2d::Angle { value, .. } => (
                    wrapped_angle(cross.atan2(dot) - value),
                    (ay / first_length.powi(2), -ax / first_length.powi(2)),
                    (-by / second_length.powi(2), bx / second_length.powi(2)),
                ),
                _ => unreachable!("combined relation match restricts the inner variants"),
            };
            if !residual.is_finite()
                || !first_gradient.0.is_finite()
                || !first_gradient.1.is_finite()
                || !second_gradient.0.is_finite()
                || !second_gradient.1.is_finite()
            {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Invalid,
                    format!("Constraint '{id}' generated a non-finite relation value."),
                )
                .for_constraint(id));
            }
            let mut terms = vector_gradient_terms(
                *first_start_group,
                *first_end_group,
                first_gradient.0,
                first_gradient.1,
            )
            .to_vec();
            terms.extend(vector_gradient_terms(
                *second_start_group,
                *second_end_group,
                second_gradient.0,
                second_gradient.1,
            ));
            Ok((residual, terms))
        }
        Constraint2d::FixedPoint { .. } => unreachable!("fixed points are eliminated exactly"),
        Constraint2d::Concentric { .. } => {
            unreachable!("concentric constraints are two-equation relations")
        }
    }
}

fn build_free_system(
    points: &[Point2d],
    problem: &PreparedProblem<'_>,
    config: SolverConfig2d,
) -> Result<(DVector<f64>, DMatrix<f64>, f64), SolveError2d> {
    let equation_count = problem
        .constraints
        .iter()
        .filter(|constraint| !matches!(constraint, Constraint2d::FixedPoint { .. }))
        .map(|constraint| scalar_equation_count(constraint))
        .sum();
    let mut residuals = DVector::zeros(equation_count);
    let mut jacobian = DMatrix::zeros(equation_count, problem.free_variable_count);
    let mut maximum_residual: f64 = 0.0;
    let mut row = 0;
    for constraint in &problem.constraints {
        if matches!(constraint, Constraint2d::FixedPoint { .. }) {
            continue;
        }
        if let Constraint2d::Concentric {
            first_center_group,
            second_center_group,
            ..
        } = constraint
        {
            let first = points[*first_center_group];
            let second = points[*second_center_group];
            for (offset, residual) in [first.x - second.x, first.y - second.y]
                .into_iter()
                .enumerate()
            {
                residuals[row + offset] = residual;
                maximum_residual = maximum_residual.max(residual.abs());
                if let Some(column) = problem.free_columns[*first_center_group] {
                    jacobian[(row + offset, column + offset)] += 1.0;
                }
                if let Some(column) = problem.free_columns[*second_center_group] {
                    jacobian[(row + offset, column + offset)] -= 1.0;
                }
            }
            row += 2;
            continue;
        }
        let (residual, gradient) =
            scalar_residual_and_gradient(points, constraint, config.step_tolerance)?;
        residuals[row] = residual;
        maximum_residual = maximum_residual.max(residual.abs());
        for (group, x, y) in gradient {
            if let Some(column) = problem.free_columns[group] {
                jacobian[(row, column)] += x;
                jacobian[(row, column + 1)] += y;
            }
        }
        row += 1;
    }
    Ok((residuals, jacobian, maximum_residual))
}

fn apply_step(
    points: &[Point2d],
    free_columns: &[Option<usize>],
    step: &DVector<f64>,
) -> Result<Vec<Point2d>, SolveError2d> {
    let mut trial = points.to_vec();
    for (group_index, column) in free_columns.iter().enumerate() {
        let Some(column) = column else { continue };
        trial[group_index].x += step[*column];
        trial[group_index].y += step[*column + 1];
        if !trial[group_index].is_finite() {
            return Err(SolveError2d::new(
                SolveErrorKind2d::Invalid,
                "The solver generated a non-finite trial coordinate.",
            ));
        }
    }
    Ok(trial)
}

pub(crate) fn damped_minimum_norm_step(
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
    let svd = augmented.svd(true, true);
    svd.solve(&right_hand_side, rank_tolerance)
        .map_err(|message| {
            SolveError2d::new(
                SolveErrorKind2d::NonConvergent,
                format!("Failed to compute the deterministic minimum-norm step: {message}"),
            )
        })
}

fn constraint_residuals(
    points: &[Point2d],
    constraints: &[&Constraint2d],
) -> Result<Vec<ConstraintResidual2d>, SolveError2d> {
    constraints
        .iter()
        .map(|constraint| match constraint {
            Constraint2d::Distance { id, .. }
            | Constraint2d::Horizontal { id, .. }
            | Constraint2d::Vertical { id, .. }
            | Constraint2d::Parallel { id, .. }
            | Constraint2d::Perpendicular { id, .. }
            | Constraint2d::EqualLength { id, .. }
            | Constraint2d::Angle { id, .. } => {
                let (residual, _) =
                    scalar_residual_and_gradient(points, constraint, DEFAULT_STEP_TOLERANCE)?;
                Ok(ConstraintResidual2d {
                    constraint_id: id.clone(),
                    residual: residual.abs(),
                })
            }
            Constraint2d::FixedPoint {
                id,
                point_group,
                position,
            } => Ok(ConstraintResidual2d {
                constraint_id: id.clone(),
                residual: (points[*point_group].x - position.x)
                    .abs()
                    .max((points[*point_group].y - position.y).abs()),
            }),
            Constraint2d::Concentric {
                id,
                first_center_group,
                second_center_group,
            } => Ok(ConstraintResidual2d {
                constraint_id: id.clone(),
                residual: (points[*first_center_group].x - points[*second_center_group].x)
                    .abs()
                    .max((points[*first_center_group].y - points[*second_center_group].y).abs()),
            }),
        })
        .collect()
}

fn full_jacobian(
    points: &[Point2d],
    constraints: &[&Constraint2d],
    step_tolerance: f64,
) -> Result<DMatrix<f64>, SolveError2d> {
    let equation_count = constraints
        .iter()
        .map(|constraint| scalar_equation_count(constraint))
        .sum();
    let mut jacobian = DMatrix::zeros(equation_count, points.len() * 2);
    let mut row = 0;
    for constraint in constraints {
        match constraint {
            Constraint2d::Distance { .. }
            | Constraint2d::Horizontal { .. }
            | Constraint2d::Vertical { .. }
            | Constraint2d::Parallel { .. }
            | Constraint2d::Perpendicular { .. }
            | Constraint2d::EqualLength { .. }
            | Constraint2d::Angle { .. } => {
                let (_, gradient) =
                    scalar_residual_and_gradient(points, constraint, step_tolerance)?;
                for (group, x, y) in gradient {
                    jacobian[(row, group * 2)] += x;
                    jacobian[(row, group * 2 + 1)] += y;
                }
                row += 1;
            }
            Constraint2d::FixedPoint { point_group, .. } => {
                jacobian[(row, point_group * 2)] = 1.0;
                jacobian[(row + 1, point_group * 2 + 1)] = 1.0;
                row += 2;
            }
            Constraint2d::Concentric {
                first_center_group,
                second_center_group,
                ..
            } => {
                jacobian[(row, first_center_group * 2)] = 1.0;
                jacobian[(row, second_center_group * 2)] = -1.0;
                jacobian[(row + 1, first_center_group * 2 + 1)] = 1.0;
                jacobian[(row + 1, second_center_group * 2 + 1)] = -1.0;
                row += 2;
            }
        }
    }
    Ok(jacobian)
}

pub(crate) fn numerical_rank(matrix: DMatrix<f64>, relative_tolerance: f64) -> usize {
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

fn canonicalize_concentric_points(points: &mut [Point2d], problem: &PreparedProblem<'_>) {
    let mut members: HashMap<usize, Vec<usize>> = HashMap::new();
    for (group_index, root) in problem.component_roots.iter().copied().enumerate() {
        members.entry(root).or_default().push(group_index);
    }
    for component in members.values() {
        if component.len() < 2 {
            continue;
        }
        let canonical = if let Some(target) = problem.fixed_positions[component[0]] {
            target
        } else {
            let mut mean = points[component[0]];
            for (offset, group_index) in component.iter().copied().enumerate().skip(1) {
                let count = (offset + 1) as f64;
                mean.x += (points[group_index].x - mean.x) / count;
                mean.y += (points[group_index].y - mean.y) / count;
            }
            mean
        };
        for group_index in component {
            points[*group_index] = canonical;
        }
    }
}

fn finish(
    mut points: Vec<Point2d>,
    problem: &PreparedProblem<'_>,
    iterations: usize,
    config: SolverConfig2d,
) -> Result<SolveOutcome2d, SolveError2d> {
    canonicalize_concentric_points(&mut points, problem);
    if points.iter().any(|point| !point.is_finite()) {
        return Err(SolveError2d::new(
            SolveErrorKind2d::Invalid,
            "The solver generated a non-finite successful coordinate.",
        ));
    }
    let per_constraint_residuals = constraint_residuals(&points, &problem.constraints)?;
    let maximum_residual = per_constraint_residuals
        .iter()
        .map(|item| item.residual)
        .fold(0.0_f64, f64::max);
    if !maximum_residual.is_finite() || maximum_residual > config.residual_tolerance {
        let mut error = SolveError2d::new(
            SolveErrorKind2d::Conflicting,
            format!(
                "The system is stationary with maximum residual {maximum_residual:e}, above tolerance {:e}.",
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
    let equation_count = problem
        .constraints
        .iter()
        .map(|constraint| scalar_equation_count(constraint))
        .sum();
    let active_variable_count = points.len() * 2;
    let rank = numerical_rank(
        full_jacobian(&points, &problem.constraints, config.step_tolerance)?,
        config.rank_tolerance,
    );
    let remaining_degrees_of_freedom = active_variable_count.saturating_sub(rank);
    let classification = if equation_count > rank {
        SolveClassification2d::RedundantCompatible
    } else if remaining_degrees_of_freedom > 0 {
        SolveClassification2d::UnderConstrained
    } else {
        SolveClassification2d::FullyConstrained
    };
    Ok(SolveOutcome2d {
        points,
        diagnostics: SolveDiagnostics2d {
            iterations,
            point_group_count: active_variable_count / 2,
            active_variable_count,
            equation_count,
            numerical_rank: rank,
            remaining_degrees_of_freedom,
            maximum_residual,
            per_constraint_residuals,
            classification,
        },
    })
}

/// Solve a deterministic 2D point-constraint problem.
///
/// Fixed groups are eliminated from the iterative system and written with the
/// exact target bits. Distance equations use analytic Jacobians. Each accepted
/// step is the deterministic damped SVD minimum-norm step, so motion in the
/// numerical null space remains at the submitted seed.
pub fn solve_2d(
    point_groups: &[PointGroup2d],
    constraints: &[Constraint2d],
    config: SolverConfig2d,
) -> Result<SolveOutcome2d, SolveError2d> {
    let problem = prepare_problem(point_groups, constraints, config)?;
    let mut points: Vec<Point2d> = point_groups.iter().map(|group| group.seed).collect();
    for (index, fixed) in problem.fixed_positions.iter().enumerate() {
        if let Some(position) = fixed {
            points[index] = *position;
        }
    }

    let (mut residuals, mut jacobian, mut maximum_residual) =
        build_free_system(&points, &problem, config)?;
    if maximum_residual <= config.residual_tolerance {
        return finish(points, &problem, 0, config);
    }
    if problem.free_variable_count == 0 || jacobian.iter().all(|value| *value == 0.0) {
        let mut error = SolveError2d::new(
            SolveErrorKind2d::Conflicting,
            "The constrained system has a nonzero residual and no movable direction.",
        );
        if let Some((constraint, _)) = problem
            .constraints
            .iter()
            .filter(|constraint| !matches!(constraint, Constraint2d::FixedPoint { .. }))
            .zip(residuals.iter())
            .max_by(|left, right| left.1.abs().total_cmp(&right.1.abs()))
        {
            error = error.for_constraint(constraint.id());
        }
        return Err(error);
    }

    let mut damping = config.initial_damping;
    for iteration in 1..=config.max_iterations {
        let current_cost = residuals.norm_squared();
        let mut accepted = None;
        for _ in 0..config.max_damping_trials {
            let step =
                damped_minimum_norm_step(&jacobian, &residuals, damping, config.rank_tolerance)?;
            if step.iter().any(|value| !value.is_finite()) {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Invalid,
                    "The solver generated a non-finite step.",
                ));
            }
            if step.norm() <= config.step_tolerance {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::Conflicting,
                    "The constrained system is stationary above the residual tolerance.",
                ));
            }
            let trial = apply_step(&points, &problem.free_columns, &step)?;
            let (trial_residuals, trial_jacobian, trial_maximum) =
                match build_free_system(&trial, &problem, config) {
                    Ok(system) => system,
                    Err(error) if error.kind == SolveErrorKind2d::Degenerate => {
                        damping *= 10.0;
                        continue;
                    }
                    Err(error) => return Err(error),
                };
            if trial_residuals.norm_squared() < current_cost {
                accepted = Some((trial, trial_residuals, trial_jacobian, trial_maximum));
                damping = (damping * 0.25).max(1.0e-15);
                break;
            }
            damping *= 10.0;
            if !damping.is_finite() {
                return Err(SolveError2d::new(
                    SolveErrorKind2d::NonConvergent,
                    "Solver damping became non-finite.",
                ));
            }
        }
        let Some((next_points, next_residuals, next_jacobian, next_maximum)) = accepted else {
            let mut error = SolveError2d::new(
                SolveErrorKind2d::Conflicting,
                "No deterministic damped step reduced the residual.",
            );
            if let Some((constraint, _)) = problem
                .constraints
                .iter()
                .filter(|constraint| !matches!(constraint, Constraint2d::FixedPoint { .. }))
                .zip(residuals.iter())
                .max_by(|left, right| left.1.abs().total_cmp(&right.1.abs()))
            {
                error = error.for_constraint(constraint.id());
            }
            return Err(error);
        };
        points = next_points;
        residuals = next_residuals;
        jacobian = next_jacobian;
        maximum_residual = next_maximum;
        if maximum_residual <= config.residual_tolerance {
            return finish(points, &problem, iteration, config);
        }
    }

    Err(SolveError2d::new(
        SolveErrorKind2d::NonConvergent,
        format!(
            "Solver did not converge within {} iterations; maximum residual is {maximum_residual:e}.",
            config.max_iterations
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(id: &str, x: f64, y: f64) -> PointGroup2d {
        PointGroup2d {
            id: id.to_owned(),
            seed: Point2d { x, y },
        }
    }

    #[test]
    fn distance_solution_is_deterministic_and_minimum_change() {
        let groups = vec![group("a", 0.0, 0.0), group("b", 10.0, 0.0)];
        let constraints = vec![Constraint2d::Distance {
            id: "distance-1".to_owned(),
            first_group: 0,
            second_group: 1,
            value: 4.0,
        }];
        let first = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap();
        let second = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap();
        assert_eq!(first, second);
        assert!((first.points[0].x - 3.0).abs() < 1.0e-9);
        assert!((first.points[1].x - 7.0).abs() < 1.0e-9);
        assert_eq!(
            first.diagnostics.classification,
            SolveClassification2d::UnderConstrained
        );
        assert_eq!(first.diagnostics.numerical_rank, 1);
        assert_eq!(first.diagnostics.remaining_degrees_of_freedom, 3);
    }

    #[test]
    fn fixed_point_bits_are_exact_and_distance_moves_only_the_free_group() {
        let groups = vec![group("a", 2.0, 3.0), group("b", 8.0, 3.0)];
        let fixed = Point2d { x: -0.0, y: 1.0 };
        let constraints = vec![
            Constraint2d::Distance {
                id: "distance-1".to_owned(),
                first_group: 0,
                second_group: 1,
                value: 4.0,
            },
            Constraint2d::FixedPoint {
                id: "fixed-1".to_owned(),
                point_group: 0,
                position: fixed,
            },
        ];
        let solved = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap();
        assert!(solved.points[0].exactly_equals(fixed));
        let solved_distance = (solved.points[1].x - fixed.x).hypot(solved.points[1].y - fixed.y);
        assert!((solved_distance - 4.0).abs() < 1.0e-9);
    }

    #[test]
    fn redundant_compatible_keeps_truthful_degrees_of_freedom() {
        let groups = vec![group("a", 0.0, 0.0), group("b", 4.0, 0.0)];
        let constraints = vec![
            Constraint2d::Distance {
                id: "distance-a".to_owned(),
                first_group: 0,
                second_group: 1,
                value: 4.0,
            },
            Constraint2d::Distance {
                id: "distance-b".to_owned(),
                first_group: 1,
                second_group: 0,
                value: 4.0,
            },
        ];
        let solved = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap();
        assert_eq!(
            solved.diagnostics.classification,
            SolveClassification2d::RedundantCompatible
        );
        assert_eq!(solved.diagnostics.numerical_rank, 1);
        assert_eq!(solved.diagnostics.remaining_degrees_of_freedom, 3);
        assert_eq!(
            solved
                .diagnostics
                .per_constraint_residuals
                .iter()
                .map(|item| item.constraint_id.as_str())
                .collect::<Vec<_>>(),
            vec!["distance-a", "distance-b"]
        );
    }

    #[test]
    fn enough_fixed_equations_are_fully_constrained() {
        let groups = vec![group("a", 1.0, 1.0), group("b", 2.0, 2.0)];
        let constraints = vec![
            Constraint2d::FixedPoint {
                id: "fixed-a".to_owned(),
                point_group: 0,
                position: Point2d { x: 0.0, y: 0.0 },
            },
            Constraint2d::FixedPoint {
                id: "fixed-b".to_owned(),
                point_group: 1,
                position: Point2d { x: 4.0, y: 3.0 },
            },
        ];
        let solved = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap();
        assert_eq!(
            solved.diagnostics.classification,
            SolveClassification2d::FullyConstrained
        );
        assert_eq!(solved.diagnostics.numerical_rank, 4);
        assert_eq!(solved.diagnostics.remaining_degrees_of_freedom, 0);
    }

    #[test]
    fn incompatible_fixed_targets_fail_without_mutating_input() {
        let groups = vec![group("a", 1.0, 2.0)];
        let original = groups.clone();
        let constraints = vec![
            Constraint2d::FixedPoint {
                id: "fixed-a".to_owned(),
                point_group: 0,
                position: Point2d { x: 0.0, y: 0.0 },
            },
            Constraint2d::FixedPoint {
                id: "fixed-b".to_owned(),
                point_group: 0,
                position: Point2d { x: 1.0, y: 0.0 },
            },
        ];
        let error = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Conflicting);
        assert_eq!(groups, original);
    }

    #[test]
    fn coincident_nonzero_distance_is_degenerate() {
        let groups = vec![group("a", 0.0, 0.0), group("b", 0.0, 0.0)];
        let constraints = vec![Constraint2d::Distance {
            id: "distance".to_owned(),
            first_group: 0,
            second_group: 1,
            value: 1.0,
        }];
        let error = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Degenerate);
        assert_eq!(error.constraint_id.as_deref(), Some("distance"));
    }

    #[test]
    fn fixed_distance_conflict_is_distinct_from_non_convergence() {
        let groups = vec![group("a", 0.0, 0.0), group("b", 1.0, 0.0)];
        let constraints = vec![
            Constraint2d::FixedPoint {
                id: "fixed-a".to_owned(),
                point_group: 0,
                position: Point2d { x: 0.0, y: 0.0 },
            },
            Constraint2d::FixedPoint {
                id: "fixed-b".to_owned(),
                point_group: 1,
                position: Point2d { x: 1.0, y: 0.0 },
            },
            Constraint2d::Distance {
                id: "distance".to_owned(),
                first_group: 0,
                second_group: 1,
                value: 2.0,
            },
        ];
        let conflict = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap_err();
        assert_eq!(conflict.kind, SolveErrorKind2d::Conflicting);

        let limited = SolverConfig2d {
            max_iterations: 1,
            ..SolverConfig2d::default()
        };
        let nonlinear = vec![Constraint2d::Distance {
            id: "distance".to_owned(),
            first_group: 0,
            second_group: 1,
            value: 0.123_456_789,
        }];
        let error = solve_2d(&groups, &nonlinear, limited).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::NonConvergent);
    }

    #[test]
    fn non_finite_and_invalid_references_fail_preflight() {
        let groups = vec![group("a", f64::NAN, 0.0)];
        let error = solve_2d(&groups, &[], SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Invalid);

        let groups = vec![group("a", 0.0, 0.0)];
        let constraints = vec![Constraint2d::Distance {
            id: "distance".to_owned(),
            first_group: 0,
            second_group: 9,
            value: 1.0,
        }];
        let error = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Invalid);
    }

    fn relation(kind: &str, value: f64) -> Constraint2d {
        match kind {
            "horizontal" => Constraint2d::Horizontal {
                id: kind.to_owned(),
                start_group: 0,
                end_group: 1,
            },
            "vertical" => Constraint2d::Vertical {
                id: kind.to_owned(),
                start_group: 0,
                end_group: 1,
            },
            "parallel" => Constraint2d::Parallel {
                id: kind.to_owned(),
                first_start_group: 0,
                first_end_group: 1,
                second_start_group: 2,
                second_end_group: 3,
            },
            "perpendicular" => Constraint2d::Perpendicular {
                id: kind.to_owned(),
                first_start_group: 0,
                first_end_group: 1,
                second_start_group: 2,
                second_end_group: 3,
            },
            "equal-length" => Constraint2d::EqualLength {
                id: kind.to_owned(),
                first_start_group: 0,
                first_end_group: 1,
                second_start_group: 2,
                second_end_group: 3,
            },
            "angle" => Constraint2d::Angle {
                id: kind.to_owned(),
                first_start_group: 0,
                first_end_group: 1,
                second_start_group: 2,
                second_end_group: 3,
                value,
            },
            _ => unreachable!(),
        }
    }

    #[test]
    fn analytic_relation_jacobians_match_finite_differences_across_scales() {
        for scale in [0.25, 1.0, 100.0] {
            let points = vec![
                Point2d { x: 0.0, y: 0.0 },
                Point2d {
                    x: 2.0 * scale,
                    y: 0.5 * scale,
                },
                Point2d {
                    x: 3.0 * scale,
                    y: 1.0 * scale,
                },
                Point2d {
                    x: 4.0 * scale,
                    y: 2.5 * scale,
                },
            ];
            for kind in [
                "horizontal",
                "vertical",
                "parallel",
                "perpendicular",
                "equal-length",
                "angle",
            ] {
                let constraint = relation(kind, 0.4);
                let (_, terms) =
                    scalar_residual_and_gradient(&points, &constraint, 1.0e-14).unwrap();
                let mut analytic = vec![0.0; points.len() * 2];
                for (group, x, y) in terms {
                    analytic[group * 2] += x;
                    analytic[group * 2 + 1] += y;
                }
                let epsilon = scale * 1.0e-6;
                for coordinate in 0..points.len() * 2 {
                    let mut plus = points.clone();
                    let mut minus = points.clone();
                    if coordinate % 2 == 0 {
                        plus[coordinate / 2].x += epsilon;
                        minus[coordinate / 2].x -= epsilon;
                    } else {
                        plus[coordinate / 2].y += epsilon;
                        minus[coordinate / 2].y -= epsilon;
                    }
                    let plus_residual = scalar_residual_and_gradient(&plus, &constraint, 1.0e-14)
                        .unwrap()
                        .0;
                    let minus_residual = scalar_residual_and_gradient(&minus, &constraint, 1.0e-14)
                        .unwrap()
                        .0;
                    let numeric = (plus_residual - minus_residual) / (2.0 * epsilon);
                    let tolerance = 5.0e-6 * analytic[coordinate].abs().max(1.0);
                    assert!(
                        (numeric - analytic[coordinate]).abs() <= tolerance,
                        "{kind} scale {scale} coordinate {coordinate}: numeric {numeric}, analytic {}",
                        analytic[coordinate]
                    );
                }
            }
        }
    }

    #[test]
    fn concentric_analytic_jacobian_matches_finite_differences() {
        for scale in [0.25, 1.0, 100.0] {
            let points = vec![
                Point2d {
                    x: 0.5 * scale,
                    y: -0.25 * scale,
                },
                Point2d {
                    x: 3.0 * scale,
                    y: 2.0 * scale,
                },
            ];
            let constraint = Constraint2d::Concentric {
                id: "concentric".to_owned(),
                first_center_group: 0,
                second_center_group: 1,
            };
            let constraints = vec![&constraint];
            let analytic = full_jacobian(&points, &constraints, 1.0e-14).unwrap();
            let epsilon = scale * 1.0e-6;
            for row in 0..2 {
                for coordinate in 0..4 {
                    let mut plus = points.clone();
                    let mut minus = points.clone();
                    if coordinate % 2 == 0 {
                        plus[coordinate / 2].x += epsilon;
                        minus[coordinate / 2].x -= epsilon;
                    } else {
                        plus[coordinate / 2].y += epsilon;
                        minus[coordinate / 2].y -= epsilon;
                    }
                    let residual = |values: &[Point2d]| {
                        if row == 0 {
                            values[0].x - values[1].x
                        } else {
                            values[0].y - values[1].y
                        }
                    };
                    let numeric = (residual(&plus) - residual(&minus)) / (2.0 * epsilon);
                    assert!((numeric - analytic[(row, coordinate)]).abs() < 1.0e-9);
                }
            }
        }
    }

    fn rectangle_constraints(redundant: bool) -> Vec<Constraint2d> {
        let mut constraints = vec![
            Constraint2d::FixedPoint {
                id: "fix".to_owned(),
                point_group: 0,
                position: Point2d { x: 0.0, y: 0.0 },
            },
            Constraint2d::Horizontal {
                id: "h-bottom".to_owned(),
                start_group: 0,
                end_group: 1,
            },
            Constraint2d::Horizontal {
                id: "h-top".to_owned(),
                start_group: 2,
                end_group: 3,
            },
            Constraint2d::Vertical {
                id: "v-left".to_owned(),
                start_group: 3,
                end_group: 0,
            },
            Constraint2d::Vertical {
                id: "v-right".to_owned(),
                start_group: 1,
                end_group: 2,
            },
            Constraint2d::Distance {
                id: "width".to_owned(),
                first_group: 0,
                second_group: 1,
                value: 4.0,
            },
            Constraint2d::Distance {
                id: "height".to_owned(),
                first_group: 3,
                second_group: 0,
                value: 3.0,
            },
        ];
        if redundant {
            constraints.extend([
                Constraint2d::Parallel {
                    id: "parallel".to_owned(),
                    first_start_group: 0,
                    first_end_group: 1,
                    second_start_group: 2,
                    second_end_group: 3,
                },
                Constraint2d::Perpendicular {
                    id: "perpendicular".to_owned(),
                    first_start_group: 0,
                    first_end_group: 1,
                    second_start_group: 1,
                    second_end_group: 2,
                },
                Constraint2d::EqualLength {
                    id: "equal".to_owned(),
                    first_start_group: 3,
                    first_end_group: 0,
                    second_start_group: 1,
                    second_end_group: 2,
                },
            ]);
        }
        constraints
    }

    #[test]
    fn rectangle_is_fully_constrained_then_redundant_without_drift() {
        let groups = vec![
            group("a", 0.0, 0.0),
            group("b", 4.2, 0.2),
            group("c", 4.1, 3.1),
            group("d", 0.1, 2.9),
        ];
        let solved = solve_2d(
            &groups,
            &rectangle_constraints(false),
            SolverConfig2d::default(),
        )
        .unwrap();
        assert_eq!(
            solved.diagnostics.classification,
            SolveClassification2d::FullyConstrained
        );
        assert_eq!(solved.diagnostics.remaining_degrees_of_freedom, 0);
        for (actual, expected) in solved.points.iter().zip([
            Point2d { x: 0.0, y: 0.0 },
            Point2d { x: 4.0, y: 0.0 },
            Point2d { x: 4.0, y: 3.0 },
            Point2d { x: 0.0, y: 3.0 },
        ]) {
            assert!((actual.x - expected.x).abs() < 1.0e-9);
            assert!((actual.y - expected.y).abs() < 1.0e-9);
        }
        let exact_groups: Vec<_> = solved
            .points
            .iter()
            .enumerate()
            .map(|(index, point)| group(&format!("g{index}"), point.x, point.y))
            .collect();
        let redundant = solve_2d(
            &exact_groups,
            &rectangle_constraints(true),
            SolverConfig2d::default(),
        )
        .unwrap();
        assert_eq!(redundant.points, solved.points);
        assert_eq!(
            redundant.diagnostics.classification,
            SolveClassification2d::RedundantCompatible
        );
        assert_eq!(redundant.diagnostics.remaining_degrees_of_freedom, 0);
    }

    #[test]
    fn directed_angle_converges_and_reversing_a_line_changes_the_sign() {
        let groups = vec![
            group("a-start", 10.0, 0.0),
            group("shared", 12.2, 0.2),
            group("b-end", 13.1, 1.5),
        ];
        let constraints = vec![
            Constraint2d::FixedPoint {
                id: "fix".to_owned(),
                point_group: 0,
                position: Point2d { x: 10.0, y: 0.0 },
            },
            Constraint2d::Horizontal {
                id: "horizontal".to_owned(),
                start_group: 0,
                end_group: 1,
            },
            Constraint2d::Distance {
                id: "length-a".to_owned(),
                first_group: 0,
                second_group: 1,
                value: 2.0,
            },
            Constraint2d::EqualLength {
                id: "equal".to_owned(),
                first_start_group: 0,
                first_end_group: 1,
                second_start_group: 1,
                second_end_group: 2,
            },
            Constraint2d::Angle {
                id: "angle".to_owned(),
                first_start_group: 0,
                first_end_group: 1,
                second_start_group: 1,
                second_end_group: 2,
                value: std::f64::consts::PI / 3.0,
            },
        ];
        let solved = solve_2d(&groups, &constraints, SolverConfig2d::default()).unwrap();
        assert_eq!(
            solved.diagnostics.classification,
            SolveClassification2d::FullyConstrained
        );
        assert!((solved.points[2].x - 13.0).abs() < 1.0e-9);
        assert!((solved.points[2].y - 3.0_f64.sqrt()).abs() < 1.0e-9);

        let forward = relation("angle", 0.0);
        let reversed = Constraint2d::Angle {
            id: "angle-reversed".to_owned(),
            first_start_group: 1,
            first_end_group: 0,
            second_start_group: 2,
            second_end_group: 3,
            value: 0.0,
        };
        let sample = vec![
            Point2d { x: 0.0, y: 0.0 },
            Point2d { x: 1.0, y: 0.0 },
            Point2d { x: 0.0, y: 0.0 },
            Point2d { x: 0.0, y: 1.0 },
        ];
        let forward_angle = scalar_residual_and_gradient(&sample, &forward, 1.0e-12)
            .unwrap()
            .0;
        let reversed_angle = scalar_residual_and_gradient(&sample, &reversed, 1.0e-12)
            .unwrap()
            .0;
        assert!((forward_angle - std::f64::consts::FRAC_PI_2).abs() < 1.0e-12);
        assert!((reversed_angle + std::f64::consts::FRAC_PI_2).abs() < 1.0e-12);
    }

    #[test]
    fn axial_conflict_and_near_zero_relation_are_typed_without_mutation() {
        let groups = vec![group("a", 0.0, 0.0), group("b", 1.0, 0.0)];
        let original = groups.clone();
        let conflict = vec![
            Constraint2d::Horizontal {
                id: "horizontal".to_owned(),
                start_group: 0,
                end_group: 1,
            },
            Constraint2d::Vertical {
                id: "vertical".to_owned(),
                start_group: 0,
                end_group: 1,
            },
        ];
        let error = solve_2d(&groups, &conflict, SolverConfig2d::default()).unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Conflicting);
        assert_eq!(error.constraint_id.as_deref(), Some("vertical"));
        assert_eq!(groups, original);

        let tiny = vec![group("a", 0.0, 0.0), group("b", 1.0e-14, 0.0)];
        let error = solve_2d(
            &tiny,
            &[Constraint2d::Horizontal {
                id: "tiny-horizontal".to_owned(),
                start_group: 0,
                end_group: 1,
            }],
            SolverConfig2d::default(),
        )
        .unwrap_err();
        assert_eq!(error.kind, SolveErrorKind2d::Degenerate);
        assert_eq!(error.constraint_id.as_deref(), Some("tiny-horizontal"));
    }
}
