//! Kinematics simulation with optional physics support

use ::nalgebra::{Matrix4, Point3, Rotation3, Translation3};
use assembly_system::{Assembly, Joint, JointType};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[cfg(feature = "physics")]
use ::nalgebra::{Isometry3, Vector3};
#[cfg(feature = "physics")]
use rapier3d::{
    dynamics::{
        CCDSolver, ImpulseJointSet, IntegrationParameters, IslandManager, MultibodyJointSet,
        RigidBodyBuilder, RigidBodyHandle, RigidBodySet,
    },
    geometry::{ColliderSet, DefaultBroadPhase, NarrowPhase},
    math::{
        Pose as RapierPose, Real as RapierReal, Rotation as RapierRotation, Vector as RapierVector,
    },
    pipeline::{PhysicsPipeline, QueryFilter, QueryPipeline},
};

/// Configuration for a joint in a kinematic chain
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JointConfiguration {
    pub joint_id: String,
    /// Position/angle value(s) for the joint
    pub values: Vec<f64>,
}

/// A kinematic chain for simulation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KinematicChain {
    pub assembly_id: String,
    joint_configs: HashMap<String, JointConfiguration>,
}

impl KinematicChain {
    /// Create a new kinematic chain from an assembly
    pub fn from_assembly(assembly: &Assembly) -> Self {
        let mut joint_configs = HashMap::new();

        for (id, joint) in assembly.joints() {
            let dof = joint.degrees_of_freedom();
            joint_configs.insert(
                id.clone(),
                JointConfiguration {
                    joint_id: id.clone(),
                    values: vec![0.0; dof],
                },
            );
        }

        Self {
            assembly_id: assembly.id.clone(),
            joint_configs,
        }
    }

    /// Set joint configuration values
    pub fn set_joint_values(&mut self, joint_id: &str, values: Vec<f64>) -> Result<(), String> {
        if let Some(config) = self.joint_configs.get_mut(joint_id) {
            config.values = values;
            Ok(())
        } else {
            Err(format!("Joint '{}' not found", joint_id))
        }
    }

    /// Get joint configuration values
    pub fn get_joint_values(&self, joint_id: &str) -> Option<&[f64]> {
        self.joint_configs
            .get(joint_id)
            .map(|c| c.values.as_slice())
    }

    /// Compute forward kinematics for all parts
    pub fn forward_kinematics(&self, assembly: &Assembly) -> HashMap<String, Matrix4<f64>> {
        let mut transforms = HashMap::new();

        // Start with identity transforms
        for part_id in assembly.parts().keys() {
            transforms.insert(part_id.clone(), Matrix4::identity());
        }

        // Apply joint transforms
        for (joint_id, joint) in assembly.joints() {
            if let Some(config) = self.joint_configs.get(joint_id) {
                let transform = self.compute_joint_transform(joint, &config.values);

                // Apply to part2
                if let Some(existing) = transforms.get(&joint.part2_id) {
                    transforms.insert(joint.part2_id.clone(), transform * existing);
                }
            }
        }

        transforms
    }

    /// Compute the transform for a joint given its configuration
    fn compute_joint_transform(&self, joint: &Joint, values: &[f64]) -> Matrix4<f64> {
        match &joint.joint_type {
            JointType::Revolute { axis, .. } => {
                if values.is_empty() {
                    return Matrix4::identity();
                }
                let angle = values[0];
                let rotation =
                    Rotation3::from_axis_angle(&::nalgebra::Unit::new_normalize(*axis), angle);
                rotation.to_homogeneous()
            }
            JointType::Prismatic { axis, .. } => {
                if values.is_empty() {
                    return Matrix4::identity();
                }
                let distance = values[0];
                let translation = Translation3::from(axis * distance);
                translation.to_homogeneous()
            }
            JointType::Spherical => {
                if values.len() < 3 {
                    return Matrix4::identity();
                }
                // Euler angles or quaternion representation
                let rotation = Rotation3::from_euler_angles(values[0], values[1], values[2]);
                rotation.to_homogeneous()
            }
            JointType::Cylindrical { axis } => {
                if values.len() < 2 {
                    return Matrix4::identity();
                }
                let angle = values[0];
                let distance = values[1];

                let rotation =
                    Rotation3::from_axis_angle(&::nalgebra::Unit::new_normalize(*axis), angle);
                let translation = Translation3::from(axis * distance);

                (translation * rotation).to_homogeneous()
            }
            JointType::Fixed => Matrix4::identity(),
        }
    }
}

/// Invalid application input rejected at the Rapier physics boundary.
#[cfg(feature = "physics")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhysicsInputError {
    /// A physics-bound input component was NaN or infinite.
    NonFinite { field: &'static str },
    /// A finite application scalar cannot be represented by Rapier's scalar type.
    OutOfRange { field: &'static str },
}

#[cfg(feature = "physics")]
impl std::fmt::Display for PhysicsInputError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NonFinite { field } => {
                write!(formatter, "physics input `{field}` must be finite")
            }
            Self::OutOfRange { field } => write!(
                formatter,
                "physics input `{field}` is outside Rapier's scalar range"
            ),
        }
    }
}

#[cfg(feature = "physics")]
impl std::error::Error for PhysicsInputError {}

#[cfg(feature = "physics")]
fn rapier_scalar(value: f64, field: &'static str) -> Result<RapierReal, PhysicsInputError> {
    if !value.is_finite() {
        return Err(PhysicsInputError::NonFinite { field });
    }

    if value < RapierReal::MIN as f64 || value > RapierReal::MAX as f64 {
        return Err(PhysicsInputError::OutOfRange { field });
    }

    Ok(value as RapierReal)
}

#[cfg(feature = "physics")]
fn rapier_vector(
    value: Vector3<f64>,
    fields: [&'static str; 3],
) -> Result<RapierVector, PhysicsInputError> {
    Ok(RapierVector::new(
        rapier_scalar(value.x, fields[0])?,
        rapier_scalar(value.y, fields[1])?,
        rapier_scalar(value.z, fields[2])?,
    ))
}

#[cfg(feature = "physics")]
fn rapier_pose(position: &Isometry3<f64>) -> Result<RapierPose, PhysicsInputError> {
    let translation = rapier_vector(
        position.translation.vector,
        [
            "position.translation.x",
            "position.translation.y",
            "position.translation.z",
        ],
    )?;
    let quaternion = position.rotation.quaternion();
    let rotation = RapierRotation::from_xyzw(
        rapier_scalar(quaternion.i, "position.rotation.x")?,
        rapier_scalar(quaternion.j, "position.rotation.y")?,
        rapier_scalar(quaternion.k, "position.rotation.z")?,
        rapier_scalar(quaternion.w, "position.rotation.w")?,
    );

    Ok(RapierPose::from_parts(translation, rotation))
}

/// Physics simulation using Rapier (optional feature)
#[cfg(feature = "physics")]
pub struct PhysicsSimulation {
    gravity: RapierVector,
    integration_parameters: IntegrationParameters,
    physics_pipeline: PhysicsPipeline,
    island_manager: IslandManager,
    broad_phase: DefaultBroadPhase,
    narrow_phase: NarrowPhase,
    rigid_body_set: RigidBodySet,
    collider_set: ColliderSet,
    impulse_joint_set: ImpulseJointSet,
    multibody_joint_set: MultibodyJointSet,
    ccd_solver: CCDSolver,
}

#[cfg(feature = "physics")]
impl PhysicsSimulation {
    /// Create a new physics simulation
    pub fn new(gravity: Vector3<f64>) -> Result<Self, PhysicsInputError> {
        let gravity = rapier_vector(gravity, ["gravity.x", "gravity.y", "gravity.z"])?;

        Ok(Self {
            gravity,
            integration_parameters: IntegrationParameters::default(),
            physics_pipeline: PhysicsPipeline::new(),
            island_manager: IslandManager::new(),
            broad_phase: DefaultBroadPhase::new(),
            narrow_phase: NarrowPhase::new(),
            rigid_body_set: RigidBodySet::new(),
            collider_set: ColliderSet::new(),
            impulse_joint_set: ImpulseJointSet::new(),
            multibody_joint_set: MultibodyJointSet::new(),
            ccd_solver: CCDSolver::new(),
        })
    }

    /// Step the simulation
    pub fn step(&mut self) {
        self.physics_pipeline.step(
            self.gravity,
            &self.integration_parameters,
            &mut self.island_manager,
            &mut self.broad_phase,
            &mut self.narrow_phase,
            &mut self.rigid_body_set,
            &mut self.collider_set,
            &mut self.impulse_joint_set,
            &mut self.multibody_joint_set,
            &mut self.ccd_solver,
            &(),
            &(),
        );
    }

    /// Add a rigid body from assembly part
    pub fn add_rigid_body(
        &mut self,
        position: Isometry3<f64>,
        dynamic: bool,
    ) -> Result<RigidBodyHandle, PhysicsInputError> {
        let position = rapier_pose(&position)?;
        let rb = if dynamic {
            RigidBodyBuilder::dynamic().pose(position).build()
        } else {
            RigidBodyBuilder::fixed().pose(position).build()
        };

        Ok(self.rigid_body_set.insert(rb))
    }

    /// Get the rigid body set
    pub fn rigid_bodies(&self) -> &RigidBodySet {
        &self.rigid_body_set
    }

    /// Create a current collision-query view over the simulation state.
    pub fn query_pipeline(&self) -> QueryPipeline<'_> {
        self.broad_phase.as_query_pipeline(
            self.narrow_phase.query_dispatcher(),
            &self.rigid_body_set,
            &self.collider_set,
            QueryFilter::default(),
        )
    }
}

/// Velocity solver for inverse kinematics
pub struct InverseKinematics {
    max_iterations: usize,
    tolerance: f64,
}

impl InverseKinematics {
    /// Create a new IK solver
    pub fn new(max_iterations: usize, tolerance: f64) -> Self {
        Self {
            max_iterations,
            tolerance,
        }
    }

    /// Solve for joint values to reach a target position
    pub fn solve(
        &self,
        chain: &mut KinematicChain,
        assembly: &Assembly,
        end_effector_part: &str,
        target_position: Point3<f64>,
    ) -> Result<(), String> {
        // Simplified IK using Jacobian transpose method
        for _ in 0..self.max_iterations {
            let transforms = chain.forward_kinematics(assembly);

            let current_transform = transforms
                .get(end_effector_part)
                .ok_or("End effector part not found")?;

            // Extract position from transform matrix
            let current_position = Point3::new(
                current_transform[(0, 3)],
                current_transform[(1, 3)],
                current_transform[(2, 3)],
            );
            let error = target_position - current_position;

            if error.norm() < self.tolerance {
                return Ok(());
            }

            // Update joint values (simplified)
            // In a full implementation, this would compute the Jacobian
            for (joint_id, joint) in assembly.joints() {
                if let Some(config) = chain.joint_configs.get_mut(joint_id) {
                    if joint.part2_id == end_effector_part {
                        // Simple gradient descent step
                        for value in &mut config.values {
                            *value += error.norm() * 0.01;
                        }
                    }
                }
            }
        }

        Err("IK did not converge".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "physics")]
    use ::nalgebra::{Quaternion, UnitQuaternion};
    #[cfg(feature = "physics")]
    use rapier3d::geometry::{ColliderBuilder, Ray};

    #[test]
    fn test_kinematic_chain_creation() {
        let assembly = Assembly::new("asm1".to_string(), "Test Assembly".to_string());
        let chain = KinematicChain::from_assembly(&assembly);
        assert_eq!(chain.assembly_id, "asm1");
    }

    #[test]
    fn test_forward_kinematics() {
        let assembly = Assembly::new("asm1".to_string(), "Test Assembly".to_string());
        let chain = KinematicChain::from_assembly(&assembly);
        let transforms = chain.forward_kinematics(&assembly);
        assert!(transforms.is_empty()); // No parts in empty assembly
    }

    #[test]
    fn test_revolute_joint_transform_uses_application_math() {
        let chain = KinematicChain {
            assembly_id: "asm1".to_string(),
            joint_configs: HashMap::new(),
        };
        let joint = Joint::new(
            "joint1".to_string(),
            "Revolute".to_string(),
            "part1".to_string(),
            "part2".to_string(),
            JointType::Revolute {
                axis: ::nalgebra::Vector3::z(),
                limits: None,
            },
            Point3::origin(),
        );

        let transform = chain.compute_joint_transform(&joint, &[std::f64::consts::FRAC_PI_2]);
        assert!(transform[(0, 0)].abs() < 1.0e-12);
        assert!((transform[(1, 0)] - 1.0).abs() < 1.0e-12);
        assert!((transform[(0, 1)] + 1.0).abs() < 1.0e-12);
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_physics_simulation_creation() {
        let gravity = Vector3::new(0.0, -9.81, 0.0);
        let sim = PhysicsSimulation::new(gravity).expect("finite gravity should be accepted");
        assert_eq!(sim.gravity, RapierVector::new(0.0, -9.81_f32, 0.0));
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_physics_simulation_rejects_invalid_gravity() {
        assert!(matches!(
            PhysicsSimulation::new(Vector3::new(f64::NAN, 0.0, 0.0)),
            Err(PhysicsInputError::NonFinite { field: "gravity.x" })
        ));
        assert!(matches!(
            PhysicsSimulation::new(Vector3::new(f64::MAX, 0.0, 0.0)),
            Err(PhysicsInputError::OutOfRange { field: "gravity.x" })
        ));
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_physics_simulation_steps_dynamic_body() {
        let mut sim = PhysicsSimulation::new(Vector3::new(0.0, -9.81, 0.0))
            .expect("finite gravity should be accepted");
        let body_handle = sim
            .add_rigid_body(Isometry3::translation(0.0, 1.0, 0.0), true)
            .expect("finite pose should be accepted");
        sim.collider_set.insert_with_parent(
            ColliderBuilder::ball(0.5),
            body_handle,
            &mut sim.rigid_body_set,
        );
        let before = sim.rigid_body_set[body_handle].translation().y;

        sim.step();

        let body = &sim.rigid_body_set[body_handle];
        assert!(body.translation().y < before);
        assert!(body.translation().is_finite());
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_adds_dynamic_and_fixed_rigid_bodies() {
        let mut sim =
            PhysicsSimulation::new(Vector3::zeros()).expect("zero gravity should be accepted");
        let dynamic = sim
            .add_rigid_body(Isometry3::identity(), true)
            .expect("finite pose should be accepted");
        let fixed = sim
            .add_rigid_body(Isometry3::translation(1.0, 0.0, 0.0), false)
            .expect("finite pose should be accepted");

        assert!(sim.rigid_body_set[dynamic].is_dynamic());
        assert!(sim.rigid_body_set[fixed].is_fixed());
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_finite_application_pose_converts_to_rapier_pose() {
        let mut sim =
            PhysicsSimulation::new(Vector3::zeros()).expect("zero gravity should be accepted");
        let position = Isometry3::from_parts(
            Translation3::new(1.25, -2.5, 3.75),
            UnitQuaternion::from_euler_angles(0.2, -0.3, 0.4),
        );
        let expected_rotated_x = position.rotation * ::nalgebra::Vector3::x();
        let handle = sim
            .add_rigid_body(position, false)
            .expect("finite pose should be accepted");
        let rapier_pose = sim.rigid_body_set[handle].position();
        let actual_rotated_x = rapier_pose.rotation * RapierVector::X;

        assert!((rapier_pose.translation.x - 1.25).abs() < 1.0e-6);
        assert!((rapier_pose.translation.y + 2.5).abs() < 1.0e-6);
        assert!((rapier_pose.translation.z - 3.75).abs() < 1.0e-6);
        assert!(rapier_pose.rotation.is_finite());
        assert!((rapier_pose.rotation.length() - 1.0).abs() < 1.0e-6);
        assert!((actual_rotated_x.x as f64 - expected_rotated_x.x).abs() < 1.0e-6);
        assert!((actual_rotated_x.y as f64 - expected_rotated_x.y).abs() < 1.0e-6);
        assert!((actual_rotated_x.z as f64 - expected_rotated_x.z).abs() < 1.0e-6);
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_non_finite_application_pose_is_rejected() {
        let mut sim =
            PhysicsSimulation::new(Vector3::zeros()).expect("zero gravity should be accepted");
        assert!(matches!(
            sim.add_rigid_body(Isometry3::translation(f64::NAN, 0.0, 0.0), false),
            Err(PhysicsInputError::NonFinite {
                field: "position.translation.x"
            })
        ));

        let invalid_rotation =
            UnitQuaternion::new_unchecked(Quaternion::new(1.0, f64::NAN, 0.0, 0.0));
        let invalid_pose = Isometry3::from_parts(Translation3::identity(), invalid_rotation);
        assert!(matches!(
            sim.add_rigid_body(invalid_pose, false),
            Err(PhysicsInputError::NonFinite {
                field: "position.rotation.x"
            })
        ));
    }

    #[test]
    #[cfg(feature = "physics")]
    fn test_query_pipeline_is_prepared_from_current_world() {
        let mut sim =
            PhysicsSimulation::new(Vector3::zeros()).expect("zero gravity should be accepted");
        let ray = Ray::new(
            RapierVector::new(-2.0, 0.0, 0.0),
            RapierVector::new(1.0, 0.0, 0.0),
        );
        assert!(sim.query_pipeline().cast_ray(&ray, 10.0, true).is_none());

        let body = sim
            .add_rigid_body(Isometry3::identity(), false)
            .expect("finite pose should be accepted");
        let collider = sim.collider_set.insert_with_parent(
            ColliderBuilder::ball(0.5),
            body,
            &mut sim.rigid_body_set,
        );
        sim.step();

        let (hit, time_of_impact) = sim
            .query_pipeline()
            .cast_ray(&ray, 10.0, true)
            .expect("fresh query view should see the collider after stepping");
        assert_eq!(hit, collider);
        assert!((time_of_impact - 1.5).abs() < 1.0e-6);
    }

    #[test]
    fn test_ik_solver_creation() {
        let ik = InverseKinematics::new(100, 1e-6);
        assert_eq!(ik.max_iterations, 100);
    }
}
