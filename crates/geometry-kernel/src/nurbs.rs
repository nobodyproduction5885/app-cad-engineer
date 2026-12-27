//! NURBS (Non-Uniform Rational B-Splines) surface implementation

use crate::{GeometryError, GeometryResult};
use nalgebra::{Point3, Vector3};
use serde::{Deserialize, Serialize};

/// A NURBS curve in 3D space
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NurbsCurve {
    /// Control points
    pub control_points: Vec<Point3<f64>>,
    /// Weights for rational basis
    pub weights: Vec<f64>,
    /// Knot vector
    pub knots: Vec<f64>,
    /// Degree of the curve
    pub degree: usize,
}

impl NurbsCurve {
    /// Create a new NURBS curve
    pub fn new(
        control_points: Vec<Point3<f64>>,
        weights: Vec<f64>,
        knots: Vec<f64>,
        degree: usize,
    ) -> GeometryResult<Self> {
        if control_points.len() != weights.len() {
            return Err(GeometryError::InvalidParameter(
                "Control points and weights must have the same length".to_string(),
            ));
        }

        if knots.len() != control_points.len() + degree + 1 {
            return Err(GeometryError::InvalidParameter(
                "Invalid knot vector length".to_string(),
            ));
        }

        Ok(Self {
            control_points,
            weights,
            knots,
            degree,
        })
    }

    /// Evaluate the curve at parameter t
    pub fn evaluate(&self, t: f64) -> Point3<f64> {
        let n = self.control_points.len() - 1;
        let mut numerator = Vector3::zeros();
        let mut denominator = 0.0;

        for i in 0..=n {
            let basis = self.basis_function(i, self.degree, t);
            let weight_basis = self.weights[i] * basis;
            numerator += self.control_points[i].coords * weight_basis;
            denominator += weight_basis;
        }

        Point3::from(numerator / denominator)
    }

    /// Compute the B-spline basis function N_{i,p}(t)
    fn basis_function(&self, i: usize, p: usize, t: f64) -> f64 {
        if p == 0 {
            if t >= self.knots[i] && t < self.knots[i + 1] {
                return 1.0;
            }
            return 0.0;
        }

        let left_num = t - self.knots[i];
        let left_den = self.knots[i + p] - self.knots[i];
        let left = if left_den.abs() < 1e-10 {
            0.0
        } else {
            left_num / left_den * self.basis_function(i, p - 1, t)
        };

        let right_num = self.knots[i + p + 1] - t;
        let right_den = self.knots[i + p + 1] - self.knots[i + 1];
        let right = if right_den.abs() < 1e-10 {
            0.0
        } else {
            right_num / right_den * self.basis_function(i + 1, p - 1, t)
        };

        left + right
    }

    /// Sample the curve at regular intervals
    pub fn sample(&self, num_samples: usize) -> Vec<Point3<f64>> {
        let mut points = Vec::with_capacity(num_samples);
        let t_min = self.knots[self.degree];
        let t_max = self.knots[self.knots.len() - self.degree - 1];

        for i in 0..num_samples {
            let t = t_min + (t_max - t_min) * (i as f64) / ((num_samples - 1) as f64);
            points.push(self.evaluate(t));
        }

        points
    }
}

/// A NURBS surface in 3D space
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NurbsSurface {
    /// Control points grid (u × v)
    pub control_points: Vec<Vec<Point3<f64>>>,
    /// Weights grid (u × v)
    pub weights: Vec<Vec<f64>>,
    /// Knot vector in u direction
    pub knots_u: Vec<f64>,
    /// Knot vector in v direction
    pub knots_v: Vec<f64>,
    /// Degree in u direction
    pub degree_u: usize,
    /// Degree in v direction
    pub degree_v: usize,
}

impl NurbsSurface {
    /// Create a new NURBS surface
    pub fn new(
        control_points: Vec<Vec<Point3<f64>>>,
        weights: Vec<Vec<f64>>,
        knots_u: Vec<f64>,
        knots_v: Vec<f64>,
        degree_u: usize,
        degree_v: usize,
    ) -> GeometryResult<Self> {
        if control_points.is_empty() || control_points[0].is_empty() {
            return Err(GeometryError::InvalidParameter(
                "Control points grid cannot be empty".to_string(),
            ));
        }

        let nu = control_points.len();
        let nv = control_points[0].len();

        if weights.len() != nu || weights.iter().any(|row| row.len() != nv) {
            return Err(GeometryError::InvalidParameter(
                "Weights grid must match control points dimensions".to_string(),
            ));
        }

        if knots_u.len() != nu + degree_u + 1 {
            return Err(GeometryError::InvalidParameter(
                "Invalid knot vector length in u direction".to_string(),
            ));
        }

        if knots_v.len() != nv + degree_v + 1 {
            return Err(GeometryError::InvalidParameter(
                "Invalid knot vector length in v direction".to_string(),
            ));
        }

        Ok(Self {
            control_points,
            weights,
            knots_u,
            knots_v,
            degree_u,
            degree_v,
        })
    }

    /// Evaluate the surface at parameters (u, v)
    pub fn evaluate(&self, u: f64, v: f64) -> Point3<f64> {
        let nu = self.control_points.len();
        let nv = self.control_points[0].len();

        let mut numerator = Vector3::zeros();
        let mut denominator = 0.0;

        for i in 0..nu {
            let basis_u = self.basis_function_u(i, self.degree_u, u);
            for j in 0..nv {
                let basis_v = self.basis_function_v(j, self.degree_v, v);
                let basis = basis_u * basis_v;
                let weight_basis = self.weights[i][j] * basis;
                numerator += self.control_points[i][j].coords * weight_basis;
                denominator += weight_basis;
            }
        }

        Point3::from(numerator / denominator)
    }

    fn basis_function_u(&self, i: usize, p: usize, u: f64) -> f64 {
        self.basis_function(&self.knots_u, i, p, u)
    }

    fn basis_function_v(&self, j: usize, q: usize, v: f64) -> f64 {
        self.basis_function(&self.knots_v, j, q, v)
    }

    fn basis_function(&self, knots: &[f64], i: usize, p: usize, t: f64) -> f64 {
        if p == 0 {
            if t >= knots[i] && t < knots[i + 1] {
                return 1.0;
            }
            return 0.0;
        }

        let left_num = t - knots[i];
        let left_den = knots[i + p] - knots[i];
        let left = if left_den.abs() < 1e-10 {
            0.0
        } else {
            left_num / left_den * self.basis_function(knots, i, p - 1, t)
        };

        let right_num = knots[i + p + 1] - t;
        let right_den = knots[i + p + 1] - knots[i + 1];
        let right = if right_den.abs() < 1e-10 {
            0.0
        } else {
            right_num / right_den * self.basis_function(knots, i + 1, p - 1, t)
        };

        left + right
    }

    /// Sample the surface on a regular grid
    pub fn sample(&self, samples_u: usize, samples_v: usize) -> Vec<Vec<Point3<f64>>> {
        let u_min = self.knots_u[self.degree_u];
        let u_max = self.knots_u[self.knots_u.len() - self.degree_u - 1];
        let v_min = self.knots_v[self.degree_v];
        let v_max = self.knots_v[self.knots_v.len() - self.degree_v - 1];

        let mut points = Vec::with_capacity(samples_u);

        for i in 0..samples_u {
            let u = u_min + (u_max - u_min) * (i as f64) / ((samples_u - 1) as f64);
            let mut row = Vec::with_capacity(samples_v);

            for j in 0..samples_v {
                let v = v_min + (v_max - v_min) * (j as f64) / ((samples_v - 1) as f64);
                row.push(self.evaluate(u, v));
            }

            points.push(row);
        }

        points
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_nurbs_curve_creation() {
        let control_points = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
        ];
        let weights = vec![1.0, 1.0, 1.0];
        let knots = vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        let degree = 2;

        let curve = NurbsCurve::new(control_points, weights, knots, degree);
        assert!(curve.is_ok());
    }

    #[test]
    fn test_nurbs_surface_creation() {
        let control_points = vec![
            vec![Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 1.0, 0.0)],
            vec![Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 0.0)],
        ];
        let weights = vec![vec![1.0, 1.0], vec![1.0, 1.0]];
        let knots_u = vec![0.0, 0.0, 1.0, 1.0];
        let knots_v = vec![0.0, 0.0, 1.0, 1.0];

        let surface = NurbsSurface::new(control_points, weights, knots_u, knots_v, 1, 1);
        assert!(surface.is_ok());
    }
}
