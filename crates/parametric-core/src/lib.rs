//! Parametric modeling core for graph and feature-timeline research.
//!
//! Sketch nodes are currently metadata-only and therefore rebuild to an empty
//! [`BRep`]. No feature operation or assembly evaluator is implemented yet.
//! Those paths return typed [`ParametricError`] values instead of empty or
//! placeholder geometry.

use geometry_kernel::brep::BRep;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Result type for parametric graph operations.
pub type ParametricResult<T> = Result<T, ParametricError>;

/// Errors produced by graph validation or node evaluation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ParametricError {
    DuplicateNode {
        node_id: String,
    },
    MissingNode {
        node_id: String,
    },
    MissingDependency {
        node_id: String,
        dependency_id: String,
    },
    /// The operation is represented in the model but has no trustworthy evaluator.
    UnsupportedFeatureOperation {
        operation: String,
    },
    /// The node kind is represented in the model but cannot currently be rebuilt.
    UnsupportedNode {
        node_id: String,
        node_kind: String,
    },
    Geometry(String),
}

impl std::fmt::Display for ParametricError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::DuplicateNode { node_id } => write!(f, "Node '{node_id}' already exists"),
            Self::MissingNode { node_id } => write!(f, "Node '{node_id}' was not found"),
            Self::MissingDependency {
                node_id,
                dependency_id,
            } => write!(
                f,
                "Node '{node_id}' depends on missing or out-of-order node '{dependency_id}'"
            ),
            Self::UnsupportedFeatureOperation { operation } => {
                write!(f, "Unsupported feature operation: {operation}")
            }
            Self::UnsupportedNode { node_id, node_kind } => {
                write!(
                    f,
                    "Unsupported node kind '{node_kind}' for node '{node_id}'"
                )
            }
            Self::Geometry(message) => write!(f, "Geometry error: {message}"),
        }
    }
}

impl std::error::Error for ParametricError {}

/// A node in the parametric graph.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum ParametricNode {
    /// A metadata-only 2D sketch. Sketch-to-profile evaluation is not yet implemented.
    Sketch {
        id: String,
        name: String,
        plane: SketchPlane,
        entities: Vec<SketchEntity>,
    },
    /// A 3D feature. All declared operations currently return explicit unsupported errors.
    Feature {
        id: String,
        name: String,
        operation: FeatureOperation,
        parent: Option<String>,
    },
    /// An assembly model. Assembly rebuild is not yet implemented.
    Assembly {
        id: String,
        name: String,
        parts: Vec<String>,
        constraints: Vec<AssemblyConstraint>,
    },
}

impl ParametricNode {
    fn id(&self) -> &str {
        match self {
            Self::Sketch { id, .. } | Self::Feature { id, .. } | Self::Assembly { id, .. } => id,
        }
    }
}

/// A plane for sketching.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum SketchPlane {
    XY,
    XZ,
    YZ,
    Custom { origin: [f64; 3], normal: [f64; 3] },
}

/// A sketch entity (line, arc, circle, etc.).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum SketchEntity {
    Line {
        start: [f64; 2],
        end: [f64; 2],
    },
    Arc {
        center: [f64; 2],
        radius: f64,
        start_angle: f64,
        end_angle: f64,
    },
    Circle {
        center: [f64; 2],
        radius: f64,
    },
}

/// Feature operations represented by the current data model.
///
/// These variants are declarations only. Until a feature consumes its actual
/// referenced geometry and validates its output, evaluation returns
/// [`ParametricError::UnsupportedFeatureOperation`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum FeatureOperation {
    Extrude {
        sketch_id: String,
        distance: f64,
    },
    Revolve {
        sketch_id: String,
        axis: [f64; 3],
        angle: f64,
    },
    Fillet {
        edges: Vec<usize>,
        radius: f64,
    },
    Chamfer {
        edges: Vec<usize>,
        distance: f64,
    },
}

impl FeatureOperation {
    /// Stable human-readable operation name for diagnostics.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Extrude { .. } => "extrude",
            Self::Revolve { .. } => "revolve",
            Self::Fillet { .. } => "fillet",
            Self::Chamfer { .. } => "chamfer",
        }
    }
}

/// Assembly constraints.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum AssemblyConstraint {
    Mate {
        part1: String,
        face1: usize,
        part2: String,
        face2: usize,
    },
    Align {
        part1: String,
        axis1: [f64; 3],
        part2: String,
        axis2: [f64; 3],
    },
}

/// The parametric graph manages all nodes and their dependencies.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParametricGraph {
    nodes: HashMap<String, ParametricNode>,
    dependencies: HashMap<String, Vec<String>>,
    timeline: Vec<String>,
}

impl ParametricGraph {
    /// Create a new empty parametric graph.
    pub fn new() -> Self {
        Self {
            nodes: HashMap::new(),
            dependencies: HashMap::new(),
            timeline: Vec::new(),
        }
    }

    /// Add a node to the graph.
    pub fn add_node(&mut self, node: ParametricNode) -> ParametricResult<()> {
        let id = node.id().to_string();

        if self.nodes.contains_key(&id) {
            return Err(ParametricError::DuplicateNode { node_id: id });
        }

        let dependencies = self.extract_dependencies(&node);
        self.dependencies.insert(id.clone(), dependencies);
        self.nodes.insert(id.clone(), node);
        self.timeline.push(id);

        Ok(())
    }

    /// Extract dependencies from a node.
    fn extract_dependencies(&self, node: &ParametricNode) -> Vec<String> {
        match node {
            ParametricNode::Sketch { .. } => Vec::new(),
            ParametricNode::Feature {
                parent, operation, ..
            } => {
                let mut dependencies = Vec::new();
                if let Some(parent_id) = parent {
                    dependencies.push(parent_id.clone());
                }
                match operation {
                    FeatureOperation::Extrude { sketch_id, .. }
                    | FeatureOperation::Revolve { sketch_id, .. } => {
                        dependencies.push(sketch_id.clone());
                    }
                    FeatureOperation::Fillet { .. } | FeatureOperation::Chamfer { .. } => {}
                }
                dependencies
            }
            ParametricNode::Assembly { parts, .. } => parts.clone(),
        }
    }

    /// Get a node by ID.
    pub fn get_node(&self, id: &str) -> Option<&ParametricNode> {
        self.nodes.get(id)
    }

    /// Get all nodes.
    pub fn nodes(&self) -> &HashMap<String, ParametricNode> {
        &self.nodes
    }

    /// Get the timeline (ordered list of node IDs).
    pub fn timeline(&self) -> &[String] {
        &self.timeline
    }

    /// Rebuild the graph in timeline order.
    ///
    /// Dependencies must appear earlier in the timeline. Sketch nodes are
    /// metadata-only; every feature and assembly currently fails explicitly.
    pub fn rebuild(&self) -> ParametricResult<HashMap<String, BRep>> {
        let mut results = HashMap::new();

        for node_id in &self.timeline {
            let node = self
                .nodes
                .get(node_id)
                .ok_or_else(|| ParametricError::MissingNode {
                    node_id: node_id.clone(),
                })?;

            if let Some(dependencies) = self.dependencies.get(node_id) {
                for dependency_id in dependencies {
                    if !results.contains_key(dependency_id) {
                        return Err(ParametricError::MissingDependency {
                            node_id: node_id.clone(),
                            dependency_id: dependency_id.clone(),
                        });
                    }
                }
            }

            let brep = self.evaluate_node(node)?;
            results.insert(node_id.clone(), brep);
        }

        Ok(results)
    }

    /// Evaluate a single node.
    fn evaluate_node(&self, node: &ParametricNode) -> ParametricResult<BRep> {
        match node {
            ParametricNode::Sketch { .. } => {
                // Sketches are metadata-only until a profile evaluator exists.
                Ok(BRep::new())
            }
            ParametricNode::Feature { operation, .. } => self.evaluate_feature(operation),
            ParametricNode::Assembly { id, .. } => Err(ParametricError::UnsupportedNode {
                node_id: id.clone(),
                node_kind: "assembly".to_string(),
            }),
        }
    }

    /// Evaluate a feature operation.
    fn evaluate_feature(&self, operation: &FeatureOperation) -> ParametricResult<BRep> {
        Err(ParametricError::UnsupportedFeatureOperation {
            operation: operation.kind().to_string(),
        })
    }

    /// Compute the diff between two timeline states.
    pub fn diff(&self, other: &ParametricGraph) -> TimelineDiff {
        let mut added = Vec::new();
        let mut removed = Vec::new();
        let mut modified = Vec::new();

        for (id, node) in &self.nodes {
            match other.nodes.get(id) {
                None => added.push(id.clone()),
                Some(other_node) => {
                    if node != other_node {
                        modified.push(id.clone());
                    }
                }
            }
        }

        for id in other.nodes.keys() {
            if !self.nodes.contains_key(id) {
                removed.push(id.clone());
            }
        }

        TimelineDiff {
            added,
            removed,
            modified,
        }
    }
}

impl Default for ParametricGraph {
    fn default() -> Self {
        Self::new()
    }
}

/// Represents the difference between two parametric graphs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineDiff {
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub modified: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sketch(id: &str) -> ParametricNode {
        ParametricNode::Sketch {
            id: id.to_string(),
            name: "Base Sketch".to_string(),
            plane: SketchPlane::XY,
            entities: vec![],
        }
    }

    #[test]
    fn test_graph_creation() {
        let graph = ParametricGraph::new();
        assert_eq!(graph.nodes().len(), 0);
        assert_eq!(graph.timeline().len(), 0);
    }

    #[test]
    fn test_add_sketch() {
        let mut graph = ParametricGraph::new();
        let result = graph.add_node(sketch("sketch1"));
        assert!(result.is_ok());
        assert_eq!(graph.nodes().len(), 1);
        assert_eq!(graph.timeline().len(), 1);
    }

    #[test]
    fn duplicate_nodes_return_typed_errors() {
        let mut graph = ParametricGraph::new();
        graph.add_node(sketch("sketch1")).unwrap();

        assert_eq!(
            graph.add_node(sketch("sketch1")),
            Err(ParametricError::DuplicateNode {
                node_id: "sketch1".to_string(),
            })
        );
    }

    #[test]
    fn test_add_feature() {
        let mut graph = ParametricGraph::new();
        graph.add_node(sketch("sketch1")).unwrap();

        let feature = ParametricNode::Feature {
            id: "feature1".to_string(),
            name: "Extrude1".to_string(),
            operation: FeatureOperation::Extrude {
                sketch_id: "sketch1".to_string(),
                distance: 10.0,
            },
            parent: None,
        };

        let result = graph.add_node(feature);
        assert!(result.is_ok());
        assert_eq!(graph.nodes().len(), 2);
    }

    #[test]
    fn every_declared_feature_operation_fails_explicitly() {
        let operations = vec![
            FeatureOperation::Extrude {
                sketch_id: "sketch1".to_string(),
                distance: 10.0,
            },
            FeatureOperation::Revolve {
                sketch_id: "sketch1".to_string(),
                axis: [0.0, 1.0, 0.0],
                angle: std::f64::consts::TAU,
            },
            FeatureOperation::Fillet {
                edges: vec![0],
                radius: 1.0,
            },
            FeatureOperation::Chamfer {
                edges: vec![0],
                distance: 1.0,
            },
        ];

        for operation in operations {
            let expected_kind = operation.kind().to_string();
            let mut graph = ParametricGraph::new();
            graph.add_node(sketch("sketch1")).unwrap();
            graph
                .add_node(ParametricNode::Feature {
                    id: format!("{expected_kind}-feature"),
                    name: expected_kind.clone(),
                    operation,
                    parent: None,
                })
                .unwrap();

            assert!(matches!(
                graph.rebuild(),
                Err(ParametricError::UnsupportedFeatureOperation { operation })
                    if operation == expected_kind
            ));
        }
    }

    #[test]
    fn missing_feature_dependency_fails_before_evaluation() {
        let mut graph = ParametricGraph::new();
        graph
            .add_node(ParametricNode::Feature {
                id: "feature1".to_string(),
                name: "Extrude1".to_string(),
                operation: FeatureOperation::Extrude {
                    sketch_id: "missing-sketch".to_string(),
                    distance: 10.0,
                },
                parent: None,
            })
            .unwrap();

        assert_eq!(
            graph.rebuild().unwrap_err(),
            ParametricError::MissingDependency {
                node_id: "feature1".to_string(),
                dependency_id: "missing-sketch".to_string(),
            }
        );
    }

    #[test]
    fn assembly_rebuild_fails_explicitly() {
        let mut graph = ParametricGraph::new();
        graph
            .add_node(ParametricNode::Assembly {
                id: "assembly1".to_string(),
                name: "Assembly".to_string(),
                parts: vec![],
                constraints: vec![],
            })
            .unwrap();

        assert_eq!(
            graph.rebuild().unwrap_err(),
            ParametricError::UnsupportedNode {
                node_id: "assembly1".to_string(),
                node_kind: "assembly".to_string(),
            }
        );
    }

    #[test]
    fn test_timeline_diff() {
        let mut graph1 = ParametricGraph::new();
        let mut graph2 = ParametricGraph::new();

        graph1.add_node(sketch("sketch1")).unwrap();
        graph2.add_node(sketch("sketch1")).unwrap();

        let feature = ParametricNode::Feature {
            id: "feature1".to_string(),
            name: "Extrude1".to_string(),
            operation: FeatureOperation::Extrude {
                sketch_id: "sketch1".to_string(),
                distance: 10.0,
            },
            parent: None,
        };

        graph2.add_node(feature).unwrap();

        let diff = graph2.diff(&graph1);
        assert_eq!(diff.added.len(), 1);
        assert_eq!(diff.removed.len(), 0);
    }
}
