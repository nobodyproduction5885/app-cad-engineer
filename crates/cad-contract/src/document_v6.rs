use crate::document::{
    AngleConstraintV3, CoincidentConstraintV5, ConcentricConstraintV4, DistanceConstraintV1,
    EntityPointReferenceV1, EqualLengthConstraintV3, EqualRadiusConstraintV4, FeatureV2,
    FixedPointConstraintV1, HorizontalConstraintV3, ParallelConstraintV3,
    PerpendicularConstraintV3, PlaneV1, PointOnCircleConstraintV5, PointOnLineConstraintV5,
    RadialDimensionConstraintV4, SketchEntityV1, UnitV1, VerticalConstraintV3,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TangentConstraintV6 {
    pub id: String,
    pub first: EntityPointReferenceV1,
    pub second: EntityPointReferenceV1,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "kebab-case", tag = "type")]
pub enum SketchConstraintV6 {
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
    Tangent(TangentConstraintV6),
}

impl SketchConstraintV6 {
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
            Self::Tangent(value) => &value.id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SketchV6 {
    pub id: String,
    pub name: String,
    pub plane: PlaneV1,
    pub entities: Vec<SketchEntityV1>,
    pub constraints: Vec<SketchConstraintV6>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CadDocumentV6 {
    pub document_version: u32,
    pub units: UnitV1,
    pub sketches: Vec<SketchV6>,
    pub features: Vec<FeatureV2>,
}
