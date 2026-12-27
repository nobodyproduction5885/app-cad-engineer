//! B-Spline curves and surfaces implementation

use crate::{GeometryError, GeometryResult};
use nalgebra::Point3;
use serde::{Deserialize, Serialize};

/// A B-Spline curve (non-rational)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BSplineCurve {
    /// Control points
    pub control_points: Vec<Point3<f64>>,
    /// Knot vector
    pub knots: Vec<f64>,
    /// Degree of the curve
    pub degree: usize,
}

impl BSplineCurve {
    /// Create a new B-Spline curve
    pub fn new(
        control_points: Vec<Point3<f64>>,
        knots: Vec<f64>,
        degree: usize,
    ) -> GeometryResult<Self> {
        if knots.len() != control_points.len() + degree + 1 {
            return Err(GeometryError::InvalidParameter(
                "Invalid knot vector length for B-Spline".to_string(),
            ));
        }

        Ok(Self {
            control_points,
            knots,
            degree,
        })
    }

    /// Evaluate the curve at parameter t using de Boor's algorithm
    pub fn evaluate(&self, t: f64) -> Point3<f64> {
        // Clamp t to valid range
        let t_min = self.knots[self.degree];
        let t_max = self.knots[self.knots.len() - self.degree - 1];
        let t = t.clamp(t_min, t_max);

        // Find the knot span
        let span = self.find_span(t);

        // De Boor's algorithm
        let mut d: Vec<Point3<f64>> = Vec::new();
        for i in 0..=self.degree {
            if span >= i && span - i < self.control_points.len() {
                d.push(self.control_points[span - i]);
            }
        }

        for r in 1..=self.degree {
            for i in (r..=self.degree).rev() {
                let alpha = (t - self.knots[span + i - r])
                    / (self.knots[span + i - r + self.degree + 1] - self.knots[span + i - r]);
                d[i] = Point3::from(d[i - 1].coords * (1.0 - alpha) + d[i].coords * alpha);
            }
        }

        d[self.degree]
    }

    /// Find the knot span containing parameter t
    fn find_span(&self, t: f64) -> usize {
        let n = self.control_points.len() - 1;

        if t >= self.knots[n + 1] {
            return n;
        }

        // Binary search
        let mut low = self.degree;
        let mut high = n + 1;

        while low < high {
            let mid = (low + high) / 2;
            if t < self.knots[mid] {
                high = mid;
            } else if t >= self.knots[mid + 1] {
                low = mid + 1;
            } else {
                return mid;
            }
        }

        low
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

    /// Create a uniform B-Spline curve
    pub fn uniform(control_points: Vec<Point3<f64>>, degree: usize) -> GeometryResult<Self> {
        let n = control_points.len();
        let m = n + degree + 1;

        let mut knots = Vec::with_capacity(m);

        // Create uniform knot vector
        for i in 0..m {
            knots.push(i as f64);
        }

        Self::new(control_points, knots, degree)
    }

    /// Create a clamped B-Spline curve (curve passes through first and last control points)
    pub fn clamped(control_points: Vec<Point3<f64>>, degree: usize) -> GeometryResult<Self> {
        let n = control_points.len();

        // Clamped knot vector: multiply first and last knots
        let mut knots = vec![0.0; degree + 1];

        for i in 1..(n - degree) {
            knots.push(i as f64);
        }

        knots.extend(std::iter::repeat_n((n - degree) as f64, degree + 1));

        Self::new(control_points, knots, degree)
    }
}

/// A B-Spline surface (non-rational)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BSplineSurface {
    /// Control points grid (u × v)
    pub control_points: Vec<Vec<Point3<f64>>>,
    /// Knot vector in u direction
    pub knots_u: Vec<f64>,
    /// Knot vector in v direction
    pub knots_v: Vec<f64>,
    /// Degree in u direction
    pub degree_u: usize,
    /// Degree in v direction
    pub degree_v: usize,
}

impl BSplineSurface {
    /// Create a new B-Spline surface
    pub fn new(
        control_points: Vec<Vec<Point3<f64>>>,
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
            knots_u,
            knots_v,
            degree_u,
            degree_v,
        })
    }

    /// Evaluate the surface at parameters (u, v)
    pub fn evaluate(&self, u: f64, v: f64) -> Point3<f64> {
        // First evaluate in u direction for each v control point row.
        // For proper evaluation, we need to compute intermediate curves.
        let nv = self.control_points[0].len();
        let mut intermediate_points = Vec::with_capacity(nv);

        for j in 0..nv {
            let mut points_at_j = Vec::new();
            for i in 0..self.control_points.len() {
                points_at_j.push(self.control_points[i][j]);
            }
            let temp_curve =
                BSplineCurve::new(points_at_j, self.knots_u.clone(), self.degree_u).unwrap();
            intermediate_points.push(temp_curve.evaluate(u));
        }

        // Then evaluate in v direction
        let curve_v =
            BSplineCurve::new(intermediate_points, self.knots_v.clone(), self.degree_v).unwrap();

        curve_v.evaluate(v)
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
    fn test_bspline_curve_uniform() {
        let control_points = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0),
            Point3::new(2.0, 0.0, 0.0),
        ];

        let curve = BSplineCurve::uniform(control_points, 2);
        assert!(curve.is_ok());
    }

    #[test]
    fn test_bspline_curve_clamped() {
        let control_points = vec![
            Point3::new(0.0, 0.0, 0.0),
            Point3::new(1.0, 1.0, 0.0),
            Point3::new(2.0, 1.0, 0.0),
            Point3::new(3.0, 0.0, 0.0),
        ];

        let curve = BSplineCurve::clamped(control_points, 3);
        assert!(curve.is_ok());
    }

    #[test]
    fn test_bspline_surface_creation() {
        let control_points = vec![
            vec![Point3::new(0.0, 0.0, 0.0), Point3::new(0.0, 1.0, 0.0)],
            vec![Point3::new(1.0, 0.0, 0.0), Point3::new(1.0, 1.0, 0.0)],
        ];
        let knots_u = vec![0.0, 0.0, 1.0, 1.0];
        let knots_v = vec![0.0, 0.0, 1.0, 1.0];

        let surface = BSplineSurface::new(control_points, knots_u, knots_v, 1, 1);
        assert!(surface.is_ok());
    }
}
