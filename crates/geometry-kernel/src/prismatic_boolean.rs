//! Focused deterministic planar Boolean authority for equal-height XY prisms.
//!
//! This module intentionally operates on canonical line-only profile regions.
//! It is not a general B-rep or triangle-mesh Boolean implementation.

use crate::profile_region::{
    assemble_profile_region, ProfileEdgeKind2, ProfileRegion2, ProfileRegionErrorKind,
    ProfileSourceEdge2, PROFILE_CONNECTIVITY_TOLERANCE_MM,
};
use std::collections::BTreeMap;

pub const BOOLEAN_COORDINATE_TOLERANCE_MM: f64 = 1.0e-9;
pub const MAX_BOOLEAN_SOURCE_SEGMENTS: usize = 4_096;
pub const MAX_BOOLEAN_INTERSECTIONS: usize = 65_536;
const MAX_BOOLEAN_COORDINATE_MM: f64 = 1.0e6;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlanarBooleanOperation {
    Union,
    Difference,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlanarBooleanErrorKind {
    UnsupportedCurvedProfile,
    NoConnection,
    NonManifoldPointContact,
    NoOverlap,
    EmptyResult,
    SplitResult,
    NestedResult,
    InvalidSourceLoops,
    ResourceLimit,
    OperationFailed,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlanarBooleanError {
    pub kind: PlanarBooleanErrorKind,
    pub message: String,
}

impl PlanarBooleanError {
    fn new(kind: PlanarBooleanErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for PlanarBooleanError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PlanarBooleanError {}

#[derive(Clone, Copy, Debug)]
struct Segment2 {
    start: [f64; 2],
    end: [f64; 2],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PointLocation {
    Outside,
    Inside,
    Boundary,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct PointKey(i64, i64);

fn cross(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

fn subtract(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}

fn interpolate(segment: Segment2, parameter: f64) -> [f64; 2] {
    [
        segment.start[0] + (segment.end[0] - segment.start[0]) * parameter,
        segment.start[1] + (segment.end[1] - segment.start[1]) * parameter,
    ]
}

fn segment_length(segment: Segment2) -> f64 {
    (segment.end[0] - segment.start[0]).hypot(segment.end[1] - segment.start[1])
}

fn line_segments(region: &ProfileRegion2) -> Result<Vec<Segment2>, PlanarBooleanError> {
    let mut segments = Vec::new();
    for profile_loop in std::iter::once(&region.outer_loop).chain(&region.holes) {
        for edge in &profile_loop.edges {
            let ProfileEdgeKind2::Line { start, end } = edge.kind else {
                return Err(PlanarBooleanError::new(
                    PlanarBooleanErrorKind::UnsupportedCurvedProfile,
                    "Prismatic Boolean operations support line-only target and tool profiles.",
                ));
            };
            if start.into_iter().chain(end).any(|coordinate| {
                !coordinate.is_finite() || coordinate.abs() > MAX_BOOLEAN_COORDINATE_MM
            }) {
                return Err(PlanarBooleanError::new(
                    PlanarBooleanErrorKind::ResourceLimit,
                    format!(
                        "Boolean profile coordinates must be finite and within +/-{MAX_BOOLEAN_COORDINATE_MM} mm."
                    ),
                ));
            }
            let segment = Segment2 { start, end };
            if segment_length(segment) <= PROFILE_CONNECTIVITY_TOLERANCE_MM * 8.0 {
                return Err(PlanarBooleanError::new(
                    PlanarBooleanErrorKind::InvalidSourceLoops,
                    "Boolean profile segments must be longer than the fixed connectivity tolerance.",
                ));
            }
            segments.push(segment);
        }
    }
    if segments.len() > MAX_BOOLEAN_SOURCE_SEGMENTS {
        return Err(PlanarBooleanError::new(
            PlanarBooleanErrorKind::ResourceLimit,
            format!(
                "Boolean source segment count {} exceeds the deterministic limit {MAX_BOOLEAN_SOURCE_SEGMENTS}.",
                segments.len()
            ),
        ));
    }
    Ok(segments)
}

fn point_on_segment(point: [f64; 2], segment: Segment2) -> bool {
    let direction = subtract(segment.end, segment.start);
    let offset = subtract(point, segment.start);
    let length = direction[0].hypot(direction[1]);
    cross(direction, offset).abs() <= BOOLEAN_COORDINATE_TOLERANCE_MM * length.max(1.0)
        && offset[0] * direction[0] + offset[1] * direction[1] >= -BOOLEAN_COORDINATE_TOLERANCE_MM
        && offset[0] * direction[0] + offset[1] * direction[1]
            <= direction[0] * direction[0]
                + direction[1] * direction[1]
                + BOOLEAN_COORDINATE_TOLERANCE_MM
}

fn locate_loop(point: [f64; 2], segments: &[Segment2]) -> PointLocation {
    if segments
        .iter()
        .copied()
        .any(|segment| point_on_segment(point, segment))
    {
        return PointLocation::Boundary;
    }
    let mut inside = false;
    for segment in segments {
        let (a, b) = (segment.start, segment.end);
        if (a[1] > point[1]) != (b[1] > point[1]) {
            let crossing_x = (b[0] - a[0]) * (point[1] - a[1]) / (b[1] - a[1]) + a[0];
            if crossing_x > point[0] {
                inside = !inside;
            }
        }
    }
    if inside {
        PointLocation::Inside
    } else {
        PointLocation::Outside
    }
}

fn loop_segments(profile_loop: &crate::profile_region::ProfileLoop2) -> Vec<Segment2> {
    profile_loop
        .edges
        .iter()
        .filter_map(|edge| match edge.kind {
            ProfileEdgeKind2::Line { start, end } => Some(Segment2 { start, end }),
            _ => None,
        })
        .collect()
}

fn locate_region(point: [f64; 2], region: &ProfileRegion2) -> PointLocation {
    match locate_loop(point, &loop_segments(&region.outer_loop)) {
        PointLocation::Outside => return PointLocation::Outside,
        PointLocation::Boundary => return PointLocation::Boundary,
        PointLocation::Inside => {}
    }
    for hole in &region.holes {
        match locate_loop(point, &loop_segments(hole)) {
            PointLocation::Inside => return PointLocation::Outside,
            PointLocation::Boundary => return PointLocation::Boundary,
            PointLocation::Outside => {}
        }
    }
    PointLocation::Inside
}

fn operation_contains(
    point: [f64; 2],
    target: &ProfileRegion2,
    tool: &ProfileRegion2,
    operation: PlanarBooleanOperation,
) -> Option<bool> {
    let target_location = locate_region(point, target);
    let tool_location = locate_region(point, tool);
    if target_location == PointLocation::Boundary || tool_location == PointLocation::Boundary {
        return None;
    }
    let target_inside = target_location == PointLocation::Inside;
    let tool_inside = tool_location == PointLocation::Inside;
    Some(match operation {
        PlanarBooleanOperation::Union => target_inside || tool_inside,
        PlanarBooleanOperation::Difference => target_inside && !tool_inside,
    })
}

fn interior_sample(segment: Segment2) -> [f64; 2] {
    let midpoint = interpolate(segment, 0.5);
    let dx = segment.end[0] - segment.start[0];
    let dy = segment.end[1] - segment.start[1];
    let length = dx.hypot(dy);
    let offset = (PROFILE_CONNECTIVITY_TOLERANCE_MM * 8.0).min(length * 0.1);
    [
        midpoint[0] - dy / length * offset,
        midpoint[1] + dx / length * offset,
    ]
}

fn has_positive_overlap(
    target: &ProfileRegion2,
    tool: &ProfileRegion2,
    target_segments: &[Segment2],
    tool_segments: &[Segment2],
) -> bool {
    target_segments
        .iter()
        .copied()
        .any(|segment| locate_region(interior_sample(segment), tool) == PointLocation::Inside)
        || tool_segments
            .iter()
            .copied()
            .any(|segment| locate_region(interior_sample(segment), target) == PointLocation::Inside)
}

fn push_parameter(parameters: &mut Vec<f64>, value: f64) {
    let clamped = value.clamp(0.0, 1.0);
    if !parameters
        .iter()
        .any(|candidate| (candidate - clamped).abs() <= BOOLEAN_COORDINATE_TOLERANCE_MM)
    {
        parameters.push(clamped);
    }
}

fn parameter_for_point(segment: Segment2, point: [f64; 2]) -> f64 {
    let direction = subtract(segment.end, segment.start);
    if direction[0].abs() >= direction[1].abs() {
        (point[0] - segment.start[0]) / direction[0]
    } else {
        (point[1] - segment.start[1]) / direction[1]
    }
}

#[derive(Debug, Default)]
struct IntersectionSummary {
    count: usize,
    point_contact: bool,
    proper_crossing: bool,
    shared_edge: bool,
}

fn checked_next_intersection_count(current: usize) -> Result<usize, PlanarBooleanError> {
    let next = current.checked_add(1).ok_or_else(|| {
        PlanarBooleanError::new(
            PlanarBooleanErrorKind::ResourceLimit,
            "Boolean intersection count overflowed.",
        )
    })?;
    if next > MAX_BOOLEAN_INTERSECTIONS {
        return Err(PlanarBooleanError::new(
            PlanarBooleanErrorKind::ResourceLimit,
            format!(
                "Boolean intersection count exceeds the deterministic limit {MAX_BOOLEAN_INTERSECTIONS}."
            ),
        ));
    }
    Ok(next)
}

fn record_intersection(
    summary: &mut IntersectionSummary,
    target_parameters: &mut Vec<f64>,
    target_values: &[f64],
    tool_parameters: &mut Vec<f64>,
    tool_values: &[f64],
) -> Result<(), PlanarBooleanError> {
    let next_count = checked_next_intersection_count(summary.count)?;
    for value in target_values {
        push_parameter(target_parameters, *value);
    }
    for value in tool_values {
        push_parameter(tool_parameters, *value);
    }
    summary.count = next_count;
    Ok(())
}

fn split_intersections(
    target: &[Segment2],
    tool: &[Segment2],
    target_parameters: &mut [Vec<f64>],
    tool_parameters: &mut [Vec<f64>],
) -> Result<IntersectionSummary, PlanarBooleanError> {
    let mut summary = IntersectionSummary::default();
    for (target_index, target_segment) in target.iter().copied().enumerate() {
        let p = target_segment.start;
        let r = subtract(target_segment.end, target_segment.start);
        for (tool_index, tool_segment) in tool.iter().copied().enumerate() {
            let q = tool_segment.start;
            let s = subtract(tool_segment.end, tool_segment.start);
            let denominator = cross(r, s);
            let q_minus_p = subtract(q, p);
            if denominator.abs() > BOOLEAN_COORDINATE_TOLERANCE_MM {
                let t = cross(q_minus_p, s) / denominator;
                let u = cross(q_minus_p, r) / denominator;
                if (-BOOLEAN_COORDINATE_TOLERANCE_MM..=1.0 + BOOLEAN_COORDINATE_TOLERANCE_MM)
                    .contains(&t)
                    && (-BOOLEAN_COORDINATE_TOLERANCE_MM..=1.0 + BOOLEAN_COORDINATE_TOLERANCE_MM)
                        .contains(&u)
                {
                    record_intersection(
                        &mut summary,
                        &mut target_parameters[target_index],
                        &[t],
                        &mut tool_parameters[tool_index],
                        &[u],
                    )?;
                    let endpoint = t <= BOOLEAN_COORDINATE_TOLERANCE_MM
                        || t >= 1.0 - BOOLEAN_COORDINATE_TOLERANCE_MM
                        || u <= BOOLEAN_COORDINATE_TOLERANCE_MM
                        || u >= 1.0 - BOOLEAN_COORDINATE_TOLERANCE_MM;
                    summary.point_contact |= endpoint;
                    summary.proper_crossing |= !endpoint;
                }
                continue;
            }
            if cross(q_minus_p, r).abs()
                > BOOLEAN_COORDINATE_TOLERANCE_MM * r[0].hypot(r[1]).max(1.0)
            {
                continue;
            }
            let mut t0 = parameter_for_point(target_segment, tool_segment.start);
            let mut t1 = parameter_for_point(target_segment, tool_segment.end);
            if t0 > t1 {
                std::mem::swap(&mut t0, &mut t1);
            }
            let low = t0.max(0.0);
            let high = t1.min(1.0);
            if high < low - BOOLEAN_COORDINATE_TOLERANCE_MM {
                continue;
            }
            let first = interpolate(target_segment, low.clamp(0.0, 1.0));
            let last = interpolate(target_segment, high.clamp(0.0, 1.0));
            let tool_low = parameter_for_point(tool_segment, first);
            let tool_high = parameter_for_point(tool_segment, last);
            record_intersection(
                &mut summary,
                &mut target_parameters[target_index],
                &[low, high],
                &mut tool_parameters[tool_index],
                &[tool_low, tool_high],
            )?;
            if (high - low) * segment_length(target_segment) > PROFILE_CONNECTIVITY_TOLERANCE_MM {
                summary.shared_edge = true;
            } else {
                summary.point_contact = true;
            }
        }
    }
    Ok(summary)
}

fn point_key(point: [f64; 2]) -> Result<PointKey, PlanarBooleanError> {
    let key = point.map(|coordinate| (coordinate / BOOLEAN_COORDINATE_TOLERANCE_MM).round());
    if key.iter().any(|coordinate| {
        !coordinate.is_finite() || *coordinate < i64::MIN as f64 || *coordinate > i64::MAX as f64
    }) {
        return Err(PlanarBooleanError::new(
            PlanarBooleanErrorKind::ResourceLimit,
            "Boolean coordinate canonicalization exceeded the checked integer range.",
        ));
    }
    Ok(PointKey(key[0] as i64, key[1] as i64))
}

fn point_from_key(key: PointKey) -> [f64; 2] {
    let normalize = |value: f64| if value == 0.0 { 0.0 } else { value };
    [
        normalize(key.0 as f64 * BOOLEAN_COORDINATE_TOLERANCE_MM),
        normalize(key.1 as f64 * BOOLEAN_COORDINATE_TOLERANCE_MM),
    ]
}

type BoundaryMap = BTreeMap<(PointKey, PointKey), (PointKey, PointKey)>;

fn insert_boundary_authority(
    output: &mut BoundaryMap,
    undirected: (PointKey, PointKey),
    directed: (PointKey, PointKey),
) -> Result<(), PlanarBooleanError> {
    match output.get(&undirected) {
        None => {
            let next_len = output.len().checked_add(1).ok_or_else(|| {
                PlanarBooleanError::new(
                    PlanarBooleanErrorKind::ResourceLimit,
                    "Boolean result segment count overflowed.",
                )
            })?;
            if next_len > MAX_BOOLEAN_SOURCE_SEGMENTS {
                return Err(PlanarBooleanError::new(
                    PlanarBooleanErrorKind::ResourceLimit,
                    format!(
                        "Boolean result segment count exceeds the deterministic limit {MAX_BOOLEAN_SOURCE_SEGMENTS}."
                    ),
                ));
            }
            output.insert(undirected, directed);
            Ok(())
        }
        Some(existing) if *existing == directed => Ok(()),
        Some(_) => Err(PlanarBooleanError::new(
            PlanarBooleanErrorKind::OperationFailed,
            "Boolean boundary contained conflicting directed segment authority.",
        )),
    }
}

fn boundary_segments(
    segments: &[Segment2],
    parameters: &mut [Vec<f64>],
    target: &ProfileRegion2,
    tool: &ProfileRegion2,
    operation: PlanarBooleanOperation,
    output: &mut BoundaryMap,
) -> Result<(), PlanarBooleanError> {
    for (segment, values) in segments.iter().copied().zip(parameters) {
        values.sort_by(f64::total_cmp);
        values.dedup_by(|a, b| (*a - *b).abs() <= BOOLEAN_COORDINATE_TOLERANCE_MM);
        for pair in values.windows(2) {
            if pair[1] - pair[0] <= BOOLEAN_COORDINATE_TOLERANCE_MM {
                continue;
            }
            let atomic = Segment2 {
                start: interpolate(segment, pair[0]),
                end: interpolate(segment, pair[1]),
            };
            let length = segment_length(atomic);
            if length <= PROFILE_CONNECTIVITY_TOLERANCE_MM {
                continue;
            }
            let midpoint = interpolate(atomic, 0.5);
            let dx = atomic.end[0] - atomic.start[0];
            let dy = atomic.end[1] - atomic.start[1];
            let offset = (PROFILE_CONNECTIVITY_TOLERANCE_MM * 8.0).min(length * 0.1);
            let left = [
                midpoint[0] - dy / length * offset,
                midpoint[1] + dx / length * offset,
            ];
            let right = [
                midpoint[0] + dy / length * offset,
                midpoint[1] - dx / length * offset,
            ];
            let left_inside =
                operation_contains(left, target, tool, operation).ok_or_else(|| {
                    PlanarBooleanError::new(
                    PlanarBooleanErrorKind::OperationFailed,
                    "Boolean boundary classification remained ambiguous at the fixed tolerance.",
                )
                })?;
            let right_inside =
                operation_contains(right, target, tool, operation).ok_or_else(|| {
                    PlanarBooleanError::new(
                    PlanarBooleanErrorKind::OperationFailed,
                    "Boolean boundary classification remained ambiguous at the fixed tolerance.",
                )
                })?;
            if left_inside == right_inside {
                continue;
            }
            let mut start = point_key(atomic.start)?;
            let mut end = point_key(atomic.end)?;
            if !left_inside {
                std::mem::swap(&mut start, &mut end);
            }
            if start == end {
                continue;
            }
            let undirected = if start < end {
                (start, end)
            } else {
                (end, start)
            };
            insert_boundary_authority(output, undirected, (start, end))?;
        }
    }
    Ok(())
}

pub fn boolean_profile_regions(
    target: &ProfileRegion2,
    tool: &ProfileRegion2,
    operation: PlanarBooleanOperation,
) -> Result<ProfileRegion2, PlanarBooleanError> {
    let target_segments = line_segments(target)?;
    let tool_segments = line_segments(tool)?;
    let combined_count = target_segments
        .len()
        .checked_add(tool_segments.len())
        .ok_or_else(|| {
            PlanarBooleanError::new(
                PlanarBooleanErrorKind::ResourceLimit,
                "Boolean source segment count overflowed.",
            )
        })?;
    if combined_count > MAX_BOOLEAN_SOURCE_SEGMENTS {
        return Err(PlanarBooleanError::new(
            PlanarBooleanErrorKind::ResourceLimit,
            format!(
                "Combined Boolean source segment count {combined_count} exceeds the deterministic limit {MAX_BOOLEAN_SOURCE_SEGMENTS}."
            ),
        ));
    }

    let mut target_parameters = vec![vec![0.0, 1.0]; target_segments.len()];
    let mut tool_parameters = vec![vec![0.0, 1.0]; tool_segments.len()];
    let intersections = split_intersections(
        &target_segments,
        &tool_segments,
        &mut target_parameters,
        &mut tool_parameters,
    )?;
    let positive_overlap = intersections.proper_crossing
        || has_positive_overlap(target, tool, &target_segments, &tool_segments);
    match operation {
        PlanarBooleanOperation::Union if !positive_overlap && !intersections.shared_edge => {
            return Err(PlanarBooleanError::new(
                if intersections.point_contact {
                    PlanarBooleanErrorKind::NonManifoldPointContact
                } else {
                    PlanarBooleanErrorKind::NoConnection
                },
                if intersections.point_contact {
                    "Join has only point contact and would create a non-manifold body."
                } else {
                    "Join requires positive-area overlap or a shared edge that produces one connected region."
                },
            ));
        }
        PlanarBooleanOperation::Difference if !positive_overlap => {
            return Err(PlanarBooleanError::new(
                PlanarBooleanErrorKind::NoOverlap,
                "Cut tool has no positive-area overlap with the target body.",
            ));
        }
        _ => {}
    }

    let mut boundary = BTreeMap::new();
    boundary_segments(
        &target_segments,
        &mut target_parameters,
        target,
        tool,
        operation,
        &mut boundary,
    )?;
    boundary_segments(
        &tool_segments,
        &mut tool_parameters,
        target,
        tool,
        operation,
        &mut boundary,
    )?;
    if boundary.is_empty() {
        return Err(PlanarBooleanError::new(
            if operation == PlanarBooleanOperation::Difference {
                PlanarBooleanErrorKind::EmptyResult
            } else {
                PlanarBooleanErrorKind::OperationFailed
            },
            if operation == PlanarBooleanOperation::Difference {
                "Cut deletes the complete target body."
            } else {
                "Join produced no authoritative result boundary."
            },
        ));
    }
    let sources: Vec<ProfileSourceEdge2> = boundary
        .values()
        .enumerate()
        .map(|(source_order, (start, end))| ProfileSourceEdge2::Line {
            entity_id: format!("boolean-edge-{:06}", source_order + 1),
            source_order,
            start: point_from_key(*start),
            end: point_from_key(*end),
        })
        .collect();
    assemble_profile_region(&sources).map_err(|error| {
        let kind = match error.kind {
            ProfileRegionErrorKind::MultipleOuterRegions => {
                if operation == PlanarBooleanOperation::Difference {
                    PlanarBooleanErrorKind::SplitResult
                } else if intersections.point_contact {
                    PlanarBooleanErrorKind::NonManifoldPointContact
                } else {
                    PlanarBooleanErrorKind::NoConnection
                }
            }
            ProfileRegionErrorKind::InvalidHole => PlanarBooleanErrorKind::NestedResult,
            ProfileRegionErrorKind::CurveTessellationFailed => {
                PlanarBooleanErrorKind::ResourceLimit
            }
            ProfileRegionErrorKind::OpenProfile
            | ProfileRegionErrorKind::IntersectingProfile
            | ProfileRegionErrorKind::AmbiguousCurveConnectivity
            | ProfileRegionErrorKind::UnsupportedProfileRegion => {
                PlanarBooleanErrorKind::InvalidSourceLoops
            }
            ProfileRegionErrorKind::TopologyInvalid | ProfileRegionErrorKind::MeshInvalid => {
                PlanarBooleanErrorKind::OperationFailed
            }
        };
        PlanarBooleanError::new(
            kind,
            format!("Boolean result is unsupported: {}", error.message),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile_region::{
        extrude_profile_region, profile_metrics, ProfileEdge2, ProfileLoop2,
    };

    fn loop_sources(id: &str, points: &[[f64; 2]]) -> Vec<ProfileSourceEdge2> {
        points
            .iter()
            .zip(points.iter().cycle().skip(1))
            .take(points.len())
            .enumerate()
            .map(|(index, (start, end))| ProfileSourceEdge2::Line {
                entity_id: format!("{id}-{index}"),
                source_order: index,
                start: *start,
                end: *end,
            })
            .collect()
    }

    fn region(id: &str, points: &[[f64; 2]]) -> ProfileRegion2 {
        assemble_profile_region(&loop_sources(id, points)).unwrap()
    }

    #[test]
    fn overlapping_union_and_internal_cut_have_exact_metrics_and_meshes() {
        let seed = region("seed", &[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]]);
        let boss = region("boss", &[[3.0, 1.0], [6.0, 1.0], [6.0, 2.0], [3.0, 2.0]]);
        let joined = boolean_profile_regions(&seed, &boss, PlanarBooleanOperation::Union).unwrap();
        let joined_metrics = profile_metrics(&joined).unwrap();
        assert_eq!(joined_metrics.net_area, 14.0);
        assert_eq!(joined_metrics.total_perimeter, 18.0);
        let hole = region("hole", &[[1.0, 1.0], [2.0, 1.0], [2.0, 2.0], [1.0, 2.0]]);
        let cut =
            boolean_profile_regions(&joined, &hole, PlanarBooleanOperation::Difference).unwrap();
        let cut_metrics = profile_metrics(&cut).unwrap();
        assert_eq!(cut_metrics.net_area, 13.0);
        assert_eq!(cut_metrics.total_perimeter, 22.0);
        assert_eq!(cut_metrics.loop_count, 2);
        assert_eq!(cut_metrics.hole_count, 1);
        let solid = extrude_profile_region(&cut, 2.0).unwrap();
        assert_eq!(solid.solid.volume, 26.0);
        assert_eq!(solid.solid.surface_area, 70.0);
        assert_eq!(solid.mesh.boundary_edge_count, 0);
        assert!(solid.mesh.manifold);
    }

    #[test]
    fn shared_edge_join_succeeds_and_point_contact_fails() {
        let target = region("target", &[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]]);
        let shared = region("shared", &[[2.0, 0.0], [4.0, 0.0], [4.0, 2.0], [2.0, 2.0]]);
        assert_eq!(
            profile_metrics(
                &boolean_profile_regions(&target, &shared, PlanarBooleanOperation::Union).unwrap()
            )
            .unwrap()
            .net_area,
            8.0
        );
        let point = region("point", &[[2.0, 2.0], [3.0, 2.0], [3.0, 3.0], [2.0, 3.0]]);
        assert_eq!(
            boolean_profile_regions(&target, &point, PlanarBooleanOperation::Union)
                .unwrap_err()
                .kind,
            PlanarBooleanErrorKind::NonManifoldPointContact
        );
    }

    #[test]
    fn cut_distinguishes_no_overlap_empty_and_split_results() {
        let target = region("target", &[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]]);
        let away = region("away", &[[5.0, 0.0], [6.0, 0.0], [6.0, 1.0], [5.0, 1.0]]);
        assert_eq!(
            boolean_profile_regions(&target, &away, PlanarBooleanOperation::Difference)
                .unwrap_err()
                .kind,
            PlanarBooleanErrorKind::NoOverlap
        );
        assert_eq!(
            boolean_profile_regions(&target, &target, PlanarBooleanOperation::Difference)
                .unwrap_err()
                .kind,
            PlanarBooleanErrorKind::EmptyResult
        );
        let splitter = region("split", &[[1.5, -1.0], [2.5, -1.0], [2.5, 4.0], [1.5, 4.0]]);
        assert_eq!(
            boolean_profile_regions(&target, &splitter, PlanarBooleanOperation::Difference)
                .unwrap_err()
                .kind,
            PlanarBooleanErrorKind::SplitResult
        );
    }

    #[test]
    fn curved_profiles_are_explicitly_unsupported() {
        let curved = assemble_profile_region(&[ProfileSourceEdge2::FullCircle {
            entity_id: "circle".to_owned(),
            source_order: 0,
            center: [0.0, 0.0],
            radius: 2.0,
        }])
        .unwrap();
        let target = region("target", &[[0.0, 0.0], [2.0, 0.0], [0.0, 2.0]]);
        assert_eq!(
            boolean_profile_regions(&target, &curved, PlanarBooleanOperation::Union)
                .unwrap_err()
                .kind,
            PlanarBooleanErrorKind::UnsupportedCurvedProfile
        );
    }

    #[test]
    fn combined_source_segment_budget_fails_before_algorithmic_work() {
        let target = region("target", &[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]]);
        let repeated_edge = ProfileEdge2 {
            entity_id: "budget-edge".to_owned(),
            source_order: 0,
            kind: ProfileEdgeKind2::Line {
                start: [0.0, 0.0],
                end: [1.0, 0.0],
            },
        };
        let tool = ProfileRegion2 {
            outer_loop: ProfileLoop2 {
                edges: vec![repeated_edge; MAX_BOOLEAN_SOURCE_SEGMENTS - 3],
            },
            holes: Vec::new(),
        };
        assert_eq!(
            boolean_profile_regions(&target, &tool, PlanarBooleanOperation::Union)
                .unwrap_err()
                .kind,
            PlanarBooleanErrorKind::ResourceLimit
        );
    }

    fn crossing_segments(
        horizontal_count: usize,
        vertical_count: usize,
    ) -> (Vec<Segment2>, Vec<Segment2>) {
        let horizontals = (0..horizontal_count)
            .map(|index| Segment2 {
                start: [-1.0, index as f64],
                end: [257.0, index as f64],
            })
            .collect();
        let verticals = (0..vertical_count)
            .map(|index| Segment2 {
                start: [index as f64, -1.0],
                end: [index as f64, 258.0],
            })
            .collect();
        (horizontals, verticals)
    }

    #[test]
    fn ordinary_crossings_allow_the_exact_intersection_budget() {
        let (target, tool) = crossing_segments(256, 256);
        let mut target_parameters = vec![Vec::new(); target.len()];
        let mut tool_parameters = vec![Vec::new(); tool.len()];
        let summary =
            split_intersections(&target, &tool, &mut target_parameters, &mut tool_parameters)
                .unwrap();

        assert_eq!(summary.count, MAX_BOOLEAN_INTERSECTIONS);
        assert!(summary.proper_crossing);
        assert!(target_parameters.iter().all(|values| values.len() == 256));
        assert!(tool_parameters.iter().all(|values| values.len() == 256));
    }

    #[test]
    fn first_crossing_above_the_budget_fails_before_partial_growth() {
        let (target, tool) = crossing_segments(257, 256);
        let mut target_parameters = vec![Vec::new(); target.len()];
        let mut tool_parameters = vec![Vec::new(); tool.len()];
        let error =
            split_intersections(&target, &tool, &mut target_parameters, &mut tool_parameters)
                .unwrap_err();

        assert_eq!(error.kind, PlanarBooleanErrorKind::ResourceLimit);
        assert!(target_parameters[..256]
            .iter()
            .all(|values| values.len() == 256));
        assert!(target_parameters[256].is_empty());
        assert!(tool_parameters.iter().all(|values| values.len() == 256));
    }

    #[test]
    fn checked_intersection_count_rejects_overflow() {
        let error = checked_next_intersection_count(usize::MAX).unwrap_err();
        assert_eq!(error.kind, PlanarBooleanErrorKind::ResourceLimit);
        assert_eq!(error.message, "Boolean intersection count overflowed.");
    }

    #[test]
    fn result_boundary_budget_is_checked_before_insertion() {
        let mut boundary = BoundaryMap::new();
        for index in 0..MAX_BOOLEAN_SOURCE_SEGMENTS {
            let start = PointKey((index * 2) as i64, 0);
            let end = PointKey((index * 2 + 1) as i64, 0);
            insert_boundary_authority(&mut boundary, (start, end), (start, end)).unwrap();
        }
        assert_eq!(boundary.len(), MAX_BOOLEAN_SOURCE_SEGMENTS);

        let duplicate_start = PointKey(0, 0);
        let duplicate_end = PointKey(1, 0);
        insert_boundary_authority(
            &mut boundary,
            (duplicate_start, duplicate_end),
            (duplicate_start, duplicate_end),
        )
        .unwrap();
        assert_eq!(boundary.len(), MAX_BOOLEAN_SOURCE_SEGMENTS);

        let conflict = insert_boundary_authority(
            &mut boundary,
            (duplicate_start, duplicate_end),
            (duplicate_end, duplicate_start),
        )
        .unwrap_err();
        assert_eq!(conflict.kind, PlanarBooleanErrorKind::OperationFailed);
        assert_eq!(boundary.len(), MAX_BOOLEAN_SOURCE_SEGMENTS);

        let over_start = PointKey((MAX_BOOLEAN_SOURCE_SEGMENTS * 2) as i64, 0);
        let over_end = PointKey((MAX_BOOLEAN_SOURCE_SEGMENTS * 2 + 1) as i64, 0);
        let over_limit = insert_boundary_authority(
            &mut boundary,
            (over_start, over_end),
            (over_start, over_end),
        )
        .unwrap_err();
        assert_eq!(over_limit.kind, PlanarBooleanErrorKind::ResourceLimit);
        assert_eq!(boundary.len(), MAX_BOOLEAN_SOURCE_SEGMENTS);
        assert!(!boundary.contains_key(&(over_start, over_end)));
    }
}
