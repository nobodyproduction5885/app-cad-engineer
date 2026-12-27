use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum UnitV1 {
    Millimeter,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PlaneV1 {
    Xy,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum EntityPointV1 {
    Start,
    End,
    Center,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Point2V1 {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct LineEntityV1 {
    pub id: String,
    pub start: Point2V1,
    pub end: Point2V1,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CircleEntityV1 {
    pub id: String,
    pub center: Point2V1,
    pub radius: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ArcEntityV1 {
    pub id: String,
    pub center: Point2V1,
    pub radius: f64,
    pub start_angle: f64,
    pub end_angle: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum SketchEntityV1 {
    Line(LineEntityV1),
    Circle(CircleEntityV1),
    Arc(ArcEntityV1),
}

impl SketchEntityV1 {
    pub fn id(&self) -> &str {
        match self {
            Self::Line(entity) => &entity.id,
            Self::Circle(entity) => &entity.id,
            Self::Arc(entity) => &entity.id,
        }
    }

    pub fn supports_point(&self, point: EntityPointV1) -> bool {
        match self {
            Self::Line(_) => matches!(point, EntityPointV1::Start | EntityPointV1::End),
            Self::Circle(_) => matches!(point, EntityPointV1::Center),
            Self::Arc(_) => true,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EntityPointReferenceV1 {
    pub entity_id: String,
    pub point: EntityPointV1,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct DistanceConstraintV1 {
    pub id: String,
    pub first: EntityPointReferenceV1,
    pub second: EntityPointReferenceV1,
    pub value: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FixedPointConstraintV1 {
    pub id: String,
    pub point: EntityPointReferenceV1,
    pub position: Point2V1,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum SketchConstraintV1 {
    Distance(DistanceConstraintV1),
    FixedPoint(FixedPointConstraintV1),
}

impl SketchConstraintV1 {
    pub fn id(&self) -> &str {
        match self {
            Self::Distance(constraint) => &constraint.id,
            Self::FixedPoint(constraint) => &constraint.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SketchV1 {
    pub id: String,
    pub name: String,
    pub plane: PlaneV1,
    pub entities: Vec<SketchEntityV1>,
    pub constraints: Vec<SketchConstraintV1>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExtrudeFeatureV1 {
    pub id: String,
    pub name: String,
    pub sketch_id: String,
    pub distance: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum FeatureV1 {
    Extrude(ExtrudeFeatureV1),
}

impl FeatureV1 {
    pub fn id(&self) -> &str {
        match self {
            Self::Extrude(feature) => &feature.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CadDocumentV1 {
    pub document_version: u32,
    pub units: UnitV1,
    pub sketches: Vec<SketchV1>,
    pub features: Vec<FeatureV1>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExtrudeOperationV2 {
    NewBody,
    Join,
    Cut,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ExtrudeFeatureV2 {
    pub id: String,
    pub name: String,
    pub sketch_id: String,
    pub distance: f64,
    pub operation: ExtrudeOperationV2,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_body_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum FeatureV2 {
    Extrude(ExtrudeFeatureV2),
}

impl FeatureV2 {
    pub fn id(&self) -> &str {
        match self {
            Self::Extrude(feature) => &feature.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CadDocumentV2 {
    pub document_version: u32,
    pub units: UnitV1,
    pub sketches: Vec<SketchV1>,
    pub features: Vec<FeatureV2>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HorizontalConstraintV3 {
    pub id: String,
    pub line_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct VerticalConstraintV3 {
    pub id: String,
    pub line_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ParallelConstraintV3 {
    pub id: String,
    pub first_line_id: String,
    pub second_line_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PerpendicularConstraintV3 {
    pub id: String,
    pub first_line_id: String,
    pub second_line_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EqualLengthConstraintV3 {
    pub id: String,
    pub first_line_id: String,
    pub second_line_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AngleConstraintV3 {
    pub id: String,
    pub first_line_id: String,
    pub second_line_id: String,
    pub value: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum SketchConstraintV3 {
    Distance(DistanceConstraintV1),
    FixedPoint(FixedPointConstraintV1),
    Horizontal(HorizontalConstraintV3),
    Vertical(VerticalConstraintV3),
    Parallel(ParallelConstraintV3),
    Perpendicular(PerpendicularConstraintV3),
    EqualLength(EqualLengthConstraintV3),
    Angle(AngleConstraintV3),
}

impl SketchConstraintV3 {
    pub fn id(&self) -> &str {
        match self {
            Self::Distance(value) => &value.id,
            Self::FixedPoint(value) => &value.id,
            Self::Horizontal(value) => &value.id,
            Self::Vertical(value) => &value.id,
            Self::Parallel(value) => &value.id,
            Self::Perpendicular(value) => &value.id,
            Self::EqualLength(value) => &value.id,
            Self::Angle(value) => &value.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SketchV3 {
    pub id: String,
    pub name: String,
    pub plane: PlaneV1,
    pub entities: Vec<SketchEntityV1>,
    pub constraints: Vec<SketchConstraintV3>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CadDocumentV3 {
    pub document_version: u32,
    pub units: UnitV1,
    pub sketches: Vec<SketchV3>,
    pub features: Vec<FeatureV2>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RadialDimensionModeV4 {
    Radius,
    Diameter,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RadialDimensionConstraintV4 {
    pub id: String,
    pub curve_id: String,
    pub mode: RadialDimensionModeV4,
    pub value: f64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct EqualRadiusConstraintV4 {
    pub id: String,
    pub first_curve_id: String,
    pub second_curve_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ConcentricConstraintV4 {
    pub id: String,
    pub first_curve_id: String,
    pub second_curve_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum SketchConstraintV4 {
    Distance(DistanceConstraintV1),
    FixedPoint(FixedPointConstraintV1),
    Horizontal(HorizontalConstraintV3),
    Vertical(VerticalConstraintV3),
    Parallel(ParallelConstraintV3),
    Perpendicular(PerpendicularConstraintV3),
    EqualLength(EqualLengthConstraintV3),
    Angle(AngleConstraintV3),
    RadialDimension(RadialDimensionConstraintV4),
    EqualRadius(EqualRadiusConstraintV4),
    Concentric(ConcentricConstraintV4),
}

impl SketchConstraintV4 {
    pub fn id(&self) -> &str {
        match self {
            Self::Distance(value) => &value.id,
            Self::FixedPoint(value) => &value.id,
            Self::Horizontal(value) => &value.id,
            Self::Vertical(value) => &value.id,
            Self::Parallel(value) => &value.id,
            Self::Perpendicular(value) => &value.id,
            Self::EqualLength(value) => &value.id,
            Self::Angle(value) => &value.id,
            Self::RadialDimension(value) => &value.id,
            Self::EqualRadius(value) => &value.id,
            Self::Concentric(value) => &value.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SketchV4 {
    pub id: String,
    pub name: String,
    pub plane: PlaneV1,
    pub entities: Vec<SketchEntityV1>,
    pub constraints: Vec<SketchConstraintV4>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CadDocumentV4 {
    pub document_version: u32,
    pub units: UnitV1,
    pub sketches: Vec<SketchV4>,
    pub features: Vec<FeatureV2>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct IndexedMeshDiagnosticsV1 {
    pub vertex_count: u32,
    pub triangle_count: u32,
    pub boundary_edge_count: u32,
    pub manifold: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct IndexedMeshV1 {
    pub units: UnitV1,
    pub source_feature_id: String,
    pub positions: Vec<f64>,
    pub normals: Vec<f64>,
    pub indices: Vec<u32>,
    pub diagnostics: IndexedMeshDiagnosticsV1,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CoincidentConstraintV5 {
    pub id: String,
    pub first: EntityPointReferenceV1,
    pub second: EntityPointReferenceV1,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointOnLineConstraintV5 {
    pub id: String,
    pub point: EntityPointReferenceV1,
    pub line_id: String,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PointOnCircleConstraintV5 {
    pub id: String,
    pub point: EntityPointReferenceV1,
    pub circle_id: String,
}
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum SketchConstraintV5 {
    Distance(DistanceConstraintV1),
    FixedPoint(FixedPointConstraintV1),
    Horizontal(HorizontalConstraintV3),
    Vertical(VerticalConstraintV3),
    Parallel(ParallelConstraintV3),
    Perpendicular(PerpendicularConstraintV3),
    EqualLength(EqualLengthConstraintV3),
    Angle(AngleConstraintV3),
    RadialDimension(RadialDimensionConstraintV4),
    EqualRadius(EqualRadiusConstraintV4),
    Concentric(ConcentricConstraintV4),
    Coincident(CoincidentConstraintV5),
    PointOnLine(PointOnLineConstraintV5),
    PointOnCircle(PointOnCircleConstraintV5),
}

impl SketchConstraintV5 {
    pub fn id(&self) -> &str {
        match self {
            Self::Distance(value) => &value.id,
            Self::FixedPoint(value) => &value.id,
            Self::Horizontal(value) => &value.id,
            Self::Vertical(value) => &value.id,
            Self::Parallel(value) => &value.id,
            Self::Perpendicular(value) => &value.id,
            Self::EqualLength(value) => &value.id,
            Self::Angle(value) => &value.id,
            Self::RadialDimension(value) => &value.id,
            Self::EqualRadius(value) => &value.id,
            Self::Concentric(value) => &value.id,
            Self::Coincident(value) => &value.id,
            Self::PointOnLine(value) => &value.id,
            Self::PointOnCircle(value) => &value.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SketchV5 {
    pub id: String,
    pub name: String,
    pub plane: PlaneV1,
    pub entities: Vec<SketchEntityV1>,
    pub constraints: Vec<SketchConstraintV5>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CadDocumentV5 {
    pub document_version: u32,
    pub units: UnitV1,
    pub sketches: Vec<SketchV5>,
    pub features: Vec<FeatureV2>,
}
