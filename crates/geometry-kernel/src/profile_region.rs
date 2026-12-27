//! Deterministic analytic XY profile regions and derived prismatic render meshes.
//!
//! Document source remains authoritative. Connectivity uses a fixed absolute
//! tolerance without snapping caller-owned coordinates. Curves retain analytic
//! metrics; tessellation is a non-authoritative render artifact.

use crate::extrusion::{validate_render_mesh, RenderMesh};
use spade::{ConstrainedDelaunayTriangulation, Point2, Triangulation};
use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::{PI, TAU};

pub const PROFILE_CONNECTIVITY_TOLERANCE_MM: f64 = 1.0e-7;
pub const PROFILE_COMPARISON_TOLERANCE: f64 = 1.0e-8;
pub const CURVE_CHORDAL_TOLERANCE_MM: f64 = 0.01;
pub const CURVE_MAX_ANGULAR_STEP_RADIANS: f64 = PI / 18.0;
pub const MAX_TESSELLATION_SEGMENTS_PER_EDGE: usize = 4_096;
pub const MAX_TESSELLATED_VERTICES_PER_BODY: usize = 262_144;
pub const MAX_TESSELLATED_TRIANGLES_PER_BODY: usize = 131_072;

#[derive(Clone, Debug, PartialEq)]
pub enum ProfileSourceEdge2 {
    Line {
        entity_id: String,
        source_order: usize,
        start: [f64; 2],
        end: [f64; 2],
    },
    CircularArc {
        entity_id: String,
        source_order: usize,
        center: [f64; 2],
        radius: f64,
        start_angle: f64,
        end_angle: f64,
    },
    FullCircle {
        entity_id: String,
        source_order: usize,
        center: [f64; 2],
        radius: f64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum ProfileEdgeKind2 {
    Line {
        start: [f64; 2],
        end: [f64; 2],
    },
    CircularArc {
        center: [f64; 2],
        radius: f64,
        start_angle: f64,
        signed_sweep: f64,
    },
    FullCircle {
        center: [f64; 2],
        radius: f64,
        clockwise: bool,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProfileEdge2 {
    pub entity_id: String,
    pub source_order: usize,
    pub kind: ProfileEdgeKind2,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProfileLoop2 {
    pub edges: Vec<ProfileEdge2>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProfileRegion2 {
    pub outer_loop: ProfileLoop2,
    pub holes: Vec<ProfileLoop2>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProfileRegionErrorKind {
    UnsupportedProfileRegion,
    OpenProfile,
    MultipleOuterRegions,
    InvalidHole,
    IntersectingProfile,
    AmbiguousCurveConnectivity,
    CurveTessellationFailed,
    TopologyInvalid,
    MeshInvalid,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProfileRegionError {
    pub kind: ProfileRegionErrorKind,
    pub message: String,
    pub reference_id: Option<String>,
}

impl ProfileRegionError {
    fn new(kind: ProfileRegionErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            reference_id: None,
        }
    }

    fn with_reference(mut self, reference_id: impl Into<String>) -> Self {
        self.reference_id = Some(reference_id.into());
        self
    }
}

impl std::fmt::Display for ProfileRegionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ProfileRegionError {}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ProfileMetrics2 {
    pub net_area: f64,
    pub outer_perimeter: f64,
    pub inner_perimeter: f64,
    pub total_perimeter: f64,
    pub bounds_min: [f64; 2],
    pub bounds_max: [f64; 2],
    pub loop_count: usize,
    pub hole_count: usize,
    pub analytic_edge_count: usize,
    pub line_edge_count: usize,
    pub arc_edge_count: usize,
    pub full_circle_count: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TessellationMetrics2 {
    pub chordal_tolerance_mm: f64,
    pub maximum_angular_step_radians: f64,
    pub tessellated_vertex_count: usize,
    pub triangle_count: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RegionSolidMetrics2 {
    pub volume: f64,
    pub surface_area: f64,
    pub bounding_box_min: [f64; 3],
    pub bounding_box_max: [f64; 3],
    pub cap_face_count: usize,
    pub side_face_count: usize,
    pub face_count: usize,
    pub boundary_euler_characteristic: i32,
    pub closed: bool,
    pub manifold: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProfileLoopRole2 {
    Outer,
    Hole(usize),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RegionSideSurface2 {
    Planar,
    PartialCylinder,
    FullCylinder,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RegionCapFace2 {
    pub z: f64,
    pub outward_normal_z: f64,
    pub outer_loop_entity_ids: Vec<String>,
    pub hole_loop_entity_ids: Vec<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RegionSideFace2 {
    pub source_entity_id: String,
    pub source_order: usize,
    pub loop_role: ProfileLoopRole2,
    pub surface: RegionSideSurface2,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RegionTopology2 {
    pub cap_faces: Vec<RegionCapFace2>,
    pub side_faces: Vec<RegionSideFace2>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ProfileRegionExtrusionOutput {
    pub region: ProfileRegion2,
    pub topology: RegionTopology2,
    pub mesh: RenderMesh,
    pub profile: ProfileMetrics2,
    pub tessellation: TessellationMetrics2,
    pub solid: RegionSolidMetrics2,
}

fn normalize_zero(value: f64) -> f64 {
    if value == 0.0 {
        0.0
    } else {
        value
    }
}

pub fn normalize_angle(angle: f64) -> Result<f64, ProfileRegionError> {
    if !angle.is_finite() {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::UnsupportedProfileRegion,
            "Curve angles must be finite.",
        ));
    }
    Ok(normalize_zero(angle.rem_euclid(TAU)))
}

fn positive_sweep(start: f64, end: f64) -> f64 {
    normalize_zero((end - start).rem_euclid(TAU))
}

fn point_on_circle(center: [f64; 2], radius: f64, angle: f64) -> [f64; 2] {
    let (sin, cos) = angle.sin_cos();
    [
        normalize_zero(center[0] + radius * cos),
        normalize_zero(center[1] + radius * sin),
    ]
}

fn lex_cmp(a: [f64; 2], b: [f64; 2]) -> Ordering {
    a[0].total_cmp(&b[0]).then_with(|| a[1].total_cmp(&b[1]))
}

fn edge_start(edge: &ProfileEdge2) -> [f64; 2] {
    match edge.kind {
        ProfileEdgeKind2::Line { start, .. } => start,
        ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle,
            ..
        } => point_on_circle(center, radius, start_angle),
        ProfileEdgeKind2::FullCircle { center, radius, .. } => [center[0] - radius, center[1]],
    }
}

fn edge_end(edge: &ProfileEdge2) -> [f64; 2] {
    match edge.kind {
        ProfileEdgeKind2::Line { end, .. } => end,
        ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle,
            signed_sweep,
        } => point_on_circle(center, radius, start_angle + signed_sweep),
        ProfileEdgeKind2::FullCircle { center, radius, .. } => [center[0] - radius, center[1]],
    }
}

fn reverse_edge(edge: &ProfileEdge2) -> ProfileEdge2 {
    let kind = match edge.kind {
        ProfileEdgeKind2::Line { start, end } => ProfileEdgeKind2::Line {
            start: end,
            end: start,
        },
        ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle,
            signed_sweep,
        } => ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle: normalize_zero((start_angle + signed_sweep).rem_euclid(TAU)),
            signed_sweep: -signed_sweep,
        },
        ProfileEdgeKind2::FullCircle {
            center,
            radius,
            clockwise,
        } => ProfileEdgeKind2::FullCircle {
            center,
            radius,
            clockwise: !clockwise,
        },
    };
    ProfileEdge2 {
        entity_id: edge.entity_id.clone(),
        source_order: edge.source_order,
        kind,
    }
}

fn reverse_loop(profile_loop: &mut ProfileLoop2) {
    profile_loop.edges = profile_loop.edges.iter().rev().map(reverse_edge).collect();
}

fn canonicalize_loop_start(profile_loop: &mut ProfileLoop2) {
    if profile_loop.edges.len() <= 1 {
        return;
    }
    let first = profile_loop
        .edges
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            lex_cmp(edge_start(a), edge_start(b))
                .then_with(|| a.source_order.cmp(&b.source_order))
                .then_with(|| a.entity_id.cmp(&b.entity_id))
        })
        .map(|(index, _)| index)
        .unwrap_or(0);
    profile_loop.edges.rotate_left(first);
}

fn edge_area(edge: &ProfileEdge2) -> f64 {
    match edge.kind {
        ProfileEdgeKind2::Line { start, end } => 0.5 * (start[0] * end[1] - end[0] * start[1]),
        ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle,
            signed_sweep,
        } => {
            let start = point_on_circle(center, radius, start_angle);
            let end = point_on_circle(center, radius, start_angle + signed_sweep);
            0.5 * (center[0] * (end[1] - start[1]) - center[1] * (end[0] - start[0])
                + radius * radius * signed_sweep)
        }
        ProfileEdgeKind2::FullCircle {
            radius, clockwise, ..
        } => {
            if clockwise {
                -PI * radius * radius
            } else {
                PI * radius * radius
            }
        }
    }
}

fn loop_area(profile_loop: &ProfileLoop2) -> f64 {
    profile_loop.edges.iter().map(edge_area).sum()
}

fn edge_perimeter(edge: &ProfileEdge2) -> f64 {
    match edge.kind {
        ProfileEdgeKind2::Line { start, end } => (end[0] - start[0]).hypot(end[1] - start[1]),
        ProfileEdgeKind2::CircularArc {
            radius,
            signed_sweep,
            ..
        } => radius * signed_sweep.abs(),
        ProfileEdgeKind2::FullCircle { radius, .. } => TAU * radius,
    }
}

fn curve_segment_count(
    radius: f64,
    sweep: f64,
    entity_id: &str,
) -> Result<usize, ProfileRegionError> {
    let chord_step = 2.0
        * (1.0 - CURVE_CHORDAL_TOLERANCE_MM / radius)
            .clamp(-1.0, 1.0)
            .acos();
    let step = chord_step.min(CURVE_MAX_ANGULAR_STEP_RADIANS);
    if !step.is_finite() || step <= 0.0 {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Curve tessellation could not derive a finite positive angular step.",
        ));
    }
    let requested = (sweep.abs() / step).ceil().max(1.0);
    if !requested.is_finite() || requested > MAX_TESSELLATION_SEGMENTS_PER_EDGE as f64 {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            format!(
                "Curve '{entity_id}' requests {requested:.0} tessellation segments; the deterministic per-edge limit is {MAX_TESSELLATION_SEGMENTS_PER_EDGE}."
            ),
        )
        .with_reference(entity_id));
    }
    Ok(requested as usize)
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct TessellationPlan2 {
    segment_counts: Vec<Vec<usize>>,
    boundary_vertex_count: usize,
    cap_triangle_count: usize,
    render_vertex_count: usize,
    render_triangle_count: usize,
}

fn checked_count_add(a: usize, b: usize) -> Result<usize, ProfileRegionError> {
    a.checked_add(b).ok_or_else(|| {
        ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Tessellation count addition overflowed the platform size.",
        )
    })
}

fn checked_count_mul(a: usize, b: usize) -> Result<usize, ProfileRegionError> {
    a.checked_mul(b).ok_or_else(|| {
        ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Tessellation count multiplication overflowed the platform size.",
        )
    })
}

fn enforce_count_limit(count: usize, limit: usize, label: &str) -> Result<(), ProfileRegionError> {
    if count > limit {
        Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            format!("Requested {label} count {count} exceeds the deterministic limit {limit}."),
        ))
    } else {
        Ok(())
    }
}

fn refined_curve_segment_count(
    base_count: usize,
    curve_refinement: usize,
    entity_id: &str,
) -> Result<usize, ProfileRegionError> {
    let refined = checked_count_mul(base_count, curve_refinement)?;
    if refined > MAX_TESSELLATION_SEGMENTS_PER_EDGE {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            format!(
                "Curve '{entity_id}' requires {refined} refined tessellation segments; the deterministic per-edge limit is {MAX_TESSELLATION_SEGMENTS_PER_EDGE}."
            ),
        )
        .with_reference(entity_id));
    }
    Ok(refined)
}

fn plan_region_tessellation(
    region: &ProfileRegion2,
    curve_refinement: usize,
) -> Result<TessellationPlan2, ProfileRegionError> {
    let loops = std::iter::once(&region.outer_loop).chain(&region.holes);
    let mut segment_counts = Vec::with_capacity(1 + region.holes.len());
    let mut boundary_vertex_count = 0usize;
    for profile_loop in loops {
        let mut loop_counts = Vec::with_capacity(profile_loop.edges.len());
        let mut loop_vertex_count = 0usize;
        for edge in &profile_loop.edges {
            let base_count = match edge.kind {
                ProfileEdgeKind2::Line { .. } => 1,
                ProfileEdgeKind2::CircularArc {
                    radius,
                    signed_sweep,
                    ..
                } => curve_segment_count(radius, signed_sweep, &edge.entity_id)?,
                ProfileEdgeKind2::FullCircle { radius, .. } => {
                    curve_segment_count(radius, TAU, &edge.entity_id)?
                }
            };
            let count = if matches!(edge.kind, ProfileEdgeKind2::Line { .. }) {
                base_count
            } else {
                refined_curve_segment_count(base_count, curve_refinement, &edge.entity_id)?
            };
            loop_vertex_count = checked_count_add(loop_vertex_count, count)?;
            boundary_vertex_count = checked_count_add(boundary_vertex_count, count)?;
            loop_counts.push(count);
        }
        if loop_vertex_count < 3 {
            return Err(ProfileRegionError::new(
                ProfileRegionErrorKind::CurveTessellationFailed,
                "A profile loop would tessellate to fewer than three vertices.",
            ));
        }
        segment_counts.push(loop_counts);
    }

    let hole_term = checked_count_mul(region.holes.len(), 2)?;
    let cap_triangle_count = checked_count_add(boundary_vertex_count, hole_term)?
        .checked_sub(2)
        .ok_or_else(|| {
            ProfileRegionError::new(
                ProfileRegionErrorKind::CurveTessellationFailed,
                "Tessellated cap triangle count underflowed.",
            )
        })?;
    let render_triangle_count = checked_count_add(
        checked_count_mul(cap_triangle_count, 2)?,
        checked_count_mul(boundary_vertex_count, 2)?,
    )?;
    let render_vertex_count = checked_count_add(
        checked_count_mul(cap_triangle_count, 6)?,
        checked_count_mul(boundary_vertex_count, 4)?,
    )?;
    enforce_count_limit(
        render_vertex_count,
        MAX_TESSELLATED_VERTICES_PER_BODY,
        "render vertex",
    )?;
    enforce_count_limit(
        render_triangle_count,
        MAX_TESSELLATED_TRIANGLES_PER_BODY,
        "render triangle",
    )?;
    Ok(TessellationPlan2 {
        segment_counts,
        boundary_vertex_count,
        cap_triangle_count,
        render_vertex_count,
        render_triangle_count,
    })
}

fn tessellate_loop(
    profile_loop: &ProfileLoop2,
    segment_counts: &[usize],
) -> Result<Vec<[f64; 2]>, ProfileRegionError> {
    let capacity = segment_counts
        .iter()
        .try_fold(0usize, |total, count| checked_count_add(total, *count))?;
    let mut points = Vec::with_capacity(capacity);
    for (edge, count) in profile_loop.edges.iter().zip(segment_counts) {
        match edge.kind {
            ProfileEdgeKind2::Line { start, .. } => points.push(start),
            ProfileEdgeKind2::CircularArc {
                center,
                radius,
                start_angle,
                signed_sweep,
            } => {
                for index in 0..*count {
                    points.push(point_on_circle(
                        center,
                        radius,
                        start_angle + signed_sweep * index as f64 / *count as f64,
                    ));
                }
            }
            ProfileEdgeKind2::FullCircle {
                center,
                radius,
                clockwise,
            } => {
                let sweep = if clockwise { -TAU } else { TAU };
                for index in 0..*count {
                    points.push(point_on_circle(
                        center,
                        radius,
                        PI + sweep * index as f64 / *count as f64,
                    ));
                }
            }
        }
    }
    if points.len() < 3 || points.iter().flatten().any(|value| !value.is_finite()) {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "A profile loop tessellated to fewer than three finite vertices.",
        ));
    }
    Ok(points)
}

fn cross(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn point_on_segment(point: [f64; 2], a: [f64; 2], b: [f64; 2]) -> bool {
    cross(a, b, point).abs() <= PROFILE_CONNECTIVITY_TOLERANCE_MM
        && point[0] >= a[0].min(b[0]) - PROFILE_CONNECTIVITY_TOLERANCE_MM
        && point[0] <= a[0].max(b[0]) + PROFILE_CONNECTIVITY_TOLERANCE_MM
        && point[1] >= a[1].min(b[1]) - PROFILE_CONNECTIVITY_TOLERANCE_MM
        && point[1] <= a[1].max(b[1]) + PROFILE_CONNECTIVITY_TOLERANCE_MM
}

fn point_in_polygon(point: [f64; 2], polygon: &[[f64; 2]]) -> bool {
    let mut inside = false;
    for index in 0..polygon.len() {
        let a = polygon[index];
        let b = polygon[(index + 1) % polygon.len()];
        if point_on_segment(point, a, b) {
            return false;
        }
        if (a[1] > point[1]) != (b[1] > point[1]) {
            let x = a[0] + (point[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1]);
            if x > point[0] {
                inside = !inside;
            }
        }
    }
    inside
}

fn tessellated_segments_intersect(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let ab_c = cross(a, b, c);
    let ab_d = cross(a, b, d);
    let cd_a = cross(c, d, a);
    let cd_b = cross(c, d, b);
    ((ab_c > PROFILE_CONNECTIVITY_TOLERANCE_MM && ab_d < -PROFILE_CONNECTIVITY_TOLERANCE_MM)
        || (ab_c < -PROFILE_CONNECTIVITY_TOLERANCE_MM && ab_d > PROFILE_CONNECTIVITY_TOLERANCE_MM))
        && ((cd_a > PROFILE_CONNECTIVITY_TOLERANCE_MM && cd_b < -PROFILE_CONNECTIVITY_TOLERANCE_MM)
            || (cd_a < -PROFILE_CONNECTIVITY_TOLERANCE_MM
                && cd_b > PROFILE_CONNECTIVITY_TOLERANCE_MM))
        || point_on_segment(c, a, b)
        || point_on_segment(d, a, b)
        || point_on_segment(a, c, d)
        || point_on_segment(b, c, d)
}

fn tessellated_polygons_intersect(polygons: &[Vec<[f64; 2]>]) -> bool {
    for (loop_index, polygon) in polygons.iter().enumerate() {
        for first in 0..polygon.len() {
            let first_next = (first + 1) % polygon.len();
            for second in (first + 1)..polygon.len() {
                let second_next = (second + 1) % polygon.len();
                if first_next == second || second_next == first {
                    continue;
                }
                if tessellated_segments_intersect(
                    polygon[first],
                    polygon[first_next],
                    polygon[second],
                    polygon[second_next],
                ) {
                    return true;
                }
            }
        }
        for other in polygons.iter().skip(loop_index + 1) {
            for first in 0..polygon.len() {
                for second in 0..other.len() {
                    if tessellated_segments_intersect(
                        polygon[first],
                        polygon[(first + 1) % polygon.len()],
                        other[second],
                        other[(second + 1) % other.len()],
                    ) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

#[derive(Clone, Debug, PartialEq)]
enum AnalyticIntersection2 {
    None,
    Points(Vec<[f64; 2]>),
    Overlap,
}

fn points_near(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) <= PROFILE_CONNECTIVITY_TOLERANCE_MM
}

fn push_unique_point(points: &mut Vec<[f64; 2]>, point: [f64; 2]) {
    if !points
        .iter()
        .any(|candidate| points_near(*candidate, point))
    {
        points.push(point);
    }
}

fn curve_contains_point(edge: &ProfileEdge2, point: [f64; 2]) -> bool {
    match edge.kind {
        ProfileEdgeKind2::Line { start, end } => point_on_segment(point, start, end),
        ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle,
            signed_sweep,
        } => {
            let radial_error = (point[0] - center[0]).hypot(point[1] - center[1]) - radius;
            radial_error.abs() <= PROFILE_CONNECTIVITY_TOLERANCE_MM
                && angle_on_sweep(
                    normalize_zero(
                        (point[1] - center[1])
                            .atan2(point[0] - center[0])
                            .rem_euclid(TAU),
                    ),
                    start_angle,
                    signed_sweep,
                )
        }
        ProfileEdgeKind2::FullCircle { center, radius, .. } => {
            ((point[0] - center[0]).hypot(point[1] - center[1]) - radius).abs()
                <= PROFILE_CONNECTIVITY_TOLERANCE_MM
        }
    }
}

fn line_line_intersection(
    a_start: [f64; 2],
    a_end: [f64; 2],
    b_start: [f64; 2],
    b_end: [f64; 2],
) -> AnalyticIntersection2 {
    let a_direction = [a_end[0] - a_start[0], a_end[1] - a_start[1]];
    let b_direction = [b_end[0] - b_start[0], b_end[1] - b_start[1]];
    let denominator = a_direction[0] * b_direction[1] - a_direction[1] * b_direction[0];
    let separation = [b_start[0] - a_start[0], b_start[1] - a_start[1]];
    let scale = a_direction[0]
        .hypot(a_direction[1])
        .max(b_direction[0].hypot(b_direction[1]));
    if denominator.abs() <= PROFILE_CONNECTIVITY_TOLERANCE_MM * scale {
        let line_distance = (separation[0] * a_direction[1] - separation[1] * a_direction[0]).abs()
            / a_direction[0].hypot(a_direction[1]);
        if line_distance > PROFILE_CONNECTIVITY_TOLERANCE_MM {
            return AnalyticIntersection2::None;
        }
        let use_x = a_direction[0].abs() >= a_direction[1].abs();
        let coordinate = |point: [f64; 2]| if use_x { point[0] } else { point[1] };
        let a_min = coordinate(a_start).min(coordinate(a_end));
        let a_max = coordinate(a_start).max(coordinate(a_end));
        let b_min = coordinate(b_start).min(coordinate(b_end));
        let b_max = coordinate(b_start).max(coordinate(b_end));
        let overlap_min = a_min.max(b_min);
        let overlap_max = a_max.min(b_max);
        if overlap_max < overlap_min - PROFILE_CONNECTIVITY_TOLERANCE_MM {
            return AnalyticIntersection2::None;
        }
        if overlap_max - overlap_min > PROFILE_CONNECTIVITY_TOLERANCE_MM {
            return AnalyticIntersection2::Overlap;
        }
        let mut points = Vec::new();
        for point in [a_start, a_end, b_start, b_end] {
            if point_on_segment(point, a_start, a_end) && point_on_segment(point, b_start, b_end) {
                push_unique_point(&mut points, point);
            }
        }
        return AnalyticIntersection2::Points(points);
    }
    let t = (separation[0] * b_direction[1] - separation[1] * b_direction[0]) / denominator;
    let u = (separation[0] * a_direction[1] - separation[1] * a_direction[0]) / denominator;
    let parameter_tolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM / scale.max(1.0);
    if t < -parameter_tolerance
        || t > 1.0 + parameter_tolerance
        || u < -parameter_tolerance
        || u > 1.0 + parameter_tolerance
    {
        AnalyticIntersection2::None
    } else {
        AnalyticIntersection2::Points(vec![[
            a_start[0] + t * a_direction[0],
            a_start[1] + t * a_direction[1],
        ]])
    }
}

fn circle_support(edge: &ProfileEdge2) -> Option<([f64; 2], f64)> {
    match edge.kind {
        ProfileEdgeKind2::CircularArc { center, radius, .. }
        | ProfileEdgeKind2::FullCircle { center, radius, .. } => Some((center, radius)),
        ProfileEdgeKind2::Line { .. } => None,
    }
}

fn line_curve_intersection(line: &ProfileEdge2, curve: &ProfileEdge2) -> AnalyticIntersection2 {
    let ProfileEdgeKind2::Line { start, end } = line.kind else {
        return AnalyticIntersection2::None;
    };
    let Some((center, radius)) = circle_support(curve) else {
        return AnalyticIntersection2::None;
    };
    let direction = [end[0] - start[0], end[1] - start[1]];
    let offset = [start[0] - center[0], start[1] - center[1]];
    let quadratic = direction[0] * direction[0] + direction[1] * direction[1];
    let linear = 2.0 * (offset[0] * direction[0] + offset[1] * direction[1]);
    let constant = offset[0] * offset[0] + offset[1] * offset[1] - radius * radius;
    let discriminant = linear * linear - 4.0 * quadratic * constant;
    let discriminant_tolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM * quadratic.max(1.0);
    if discriminant < -discriminant_tolerance {
        return AnalyticIntersection2::None;
    }
    let root = discriminant.max(0.0).sqrt();
    let mut points = Vec::new();
    for parameter in [
        (-linear - root) / (2.0 * quadratic),
        (-linear + root) / (2.0 * quadratic),
    ] {
        let parameter_tolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM / quadratic.sqrt().max(1.0);
        if parameter >= -parameter_tolerance && parameter <= 1.0 + parameter_tolerance {
            let point = [
                start[0] + parameter * direction[0],
                start[1] + parameter * direction[1],
            ];
            if curve_contains_point(curve, point) {
                push_unique_point(&mut points, point);
            }
        }
    }
    if points.is_empty() {
        AnalyticIntersection2::None
    } else {
        AnalyticIntersection2::Points(points)
    }
}

fn strict_arc_contains_angle(edge: &ProfileEdge2, angle: f64) -> bool {
    let ProfileEdgeKind2::CircularArc {
        radius,
        start_angle,
        signed_sweep,
        ..
    } = edge.kind
    else {
        return matches!(edge.kind, ProfileEdgeKind2::FullCircle { .. });
    };
    let angular_tolerance = PROFILE_CONNECTIVITY_TOLERANCE_MM / radius;
    let offset = if signed_sweep > 0.0 {
        (angle - start_angle).rem_euclid(TAU)
    } else {
        (start_angle - angle).rem_euclid(TAU)
    };
    offset > angular_tolerance && offset < signed_sweep.abs() - angular_tolerance
}

fn coincident_circle_intersection(a: &ProfileEdge2, b: &ProfileEdge2) -> AnalyticIntersection2 {
    if matches!(a.kind, ProfileEdgeKind2::FullCircle { .. })
        || matches!(b.kind, ProfileEdgeKind2::FullCircle { .. })
    {
        return AnalyticIntersection2::Overlap;
    }
    let mut points = Vec::new();
    for point in [edge_start(a), edge_end(a)] {
        if curve_contains_point(b, point) {
            push_unique_point(&mut points, point);
        }
    }
    for point in [edge_start(b), edge_end(b)] {
        if curve_contains_point(a, point) {
            push_unique_point(&mut points, point);
        }
    }
    let endpoint_angles = [
        match a.kind {
            ProfileEdgeKind2::CircularArc { start_angle, .. } => start_angle,
            _ => 0.0,
        },
        match a.kind {
            ProfileEdgeKind2::CircularArc {
                start_angle,
                signed_sweep,
                ..
            } => start_angle + signed_sweep,
            _ => 0.0,
        },
        match b.kind {
            ProfileEdgeKind2::CircularArc { start_angle, .. } => start_angle,
            _ => 0.0,
        },
        match b.kind {
            ProfileEdgeKind2::CircularArc {
                start_angle,
                signed_sweep,
                ..
            } => start_angle + signed_sweep,
            _ => 0.0,
        },
    ];
    if strict_arc_contains_angle(a, endpoint_angles[2])
        || strict_arc_contains_angle(a, endpoint_angles[3])
        || strict_arc_contains_angle(b, endpoint_angles[0])
        || strict_arc_contains_angle(b, endpoint_angles[1])
    {
        AnalyticIntersection2::Overlap
    } else if points.is_empty() {
        AnalyticIntersection2::None
    } else {
        AnalyticIntersection2::Points(points)
    }
}

fn curve_curve_intersection(a: &ProfileEdge2, b: &ProfileEdge2) -> AnalyticIntersection2 {
    let Some((a_center, a_radius)) = circle_support(a) else {
        return AnalyticIntersection2::None;
    };
    let Some((b_center, b_radius)) = circle_support(b) else {
        return AnalyticIntersection2::None;
    };
    let center_distance = (b_center[0] - a_center[0]).hypot(b_center[1] - a_center[1]);
    if center_distance <= PROFILE_CONNECTIVITY_TOLERANCE_MM {
        return if (a_radius - b_radius).abs() <= PROFILE_CONNECTIVITY_TOLERANCE_MM {
            coincident_circle_intersection(a, b)
        } else {
            AnalyticIntersection2::None
        };
    }
    if center_distance > a_radius + b_radius + PROFILE_CONNECTIVITY_TOLERANCE_MM
        || center_distance < (a_radius - b_radius).abs() - PROFILE_CONNECTIVITY_TOLERANCE_MM
    {
        return AnalyticIntersection2::None;
    }
    let along = (a_radius * a_radius - b_radius * b_radius + center_distance * center_distance)
        / (2.0 * center_distance);
    let height_squared = a_radius * a_radius - along * along;
    if height_squared < -PROFILE_CONNECTIVITY_TOLERANCE_MM {
        return AnalyticIntersection2::None;
    }
    let base = [
        a_center[0] + along * (b_center[0] - a_center[0]) / center_distance,
        a_center[1] + along * (b_center[1] - a_center[1]) / center_distance,
    ];
    let height = height_squared.max(0.0).sqrt();
    let perpendicular = [
        -(b_center[1] - a_center[1]) / center_distance,
        (b_center[0] - a_center[0]) / center_distance,
    ];
    let mut points = Vec::new();
    for sign in [-1.0, 1.0] {
        let point = [
            base[0] + sign * height * perpendicular[0],
            base[1] + sign * height * perpendicular[1],
        ];
        if curve_contains_point(a, point) && curve_contains_point(b, point) {
            push_unique_point(&mut points, point);
        }
    }
    if points.is_empty() {
        AnalyticIntersection2::None
    } else {
        AnalyticIntersection2::Points(points)
    }
}

fn analytic_intersection(a: &ProfileEdge2, b: &ProfileEdge2) -> AnalyticIntersection2 {
    match (&a.kind, &b.kind) {
        (
            ProfileEdgeKind2::Line {
                start: a_start,
                end: a_end,
            },
            ProfileEdgeKind2::Line {
                start: b_start,
                end: b_end,
            },
        ) => line_line_intersection(*a_start, *a_end, *b_start, *b_end),
        (ProfileEdgeKind2::Line { .. }, _) => line_curve_intersection(a, b),
        (_, ProfileEdgeKind2::Line { .. }) => line_curve_intersection(b, a),
        _ => curve_curve_intersection(a, b),
    }
}

fn permitted_adjacent_intersection(point: [f64; 2], a: &ProfileEdge2, b: &ProfileEdge2) -> bool {
    [edge_start(a), edge_end(a)]
        .into_iter()
        .any(|endpoint| points_near(endpoint, point))
        && [edge_start(b), edge_end(b)]
            .into_iter()
            .any(|endpoint| points_near(endpoint, point))
}

fn intersecting_error(a: &ProfileEdge2, b: &ProfileEdge2) -> ProfileRegionError {
    ProfileRegionError::new(
        ProfileRegionErrorKind::IntersectingProfile,
        format!(
            "Profile edges '{}' and '{}' touch, cross, or overlap outside one permitted loop connection.",
            a.entity_id, b.entity_id
        ),
    )
    .with_reference(&b.entity_id)
}

fn validate_analytic_intersections(loops: &[ProfileLoop2]) -> Result<(), ProfileRegionError> {
    for (loop_index, profile_loop) in loops.iter().enumerate() {
        for first in 0..profile_loop.edges.len() {
            for second in (first + 1)..profile_loop.edges.len() {
                let a = &profile_loop.edges[first];
                let b = &profile_loop.edges[second];
                let adjacent =
                    second == first + 1 || (first == 0 && second + 1 == profile_loop.edges.len());
                match analytic_intersection(a, b) {
                    AnalyticIntersection2::None => {}
                    AnalyticIntersection2::Overlap => return Err(intersecting_error(a, b)),
                    AnalyticIntersection2::Points(points) => {
                        let maximum_connections = if profile_loop.edges.len() == 2 { 2 } else { 1 };
                        if !adjacent
                            || points.len() > maximum_connections
                            || points
                                .iter()
                                .any(|point| !permitted_adjacent_intersection(*point, a, b))
                        {
                            return Err(intersecting_error(a, b));
                        }
                    }
                }
            }
        }
        for other_loop in loops.iter().skip(loop_index + 1) {
            for a in &profile_loop.edges {
                for b in &other_loop.edges {
                    if analytic_intersection(a, b) != AnalyticIntersection2::None {
                        return Err(intersecting_error(a, b));
                    }
                }
            }
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AnalyticContainment2 {
    Outside,
    Inside,
    Boundary,
}

fn ray_crosses_line(point: [f64; 2], start: [f64; 2], end: [f64; 2]) -> bool {
    if (start[1] > point[1]) == (end[1] > point[1]) {
        return false;
    }
    let x = start[0] + (point[1] - start[1]) * (end[0] - start[0]) / (end[1] - start[1]);
    x > point[0] + PROFILE_CONNECTIVITY_TOLERANCE_MM
}

fn sweep_offset(angle: f64, start: f64, signed_sweep: f64) -> f64 {
    if signed_sweep > 0.0 {
        (angle - start).rem_euclid(TAU)
    } else {
        (start - angle).rem_euclid(TAU)
    }
}

fn ray_curve_crossing_count(point: [f64; 2], edge: &ProfileEdge2) -> usize {
    let (center, radius, start_angle, signed_sweep) = match edge.kind {
        ProfileEdgeKind2::CircularArc {
            center,
            radius,
            start_angle,
            signed_sweep,
        } => (center, radius, start_angle, signed_sweep),
        ProfileEdgeKind2::FullCircle {
            center,
            radius,
            clockwise,
        } => (center, radius, PI, if clockwise { -TAU } else { TAU }),
        ProfileEdgeKind2::Line { .. } => return 0,
    };
    let normalized_y = (point[1] - center[1]) / radius;
    if !(-1.0..=1.0).contains(&normalized_y) {
        return 0;
    }
    let principal = normalized_y.clamp(-1.0, 1.0).asin();
    let mut candidates = Vec::with_capacity(2);
    for angle in [principal.rem_euclid(TAU), (PI - principal).rem_euclid(TAU)] {
        if !candidates.iter().any(|candidate: &f64| {
            (candidate - angle)
                .abs()
                .min(TAU - (candidate - angle).abs())
                <= PROFILE_COMPARISON_TOLERANCE
        }) {
            candidates.push(angle);
        }
    }
    let sweep_length = signed_sweep.abs();
    let angular_tolerance = PROFILE_COMPARISON_TOLERANCE / radius.max(1.0);
    candidates
        .into_iter()
        .filter(|angle| {
            let offset = sweep_offset(*angle, start_angle, signed_sweep);
            let on_half_open_sweep = offset < sweep_length
                && (sweep_length - offset > angular_tolerance || offset <= angular_tolerance);
            if !on_half_open_sweep {
                return false;
            }
            let x = center[0] + radius * angle.cos();
            let derivative_y = signed_sweep.signum() * radius * angle.cos();
            x > point[0] + PROFILE_CONNECTIVITY_TOLERANCE_MM
                && derivative_y.abs() > PROFILE_COMPARISON_TOLERANCE
        })
        .count()
}

fn analytic_loop_containment(point: [f64; 2], profile_loop: &ProfileLoop2) -> AnalyticContainment2 {
    if let [ProfileEdge2 {
        kind: ProfileEdgeKind2::FullCircle { center, radius, .. },
        ..
    }] = profile_loop.edges.as_slice()
    {
        let radial_delta = (point[0] - center[0]).hypot(point[1] - center[1]) - radius;
        return if radial_delta.abs() <= PROFILE_CONNECTIVITY_TOLERANCE_MM {
            AnalyticContainment2::Boundary
        } else if radial_delta < 0.0 {
            AnalyticContainment2::Inside
        } else {
            AnalyticContainment2::Outside
        };
    }
    if profile_loop
        .edges
        .iter()
        .any(|edge| curve_contains_point(edge, point))
    {
        return AnalyticContainment2::Boundary;
    }
    let crossings = profile_loop
        .edges
        .iter()
        .map(|edge| match edge.kind {
            ProfileEdgeKind2::Line { start, end } => {
                usize::from(ray_crosses_line(point, start, end))
            }
            _ => ray_curve_crossing_count(point, edge),
        })
        .sum::<usize>();
    if crossings % 2 == 1 {
        AnalyticContainment2::Inside
    } else {
        AnalyticContainment2::Outside
    }
}

fn finite_point(point: [f64; 2]) -> bool {
    point.into_iter().all(f64::is_finite)
}

fn source_to_edge(source: &ProfileSourceEdge2) -> Result<ProfileEdge2, ProfileRegionError> {
    match source {
        ProfileSourceEdge2::Line {
            entity_id,
            source_order,
            start,
            end,
        } => {
            if !finite_point(*start)
                || !finite_point(*end)
                || (end[0] - start[0]).hypot(end[1] - start[1]) <= PROFILE_COMPARISON_TOLERANCE
            {
                return Err(ProfileRegionError::new(
                    ProfileRegionErrorKind::UnsupportedProfileRegion,
                    "Line profile edges must have finite, distinct endpoints.",
                )
                .with_reference(entity_id));
            }
            Ok(ProfileEdge2 {
                entity_id: entity_id.clone(),
                source_order: *source_order,
                kind: ProfileEdgeKind2::Line {
                    start: *start,
                    end: *end,
                },
            })
        }
        ProfileSourceEdge2::CircularArc {
            entity_id,
            source_order,
            center,
            radius,
            start_angle,
            end_angle,
        } => {
            if !finite_point(*center) || !radius.is_finite() || *radius <= 0.0 {
                return Err(ProfileRegionError::new(
                    ProfileRegionErrorKind::UnsupportedProfileRegion,
                    "Circular-arc profile edges require a finite center and positive finite radius.",
                ).with_reference(entity_id));
            }
            let start = normalize_angle(*start_angle)?;
            let end = normalize_angle(*end_angle)?;
            let sweep = positive_sweep(start, end);
            if sweep <= PROFILE_COMPARISON_TOLERANCE || TAU - sweep <= PROFILE_COMPARISON_TOLERANCE
            {
                return Err(ProfileRegionError::new(
                    ProfileRegionErrorKind::UnsupportedProfileRegion,
                    "A document arc with equivalent start and end angles is a zero-sweep arc, not a full circle.",
                ).with_reference(entity_id));
            }
            Ok(ProfileEdge2 {
                entity_id: entity_id.clone(),
                source_order: *source_order,
                kind: ProfileEdgeKind2::CircularArc {
                    center: *center,
                    radius: *radius,
                    start_angle: start,
                    signed_sweep: sweep,
                },
            })
        }
        ProfileSourceEdge2::FullCircle {
            entity_id,
            source_order,
            center,
            radius,
        } => {
            if !finite_point(*center) || !radius.is_finite() || *radius <= 0.0 {
                return Err(ProfileRegionError::new(
                    ProfileRegionErrorKind::UnsupportedProfileRegion,
                    "Full-circle profile edges require a finite center and positive finite radius.",
                )
                .with_reference(entity_id));
            }
            Ok(ProfileEdge2 {
                entity_id: entity_id.clone(),
                source_order: *source_order,
                kind: ProfileEdgeKind2::FullCircle {
                    center: *center,
                    radius: *radius,
                    clockwise: false,
                },
            })
        }
    }
}

pub fn assemble_profile_region(
    sources: &[ProfileSourceEdge2],
) -> Result<ProfileRegion2, ProfileRegionError> {
    if sources.is_empty() {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::OpenProfile,
            "The sketch contains no profile edges.",
        ));
    }
    let mut open_edges = Vec::new();
    let mut loops = Vec::new();
    let mut ids = BTreeSet::new();
    for source in sources {
        let edge = source_to_edge(source)?;
        if !ids.insert(edge.entity_id.clone()) {
            return Err(ProfileRegionError::new(
                ProfileRegionErrorKind::UnsupportedProfileRegion,
                "The profile repeats a source entity ID.",
            )
            .with_reference(&edge.entity_id));
        }
        if matches!(edge.kind, ProfileEdgeKind2::FullCircle { .. }) {
            loops.push(ProfileLoop2 { edges: vec![edge] });
        } else {
            open_edges.push(edge);
        }
    }

    if !open_edges.is_empty() {
        let endpoints: Vec<[f64; 2]> = open_edges
            .iter()
            .flat_map(|edge| [edge_start(edge), edge_end(edge)])
            .collect();
        let mut matches = vec![None; endpoints.len()];
        for index in 0..endpoints.len() {
            let candidates: Vec<usize> = endpoints
                .iter()
                .enumerate()
                .filter_map(|(other, point)| {
                    (other != index
                        && other / 2 != index / 2
                        && (point[0] - endpoints[index][0]).hypot(point[1] - endpoints[index][1])
                            <= PROFILE_CONNECTIVITY_TOLERANCE_MM)
                        .then_some(other)
                })
                .collect();
            match candidates.as_slice() {
                [] => return Err(ProfileRegionError::new(ProfileRegionErrorKind::OpenProfile, "A derived profile endpoint has no connecting edge.").with_reference(&open_edges[index / 2].entity_id)),
                [only] => matches[index] = Some(*only),
                _ => return Err(ProfileRegionError::new(ProfileRegionErrorKind::AmbiguousCurveConnectivity, "A derived profile endpoint connects to more than one edge within the fixed tolerance.").with_reference(&open_edges[index / 2].entity_id)),
            }
        }
        if matches
            .iter()
            .enumerate()
            .any(|(index, other)| matches[other.unwrap()] != Some(index))
        {
            return Err(ProfileRegionError::new(
                ProfileRegionErrorKind::AmbiguousCurveConnectivity,
                "Profile endpoint matching is not reciprocal.",
            ));
        }

        let mut visited = vec![false; open_edges.len()];
        while let Some(start_edge) = visited.iter().position(|value| !*value) {
            let a = endpoints[start_edge * 2];
            let b = endpoints[start_edge * 2 + 1];
            let mut current_edge = start_edge;
            let mut reversed = lex_cmp(b, a) == Ordering::Less;
            let mut assembled = Vec::new();
            loop {
                if visited[current_edge] {
                    if current_edge == start_edge {
                        break;
                    }
                    return Err(ProfileRegionError::new(
                        ProfileRegionErrorKind::AmbiguousCurveConnectivity,
                        "Profile traversal reached a repeated non-start edge.",
                    ));
                }
                visited[current_edge] = true;
                let edge = if reversed {
                    reverse_edge(&open_edges[current_edge])
                } else {
                    open_edges[current_edge].clone()
                };
                assembled.push(edge);
                let exit_endpoint = current_edge * 2 + usize::from(!reversed);
                let entering_endpoint = matches[exit_endpoint].expect("preflight endpoint match");
                current_edge = entering_endpoint / 2;
                reversed = entering_endpoint % 2 == 1;
            }
            loops.push(ProfileLoop2 { edges: assembled });
        }
    }

    validate_analytic_intersections(&loops)?;
    let mut depths = vec![0usize; loops.len()];
    for index in 0..loops.len() {
        let sample = edge_start(&loops[index].edges[0]);
        let mut container_ids = Vec::new();
        for (other, profile_loop) in loops.iter().enumerate() {
            if other == index {
                continue;
            }
            match analytic_loop_containment(sample, profile_loop) {
                AnalyticContainment2::Outside => {}
                AnalyticContainment2::Inside => {
                    depths[index] = checked_count_add(depths[index], 1)?;
                    container_ids.push(profile_loop.edges[0].entity_id.clone());
                }
                AnalyticContainment2::Boundary => {
                    return Err(intersecting_error(
                        &loops[index].edges[0],
                        &profile_loop.edges[0],
                    ));
                }
            }
        }
        if depths[index] > 1 {
            return Err(ProfileRegionError::new(
                ProfileRegionErrorKind::InvalidHole,
                format!(
                    "Profile loop containing '{}' has analytic depth {} inside {:?}; nested islands beyond one outer loop plus first-level holes are unsupported.",
                    loops[index].edges[0].entity_id, depths[index], container_ids
                ),
            )
            .with_reference(&loops[index].edges[0].entity_id));
        }
    }
    let outer_indices: Vec<usize> = depths
        .iter()
        .enumerate()
        .filter_map(|(index, depth)| (*depth == 0).then_some(index))
        .collect();
    if outer_indices.len() != 1 {
        return Err(ProfileRegionError::new(ProfileRegionErrorKind::MultipleOuterRegions, "Exactly one outer profile region is required; disconnected outer regions are unsupported."));
    }
    let outer_index = outer_indices[0];
    if depths
        .iter()
        .enumerate()
        .any(|(index, depth)| index != outer_index && *depth != 1)
    {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::InvalidHole,
            "Every non-outer loop must be a first-level hole.",
        ));
    }
    let mut outer_loop = loops[outer_index].clone();
    if loop_area(&outer_loop) < 0.0 {
        reverse_loop(&mut outer_loop);
    }
    canonicalize_loop_start(&mut outer_loop);
    let mut holes: Vec<ProfileLoop2> = loops
        .into_iter()
        .enumerate()
        .filter_map(|(index, mut profile_loop)| {
            if index == outer_index {
                return None;
            }
            if loop_area(&profile_loop) > 0.0 {
                reverse_loop(&mut profile_loop);
            }
            canonicalize_loop_start(&mut profile_loop);
            Some(profile_loop)
        })
        .collect();
    holes.sort_by(|a, b| {
        lex_cmp(edge_start(&a.edges[0]), edge_start(&b.edges[0]))
            .then_with(|| a.edges[0].entity_id.cmp(&b.edges[0].entity_id))
    });
    Ok(ProfileRegion2 { outer_loop, holes })
}

fn angle_on_sweep(angle: f64, start: f64, sweep: f64) -> bool {
    if sweep > 0.0 {
        (angle - start).rem_euclid(TAU) <= sweep + PROFILE_COMPARISON_TOLERANCE
    } else {
        (start - angle).rem_euclid(TAU) <= -sweep + PROFILE_COMPARISON_TOLERANCE
    }
}

fn include_point(min: &mut [f64; 2], max: &mut [f64; 2], point: [f64; 2]) {
    min[0] = min[0].min(point[0]);
    min[1] = min[1].min(point[1]);
    max[0] = max[0].max(point[0]);
    max[1] = max[1].max(point[1]);
}

pub fn profile_metrics(region: &ProfileRegion2) -> Result<ProfileMetrics2, ProfileRegionError> {
    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    let mut line_edge_count = 0;
    let mut arc_edge_count = 0;
    let mut full_circle_count = 0;
    for profile_loop in std::iter::once(&region.outer_loop).chain(&region.holes) {
        for edge in &profile_loop.edges {
            match edge.kind {
                ProfileEdgeKind2::Line { start, end } => {
                    line_edge_count += 1;
                    include_point(&mut min, &mut max, start);
                    include_point(&mut min, &mut max, end);
                }
                ProfileEdgeKind2::CircularArc {
                    center,
                    radius,
                    start_angle,
                    signed_sweep,
                } => {
                    arc_edge_count += 1;
                    include_point(&mut min, &mut max, edge_start(edge));
                    include_point(&mut min, &mut max, edge_end(edge));
                    for angle in [0.0, PI / 2.0, PI, 3.0 * PI / 2.0] {
                        if angle_on_sweep(angle, start_angle, signed_sweep) {
                            include_point(
                                &mut min,
                                &mut max,
                                point_on_circle(center, radius, angle),
                            );
                        }
                    }
                }
                ProfileEdgeKind2::FullCircle { center, radius, .. } => {
                    full_circle_count += 1;
                    include_point(&mut min, &mut max, [center[0] - radius, center[1] - radius]);
                    include_point(&mut min, &mut max, [center[0] + radius, center[1] + radius]);
                }
            }
        }
    }
    let outer_area = loop_area(&region.outer_loop).abs();
    let hole_area: f64 = region
        .holes
        .iter()
        .map(|profile_loop| loop_area(profile_loop).abs())
        .sum();
    let net_area = outer_area - hole_area;
    if !net_area.is_finite() || net_area <= PROFILE_COMPARISON_TOLERANCE {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::InvalidHole,
            "Hole area must remain strictly smaller than the outer-loop area.",
        ));
    }
    let outer_perimeter: f64 = region.outer_loop.edges.iter().map(edge_perimeter).sum();
    let inner_perimeter: f64 = region
        .holes
        .iter()
        .flat_map(|profile_loop| &profile_loop.edges)
        .map(edge_perimeter)
        .sum();
    let analytic_edge_count = line_edge_count + arc_edge_count + full_circle_count;
    let metrics = ProfileMetrics2 {
        net_area,
        outer_perimeter,
        inner_perimeter,
        total_perimeter: outer_perimeter + inner_perimeter,
        bounds_min: min,
        bounds_max: max,
        loop_count: 1 + region.holes.len(),
        hole_count: region.holes.len(),
        analytic_edge_count,
        line_edge_count,
        arc_edge_count,
        full_circle_count,
    };
    if [
        metrics.net_area,
        metrics.outer_perimeter,
        metrics.inner_perimeter,
        metrics.total_perimeter,
    ]
    .into_iter()
    .chain(metrics.bounds_min)
    .chain(metrics.bounds_max)
    .any(|value| !value.is_finite())
    {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::UnsupportedProfileRegion,
            "Analytic profile metrics must remain finite.",
        ));
    }
    Ok(metrics)
}

type TriangulatedRegion2 = (Vec<[f64; 2]>, Vec<[usize; 3]>);

fn triangulate_region(
    polygons: &[Vec<[f64; 2]>],
    expected_point_count: usize,
    expected_cap_triangle_count: usize,
) -> Result<TriangulatedRegion2, ProfileRegionError> {
    let mut points = Vec::with_capacity(expected_point_count);
    for polygon in polygons {
        points.extend_from_slice(polygon);
    }
    let mut triangulation = ConstrainedDelaunayTriangulation::<Point2<f64>>::new();
    for polygon in polygons {
        triangulation
            .add_constraint_edges(
                polygon.iter().map(|point| Point2::new(point[0], point[1])),
                true,
            )
            .map_err(|error| {
                ProfileRegionError::new(
                    ProfileRegionErrorKind::CurveTessellationFailed,
                    format!("Constrained triangulation insertion failed: {error}"),
                )
            })?;
    }
    let index_by_point: BTreeMap<(u64, u64), usize> = points
        .iter()
        .enumerate()
        .map(|(index, point)| ((point[0].to_bits(), point[1].to_bits()), index))
        .collect();
    let mut triangles = Vec::with_capacity(expected_cap_triangle_count);
    for face in triangulation.inner_faces() {
        let vertices = face.vertices();
        let positions = vertices.map(|vertex| [vertex.position().x, vertex.position().y]);
        let centroid = [
            (positions[0][0] + positions[1][0] + positions[2][0]) / 3.0,
            (positions[0][1] + positions[1][1] + positions[2][1]) / 3.0,
        ];
        if !point_in_polygon(centroid, &polygons[0])
            || polygons
                .iter()
                .skip(1)
                .any(|hole| point_in_polygon(centroid, hole))
        {
            continue;
        }
        let mut triangle = [0usize; 3];
        for index in 0..3 {
            triangle[index] = *index_by_point
                .get(&(positions[index][0].to_bits(), positions[index][1].to_bits()))
                .ok_or_else(|| {
                    ProfileRegionError::new(
                        ProfileRegionErrorKind::CurveTessellationFailed,
                        "Triangulation emitted an unknown vertex.",
                    )
                })?;
        }
        if cross(
            points[triangle[0]],
            points[triangle[1]],
            points[triangle[2]],
        ) < 0.0
        {
            triangle.swap(1, 2);
        }
        let min_position = (0..3).min_by_key(|index| triangle[*index]).unwrap_or(0);
        triangle.rotate_left(min_position);
        triangles.push(triangle);
    }
    triangles.sort_unstable();
    if triangles.is_empty() {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Profile cap triangulation produced no triangles.",
        ));
    }
    if triangles.len() != expected_cap_triangle_count {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            format!(
                "Cap triangulation emitted {} triangles; the checked planar-region count is {expected_cap_triangle_count}.",
                triangles.len()
            ),
        ));
    }
    let expected_area = {
        let polygon_area = |polygon: &[[f64; 2]]| {
            polygon
                .iter()
                .zip(polygon.iter().cycle().skip(1))
                .take(polygon.len())
                .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
                .sum::<f64>()
                .abs()
                * 0.5
        };
        polygon_area(&polygons[0])
            - polygons
                .iter()
                .skip(1)
                .map(|hole| polygon_area(hole))
                .sum::<f64>()
    };
    let triangle_area: f64 = triangles
        .iter()
        .map(|triangle| {
            cross(
                points[triangle[0]],
                points[triangle[1]],
                points[triangle[2]],
            ) * 0.5
        })
        .sum();
    if (triangle_area - expected_area).abs()
        > PROFILE_COMPARISON_TOLERANCE.max(expected_area * 1.0e-10)
    {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Cap triangulation area does not match the tessellated region.",
        ));
    }
    Ok((points, triangles))
}

fn append_vertex(
    mesh: &mut RenderMesh,
    position: [f64; 3],
    normal: [f64; 3],
) -> Result<u32, ProfileRegionError> {
    let index = u32::try_from(mesh.positions.len() / 3).map_err(|_| {
        ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Render vertex index exceeds the protocol u32 range.",
        )
    })?;
    mesh.positions.extend(position);
    mesh.normals.extend(normal);
    Ok(index)
}

fn build_region_mesh(
    polygons: &[Vec<[f64; 2]>],
    points: &[[f64; 2]],
    triangles: &[[usize; 3]],
    distance: f64,
    plan: &TessellationPlan2,
) -> Result<RenderMesh, ProfileRegionError> {
    let position_scalar_count = checked_count_mul(plan.render_vertex_count, 3)?;
    let index_count = checked_count_mul(plan.render_triangle_count, 3)?;
    let mut mesh = RenderMesh {
        positions: Vec::with_capacity(position_scalar_count),
        normals: Vec::with_capacity(position_scalar_count),
        indices: Vec::with_capacity(index_count),
        boundary_edge_count: 0,
        manifold: false,
    };
    for triangle in triangles {
        let a = points[triangle[0]];
        let b = points[triangle[1]];
        let c = points[triangle[2]];
        let bottom = [
            append_vertex(&mut mesh, [a[0], a[1], 0.0], [0.0, 0.0, -1.0])?,
            append_vertex(&mut mesh, [b[0], b[1], 0.0], [0.0, 0.0, -1.0])?,
            append_vertex(&mut mesh, [c[0], c[1], 0.0], [0.0, 0.0, -1.0])?,
        ];
        mesh.indices.extend([bottom[0], bottom[2], bottom[1]]);
        let top = [
            append_vertex(&mut mesh, [a[0], a[1], distance], [0.0, 0.0, 1.0])?,
            append_vertex(&mut mesh, [b[0], b[1], distance], [0.0, 0.0, 1.0])?,
            append_vertex(&mut mesh, [c[0], c[1], distance], [0.0, 0.0, 1.0])?,
        ];
        mesh.indices.extend(top);
    }
    for polygon in polygons {
        for index in 0..polygon.len() {
            let a = polygon[index];
            let b = polygon[(index + 1) % polygon.len()];
            let length = (b[0] - a[0]).hypot(b[1] - a[1]);
            if length <= PROFILE_COMPARISON_TOLERANCE {
                return Err(ProfileRegionError::new(
                    ProfileRegionErrorKind::CurveTessellationFailed,
                    "Tessellation emitted a zero-length side segment.",
                ));
            }
            let normal = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length, 0.0];
            let vertices = [
                append_vertex(&mut mesh, [a[0], a[1], 0.0], normal)?,
                append_vertex(&mut mesh, [b[0], b[1], 0.0], normal)?,
                append_vertex(&mut mesh, [b[0], b[1], distance], normal)?,
                append_vertex(&mut mesh, [a[0], a[1], distance], normal)?,
            ];
            mesh.indices.extend([
                vertices[0],
                vertices[1],
                vertices[2],
                vertices[0],
                vertices[2],
                vertices[3],
            ]);
        }
    }
    let position_key = |position: [f64; 3]| {
        position.map(|coordinate| {
            if coordinate == 0.0 {
                0.0f64.to_bits()
            } else {
                coordinate.to_bits()
            }
        })
    };
    let mut incidences: BTreeMap<([u64; 3], [u64; 3]), usize> = BTreeMap::new();
    for triangle in mesh.indices.chunks_exact(3) {
        for (first, second) in [(0, 1), (1, 2), (2, 0)] {
            let read = |index: u32| {
                let offset = usize::try_from(index)
                    .expect("u32 render indices fit the platform usize range")
                    * 3;
                position_key([
                    mesh.positions[offset],
                    mesh.positions[offset + 1],
                    mesh.positions[offset + 2],
                ])
            };
            let a = read(triangle[first]);
            let b = read(triangle[second]);
            let key = if a < b { (a, b) } else { (b, a) };
            *incidences.entry(key).or_default() += 1;
        }
    }
    mesh.boundary_edge_count = incidences.values().filter(|count| **count == 1).count();
    mesh.manifold = incidences.values().all(|count| *count == 2);
    if mesh.positions.len() / 3 != plan.render_vertex_count
        || mesh.indices.len() / 3 != plan.render_triangle_count
    {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Derived render mesh counts differ from the checked pre-allocation plan.",
        ));
    }
    validate_render_mesh(&mesh).map_err(|error| {
        ProfileRegionError::new(ProfileRegionErrorKind::MeshInvalid, error.to_string())
    })?;
    Ok(mesh)
}

fn region_topology(region: &ProfileRegion2, distance: f64) -> RegionTopology2 {
    let outer_loop_entity_ids = region
        .outer_loop
        .edges
        .iter()
        .map(|edge| edge.entity_id.clone())
        .collect::<Vec<_>>();
    let hole_loop_entity_ids = region
        .holes
        .iter()
        .map(|profile_loop| {
            profile_loop
                .edges
                .iter()
                .map(|edge| edge.entity_id.clone())
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let cap = |z, outward_normal_z| RegionCapFace2 {
        z,
        outward_normal_z,
        outer_loop_entity_ids: outer_loop_entity_ids.clone(),
        hole_loop_entity_ids: hole_loop_entity_ids.clone(),
    };
    let side_faces = std::iter::once((&region.outer_loop, ProfileLoopRole2::Outer))
        .chain(
            region
                .holes
                .iter()
                .enumerate()
                .map(|(index, profile_loop)| (profile_loop, ProfileLoopRole2::Hole(index))),
        )
        .flat_map(|(profile_loop, loop_role)| {
            profile_loop.edges.iter().map(move |edge| RegionSideFace2 {
                source_entity_id: edge.entity_id.clone(),
                source_order: edge.source_order,
                loop_role,
                surface: match edge.kind {
                    ProfileEdgeKind2::Line { .. } => RegionSideSurface2::Planar,
                    ProfileEdgeKind2::CircularArc { .. } => RegionSideSurface2::PartialCylinder,
                    ProfileEdgeKind2::FullCircle { .. } => RegionSideSurface2::FullCylinder,
                },
            })
        })
        .collect();
    RegionTopology2 {
        cap_faces: vec![cap(0.0, -1.0), cap(distance, 1.0)],
        side_faces,
    }
}

fn validate_mesh_against_analytic_authority(
    mesh: &RenderMesh,
    profile: &ProfileMetrics2,
    distance: f64,
) -> Result<(), ProfileRegionError> {
    let point = |index: u32| {
        let offset =
            usize::try_from(index).expect("u32 render indices fit the platform usize range") * 3;
        [
            mesh.positions[offset],
            mesh.positions[offset + 1],
            mesh.positions[offset + 2],
        ]
    };
    let signed_volume = mesh
        .indices
        .chunks_exact(3)
        .map(|triangle| {
            let a = point(triangle[0]);
            let b = point(triangle[1]);
            let c = point(triangle[2]);
            (a[0] * (b[1] * c[2] - b[2] * c[1])
                + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum::<f64>();
    let analytic_volume = profile.net_area * distance;
    let maximum_volume_deviation = (CURVE_CHORDAL_TOLERANCE_MM * profile.total_perimeter
        + PROFILE_COMPARISON_TOLERANCE)
        * distance;
    if !signed_volume.is_finite()
        || signed_volume <= PROFILE_COMPARISON_TOLERANCE
        || (signed_volume - analytic_volume).abs() > maximum_volume_deviation
    {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::MeshInvalid,
            "Derived mesh volume is inconsistent with analytic profile authority.",
        ));
    }

    let mut mesh_min = [f64::INFINITY; 3];
    let mut mesh_max = [f64::NEG_INFINITY; 3];
    for position in mesh.positions.chunks_exact(3) {
        for axis in 0..3 {
            mesh_min[axis] = mesh_min[axis].min(position[axis]);
            mesh_max[axis] = mesh_max[axis].max(position[axis]);
        }
    }
    let analytic_min = [profile.bounds_min[0], profile.bounds_min[1], 0.0];
    let analytic_max = [profile.bounds_max[0], profile.bounds_max[1], distance];
    for axis in 0..3 {
        let allowed_shortfall = if axis == 2 {
            PROFILE_COMPARISON_TOLERANCE
        } else {
            CURVE_CHORDAL_TOLERANCE_MM + PROFILE_COMPARISON_TOLERANCE
        };
        if mesh_min[axis] < analytic_min[axis] - PROFILE_COMPARISON_TOLERANCE
            || mesh_max[axis] > analytic_max[axis] + PROFILE_COMPARISON_TOLERANCE
            || mesh_min[axis] - analytic_min[axis] > allowed_shortfall
            || analytic_max[axis] - mesh_max[axis] > allowed_shortfall
        {
            return Err(ProfileRegionError::new(
                ProfileRegionErrorKind::MeshInvalid,
                "Derived mesh bounds are inconsistent with analytic profile authority.",
            ));
        }
    }
    Ok(())
}

pub fn extrude_profile_region(
    region: &ProfileRegion2,
    distance: f64,
) -> Result<ProfileRegionExtrusionOutput, ProfileRegionError> {
    if !distance.is_finite() || distance <= 0.0 {
        return Err(ProfileRegionError::new(
            ProfileRegionErrorKind::UnsupportedProfileRegion,
            "Extrusion distance must be finite and greater than zero.",
        ));
    }
    let profile = profile_metrics(region)?;
    let mut curve_refinement = 1usize;
    let (plan, polygons) = loop {
        let plan = plan_region_tessellation(region, curve_refinement)?;
        let mut polygons = Vec::with_capacity(1 + region.holes.len());
        polygons.push(tessellate_loop(
            &region.outer_loop,
            &plan.segment_counts[0],
        )?);
        for (index, hole) in region.holes.iter().enumerate() {
            polygons.push(tessellate_loop(hole, &plan.segment_counts[index + 1])?);
        }
        if !tessellated_polygons_intersect(&polygons) {
            break (plan, polygons);
        }
        curve_refinement = checked_count_mul(curve_refinement, 2)?;
    };
    let (points, triangles) = triangulate_region(
        &polygons,
        plan.boundary_vertex_count,
        plan.cap_triangle_count,
    )?;
    let mesh = build_region_mesh(&polygons, &points, &triangles, distance, &plan)?;
    validate_mesh_against_analytic_authority(&mesh, &profile, distance)?;
    let topology = region_topology(region, distance);
    let tessellated_vertex_count = plan.boundary_vertex_count;
    let hole_count = i32::try_from(region.holes.len()).map_err(|_| {
        ProfileRegionError::new(
            ProfileRegionErrorKind::CurveTessellationFailed,
            "Hole count exceeds the solid-topology i32 range.",
        )
    })?;
    let solid = RegionSolidMetrics2 {
        volume: profile.net_area * distance,
        surface_area: 2.0 * profile.net_area + profile.total_perimeter * distance,
        bounding_box_min: [profile.bounds_min[0], profile.bounds_min[1], 0.0],
        bounding_box_max: [profile.bounds_max[0], profile.bounds_max[1], distance],
        cap_face_count: 2,
        side_face_count: topology.side_faces.len(),
        face_count: topology.cap_faces.len() + topology.side_faces.len(),
        boundary_euler_characteristic: 2 - 2 * hole_count,
        closed: true,
        manifold: true,
    };
    Ok(ProfileRegionExtrusionOutput {
        region: region.clone(),
        topology,
        mesh,
        profile,
        tessellation: TessellationMetrics2 {
            chordal_tolerance_mm: CURVE_CHORDAL_TOLERANCE_MM,
            maximum_angular_step_radians: CURVE_MAX_ANGULAR_STEP_RADIANS,
            tessellated_vertex_count,
            triangle_count: plan.render_triangle_count,
        },
        solid,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn circle(id: &str, order: usize, center: [f64; 2], radius: f64) -> ProfileSourceEdge2 {
        ProfileSourceEdge2::FullCircle {
            entity_id: id.to_owned(),
            source_order: order,
            center,
            radius,
        }
    }

    #[test]
    fn normalizes_angles_and_rejects_zero_sweep_arcs() {
        assert_eq!(normalize_angle(-0.0).unwrap().to_bits(), 0.0f64.to_bits());
        assert!((normalize_angle(-PI).unwrap() - PI).abs() < 1.0e-12);
        let error = assemble_profile_region(&[ProfileSourceEdge2::CircularArc {
            entity_id: "arc".into(),
            source_order: 0,
            center: [0.0, 0.0],
            radius: 1.0,
            start_angle: 0.0,
            end_angle: TAU,
        }])
        .unwrap_err();
        assert_eq!(error.kind, ProfileRegionErrorKind::UnsupportedProfileRegion);
        assert_eq!(error.reference_id.as_deref(), Some("arc"));
    }

    #[test]
    fn cylinder_metrics_are_analytic_and_mesh_is_closed() {
        let region = assemble_profile_region(&[circle("circle", 0, [8.0, 0.0], 2.0)]).unwrap();
        let output = extrude_profile_region(&region, 3.0).unwrap();
        assert!((output.profile.net_area - 4.0 * PI).abs() < 1.0e-12);
        assert!((output.solid.volume - 12.0 * PI).abs() < 1.0e-12);
        assert!((output.solid.surface_area - 20.0 * PI).abs() < 1.0e-12);
        assert_eq!(output.solid.bounding_box_min, [6.0, -2.0, 0.0]);
        assert_eq!(output.solid.bounding_box_max, [10.0, 2.0, 3.0]);
        assert!(output.mesh.manifold);
        assert_eq!(output.mesh.boundary_edge_count, 0);
    }

    #[test]
    fn annulus_classifies_hole_and_uses_net_analytic_metrics() {
        let region = assemble_profile_region(&[
            circle("inner", 1, [0.0, 0.0], 1.0),
            circle("outer", 0, [0.0, 0.0], 3.0),
        ])
        .unwrap();
        assert_eq!(region.holes.len(), 1);
        let output = extrude_profile_region(&region, 2.0).unwrap();
        assert!((output.profile.net_area - 8.0 * PI).abs() < 1.0e-12);
        assert!((output.profile.total_perimeter - 8.0 * PI).abs() < 1.0e-12);
        assert!((output.solid.volume - 16.0 * PI).abs() < 1.0e-12);
        assert!((output.solid.surface_area - 32.0 * PI).abs() < 1.0e-12);
        assert_eq!(output.profile.full_circle_count, 2);
        assert_eq!(output.solid.boundary_euler_characteristic, 0);
        assert_eq!(output.topology.cap_faces.len(), 2);
        assert_eq!(
            output.topology.cap_faces[0].hole_loop_entity_ids,
            vec![vec!["inner".to_owned()]]
        );
        assert_eq!(output.topology.side_faces.len(), 2);
        assert_eq!(output.topology.side_faces[0].source_entity_id, "outer");
        assert_eq!(
            output.topology.side_faces[0].loop_role,
            ProfileLoopRole2::Outer
        );
        assert_eq!(
            output.topology.side_faces[0].surface,
            RegionSideSurface2::FullCylinder
        );
        assert_eq!(output.topology.side_faces[1].source_entity_id, "inner");
        assert_eq!(
            output.topology.side_faces[1].loop_role,
            ProfileLoopRole2::Hole(0)
        );
    }

    #[test]
    fn multiple_holes_sort_stably_and_retain_source_face_correspondence() {
        let region = assemble_profile_region(&[
            circle("right-hole", 2, [2.0, 0.0], 1.0),
            circle("outer", 0, [0.0, 0.0], 6.0),
            circle("left-hole", 1, [-2.0, 0.0], 1.0),
        ])
        .unwrap();
        assert_eq!(region.holes[0].edges[0].entity_id, "left-hole");
        assert_eq!(region.holes[1].edges[0].entity_id, "right-hole");
        let output = extrude_profile_region(&region, 2.0).unwrap();
        assert_eq!(output.profile.hole_count, 2);
        assert!((output.profile.net_area - 34.0 * PI).abs() < 1.0e-12);
        assert_eq!(output.solid.boundary_euler_characteristic, -2);
        assert_eq!(output.topology.side_faces.len(), 3);
        assert_eq!(output.topology.side_faces[1].source_entity_id, "left-hole");
        assert_eq!(
            output.topology.side_faces[1].loop_role,
            ProfileLoopRole2::Hole(0)
        );
        assert_eq!(output.topology.side_faces[2].source_entity_id, "right-hole");
        assert_eq!(
            output.topology.side_faces[2].loop_role,
            ProfileLoopRole2::Hole(1)
        );
    }

    #[test]
    fn mixed_slot_is_order_independent_and_analytic() {
        let edges = vec![
            ProfileSourceEdge2::CircularArc {
                entity_id: "right".into(),
                source_order: 2,
                center: [4.0, 1.0],
                radius: 1.0,
                start_angle: -PI / 2.0,
                end_angle: PI / 2.0,
            },
            ProfileSourceEdge2::Line {
                entity_id: "bottom".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [4.0, 0.0],
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "left".into(),
                source_order: 3,
                center: [0.0, 1.0],
                radius: 1.0,
                start_angle: PI / 2.0,
                end_angle: 3.0 * PI / 2.0,
            },
            ProfileSourceEdge2::Line {
                entity_id: "top".into(),
                source_order: 1,
                start: [4.0, 2.0],
                end: [0.0, 2.0],
            },
        ];
        let region = assemble_profile_region(&edges).unwrap();
        let output = extrude_profile_region(&region, 2.0).unwrap();
        assert!((output.profile.net_area - (8.0 + PI)).abs() < 1.0e-12);
        assert!((output.profile.total_perimeter - (8.0 + 2.0 * PI)).abs() < 1.0e-12);
        assert_eq!(output.profile.line_edge_count, 2);
        assert_eq!(output.profile.arc_edge_count, 2);
        assert_eq!(output.profile.bounds_min, [-1.0, 0.0]);
        assert_eq!(output.profile.bounds_max, [5.0, 2.0]);
    }

    #[test]
    fn rejects_disjoint_touching_and_nested_regions() {
        let disjoint = assemble_profile_region(&[
            circle("a", 0, [0.0, 0.0], 1.0),
            circle("b", 1, [4.0, 0.0], 1.0),
        ])
        .unwrap_err();
        assert_eq!(disjoint.kind, ProfileRegionErrorKind::MultipleOuterRegions);
        let touching = assemble_profile_region(&[
            circle("outer", 0, [0.0, 0.0], 3.0),
            circle("hole", 1, [2.0, 0.0], 1.0),
        ])
        .unwrap_err();
        assert_eq!(touching.kind, ProfileRegionErrorKind::IntersectingProfile);
        let nested = assemble_profile_region(&[
            circle("outer", 0, [0.0, 0.0], 4.0),
            circle("hole", 1, [0.0, 0.0], 2.0),
            circle("island", 2, [0.0, 0.0], 1.0),
        ])
        .unwrap_err();
        assert_eq!(nested.kind, ProfileRegionErrorKind::InvalidHole);
    }

    #[test]
    fn connectivity_tolerance_is_fixed_without_source_snapping() {
        let delta = PROFILE_CONNECTIVITY_TOLERANCE_MM * 0.5;
        let sources = vec![
            ProfileSourceEdge2::Line {
                entity_id: "a".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [2.0, 0.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "b".into(),
                source_order: 1,
                start: [2.0 + delta, 0.0],
                end: [2.0, 2.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "c".into(),
                source_order: 2,
                start: [2.0, 2.0],
                end: [0.0, 2.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "d".into(),
                source_order: 3,
                start: [0.0, 2.0],
                end: [0.0, 0.0],
            },
        ];
        let region = assemble_profile_region(&sources).unwrap();
        assert!(region
            .outer_loop
            .edges
            .iter()
            .any(|edge| edge_start(edge)[0].to_bits() == (2.0 + delta).to_bits()));
    }

    #[test]
    fn connectivity_boundary_and_branch_fail_with_precise_source_references() {
        let outside = PROFILE_CONNECTIVITY_TOLERANCE_MM * 1.01;
        let open = assemble_profile_region(&[
            ProfileSourceEdge2::Line {
                entity_id: "open-a".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [2.0, 0.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "open-b".into(),
                source_order: 1,
                start: [2.0 + outside, 0.0],
                end: [0.0, 0.0],
            },
        ])
        .unwrap_err();
        assert_eq!(open.kind, ProfileRegionErrorKind::OpenProfile);
        assert!(matches!(
            open.reference_id.as_deref(),
            Some("open-a" | "open-b")
        ));

        let branch = assemble_profile_region(&[
            ProfileSourceEdge2::Line {
                entity_id: "branch-a".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [2.0, 0.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "branch-b".into(),
                source_order: 1,
                start: [2.0, 0.0],
                end: [1.0, 2.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "branch-c".into(),
                source_order: 2,
                start: [1.0, 2.0],
                end: [0.0, 0.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "branch-d".into(),
                source_order: 3,
                start: [2.0, 0.0],
                end: [3.0, 1.0],
            },
        ])
        .unwrap_err();
        assert_eq!(
            branch.kind,
            ProfileRegionErrorKind::AmbiguousCurveConnectivity
        );
        assert!(branch.reference_id.is_some());
    }

    #[test]
    fn analytic_crossing_and_overlapping_curves_report_involved_entities() {
        let crossing = assemble_profile_region(&[
            ProfileSourceEdge2::Line {
                entity_id: "a".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [2.0, 2.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "b".into(),
                source_order: 1,
                start: [2.0, 2.0],
                end: [0.0, 2.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "c".into(),
                source_order: 2,
                start: [0.0, 2.0],
                end: [2.0, 0.0],
            },
            ProfileSourceEdge2::Line {
                entity_id: "d".into(),
                source_order: 3,
                start: [2.0, 0.0],
                end: [0.0, 0.0],
            },
        ])
        .unwrap_err();
        assert_eq!(crossing.kind, ProfileRegionErrorKind::IntersectingProfile);
        assert!(matches!(crossing.reference_id.as_deref(), Some("c" | "d")));

        let overlapping = assemble_profile_region(&[
            circle("outer-a", 0, [0.0, 0.0], 2.0),
            circle("outer-b", 1, [0.0, 0.0], 2.0),
        ])
        .unwrap_err();
        assert_eq!(
            overlapping.kind,
            ProfileRegionErrorKind::IntersectingProfile
        );
        assert_eq!(overlapping.reference_id.as_deref(), Some("outer-b"));
    }

    #[test]
    fn curve_canonicalization_and_tessellation_are_source_order_independent() {
        let first = vec![
            ProfileSourceEdge2::Line {
                entity_id: "bottom".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [4.0, 0.0],
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "right".into(),
                source_order: 1,
                center: [4.0, 1.0],
                radius: 1.0,
                start_angle: -PI / 2.0,
                end_angle: PI / 2.0,
            },
            ProfileSourceEdge2::Line {
                entity_id: "top".into(),
                source_order: 2,
                start: [4.0, 2.0],
                end: [0.0, 2.0],
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "left".into(),
                source_order: 3,
                center: [0.0, 1.0],
                radius: 1.0,
                start_angle: PI / 2.0,
                end_angle: 3.0 * PI / 2.0,
            },
        ];
        let reversed = vec![
            ProfileSourceEdge2::CircularArc {
                entity_id: "left".into(),
                source_order: 3,
                center: [0.0, 1.0],
                radius: 1.0,
                start_angle: PI / 2.0,
                end_angle: 3.0 * PI / 2.0,
            },
            ProfileSourceEdge2::Line {
                entity_id: "top".into(),
                source_order: 2,
                start: [0.0, 2.0],
                end: [4.0, 2.0],
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "right".into(),
                source_order: 1,
                center: [4.0, 1.0],
                radius: 1.0,
                start_angle: -PI / 2.0,
                end_angle: PI / 2.0,
            },
            ProfileSourceEdge2::Line {
                entity_id: "bottom".into(),
                source_order: 0,
                start: [4.0, 0.0],
                end: [0.0, 0.0],
            },
        ];
        let a = extrude_profile_region(&assemble_profile_region(&first).unwrap(), 2.0).unwrap();
        let b = extrude_profile_region(&assemble_profile_region(&reversed).unwrap(), 2.0).unwrap();
        assert_eq!(a.region, b.region);
        assert_eq!(a.mesh, b.mesh);
        assert_eq!(a.tessellation.tessellated_vertex_count, 38);
        assert_eq!(a.tessellation.triangle_count, 148);
    }

    #[test]
    fn analytic_near_boundary_holes_do_not_depend_on_inscribed_render_polygons() {
        let center = [-2.8831189746726245, 0.3030280150129282];
        let sources = vec![
            circle("outer", 0, [0.0, 0.0], 3.0),
            circle("hole", 1, center, 0.1),
        ];
        let region = assemble_profile_region(&sources).unwrap();
        assert_eq!(region.holes.len(), 1);
        let analytic_clearance = 3.0 - center[0].hypot(center[1]) - 0.1;
        assert!((analytic_clearance - 0.001).abs() < 1.0e-12);
        let output = extrude_profile_region(&region, 2.0).unwrap();
        assert_eq!(output.profile.hole_count, 1);
        assert!(output.tessellation.tessellated_vertex_count > 72);

        let mixed_outer = vec![
            ProfileSourceEdge2::Line {
                entity_id: "bottom".into(),
                source_order: 0,
                start: [0.0, 0.0],
                end: [4.0 - PROFILE_CONNECTIVITY_TOLERANCE_MM * 0.5, 0.0],
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "right".into(),
                source_order: 1,
                center: [4.0, 1.0],
                radius: 1.0,
                start_angle: -PI / 2.0,
                end_angle: PI / 2.0,
            },
            ProfileSourceEdge2::Line {
                entity_id: "top".into(),
                source_order: 2,
                start: [4.0, 2.0],
                end: [0.0, 2.0],
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "left".into(),
                source_order: 3,
                center: [0.0, 1.0],
                radius: 1.0,
                start_angle: PI / 2.0,
                end_angle: 3.0 * PI / 2.0,
            },
            circle("mixed-hole", 4, [-0.899, 1.0], 0.1),
        ];
        let mixed = assemble_profile_region(&mixed_outer).unwrap();
        assert_eq!(mixed.holes.len(), 1);
        assert!(mixed.outer_loop.edges.iter().any(|edge| {
            matches!(edge.kind, ProfileEdgeKind2::Line { end, .. } if end[0].to_bits() == (4.0 - PROFILE_CONNECTIVITY_TOLERANCE_MM * 0.5).to_bits())
        }));
        extrude_profile_region(&mixed, 1.5).unwrap();

        let arc_hole = vec![
            circle("arc-outer", 0, [0.0, 0.0], 3.0),
            ProfileSourceEdge2::CircularArc {
                entity_id: "hole-top".into(),
                source_order: 1,
                center,
                radius: 0.1,
                start_angle: 0.0,
                end_angle: PI,
            },
            ProfileSourceEdge2::CircularArc {
                entity_id: "hole-bottom".into(),
                source_order: 2,
                center,
                radius: 0.1,
                start_angle: PI,
                end_angle: TAU,
            },
        ];
        let arc_region = assemble_profile_region(&arc_hole).unwrap();
        assert_eq!(arc_region.holes.len(), 1);
        extrude_profile_region(&arc_region, 2.0).unwrap();

        let mut reordered = arc_hole.into_iter().rev().collect::<Vec<_>>();
        for source in &mut reordered {
            if let ProfileSourceEdge2::CircularArc {
                start_angle,
                end_angle,
                ..
            } = source
            {
                std::mem::swap(start_angle, end_angle);
            }
        }
        let reordered_region = assemble_profile_region(&reordered).unwrap();
        assert_eq!(
            profile_metrics(&arc_region).unwrap(),
            profile_metrics(&reordered_region).unwrap()
        );
        assert_eq!(
            extrude_profile_region(&arc_region, 2.0).unwrap().mesh,
            extrude_profile_region(&reordered_region, 2.0).unwrap().mesh
        );
    }

    #[test]
    fn tessellation_budgets_are_checked_before_allocation() {
        assert_eq!(
            refined_curve_segment_count(MAX_TESSELLATION_SEGMENTS_PER_EDGE, 1, "at-edge").unwrap(),
            MAX_TESSELLATION_SEGMENTS_PER_EDGE
        );
        assert_eq!(
            refined_curve_segment_count(
                MAX_TESSELLATION_SEGMENTS_PER_EDGE / 2 + 1,
                2,
                "above-edge"
            )
            .unwrap_err()
            .reference_id
            .as_deref(),
            Some("above-edge")
        );
        enforce_count_limit(
            MAX_TESSELLATED_VERTICES_PER_BODY,
            MAX_TESSELLATED_VERTICES_PER_BODY,
            "render vertex",
        )
        .unwrap();
        assert_eq!(
            enforce_count_limit(
                MAX_TESSELLATED_VERTICES_PER_BODY + 1,
                MAX_TESSELLATED_VERTICES_PER_BODY,
                "render vertex",
            )
            .unwrap_err()
            .kind,
            ProfileRegionErrorKind::CurveTessellationFailed
        );
        enforce_count_limit(
            MAX_TESSELLATED_TRIANGLES_PER_BODY,
            MAX_TESSELLATED_TRIANGLES_PER_BODY,
            "render triangle",
        )
        .unwrap();
        assert!(enforce_count_limit(
            MAX_TESSELLATED_TRIANGLES_PER_BODY + 1,
            MAX_TESSELLATED_TRIANGLES_PER_BODY,
            "render triangle",
        )
        .is_err());
        assert!(checked_count_add(usize::MAX, 1).is_err());
        assert!(checked_count_mul(usize::MAX, 2).is_err());

        let huge = assemble_profile_region(&[circle("huge", 0, [0.0, 0.0], 1.0e12)]).unwrap();
        let error = extrude_profile_region(&huge, 1.0).unwrap_err();
        assert_eq!(error.kind, ProfileRegionErrorKind::CurveTessellationFailed);
        assert_eq!(error.reference_id.as_deref(), Some("huge"));
    }

    #[test]
    fn many_analytic_edges_and_first_level_holes_remain_supported() {
        let side_count = 64usize;
        let mut sources = Vec::new();
        for index in 0..side_count {
            let a = TAU * index as f64 / side_count as f64;
            let b = TAU * (index + 1) as f64 / side_count as f64;
            sources.push(ProfileSourceEdge2::Line {
                entity_id: format!("outer-{index}"),
                source_order: index,
                start: [20.0 * a.cos(), 20.0 * a.sin()],
                end: [20.0 * b.cos(), 20.0 * b.sin()],
            });
        }
        for index in 0..16usize {
            let angle = TAU * index as f64 / 16.0;
            sources.push(circle(
                &format!("hole-{index}"),
                side_count + index,
                [10.0 * angle.cos(), 10.0 * angle.sin()],
                0.5,
            ));
        }
        let region = assemble_profile_region(&sources).unwrap();
        assert_eq!(region.holes.len(), 16);
        let output = extrude_profile_region(&region, 1.0).unwrap();
        assert_eq!(output.profile.analytic_edge_count, 80);
        assert_eq!(output.profile.hole_count, 16);
    }

    #[test]
    fn signed_zero_sources_have_canonical_metric_topology_and_mesh_parity() {
        let positive = assemble_profile_region(&[
            circle("outer", 0, [0.0, 0.0], 3.0),
            circle("hole", 1, [0.0, 0.0], 1.0),
        ])
        .unwrap();
        let negative = assemble_profile_region(&[
            circle("outer", 0, [-0.0, 0.0], 3.0),
            circle("hole", 1, [0.0, -0.0], 1.0),
        ])
        .unwrap();
        let a = extrude_profile_region(&positive, 2.0).unwrap();
        let b = extrude_profile_region(&negative, 2.0).unwrap();
        assert_eq!(a.profile, b.profile);
        assert_eq!(a.topology, b.topology);
        assert_eq!(a.mesh, b.mesh);
    }

    #[test]
    fn mesh_consistency_rejects_analytic_volume_or_bounds_drift() {
        let output = extrude_profile_region(
            &assemble_profile_region(&[circle("circle", 0, [0.0, 0.0], 2.0)]).unwrap(),
            3.0,
        )
        .unwrap();
        assert_eq!(output.tessellation.tessellated_vertex_count, 36);
        let mut wrong_volume = output.mesh.clone();
        for z in wrong_volume.positions.iter_mut().skip(2).step_by(3) {
            *z *= 0.5;
        }
        assert_eq!(
            validate_mesh_against_analytic_authority(&wrong_volume, &output.profile, 3.0)
                .unwrap_err()
                .kind,
            ProfileRegionErrorKind::MeshInvalid
        );
        let mut wrong_bounds = output.mesh;
        wrong_bounds.positions[0] = -3.0;
        assert_eq!(
            validate_mesh_against_analytic_authority(&wrong_bounds, &output.profile, 3.0)
                .unwrap_err()
                .kind,
            ProfileRegionErrorKind::MeshInvalid
        );
    }
}
