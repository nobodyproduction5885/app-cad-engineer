//! Constraint solver for parametric modeling.
//!
//! The currently implemented subset is deliberately narrow:
//! [`Constraint::Distance`] and [`Constraint::FixedPoint`]. Every other
//! declared constraint returns [`SolverError::UnsupportedConstraint`] rather
//! than being treated as satisfied.

use nalgebra::{Point3, Vector3};
use serde::{Deserialize, Serialize};

mod mixed_solver2d;
mod protocol_id;
mod solver2d;

pub use protocol_id::compare_protocol_ids;

pub use mixed_solver2d::{
    solve_mixed_2d, MixedSolveDiagnostics2d, MixedSolveOutcome2d, ScalarConstraint2d,
    ScalarDimensionMode2d, ScalarGroup2d,
};

pub use solver2d::{
    solve_2d, Constraint2d, ConstraintResidual2d, Point2d, PointGroup2d, SolveClassification2d,
    SolveDiagnostics2d, SolveError2d, SolveErrorKind2d, SolveOutcome2d, SolverConfig2d,
};

/// A geometric constraint.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Constraint {
    /// Distance between two points.
    Distance {
        point1: usize,
        point2: usize,
        distance: f64,
    },
    /// Angle between two vectors. Declared but not yet implemented.
    Angle {
        vector1: Vector3<f64>,
        vector2: Vector3<f64>,
        angle: f64,
    },
    /// Two vectors are parallel. Declared but not yet implemented.
    Parallel {
        vector1: Vector3<f64>,
        vector2: Vector3<f64>,
    },
    /// Two vectors are perpendicular. Declared but not yet implemented.
    Perpendicular {
        vector1: Vector3<f64>,
        vector2: Vector3<f64>,
    },
    /// Point lies on a plane. Declared but not yet implemented.
    PointOnPlane {
        point: Point3<f64>,
        plane_point: Point3<f64>,
        plane_normal: Vector3<f64>,
    },
    /// Fix a point at a specific location.
    FixedPoint { point: usize, location: Point3<f64> },
}

impl Constraint {
    /// Stable human-readable operation name for diagnostics.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Distance { .. } => "distance",
            Self::Angle { .. } => "angle",
            Self::Parallel { .. } => "parallel",
            Self::Perpendicular { .. } => "perpendicular",
            Self::PointOnPlane { .. } => "point-on-plane",
            Self::FixedPoint { .. } => "fixed-point",
        }
    }

    /// Whether this constraint has a real solver implementation.
    pub fn is_supported(&self) -> bool {
        matches!(self, Self::Distance { .. } | Self::FixedPoint { .. })
    }
}

/// Result type for constraint solver operations.
pub type SolverResult<T> = Result<T, SolverError>;

/// Errors that can occur during constraint solving.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum SolverError {
    OverConstrained(String),
    UnderConstrained(String),
    Unsolvable(String),
    InvalidConstraint(String),
    /// The requested constraint is part of the data model but has no solver implementation.
    UnsupportedConstraint {
        constraint: String,
    },
}

impl std::fmt::Display for SolverError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SolverError::OverConstrained(msg) => write!(f, "Over-constrained: {msg}"),
            SolverError::UnderConstrained(msg) => write!(f, "Under-constrained: {msg}"),
            SolverError::Unsolvable(msg) => write!(f, "Unsolvable: {msg}"),
            SolverError::InvalidConstraint(msg) => write!(f, "Invalid constraint: {msg}"),
            SolverError::UnsupportedConstraint { constraint } => {
                write!(f, "Unsupported constraint: {constraint}")
            }
        }
    }
}

impl std::error::Error for SolverError {}

/// A constraint solver system.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConstraintSolver {
    /// The set of constraints to solve.
    constraints: Vec<Constraint>,
    /// Points being constrained.
    points: Vec<Point3<f64>>,
}

impl ConstraintSolver {
    /// Create a new constraint solver.
    pub fn new() -> Self {
        Self {
            constraints: Vec::new(),
            points: Vec::new(),
        }
    }

    /// Add a point to the system.
    pub fn add_point(&mut self, point: Point3<f64>) -> usize {
        self.points.push(point);
        self.points.len() - 1
    }

    /// Add a constraint.
    pub fn add_constraint(&mut self, constraint: Constraint) {
        self.constraints.push(constraint);
    }

    /// Solve the supported constraint subset using iterative corrections.
    ///
    /// Unsupported constraints fail during preflight, before any point is
    /// mutated. The method never treats an unimplemented constraint as having
    /// zero error.
    pub fn solve(&mut self, max_iterations: usize, tolerance: f64) -> SolverResult<()> {
        if max_iterations == 0 {
            return Err(SolverError::InvalidConstraint(
                "max_iterations must be greater than zero".to_string(),
            ));
        }
        if !tolerance.is_finite() || tolerance <= 0.0 {
            return Err(SolverError::InvalidConstraint(
                "tolerance must be finite and greater than zero".to_string(),
            ));
        }

        if let Some(unsupported) = self
            .constraints
            .iter()
            .find(|constraint| !constraint.is_supported())
        {
            return Err(SolverError::UnsupportedConstraint {
                constraint: unsupported.kind().to_string(),
            });
        }

        for _ in 0..max_iterations {
            let mut max_error: f64 = 0.0;

            let constraints = self.constraints.clone();
            for constraint in &constraints {
                let error = self.apply_constraint(constraint)?;
                max_error = max_error.max(error);
            }

            if max_error < tolerance {
                return Ok(());
            }
        }

        Err(SolverError::Unsolvable(
            "Failed to converge within max iterations".to_string(),
        ))
    }

    /// Apply a single supported constraint and return its residual error.
    fn apply_constraint(&mut self, constraint: &Constraint) -> SolverResult<f64> {
        match constraint {
            Constraint::Distance {
                point1,
                point2,
                distance,
            } => {
                if *point1 >= self.points.len() || *point2 >= self.points.len() {
                    return Err(SolverError::InvalidConstraint(
                        "Point index out of bounds".to_string(),
                    ));
                }
                if !distance.is_finite() || *distance < 0.0 {
                    return Err(SolverError::InvalidConstraint(
                        "Distance must be finite and non-negative".to_string(),
                    ));
                }

                let p1 = self.points[*point1];
                let p2 = self.points[*point2];
                let delta = p2 - p1;
                let current_dist = delta.norm();
                let error = (current_dist - distance).abs();

                if error > 1e-6 {
                    if current_dist <= f64::EPSILON {
                        return Err(SolverError::Unsolvable(
                            "Cannot infer a correction direction for coincident points".to_string(),
                        ));
                    }
                    let direction = delta / current_dist;
                    let correction = direction * (distance - current_dist) * 0.5;
                    self.points[*point1] -= correction;
                    self.points[*point2] += correction;
                }

                Ok(error)
            }
            Constraint::FixedPoint { point, location } => {
                if *point >= self.points.len() {
                    return Err(SolverError::InvalidConstraint(
                        "Point index out of bounds".to_string(),
                    ));
                }

                let error = (self.points[*point] - location).norm();
                self.points[*point] = *location;
                Ok(error)
            }
            unsupported => Err(SolverError::UnsupportedConstraint {
                constraint: unsupported.kind().to_string(),
            }),
        }
    }

    /// Get the current points.
    pub fn points(&self) -> &[Point3<f64>] {
        &self.points
    }

    /// Get the constraints.
    pub fn constraints(&self) -> &[Constraint] {
        &self.constraints
    }

    /// Clear all constraints.
    pub fn clear_constraints(&mut self) {
        self.constraints.clear();
    }

    /// Check whether the system contains only implemented constraints and a
    /// plausible number of scalar degrees of freedom.
    pub fn is_solvable(&self) -> bool {
        if self
            .constraints
            .iter()
            .any(|constraint| !constraint.is_supported())
        {
            return false;
        }

        let degrees_of_freedom = self.points.len() * 3;
        degrees_of_freedom >= self.constraints.len()
    }
}

impl Default for ConstraintSolver {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_solver_creation() {
        let solver = ConstraintSolver::new();
        assert_eq!(solver.points().len(), 0);
        assert_eq!(solver.constraints().len(), 0);
    }

    #[test]
    fn test_add_point() {
        let mut solver = ConstraintSolver::new();
        let idx = solver.add_point(Point3::new(1.0, 2.0, 3.0));
        assert_eq!(idx, 0);
        assert_eq!(solver.points().len(), 1);
    }

    #[test]
    fn test_distance_constraint() {
        let mut solver = ConstraintSolver::new();
        let p1 = solver.add_point(Point3::new(0.0, 0.0, 0.0));
        let p2 = solver.add_point(Point3::new(10.0, 0.0, 0.0));

        solver.add_constraint(Constraint::Distance {
            point1: p1,
            point2: p2,
            distance: 5.0,
        });

        let result = solver.solve(100, 1e-6);
        assert!(result.is_ok());

        let final_dist = (solver.points()[p2] - solver.points()[p1]).norm();
        assert!((final_dist - 5.0).abs() < 1e-5);
    }

    #[test]
    fn test_fixed_point_constraint() {
        let mut solver = ConstraintSolver::new();
        let p1 = solver.add_point(Point3::new(0.0, 0.0, 0.0));

        let fixed_location = Point3::new(5.0, 5.0, 5.0);
        solver.add_constraint(Constraint::FixedPoint {
            point: p1,
            location: fixed_location,
        });

        let result = solver.solve(10, 1e-6);
        assert!(result.is_ok());

        let final_pos = solver.points()[p1];
        assert!((final_pos - fixed_location).norm() < 1e-10);
    }

    #[test]
    fn unsupported_constraints_return_typed_errors_without_mutating_points() {
        let unsupported = vec![
            Constraint::Angle {
                vector1: Vector3::x(),
                vector2: Vector3::y(),
                angle: std::f64::consts::FRAC_PI_2,
            },
            Constraint::Parallel {
                vector1: Vector3::x(),
                vector2: Vector3::x(),
            },
            Constraint::Perpendicular {
                vector1: Vector3::x(),
                vector2: Vector3::y(),
            },
            Constraint::PointOnPlane {
                point: Point3::origin(),
                plane_point: Point3::origin(),
                plane_normal: Vector3::z(),
            },
        ];

        for constraint in unsupported {
            let expected_kind = constraint.kind().to_string();
            let mut solver = ConstraintSolver::new();
            solver.add_point(Point3::new(1.0, 2.0, 3.0));
            let original_points = solver.points().to_vec();
            solver.add_constraint(constraint);

            assert_eq!(
                solver.solve(10, 1e-6),
                Err(SolverError::UnsupportedConstraint {
                    constraint: expected_kind,
                })
            );
            assert_eq!(solver.points(), original_points.as_slice());
            assert!(!solver.is_solvable());
        }
    }

    #[test]
    fn coincident_distance_points_return_unsolvable_instead_of_nan() {
        let mut solver = ConstraintSolver::new();
        let p1 = solver.add_point(Point3::origin());
        let p2 = solver.add_point(Point3::origin());
        solver.add_constraint(Constraint::Distance {
            point1: p1,
            point2: p2,
            distance: 1.0,
        });

        assert!(matches!(
            solver.solve(10, 1e-6),
            Err(SolverError::Unsolvable(_))
        ));
        assert!(solver
            .points()
            .iter()
            .all(|point| point.coords.iter().all(|coordinate| coordinate.is_finite())));
    }
}

pub mod coupled_solver2d;
