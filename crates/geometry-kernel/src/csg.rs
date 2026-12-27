//! Constructive Solid Geometry (CSG) operations

use crate::{brep::BRep, GeometryError, GeometryResult};
use serde::{Deserialize, Serialize};

/// CSG operation types
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum CsgOperation {
    Union,
    Intersection,
    Difference,
}

/// A CSG tree node
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum CsgNode {
    /// A leaf node containing a solid
    Solid(BRep),
    /// An operation node
    Operation {
        op: CsgOperation,
        left: Box<CsgNode>,
        right: Box<CsgNode>,
    },
}

impl CsgNode {
    /// Create a new solid node
    pub fn solid(brep: BRep) -> Self {
        CsgNode::Solid(brep)
    }

    /// Create a union operation
    pub fn union(left: CsgNode, right: CsgNode) -> Self {
        CsgNode::Operation {
            op: CsgOperation::Union,
            left: Box::new(left),
            right: Box::new(right),
        }
    }

    /// Create an intersection operation
    pub fn intersection(left: CsgNode, right: CsgNode) -> Self {
        CsgNode::Operation {
            op: CsgOperation::Intersection,
            left: Box::new(left),
            right: Box::new(right),
        }
    }

    /// Create a difference operation (left - right)
    pub fn difference(left: CsgNode, right: CsgNode) -> Self {
        CsgNode::Operation {
            op: CsgOperation::Difference,
            left: Box::new(left),
            right: Box::new(right),
        }
    }

    /// Evaluate the CSG tree to produce a final B-rep
    pub fn evaluate(&self) -> GeometryResult<BRep> {
        match self {
            CsgNode::Solid(brep) => Ok(brep.clone()),
            CsgNode::Operation { op, left, right } => {
                let left_brep = left.evaluate()?;
                let right_brep = right.evaluate()?;

                match op {
                    CsgOperation::Union => csg_union(&left_brep, &right_brep),
                    CsgOperation::Intersection => csg_intersection(&left_brep, &right_brep),
                    CsgOperation::Difference => csg_difference(&left_brep, &right_brep),
                }
            }
        }
    }

    /// Count the number of operations in the tree
    pub fn operation_count(&self) -> usize {
        match self {
            CsgNode::Solid(_) => 0,
            CsgNode::Operation { left, right, .. } => {
                1 + left.operation_count() + right.operation_count()
            }
        }
    }

    /// Get the depth of the tree
    pub fn depth(&self) -> usize {
        match self {
            CsgNode::Solid(_) => 0,
            CsgNode::Operation { left, right, .. } => 1 + left.depth().max(right.depth()),
        }
    }
}

/// Perform a CSG union operation (A ∪ B)
///
/// This research API does not implement resolved B-rep Boolean topology.
pub fn csg_union(_a: &BRep, _b: &BRep) -> GeometryResult<BRep> {
    Err(GeometryError::NotImplemented(
        "Research CSG union does not resolve B-rep topology; use the focused planar/prismatic Boolean API for its documented subset.".to_owned(),
    ))
}

/// Perform a CSG intersection operation (A ∩ B)
///
/// Returns the volume common to both solids.
pub fn csg_intersection(a: &BRep, b: &BRep) -> GeometryResult<BRep> {
    // Check if bounding boxes intersect
    let bbox_a = a.bounding_box();
    let bbox_b = b.bounding_box();

    if let (Some((min_a, max_a)), Some((min_b, max_b))) = (bbox_a, bbox_b) {
        // Check for bounding box intersection
        if min_a.x > max_b.x
            || max_a.x < min_b.x
            || min_a.y > max_b.y
            || max_a.y < min_b.y
            || min_a.z > max_b.z
            || max_a.z < min_b.z
        {
            // No intersection - return empty B-rep
            return Ok(BRep::new());
        }
    }

    // Simplified implementation: this would require complex Boolean operations
    // For now, return an error indicating it needs full implementation
    Err(GeometryError::NotImplemented(
        "CSG intersection requires full Boolean operation implementation".to_string(),
    ))
}

/// Perform a CSG difference operation (A - B)
///
/// Returns the volume of A that is not in B.
pub fn csg_difference(a: &BRep, b: &BRep) -> GeometryResult<BRep> {
    // Check if bounding boxes intersect
    let bbox_a = a.bounding_box();
    let bbox_b = b.bounding_box();

    if let (Some((min_a, max_a)), Some((min_b, max_b))) = (bbox_a, bbox_b) {
        // Check for bounding box intersection
        if min_a.x > max_b.x
            || max_a.x < min_b.x
            || min_a.y > max_b.y
            || max_a.y < min_b.y
            || min_a.z > max_b.z
            || max_a.z < min_b.z
        {
            // No intersection - return A unchanged
            return Ok(a.clone());
        }
    }

    // Simplified implementation: this would require complex Boolean operations
    // For now, return an error indicating it needs full implementation
    Err(GeometryError::NotImplemented(
        "CSG difference requires full Boolean operation implementation".to_string(),
    ))
}

/// Builder for constructing CSG trees
pub struct CsgBuilder {
    root: Option<CsgNode>,
}

impl CsgBuilder {
    /// Create a new CSG builder
    pub fn new() -> Self {
        Self { root: None }
    }

    /// Start with a solid
    pub fn solid(mut self, brep: BRep) -> Self {
        self.root = Some(CsgNode::solid(brep));
        self
    }

    /// Add a union operation
    pub fn union(mut self, other: BRep) -> Self {
        if let Some(root) = self.root.take() {
            self.root = Some(CsgNode::union(root, CsgNode::solid(other)));
        } else {
            self.root = Some(CsgNode::solid(other));
        }
        self
    }

    /// Add an intersection operation
    pub fn intersection(mut self, other: BRep) -> Self {
        if let Some(root) = self.root.take() {
            self.root = Some(CsgNode::intersection(root, CsgNode::solid(other)));
        } else {
            self.root = Some(CsgNode::solid(other));
        }
        self
    }

    /// Add a difference operation
    pub fn difference(mut self, other: BRep) -> Self {
        if let Some(root) = self.root.take() {
            self.root = Some(CsgNode::difference(root, CsgNode::solid(other)));
        } else {
            self.root = Some(CsgNode::solid(other));
        }
        self
    }

    /// Build the CSG tree and evaluate it
    pub fn build(self) -> GeometryResult<BRep> {
        match self.root {
            Some(node) => node.evaluate(),
            None => Err(GeometryError::InvalidParameter(
                "CSG tree is empty".to_string(),
            )),
        }
    }

    /// Get the CSG tree without evaluating
    pub fn tree(self) -> Option<CsgNode> {
        self.root
    }
}

impl Default for CsgBuilder {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Vertex;

    #[test]
    fn test_csg_node_creation() {
        let brep = BRep::new();
        let node = CsgNode::solid(brep);
        assert_eq!(node.operation_count(), 0);
        assert_eq!(node.depth(), 0);
    }

    #[test]
    fn test_csg_union_node() {
        let brep1 = BRep::new();
        let brep2 = BRep::new();

        let node = CsgNode::union(CsgNode::solid(brep1), CsgNode::solid(brep2));
        assert_eq!(node.operation_count(), 1);
        assert_eq!(node.depth(), 1);
    }

    #[test]
    fn test_csg_complex_tree() {
        let brep1 = BRep::new();
        let brep2 = BRep::new();
        let brep3 = BRep::new();

        // (A ∪ B) - C
        let union_node = CsgNode::union(CsgNode::solid(brep1), CsgNode::solid(brep2));
        let diff_node = CsgNode::difference(union_node, CsgNode::solid(brep3));

        assert_eq!(diff_node.operation_count(), 2);
        assert_eq!(diff_node.depth(), 2);
    }

    #[test]
    fn test_csg_builder() {
        let brep1 = BRep::new();
        let brep2 = BRep::new();

        let builder = CsgBuilder::new().solid(brep1).union(brep2);
        let tree = builder.tree();

        assert!(tree.is_some());
        if let Some(node) = tree {
            assert_eq!(node.operation_count(), 1);
        }
    }

    #[test]
    fn test_csg_union_simple() {
        let mut brep1 = BRep::new();
        brep1.add_vertex(Vertex::new(0.0, 0.0, 0.0));

        let mut brep2 = BRep::new();
        brep2.add_vertex(Vertex::new(1.0, 1.0, 1.0));

        assert!(matches!(
            csg_union(&brep1, &brep2),
            Err(GeometryError::NotImplemented(_))
        ));
    }
}
