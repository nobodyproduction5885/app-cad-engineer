//! Geometric primitives (box, sphere, cylinder, etc.)

use crate::{brep::BRep, Edge, Face, GeometryError, GeometryResult, Vertex};
use nalgebra::Vector3;
use std::f64::consts::PI;

/// Create a box (cuboid) B-rep
pub fn create_box(width: f64, height: f64, depth: f64) -> GeometryResult<BRep> {
    if width <= 0.0 || height <= 0.0 || depth <= 0.0 {
        return Err(GeometryError::InvalidParameter(
            "Box dimensions must be positive".to_string(),
        ));
    }

    let mut brep = BRep::new();

    // Create 8 vertices
    let v0 = brep.add_vertex(Vertex::new(0.0, 0.0, 0.0));
    let v1 = brep.add_vertex(Vertex::new(width, 0.0, 0.0));
    let v2 = brep.add_vertex(Vertex::new(width, height, 0.0));
    let v3 = brep.add_vertex(Vertex::new(0.0, height, 0.0));
    let v4 = brep.add_vertex(Vertex::new(0.0, 0.0, depth));
    let v5 = brep.add_vertex(Vertex::new(width, 0.0, depth));
    let v6 = brep.add_vertex(Vertex::new(width, height, depth));
    let v7 = brep.add_vertex(Vertex::new(0.0, height, depth));

    // Create 12 edges
    let e0 = brep.add_edge(Edge { start: v0, end: v1 })?;
    let e1 = brep.add_edge(Edge { start: v1, end: v2 })?;
    let e2 = brep.add_edge(Edge { start: v2, end: v3 })?;
    let e3 = brep.add_edge(Edge { start: v3, end: v0 })?;

    let e4 = brep.add_edge(Edge { start: v4, end: v5 })?;
    let e5 = brep.add_edge(Edge { start: v5, end: v6 })?;
    let e6 = brep.add_edge(Edge { start: v6, end: v7 })?;
    let e7 = brep.add_edge(Edge { start: v7, end: v4 })?;

    let e8 = brep.add_edge(Edge { start: v0, end: v4 })?;
    let e9 = brep.add_edge(Edge { start: v1, end: v5 })?;
    let e10 = brep.add_edge(Edge { start: v2, end: v6 })?;
    let e11 = brep.add_edge(Edge { start: v3, end: v7 })?;

    // Create 6 faces
    brep.add_face(Face {
        edges: vec![e0, e1, e2, e3],
        normal: Vector3::new(0.0, 0.0, -1.0),
    })?;

    brep.add_face(Face {
        edges: vec![e4, e5, e6, e7],
        normal: Vector3::new(0.0, 0.0, 1.0),
    })?;

    brep.add_face(Face {
        edges: vec![e0, e9, e4, e8],
        normal: Vector3::new(0.0, -1.0, 0.0),
    })?;

    brep.add_face(Face {
        edges: vec![e1, e10, e5, e9],
        normal: Vector3::new(1.0, 0.0, 0.0),
    })?;

    brep.add_face(Face {
        edges: vec![e2, e11, e6, e10],
        normal: Vector3::new(0.0, 1.0, 0.0),
    })?;

    brep.add_face(Face {
        edges: vec![e3, e8, e7, e11],
        normal: Vector3::new(-1.0, 0.0, 0.0),
    })?;

    Ok(brep)
}

/// Create a sphere B-rep using tessellation
pub fn create_sphere(radius: f64, segments: usize, rings: usize) -> GeometryResult<BRep> {
    if radius <= 0.0 {
        return Err(GeometryError::InvalidParameter(
            "Sphere radius must be positive".to_string(),
        ));
    }

    if segments < 3 || rings < 2 {
        return Err(GeometryError::InvalidParameter(
            "Sphere requires at least 3 segments and 2 rings".to_string(),
        ));
    }

    let mut brep = BRep::new();

    // Create vertices
    // Top pole
    let top_vertex = brep.add_vertex(Vertex::new(0.0, radius, 0.0));

    // Middle rings
    for ring in 1..rings {
        let phi = PI * (ring as f64) / (rings as f64);
        let y = radius * phi.cos();
        let ring_radius = radius * phi.sin();

        for seg in 0..segments {
            let theta = 2.0 * PI * (seg as f64) / (segments as f64);
            let x = ring_radius * theta.cos();
            let z = ring_radius * theta.sin();
            brep.add_vertex(Vertex::new(x, y, z));
        }
    }

    // Bottom pole
    let bottom_vertex = brep.add_vertex(Vertex::new(0.0, -radius, 0.0));

    // Create edges and faces
    // Top cap
    for seg in 0..segments {
        let next_seg = (seg + 1) % segments;
        let v1 = 1 + seg;
        let v2 = 1 + next_seg;

        let e1 = brep.add_edge(Edge {
            start: top_vertex,
            end: v1,
        })?;
        let e2 = brep.add_edge(Edge { start: v1, end: v2 })?;
        let e3 = brep.add_edge(Edge {
            start: v2,
            end: top_vertex,
        })?;

        let normal = compute_face_normal(&brep, &[e1, e2, e3]);
        brep.add_face(Face {
            edges: vec![e1, e2, e3],
            normal,
        })?;
    }

    // Middle rings
    for ring in 0..rings - 2 {
        let ring_start = 1 + ring * segments;
        let next_ring_start = 1 + (ring + 1) * segments;

        for seg in 0..segments {
            let next_seg = (seg + 1) % segments;

            let v1 = ring_start + seg;
            let v2 = ring_start + next_seg;
            let v3 = next_ring_start + next_seg;
            let v4 = next_ring_start + seg;

            let e1 = brep.add_edge(Edge { start: v1, end: v2 })?;
            let e2 = brep.add_edge(Edge { start: v2, end: v3 })?;
            let e3 = brep.add_edge(Edge { start: v3, end: v4 })?;
            let e4 = brep.add_edge(Edge { start: v4, end: v1 })?;

            let normal = compute_face_normal(&brep, &[e1, e2, e3, e4]);
            brep.add_face(Face {
                edges: vec![e1, e2, e3, e4],
                normal,
            })?;
        }
    }

    // Bottom cap
    let last_ring_start = 1 + (rings - 2) * segments;
    for seg in 0..segments {
        let next_seg = (seg + 1) % segments;
        let v1 = last_ring_start + seg;
        let v2 = last_ring_start + next_seg;

        let e1 = brep.add_edge(Edge { start: v1, end: v2 })?;
        let e2 = brep.add_edge(Edge {
            start: v2,
            end: bottom_vertex,
        })?;
        let e3 = brep.add_edge(Edge {
            start: bottom_vertex,
            end: v1,
        })?;

        let normal = compute_face_normal(&brep, &[e1, e2, e3]);
        brep.add_face(Face {
            edges: vec![e1, e2, e3],
            normal,
        })?;
    }

    Ok(brep)
}

/// Create a cylinder B-rep
pub fn create_cylinder(radius: f64, height: f64, segments: usize) -> GeometryResult<BRep> {
    if radius <= 0.0 || height <= 0.0 {
        return Err(GeometryError::InvalidParameter(
            "Cylinder dimensions must be positive".to_string(),
        ));
    }

    if segments < 3 {
        return Err(GeometryError::InvalidParameter(
            "Cylinder requires at least 3 segments".to_string(),
        ));
    }

    let mut brep = BRep::new();

    // Create vertices for bottom circle
    for seg in 0..segments {
        let theta = 2.0 * PI * (seg as f64) / (segments as f64);
        let x = radius * theta.cos();
        let z = radius * theta.sin();
        brep.add_vertex(Vertex::new(x, 0.0, z));
    }

    // Create vertices for top circle
    for seg in 0..segments {
        let theta = 2.0 * PI * (seg as f64) / (segments as f64);
        let x = radius * theta.cos();
        let z = radius * theta.sin();
        brep.add_vertex(Vertex::new(x, height, z));
    }

    // Create center vertices for caps
    let bottom_center = brep.add_vertex(Vertex::new(0.0, 0.0, 0.0));
    let top_center = brep.add_vertex(Vertex::new(0.0, height, 0.0));

    // Create side faces
    for seg in 0..segments {
        let next_seg = (seg + 1) % segments;
        let v1 = seg;
        let v2 = next_seg;
        let v3 = segments + next_seg;
        let v4 = segments + seg;

        let e1 = brep.add_edge(Edge { start: v1, end: v2 })?;
        let e2 = brep.add_edge(Edge { start: v2, end: v3 })?;
        let e3 = brep.add_edge(Edge { start: v3, end: v4 })?;
        let e4 = brep.add_edge(Edge { start: v4, end: v1 })?;

        let normal = compute_face_normal(&brep, &[e1, e2, e3, e4]);
        brep.add_face(Face {
            edges: vec![e1, e2, e3, e4],
            normal,
        })?;
    }

    // Create bottom cap
    for seg in 0..segments {
        let next_seg = (seg + 1) % segments;

        let e1 = brep.add_edge(Edge {
            start: seg,
            end: next_seg,
        })?;
        let e2 = brep.add_edge(Edge {
            start: next_seg,
            end: bottom_center,
        })?;
        let e3 = brep.add_edge(Edge {
            start: bottom_center,
            end: seg,
        })?;

        brep.add_face(Face {
            edges: vec![e1, e2, e3],
            normal: Vector3::new(0.0, -1.0, 0.0),
        })?;
    }

    // Create top cap
    for seg in 0..segments {
        let next_seg = (seg + 1) % segments;
        let v1 = segments + seg;
        let v2 = segments + next_seg;

        let e1 = brep.add_edge(Edge { start: v1, end: v2 })?;
        let e2 = brep.add_edge(Edge {
            start: v2,
            end: top_center,
        })?;
        let e3 = brep.add_edge(Edge {
            start: top_center,
            end: v1,
        })?;

        brep.add_face(Face {
            edges: vec![e1, e2, e3],
            normal: Vector3::new(0.0, 1.0, 0.0),
        })?;
    }

    Ok(brep)
}

/// Helper function to compute face normal from edges
fn compute_face_normal(brep: &BRep, edge_indices: &[usize]) -> Vector3<f64> {
    if edge_indices.len() < 3 {
        return Vector3::new(0.0, 0.0, 1.0);
    }

    let e0 = &brep.edges[edge_indices[0]];
    let e1 = &brep.edges[edge_indices[1]];

    let p0 = &brep.vertices[e0.start].position;
    let p1 = &brep.vertices[e0.end].position;
    let p2 = &brep.vertices[e1.end].position;

    let v1 = p1 - p0;
    let v2 = p2 - p0;
    let normal = v1.cross(&v2);

    if normal.norm() < 1e-10 {
        Vector3::new(0.0, 0.0, 1.0)
    } else {
        normal.normalize()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_create_box() {
        let result = create_box(2.0, 3.0, 4.0);
        assert!(result.is_ok());

        let brep = result.unwrap();
        assert_eq!(brep.vertices.len(), 8);
        assert_eq!(brep.edges.len(), 12);
        assert_eq!(brep.faces.len(), 6);
    }

    #[test]
    fn test_create_box_invalid() {
        let result = create_box(-1.0, 2.0, 3.0);
        assert!(result.is_err());
    }

    #[test]
    fn test_create_sphere() {
        let result = create_sphere(5.0, 8, 6);
        assert!(result.is_ok());

        let brep = result.unwrap();
        assert!(!brep.vertices.is_empty());
        assert!(brep.validate().is_ok());
    }

    #[test]
    fn test_create_cylinder() {
        let result = create_cylinder(3.0, 10.0, 12);
        assert!(result.is_ok());

        let brep = result.unwrap();
        assert!(!brep.vertices.is_empty());
        assert!(brep.validate().is_ok());
    }

    #[test]
    fn test_box_volume() {
        let brep = create_box(2.0, 3.0, 4.0).unwrap();
        let volume = brep.volume();
        // Volume should be approximately 2 * 3 * 4 = 24
        assert!(volume > 0.0);
    }
}
