//! Versioned persistent CAD document and engine boundary contracts.
//!
//! This crate deliberately has no dependency on geometry, solving, feature
//! evaluation, assemblies, or rendering. Validation success means only that a
//! v1 document satisfies the wire contract.

pub mod command;
pub mod document;
pub mod document_v6;
pub mod error;
pub mod protocol_v2;
pub mod protocol_v3;
pub mod protocol_v4;
pub mod protocol_v5;
pub mod protocol_v6;
pub mod protocol_v7;
pub mod protocol_v8;
pub mod validation;
pub mod validation_v2;
pub mod validation_v3;
pub mod validation_v4;
pub mod validation_v6;
#[cfg(feature = "wasm-export")]
mod wasm;

pub use command::{
    inspect_document_v1_wire, process_engine_request_json, DocumentSummaryV1,
    DocumentValidResultV1, EngineCommandV1, EngineRequestV1, EngineResponseV1,
};
pub use document::{
    AngleConstraintV3, ArcEntityV1, CadDocumentV1, CadDocumentV2, CadDocumentV3, CadDocumentV4,
    CircleEntityV1, ConcentricConstraintV4, DistanceConstraintV1, EntityPointReferenceV1,
    EntityPointV1, EqualLengthConstraintV3, EqualRadiusConstraintV4, ExtrudeFeatureV1,
    ExtrudeFeatureV2, ExtrudeOperationV2, FeatureV1, FeatureV2, FixedPointConstraintV1,
    HorizontalConstraintV3, IndexedMeshDiagnosticsV1, IndexedMeshV1, LineEntityV1,
    ParallelConstraintV3, PerpendicularConstraintV3, PlaneV1, Point2V1,
    RadialDimensionConstraintV4, RadialDimensionModeV4, SketchConstraintV1, SketchConstraintV3,
    SketchConstraintV4, SketchEntityV1, SketchV1, SketchV3, SketchV4, UnitV1, VerticalConstraintV3,
};
pub use document_v6::{CadDocumentV6, SketchConstraintV6, SketchV6, TangentConstraintV6};
pub use error::{ContractError, ErrorCode};
pub use protocol_v2::{
    BoundingBoxV2, EngineCommandV2, EngineRequestV2, EngineResponseV2, ExtrudeEvaluatedResultV2,
    SolidDiagnosticsV2,
};
pub use protocol_v3::{
    EngineCommandV3, EngineRequestV3, EngineResponseV3, EngineResultV3, SolverClassificationV3,
    SolverConstraintResidualV3, SolverDiagnosticsV3, PROTOCOL_VERSION_V3,
};
pub use protocol_v4::{
    BodyResultV4, EngineCommandV4, EngineRequestV4, EngineResponseV4, EngineResultV4,
    SolvedSketchResultV4, PROTOCOL_VERSION_V4,
};
pub use protocol_v5::{
    BodyResultV5, EngineCommandV5, EngineRequestV5, EngineResponseV5, EngineResultV5,
    ProfileBoundingBoxV5, ProfileDiagnosticsV5, RegionSolidDiagnosticsV5, SolvedSketchResultV5,
    TessellationDiagnosticsV5, PROTOCOL_VERSION_V5,
};
pub use protocol_v6::{
    BodyResultV6, EngineCommandV6, EngineRequestV6, EngineResponseV6, EngineResultV6,
    FeatureEffectV6, FeatureResultV6, SolvedSketchResultV6, PROTOCOL_VERSION_V6,
};
pub use protocol_v7::{
    EngineCommandV7, EngineRequestV7, EngineResponseV7, EngineResultV7, SolvedSketchResultV7,
    PROTOCOL_VERSION_V7,
};
pub use protocol_v8::{
    EngineCommandV8, EngineRequestV8, EngineResponseV8, EngineResultV8, SolvedSketchResultV8,
    SolverDiagnosticsV8, PROTOCOL_VERSION_V8,
};
pub use validation::{validate_document, validate_request};
pub use validation_v2::validate_document_v2;
pub use validation_v3::validate_document_v3;
pub use validation_v4::validate_document_v4;
pub use validation_v6::validate_document_v6;
#[cfg(feature = "wasm-export")]
pub use wasm::process_engine_request_wasm;

pub mod validation_v5;
pub use document::{
    CadDocumentV5, CoincidentConstraintV5, PointOnCircleConstraintV5, PointOnLineConstraintV5,
    SketchConstraintV5, SketchV5,
};
pub use validation_v5::validate_document_v5;

pub mod protocol_v9;
pub use protocol_v9::*;

pub mod protocol_v10;
pub use protocol_v10::*;
