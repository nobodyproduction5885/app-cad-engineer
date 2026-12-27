use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ErrorCode {
    InvalidJson,
    InvalidRequest,
    UnsupportedProtocolVersion,
    UnsupportedDocumentVersion,
    InvalidId,
    DuplicateId,
    InvalidNumber,
    MissingReference,
    InvalidReference,
    UnsupportedPlane,
    UnsupportedEntity,
    UnsupportedConstraint,
    UnsupportedFeature,
    UnsupportedCommand,
    SerializationFailure,
    FeatureNotFound,
    FeatureKindMismatch,
    UnsupportedProfile,
    OpenProfile,
    DisconnectedProfile,
    SelfIntersectingProfile,
    DegenerateProfile,
    TopologyInvalid,
    MeshInvalid,
    FeatureEvaluationFailed,
    SolverInvalid,
    SolverResourceLimit,
    SolverArcBranch,
    SolverUnsupportedReference,
    SolverConflicting,
    SolverDegenerate,
    SolverNonConvergent,
    UnsupportedProfileRegion,
    MultipleOuterRegions,
    InvalidHole,
    IntersectingProfile,
    AmbiguousCurveConnectivity,
    CurveTessellationFailed,
    MissingTargetBody,
    InvalidFeatureOrder,
    UnsupportedBooleanProfile,
    UnsupportedBooleanExtent,
    BooleanNoConnection,
    BooleanNonManifold,
    BooleanNoOverlap,
    BooleanEmptyResult,
    BooleanSplitResult,
    BooleanNestedResult,
    BooleanInvalidSourceLoops,
    BooleanResourceLimit,
    BooleanOperationFailed,
}

impl ErrorCode {
    pub fn is_protocol_v1(self) -> bool {
        matches!(
            self,
            Self::InvalidJson
                | Self::InvalidRequest
                | Self::UnsupportedProtocolVersion
                | Self::UnsupportedDocumentVersion
                | Self::InvalidId
                | Self::DuplicateId
                | Self::InvalidNumber
                | Self::MissingReference
                | Self::InvalidReference
                | Self::UnsupportedPlane
                | Self::UnsupportedEntity
                | Self::UnsupportedConstraint
                | Self::UnsupportedFeature
                | Self::UnsupportedCommand
                | Self::SerializationFailure
        )
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContractError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_id: Option<String>,
}

impl ContractError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
            reference_id: None,
        }
    }

    pub fn at_path(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into());
        self
    }

    pub fn with_reference(mut self, reference_id: impl Into<String>) -> Self {
        self.reference_id = Some(reference_id.into());
        self
    }
}

impl fmt::Display for ContractError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ContractError {}
