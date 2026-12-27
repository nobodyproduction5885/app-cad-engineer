//! Boundary Representation (B-rep) for solid modeling

use crate::{Edge, Face, GeometryError, GeometryResult, Vertex};
use nalgebra::Point3;
use serde::{Deserialize, Serialize};

/// A solid body represented by its boundary
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BRep {
    /// Vertices of the solid
    pub vertices: Vec<Vertex>,
    /// Edges of the solid
    pub edges: Vec<Edge>,
    /// Faces of the solid
    pub faces: Vec<Face>,
}

impl BRep {
    /// Create a new empty B-rep
    pub fn new() -> Self {
        Self {
            vertices: Vec::new(),
            edges: Vec::new(),
            faces: Vec::new(),
        }
    }

    /// Add a vertex to the B-rep
    pub fn add_vertex(&mut self, vertex: Vertex) -> usize {
        self.vertices.push(vertex);
        self.vertices.len() - 1
    }

    /// Add an edge to the B-rep
    pub fn add_edge(&mut self, edge: Edge) -> GeometryResult<usize> {
        // Validate edge references
        if edge.start >= self.vertices.len() || edge.end >= self.vertices.len() {
            return Err(GeometryError::InvalidTopology(
                "Edge references invalid vertex".to_string(),
            ));
        }

        self.edges.push(edge);
        Ok(self.edges.len() - 1)
    }

    /// Add a face to the B-rep
    pub fn add_face(&mut self, face: Face) -> GeometryResult<usize> {
        // Validate face edge references
        for &edge_idx in &face.edges {
            if edge_idx >= self.edges.len() {
                return Err(GeometryError::InvalidTopology(
                    "Face references invalid edge".to_string(),
                ));
            }
        }

        self.faces.push(face);
        Ok(self.faces.len() - 1)
    }

    /// Validate the B-rep topology
    pub fn validate(&self) -> GeometryResult<()> {
        // Check that all edges reference valid vertices
        for edge in &self.edges {
            if edge.start >= self.vertices.len() || edge.end >= self.vertices.len() {
                return Err(GeometryError::InvalidTopology(
                    "Edge references invalid vertex".to_string(),
                ));
            }
        }

        // Check that all faces reference valid edges
        for face in &self.faces {
            for &edge_idx in &face.edges {
                if edge_idx >= self.edges.len() {
                    return Err(GeometryError::InvalidTopology(
                        "Face references invalid edge".to_string(),
                    ));
                }
            }
        }

        Ok(())
    }

    /// Compute the volume of the B-rep (assuming closed solid)
    pub fn volume(&self) -> f64 {
        let mut volume = 0.0;

        for face in &self.faces {
            if face.edges.len() < 3 {
                continue;
            }

            // Get first vertex as reference point
            let edge0 = &self.edges[face.edges[0]];
            let v0 = &self.vertices[edge0.start].position;

            // Triangulate face and sum signed volumes
            for i in 1..face.edges.len() - 1 {
                let edge_i = &self.edges[face.edges[i]];
                let edge_j = &self.edges[face.edges[i + 1]];

                let v1 = &self.vertices[edge_i.start].position;
                let v2 = &self.vertices[edge_j.start].position;

                // Signed volume of tetrahedron
                let vol = v0.coords.dot(&v1.coords.cross(&v2.coords)) / 6.0;
                volume += vol;
            }
        }

        volume.abs()
    }

    /// Compute the surface area of the B-rep
    pub fn surface_area(&self) -> f64 {
        let mut area = 0.0;

        for face in &self.faces {
            if face.edges.len() < 3 {
                continue;
            }

            // Get vertices for triangulation
            let edge0 = &self.edges[face.edges[0]];
            let v0 = &self.vertices[edge0.start].position;

            // Triangulate and sum areas
            for i in 1..face.edges.len() - 1 {
                let edge_i = &self.edges[face.edges[i]];
                let edge_j = &self.edges[face.edges[i + 1]];

                let v1 = &self.vertices[edge_i.start].position;
                let v2 = &self.vertices[edge_j.start].position;

                // Area of triangle
                let e1 = v1 - v0;
                let e2 = v2 - v0;
                let tri_area = e1.cross(&e2).norm() / 2.0;
                area += tri_area;
            }
        }

        area
    }

    /// Check if the B-rep is closed (manifold)
    pub fn is_closed(&self) -> bool {
        // Count edge usage - each edge should be used by exactly 2 faces in a closed solid
        let mut edge_count = vec![0; self.edges.len()];

        for face in &self.faces {
            for &edge_idx in &face.edges {
                edge_count[edge_idx] += 1;
            }
        }

        edge_count.iter().all(|&count| count == 2)
    }

    /// Compute bounding box
    pub fn bounding_box(&self) -> Option<(Point3<f64>, Point3<f64>)> {
        if self.vertices.is_empty() {
            return None;
        }

        let mut min = self.vertices[0].position;
        let mut max = self.vertices[0].position;

        for vertex in &self.vertices {
            min.x = min.x.min(vertex.position.x);
            min.y = min.y.min(vertex.position.y);
            min.z = min.z.min(vertex.position.z);

            max.x = max.x.max(vertex.position.x);
            max.y = max.y.max(vertex.position.y);
            max.z = max.z.max(vertex.position.z);
        }

        Some((min, max))
    }

    /// Merge another B-rep into this one
    pub fn merge(&mut self, other: &BRep) -> GeometryResult<()> {
        let vertex_offset = self.vertices.len();
        let edge_offset = self.edges.len();

        // Add vertices
        self.vertices.extend(other.vertices.iter().cloned());

        // Add edges with updated vertex indices
        for edge in &other.edges {
            self.edges.push(Edge {
                start: edge.start + vertex_offset,
                end: edge.end + vertex_offset,
            });
        }

        // Add faces with updated edge indices
        for face in &other.faces {
            let new_edges: Vec<usize> = face.edges.iter().map(|&e| e + edge_offset).collect();
            self.faces.push(Face {
                edges: new_edges,
                normal: face.normal,
            });
        }

        Ok(())
    }
}

impl Default for BRep {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_brep_creation() {
        let brep = BRep::new();
        assert_eq!(brep.vertices.len(), 0);
        assert_eq!(brep.edges.len(), 0);
        assert_eq!(brep.faces.len(), 0);
    }

    #[test]
    fn test_brep_add_vertex() {
        let mut brep = BRep::new();
        let v = Vertex::new(1.0, 2.0, 3.0);
        let idx = brep.add_vertex(v);
        assert_eq!(idx, 0);
        assert_eq!(brep.vertices.len(), 1);
    }

    #[test]
    fn test_brep_add_edge() {
        let mut brep = BRep::new();
        brep.add_vertex(Vertex::new(0.0, 0.0, 0.0));
        brep.add_vertex(Vertex::new(1.0, 0.0, 0.0));

        let edge = Edge { start: 0, end: 1 };
        let result = brep.add_edge(edge);
        assert!(result.is_ok());
        assert_eq!(brep.edges.len(), 1);
    }

    #[test]
    fn test_brep_validation() {
        let mut brep = BRep::new();
        brep.add_vertex(Vertex::new(0.0, 0.0, 0.0));
        brep.add_vertex(Vertex::new(1.0, 0.0, 0.0));
        brep.add_vertex(Vertex::new(0.0, 1.0, 0.0));

        brep.add_edge(Edge { start: 0, end: 1 }).unwrap();
        brep.add_edge(Edge { start: 1, end: 2 }).unwrap();
        brep.add_edge(Edge { start: 2, end: 0 }).unwrap();

        assert!(brep.validate().is_ok());
    }

    #[test]
    fn test_brep_cube() {
        let mut brep = BRep::new();

        // Create a simple cube
        // 8 vertices
        brep.add_vertex(Vertex::new(0.0, 0.0, 0.0)); // 0
        brep.add_vertex(Vertex::new(1.0, 0.0, 0.0)); // 1
        brep.add_vertex(Vertex::new(1.0, 1.0, 0.0)); // 2
        brep.add_vertex(Vertex::new(0.0, 1.0, 0.0)); // 3
        brep.add_vertex(Vertex::new(0.0, 0.0, 1.0)); // 4
        brep.add_vertex(Vertex::new(1.0, 0.0, 1.0)); // 5
        brep.add_vertex(Vertex::new(1.0, 1.0, 1.0)); // 6
        brep.add_vertex(Vertex::new(0.0, 1.0, 1.0)); // 7

        // Add some edges (simplified for testing)
        brep.add_edge(Edge { start: 0, end: 1 }).unwrap();
        brep.add_edge(Edge { start: 1, end: 2 }).unwrap();
        brep.add_edge(Edge { start: 2, end: 3 }).unwrap();
        brep.add_edge(Edge { start: 3, end: 0 }).unwrap();

        assert!(brep.validate().is_ok());
        assert!(brep.bounding_box().is_some());
    }
}
