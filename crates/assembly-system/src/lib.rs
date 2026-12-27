//! Assembly system with mates and joints

use geometry_kernel::brep::BRep;
use nalgebra::{Matrix4, Point3, Vector3};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// A part in an assembly
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssemblyPart {
    pub id: String,
    pub name: String,
    pub geometry: BRep,
    pub transform: Matrix4<f64>,
}

impl AssemblyPart {
    /// Create a new assembly part
    pub fn new(id: String, name: String, geometry: BRep) -> Self {
        Self {
            id,
            name,
            geometry,
            transform: Matrix4::identity(),
        }
    }

    /// Apply a transformation to the part
    pub fn apply_transform(&mut self, transform: Matrix4<f64>) {
        self.transform = transform * self.transform;
    }
}

/// Types of assembly mates
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum MateType {
    /// Two faces are coplanar and opposite
    Coincident {
        part1_id: String,
        face1: usize,
        part2_id: String,
        face2: usize,
    },
    /// Two axes are aligned
    Concentric {
        part1_id: String,
        axis1: Vector3<f64>,
        part2_id: String,
        axis2: Vector3<f64>,
    },
    /// Two faces are parallel
    Parallel {
        part1_id: String,
        face1: usize,
        part2_id: String,
        face2: usize,
    },
    /// Two faces are perpendicular
    Perpendicular {
        part1_id: String,
        face1: usize,
        part2_id: String,
        face2: usize,
    },
    /// Fixed distance between two faces
    Distance {
        part1_id: String,
        face1: usize,
        part2_id: String,
        face2: usize,
        distance: f64,
    },
}

/// Types of joints for kinematic chains
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum JointType {
    /// Revolute joint (1 DOF rotation)
    Revolute {
        axis: Vector3<f64>,
        limits: Option<(f64, f64)>,
    },
    /// Prismatic joint (1 DOF translation)
    Prismatic {
        axis: Vector3<f64>,
        limits: Option<(f64, f64)>,
    },
    /// Spherical joint (3 DOF rotation)
    Spherical,
    /// Fixed joint (0 DOF)
    Fixed,
    /// Cylindrical joint (2 DOF: rotation + translation)
    Cylindrical { axis: Vector3<f64> },
}

/// A joint connecting two parts
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Joint {
    pub id: String,
    pub name: String,
    pub part1_id: String,
    pub part2_id: String,
    pub joint_type: JointType,
    pub position: Point3<f64>,
}

impl Joint {
    /// Create a new joint
    pub fn new(
        id: String,
        name: String,
        part1_id: String,
        part2_id: String,
        joint_type: JointType,
        position: Point3<f64>,
    ) -> Self {
        Self {
            id,
            name,
            part1_id,
            part2_id,
            joint_type,
            position,
        }
    }

    /// Get the degrees of freedom for this joint
    pub fn degrees_of_freedom(&self) -> usize {
        match &self.joint_type {
            JointType::Fixed => 0,
            JointType::Revolute { .. } => 1,
            JointType::Prismatic { .. } => 1,
            JointType::Cylindrical { .. } => 2,
            JointType::Spherical => 3,
        }
    }
}

/// An assembly of multiple parts with mates and joints
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Assembly {
    pub id: String,
    pub name: String,
    parts: HashMap<String, AssemblyPart>,
    mates: Vec<MateType>,
    joints: HashMap<String, Joint>,
}

impl Assembly {
    /// Create a new empty assembly
    pub fn new(id: String, name: String) -> Self {
        Self {
            id,
            name,
            parts: HashMap::new(),
            mates: Vec::new(),
            joints: HashMap::new(),
        }
    }

    /// Add a part to the assembly
    pub fn add_part(&mut self, part: AssemblyPart) -> Result<(), String> {
        if self.parts.contains_key(&part.id) {
            return Err(format!("Part with id '{}' already exists", part.id));
        }
        self.parts.insert(part.id.clone(), part);
        Ok(())
    }

    /// Get a part by ID
    pub fn get_part(&self, id: &str) -> Option<&AssemblyPart> {
        self.parts.get(id)
    }

    /// Get a mutable part by ID
    pub fn get_part_mut(&mut self, id: &str) -> Option<&mut AssemblyPart> {
        self.parts.get_mut(id)
    }

    /// Add a mate between parts
    pub fn add_mate(&mut self, mate: MateType) {
        self.mates.push(mate);
    }

    /// Add a joint between parts
    pub fn add_joint(&mut self, joint: Joint) -> Result<(), String> {
        if self.joints.contains_key(&joint.id) {
            return Err(format!("Joint with id '{}' already exists", joint.id));
        }
        self.joints.insert(joint.id.clone(), joint);
        Ok(())
    }

    /// Get all parts
    pub fn parts(&self) -> &HashMap<String, AssemblyPart> {
        &self.parts
    }

    /// Get all mates
    pub fn mates(&self) -> &[MateType] {
        &self.mates
    }

    /// Get all joints
    pub fn joints(&self) -> &HashMap<String, Joint> {
        &self.joints
    }

    /// Compute total degrees of freedom
    pub fn total_dof(&self) -> usize {
        self.joints.values().map(|j| j.degrees_of_freedom()).sum()
    }

    /// Solve mates to position parts correctly
    pub fn solve_mates(&mut self) -> Result<(), String> {
        // Simplified implementation - full implementation would use constraint solver
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_assembly_creation() {
        let assembly = Assembly::new("asm1".to_string(), "Test Assembly".to_string());
        assert_eq!(assembly.parts().len(), 0);
        assert_eq!(assembly.mates().len(), 0);
    }

    #[test]
    fn test_add_part() {
        let mut assembly = Assembly::new("asm1".to_string(), "Test Assembly".to_string());
        let part = AssemblyPart::new("part1".to_string(), "Part 1".to_string(), BRep::new());

        let result = assembly.add_part(part);
        assert!(result.is_ok());
        assert_eq!(assembly.parts().len(), 1);
    }

    #[test]
    fn test_add_joint() {
        let mut assembly = Assembly::new("asm1".to_string(), "Test Assembly".to_string());

        let part1 = AssemblyPart::new("part1".to_string(), "Part 1".to_string(), BRep::new());
        let part2 = AssemblyPart::new("part2".to_string(), "Part 2".to_string(), BRep::new());

        assembly.add_part(part1).unwrap();
        assembly.add_part(part2).unwrap();

        let joint = Joint::new(
            "joint1".to_string(),
            "Revolute Joint".to_string(),
            "part1".to_string(),
            "part2".to_string(),
            JointType::Revolute {
                axis: Vector3::z_axis().into_inner(),
                limits: Some((-std::f64::consts::PI, std::f64::consts::PI)),
            },
            Point3::origin(),
        );

        let result = assembly.add_joint(joint);
        assert!(result.is_ok());
        assert_eq!(assembly.joints().len(), 1);
        assert_eq!(assembly.total_dof(), 1);
    }

    #[test]
    fn test_joint_dof() {
        let revolute = Joint::new(
            "j1".to_string(),
            "Rev".to_string(),
            "p1".to_string(),
            "p2".to_string(),
            JointType::Revolute {
                axis: Vector3::z_axis().into_inner(),
                limits: None,
            },
            Point3::origin(),
        );
        assert_eq!(revolute.degrees_of_freedom(), 1);

        let spherical = Joint::new(
            "j2".to_string(),
            "Sph".to_string(),
            "p1".to_string(),
            "p2".to_string(),
            JointType::Spherical,
            Point3::origin(),
        );
        assert_eq!(spherical.degrees_of_freedom(), 3);
    }
}
