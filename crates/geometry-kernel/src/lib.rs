//! Geometry Kernel - Core geometric operations for CAD system
//!
//! Provides NURBS/BSpline surfaces, B-rep, CSG operations, and WASM bindings

pub mod brep;
pub mod bspline;
pub mod csg;
pub mod extrusion;
pub mod nurbs;
pub mod primitives;
pub mod prismatic_boolean;
pub mod profile_region;
pub mod wasm_api;

use nalgebra::{Point3, Vector3};
use serde::{Deserialize, Serialize};

/// A 3D vertex with position
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Vertex {
    pub position: Point3<f64>,
}

impl Vertex {
    pub fn new(x: f64, y: f64, z: f64) -> Self {
        Self {
            position: Point3::new(x, y, z),
        }
    }
}

/// A 3D edge connecting two vertices
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Edge {
    pub start: usize,
    pub end: usize,
}

/// A face defined by a loop of edges
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Face {
    pub edges: Vec<usize>,
    pub normal: Vector3<f64>,
}

/// Result type for geometry operations
pub type GeometryResult<T> = Result<T, GeometryError>;

/// Errors that can occur in geometry operations
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum GeometryError {
    InvalidParameter(String),
    InvalidTopology(String),
    OperationFailed(String),
    NotImplemented(String),
}

impl std::fmt::Display for GeometryError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GeometryError::InvalidParameter(msg) => write!(f, "Invalid parameter: {}", msg),
            GeometryError::InvalidTopology(msg) => write!(f, "Invalid topology: {}", msg),
            GeometryError::OperationFailed(msg) => write!(f, "Operation failed: {}", msg),
            GeometryError::NotImplemented(msg) => write!(f, "Not implemented: {}", msg),
        }
    }
}

impl std::error::Error for GeometryError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_vertex_creation() {
        let v = Vertex::new(1.0, 2.0, 3.0);
        assert_eq!(v.position.x, 1.0);
        assert_eq!(v.position.y, 2.0);
        assert_eq!(v.position.z, 3.0);
    }

    #[test]
    fn test_edge_creation() {
        let e = Edge { start: 0, end: 1 };
        assert_eq!(e.start, 0);
        assert_eq!(e.end, 1);
    }
}
