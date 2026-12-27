//! Deterministic construction of a closed prism from one simple XY polygon.
//!
//! Connectivity is exact: nearly equal endpoints are never snapped. The fixed
//! absolute epsilon is used only by geometric predicates and degeneracy tests.

use std::cmp::Ordering;
use std::collections::BTreeMap;

pub const GEOMETRY_EPSILON: f64 = 1.0e-9;

#[derive(Clone, Debug, PartialEq)]
pub struct PolygonProfile2 {
    pub points: Vec<[f64; 2]>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LinearExtrusionInput {
    pub profile: PolygonProfile2,
    pub distance: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SolidVertex {
    pub position: [f64; 3],
}

#[derive(Clone, Debug, PartialEq)]
pub struct SolidEdge {
    pub vertices: [usize; 2],
}

#[derive(Clone, Debug, PartialEq)]
pub struct OrientedEdgeUse {
    pub edge: usize,
    pub forward: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct FaceLoop {
    pub edge_uses: Vec<OrientedEdgeUse>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SolidFace {
    pub outer: FaceLoop,
    pub normal: [f64; 3],
}

#[derive(Clone, Debug, PartialEq)]
pub struct PrismSolid {
    pub vertices: Vec<SolidVertex>,
    pub edges: Vec<SolidEdge>,
    pub faces: Vec<SolidFace>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RenderMesh {
    pub positions: Vec<f64>,
    pub normals: Vec<f64>,
    pub indices: Vec<u32>,
    pub boundary_edge_count: usize,
    pub manifold: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExtrusionMetrics {
    pub profile_area: f64,
    pub perimeter: f64,
    pub volume: f64,
    pub surface_area: f64,
    pub bounding_box_min: [f64; 3],
    pub bounding_box_max: [f64; 3],
}

#[derive(Clone, Debug, PartialEq)]
pub struct LinearExtrusionOutput {
    pub profile: PolygonProfile2,
    pub cap_triangles: Vec<[usize; 3]>,
    pub solid: PrismSolid,
    pub mesh: RenderMesh,
    pub metrics: ExtrusionMetrics,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ExtrusionError {
    OpenProfile(String),
    DisconnectedProfile(String),
    SelfIntersectingProfile(String),
    DegenerateProfile(String),
    TopologyInvalid(String),
    MeshInvalid(String),
    FeatureEvaluationFailed(String),
}

impl std::fmt::Display for ExtrusionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::OpenProfile(message)
            | Self::DisconnectedProfile(message)
            | Self::SelfIntersectingProfile(message)
            | Self::DegenerateProfile(message)
            | Self::TopologyInvalid(message)
            | Self::MeshInvalid(message)
            | Self::FeatureEvaluationFailed(message) => message,
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for ExtrusionError {}

fn lex_cmp(a: [f64; 2], b: [f64; 2]) -> Ordering {
    a[0].partial_cmp(&b[0])
        .unwrap_or(Ordering::Equal)
        .then_with(|| a[1].partial_cmp(&b[1]).unwrap_or(Ordering::Equal))
}

fn point_index(points: &mut Vec<[f64; 2]>, point: [f64; 2]) -> usize {
    if let Some(index) = points.iter().position(|candidate| *candidate == point) {
        index
    } else {
        points.push(point);
        points.len() - 1
    }
}

fn cross(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> f64 {
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

fn signed_area(points: &[[f64; 2]]) -> f64 {
    points
        .iter()
        .zip(points.iter().cycle().skip(1))
        .take(points.len())
        .map(|(a, b)| a[0] * b[1] - b[0] * a[1])
        .sum::<f64>()
        * 0.5
}

fn point_on_segment(point: [f64; 2], a: [f64; 2], b: [f64; 2]) -> bool {
    cross(a, b, point).abs() <= GEOMETRY_EPSILON
        && point[0] >= a[0].min(b[0]) - GEOMETRY_EPSILON
        && point[0] <= a[0].max(b[0]) + GEOMETRY_EPSILON
        && point[1] >= a[1].min(b[1]) - GEOMETRY_EPSILON
        && point[1] <= a[1].max(b[1]) + GEOMETRY_EPSILON
}

fn segments_intersect(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    let ab_c = cross(a, b, c);
    let ab_d = cross(a, b, d);
    let cd_a = cross(c, d, a);
    let cd_b = cross(c, d, b);
    if ((ab_c > GEOMETRY_EPSILON && ab_d < -GEOMETRY_EPSILON)
        || (ab_c < -GEOMETRY_EPSILON && ab_d > GEOMETRY_EPSILON))
        && ((cd_a > GEOMETRY_EPSILON && cd_b < -GEOMETRY_EPSILON)
            || (cd_a < -GEOMETRY_EPSILON && cd_b > GEOMETRY_EPSILON))
    {
        return true;
    }
    (ab_c.abs() <= GEOMETRY_EPSILON && point_on_segment(c, a, b))
        || (ab_d.abs() <= GEOMETRY_EPSILON && point_on_segment(d, a, b))
        || (cd_a.abs() <= GEOMETRY_EPSILON && point_on_segment(a, c, d))
        || (cd_b.abs() <= GEOMETRY_EPSILON && point_on_segment(b, c, d))
}

fn collinear_overlap(a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> bool {
    if cross(a, b, c).abs() > GEOMETRY_EPSILON || cross(a, b, d).abs() > GEOMETRY_EPSILON {
        return false;
    }
    let use_x = (b[0] - a[0]).abs() >= (b[1] - a[1]).abs();
    let (a0, a1, c0, c1) = if use_x {
        (
            a[0].min(b[0]),
            a[0].max(b[0]),
            c[0].min(d[0]),
            c[0].max(d[0]),
        )
    } else {
        (
            a[1].min(b[1]),
            a[1].max(b[1]),
            c[1].min(d[1]),
            c[1].max(d[1]),
        )
    };
    a1.min(c1) - a0.max(c0) > GEOMETRY_EPSILON
}

/// Assemble an unordered collection of exact-endpoint line segments into one
/// canonical counterclockwise polygon.
pub fn assemble_polygon_profile(
    segments: &[[[f64; 2]; 2]],
) -> Result<PolygonProfile2, ExtrusionError> {
    if segments.len() < 3 {
        return Err(ExtrusionError::OpenProfile(
            "A closed profile requires at least three line segments.".to_owned(),
        ));
    }

    let mut points = Vec::new();
    let mut indexed = Vec::with_capacity(segments.len());
    for (segment_index, segment) in segments.iter().enumerate() {
        let [a, b] = *segment;
        if !a.into_iter().chain(b).all(f64::is_finite) {
            return Err(ExtrusionError::DegenerateProfile(format!(
                "Segment {segment_index} contains a non-finite endpoint."
            )));
        }
        if a == b {
            return Err(ExtrusionError::DegenerateProfile(format!(
                "Segment {segment_index} has coincident endpoints."
            )));
        }
        let ia = point_index(&mut points, a);
        let ib = point_index(&mut points, b);
        let undirected = if ia < ib { [ia, ib] } else { [ib, ia] };
        if indexed.contains(&undirected) {
            return Err(ExtrusionError::DegenerateProfile(
                "The profile contains a repeated undirected segment.".to_owned(),
            ));
        }
        indexed.push(undirected);
    }

    for first in 0..segments.len() {
        for second in (first + 1)..segments.len() {
            if collinear_overlap(
                segments[first][0],
                segments[first][1],
                segments[second][0],
                segments[second][1],
            ) {
                return Err(ExtrusionError::DegenerateProfile(
                    "The profile contains overlapping collinear segments.".to_owned(),
                ));
            }
        }
    }

    if points.len() < 3 {
        return Err(ExtrusionError::DegenerateProfile(
            "The profile contains fewer than three unique vertices.".to_owned(),
        ));
    }

    let mut adjacency = vec![Vec::new(); points.len()];
    for edge in &indexed {
        adjacency[edge[0]].push(edge[1]);
        adjacency[edge[1]].push(edge[0]);
    }

    let mut seen = vec![false; points.len()];
    let mut stack = vec![0];
    while let Some(vertex) = stack.pop() {
        if seen[vertex] {
            continue;
        }
        seen[vertex] = true;
        stack.extend(adjacency[vertex].iter().copied());
    }
    if seen.iter().any(|visited| !visited) {
        return Err(ExtrusionError::DisconnectedProfile(
            "The profile contains disconnected components or multiple cycles.".to_owned(),
        ));
    }
    if adjacency.iter().any(|neighbors| neighbors.len() != 2) {
        return Err(ExtrusionError::OpenProfile(
            "Every profile vertex must have exactly two incident line segments.".to_owned(),
        ));
    }

    let start = (0..points.len())
        .min_by(|a, b| lex_cmp(points[*a], points[*b]))
        .expect("non-empty points");
    for neighbors in &mut adjacency {
        neighbors.sort_by(|a, b| lex_cmp(points[*a], points[*b]));
    }
    let mut cycle_indices = Vec::with_capacity(points.len());
    let mut previous = None;
    let mut current = start;
    loop {
        if cycle_indices.contains(&current) {
            return Err(ExtrusionError::DegenerateProfile(
                "The profile repeats a non-closing vertex.".to_owned(),
            ));
        }
        cycle_indices.push(current);
        let neighbors = &adjacency[current];
        let next = match previous {
            None => neighbors[0],
            Some(previous) => neighbors
                .iter()
                .copied()
                .find(|candidate| *candidate != previous)
                .expect("degree two"),
        };
        if next == start {
            break;
        }
        previous = Some(current);
        current = next;
        if cycle_indices.len() > points.len() {
            return Err(ExtrusionError::DisconnectedProfile(
                "The profile does not form one unique cycle.".to_owned(),
            ));
        }
    }
    if cycle_indices.len() != points.len() {
        return Err(ExtrusionError::DisconnectedProfile(
            "The profile contains more than one cycle.".to_owned(),
        ));
    }

    let mut cycle: Vec<[f64; 2]> = cycle_indices.iter().map(|index| points[*index]).collect();
    for first_edge in 0..cycle.len() {
        let first_next = (first_edge + 1) % cycle.len();
        for second_edge in (first_edge + 1)..cycle.len() {
            let second_next = (second_edge + 1) % cycle.len();
            let adjacent =
                first_edge == second_edge || first_next == second_edge || second_next == first_edge;
            if adjacent {
                continue;
            }
            if segments_intersect(
                cycle[first_edge],
                cycle[first_next],
                cycle[second_edge],
                cycle[second_next],
            ) {
                return Err(ExtrusionError::SelfIntersectingProfile(
                    "The profile contains a non-adjacent segment intersection.".to_owned(),
                ));
            }
        }
    }
    let area = signed_area(&cycle);
    if area.abs() <= GEOMETRY_EPSILON {
        return Err(ExtrusionError::DegenerateProfile(
            "The profile area is zero or below the fixed geometric epsilon.".to_owned(),
        ));
    }
    if area < 0.0 {
        cycle.reverse();
    }
    let first = cycle
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| lex_cmp(**a, **b))
        .map(|(index, _)| index)
        .expect("cycle");
    cycle.rotate_left(first);

    for index in 0..cycle.len() {
        let a = cycle[(index + cycle.len() - 1) % cycle.len()];
        let b = cycle[index];
        let c = cycle[(index + 1) % cycle.len()];
        if cross(a, b, c).abs() <= GEOMETRY_EPSILON {
            return Err(ExtrusionError::DegenerateProfile(
                "The profile contains a degenerate consecutive triple.".to_owned(),
            ));
        }
    }
    Ok(PolygonProfile2 { points: cycle })
}

fn point_in_triangle(point: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    cross(a, b, point) >= -GEOMETRY_EPSILON
        && cross(b, c, point) >= -GEOMETRY_EPSILON
        && cross(c, a, point) >= -GEOMETRY_EPSILON
}

pub fn triangulate_polygon(profile: &PolygonProfile2) -> Result<Vec<[usize; 3]>, ExtrusionError> {
    let points = &profile.points;
    if points.len() < 3 || signed_area(points) <= GEOMETRY_EPSILON {
        return Err(ExtrusionError::DegenerateProfile(
            "Triangulation requires a canonical counterclockwise polygon.".to_owned(),
        ));
    }
    let mut remaining: Vec<usize> = (0..points.len()).collect();
    let mut triangles = Vec::with_capacity(points.len() - 2);
    while remaining.len() > 3 {
        let mut ear = None;
        for position in 0..remaining.len() {
            let previous = remaining[(position + remaining.len() - 1) % remaining.len()];
            let current = remaining[position];
            let next = remaining[(position + 1) % remaining.len()];
            if cross(points[previous], points[current], points[next]) <= GEOMETRY_EPSILON {
                continue;
            }
            let contains_other = remaining.iter().copied().any(|candidate| {
                candidate != previous
                    && candidate != current
                    && candidate != next
                    && point_in_triangle(
                        points[candidate],
                        points[previous],
                        points[current],
                        points[next],
                    )
            });
            if !contains_other {
                ear = Some((position, [previous, current, next]));
                break;
            }
        }
        let Some((position, triangle)) = ear else {
            return Err(ExtrusionError::FeatureEvaluationFailed(
                "Deterministic ear clipping could not find a non-degenerate ear.".to_owned(),
            ));
        };
        triangles.push(triangle);
        remaining.remove(position);
    }
    triangles.push([remaining[0], remaining[1], remaining[2]]);
    if triangles.len() != points.len() - 2
        || triangles.iter().any(|triangle| {
            cross(
                points[triangle[0]],
                points[triangle[1]],
                points[triangle[2]],
            ) <= GEOMETRY_EPSILON
        })
    {
        return Err(ExtrusionError::FeatureEvaluationFailed(
            "Triangulation invariants failed.".to_owned(),
        ));
    }
    Ok(triangles)
}

fn edge_use(edge: usize, from: usize, to: usize, edges: &[SolidEdge]) -> OrientedEdgeUse {
    OrientedEdgeUse {
        edge,
        forward: edges[edge].vertices == [from, to],
    }
}

fn build_topology(points: &[[f64; 2]], distance: f64) -> PrismSolid {
    let n = points.len();
    let mut vertices = Vec::with_capacity(2 * n);
    vertices.extend(points.iter().map(|point| SolidVertex {
        position: [point[0], point[1], 0.0],
    }));
    vertices.extend(points.iter().map(|point| SolidVertex {
        position: [point[0], point[1], distance],
    }));

    let mut edges = Vec::with_capacity(3 * n);
    for index in 0..n {
        edges.push(SolidEdge {
            vertices: [index, (index + 1) % n],
        });
    }
    for index in 0..n {
        edges.push(SolidEdge {
            vertices: [index + n, (index + 1) % n + n],
        });
    }
    for index in 0..n {
        edges.push(SolidEdge {
            vertices: [index, index + n],
        });
    }

    let bottom_uses = (0..n)
        .rev()
        .map(|edge| OrientedEdgeUse {
            edge,
            forward: false,
        })
        .collect();
    let top_uses = (0..n)
        .map(|edge| OrientedEdgeUse {
            edge: n + edge,
            forward: true,
        })
        .collect();
    let mut faces = vec![
        SolidFace {
            outer: FaceLoop {
                edge_uses: bottom_uses,
            },
            normal: [0.0, 0.0, -1.0],
        },
        SolidFace {
            outer: FaceLoop {
                edge_uses: top_uses,
            },
            normal: [0.0, 0.0, 1.0],
        },
    ];
    for index in 0..n {
        let next = (index + 1) % n;
        let dx = points[next][0] - points[index][0];
        let dy = points[next][1] - points[index][1];
        let length = dx.hypot(dy);
        faces.push(SolidFace {
            outer: FaceLoop {
                edge_uses: vec![
                    edge_use(index, index, next, &edges),
                    edge_use(2 * n + next, next, next + n, &edges),
                    edge_use(n + index, next + n, index + n, &edges),
                    edge_use(2 * n + index, index + n, index, &edges),
                ],
            },
            normal: [dy / length, -dx / length, 0.0],
        });
    }
    PrismSolid {
        vertices,
        edges,
        faces,
    }
}

fn loop_vertices(face: &SolidFace, solid: &PrismSolid) -> Result<Vec<usize>, ExtrusionError> {
    let mut vertices = Vec::with_capacity(face.outer.edge_uses.len());
    let mut expected_start = None;
    for edge_use in &face.outer.edge_uses {
        let edge = solid.edges.get(edge_use.edge).ok_or_else(|| {
            ExtrusionError::TopologyInvalid("A face references an invalid edge index.".to_owned())
        })?;
        let [start, end] = if edge_use.forward {
            edge.vertices
        } else {
            [edge.vertices[1], edge.vertices[0]]
        };
        if start >= solid.vertices.len() || end >= solid.vertices.len() {
            return Err(ExtrusionError::TopologyInvalid(
                "An edge references an invalid vertex index.".to_owned(),
            ));
        }
        if let Some(expected) = expected_start {
            if start != expected {
                return Err(ExtrusionError::TopologyInvalid(
                    "A face loop is open or discontinuous.".to_owned(),
                ));
            }
        }
        vertices.push(start);
        expected_start = Some(end);
    }
    if vertices.is_empty() || expected_start != vertices.first().copied() {
        return Err(ExtrusionError::TopologyInvalid(
            "A face loop does not close.".to_owned(),
        ));
    }
    Ok(vertices)
}

pub fn validate_prism_topology(solid: &PrismSolid) -> Result<(), ExtrusionError> {
    if solid.vertices.iter().any(|vertex| {
        vertex
            .position
            .iter()
            .any(|coordinate| !coordinate.is_finite())
    }) {
        return Err(ExtrusionError::TopologyInvalid(
            "Topology vertices must be finite.".to_owned(),
        ));
    }
    let mut uses = vec![Vec::new(); solid.edges.len()];
    for face in &solid.faces {
        if face.outer.edge_uses.len() < 3 {
            return Err(ExtrusionError::TopologyInvalid(
                "A face requires at least three edge uses.".to_owned(),
            ));
        }
        let mut face_edges = Vec::new();
        for edge_use in &face.outer.edge_uses {
            if face_edges.contains(&edge_use.edge) {
                return Err(ExtrusionError::TopologyInvalid(
                    "A face repeats an edge.".to_owned(),
                ));
            }
            face_edges.push(edge_use.edge);
            let edge_uses = uses.get_mut(edge_use.edge).ok_or_else(|| {
                ExtrusionError::TopologyInvalid(
                    "A face references an invalid edge index.".to_owned(),
                )
            })?;
            edge_uses.push(edge_use.forward);
        }
        let vertices = loop_vertices(face, solid)?;
        let origin = solid.vertices[vertices[0]].position;
        let mut area_vector = [0.0; 3];
        for offset in 1..(vertices.len() - 1) {
            let a = solid.vertices[vertices[offset]].position;
            let b = solid.vertices[vertices[offset + 1]].position;
            let va = [a[0] - origin[0], a[1] - origin[1], a[2] - origin[2]];
            let vb = [b[0] - origin[0], b[1] - origin[1], b[2] - origin[2]];
            area_vector[0] += va[1] * vb[2] - va[2] * vb[1];
            area_vector[1] += va[2] * vb[0] - va[0] * vb[2];
            area_vector[2] += va[0] * vb[1] - va[1] * vb[0];
        }
        let oriented_area = area_vector[0] * face.normal[0]
            + area_vector[1] * face.normal[1]
            + area_vector[2] * face.normal[2];
        if !oriented_area.is_finite() || oriented_area <= GEOMETRY_EPSILON {
            return Err(ExtrusionError::TopologyInvalid(
                "A face has zero area or inconsistent orientation.".to_owned(),
            ));
        }
    }
    if uses
        .iter()
        .any(|edge_uses| edge_uses.len() != 2 || edge_uses[0] == edge_uses[1])
    {
        return Err(ExtrusionError::TopologyInvalid(
            "Every edge must have two oppositely oriented face uses.".to_owned(),
        ));
    }
    let vertex_count = isize::try_from(solid.vertices.len()).map_err(|_| {
        ExtrusionError::TopologyInvalid("Topology vertex count exceeds isize.".to_owned())
    })?;
    let edge_count = isize::try_from(solid.edges.len()).map_err(|_| {
        ExtrusionError::TopologyInvalid("Topology edge count exceeds isize.".to_owned())
    })?;
    let face_count = isize::try_from(solid.faces.len()).map_err(|_| {
        ExtrusionError::TopologyInvalid("Topology face count exceeds isize.".to_owned())
    })?;
    let euler = vertex_count
        .checked_sub(edge_count)
        .and_then(|value| value.checked_add(face_count))
        .ok_or_else(|| {
            ExtrusionError::TopologyInvalid("Euler characteristic overflowed.".to_owned())
        })?;
    if euler != 2 {
        return Err(ExtrusionError::TopologyInvalid(format!(
            "The solid Euler characteristic is {euler}, expected 2."
        )));
    }
    Ok(())
}

fn append_vertex(
    mesh: &mut RenderMesh,
    position: [f64; 3],
    normal: [f64; 3],
) -> Result<u32, ExtrusionError> {
    let index = u32::try_from(mesh.positions.len() / 3)
        .map_err(|_| ExtrusionError::MeshInvalid("Render vertex index exceeds u32.".to_owned()))?;
    mesh.positions.extend(position);
    mesh.normals.extend(normal);
    Ok(index)
}

fn position_key(position: [f64; 3]) -> [u64; 3] {
    position.map(|coordinate| {
        if coordinate == 0.0 {
            0.0f64.to_bits()
        } else {
            coordinate.to_bits()
        }
    })
}

fn build_mesh(
    points: &[[f64; 2]],
    distance: f64,
    cap_triangles: &[[usize; 3]],
) -> Result<RenderMesh, ExtrusionError> {
    let mut mesh = RenderMesh {
        positions: Vec::new(),
        normals: Vec::new(),
        indices: Vec::new(),
        boundary_edge_count: 0,
        manifold: false,
    };
    let mut bottom = Vec::with_capacity(points.len());
    for point in points {
        bottom.push(append_vertex(
            &mut mesh,
            [point[0], point[1], 0.0],
            [0.0, 0.0, -1.0],
        )?);
    }
    for triangle in cap_triangles {
        mesh.indices.extend([
            bottom[triangle[0]],
            bottom[triangle[2]],
            bottom[triangle[1]],
        ]);
    }
    let mut top = Vec::with_capacity(points.len());
    for point in points {
        top.push(append_vertex(
            &mut mesh,
            [point[0], point[1], distance],
            [0.0, 0.0, 1.0],
        )?);
    }
    for triangle in cap_triangles {
        mesh.indices
            .extend([top[triangle[0]], top[triangle[1]], top[triangle[2]]]);
    }
    for index in 0..points.len() {
        let next = (index + 1) % points.len();
        let dx = points[next][0] - points[index][0];
        let dy = points[next][1] - points[index][1];
        let length = dx.hypot(dy);
        let normal = [dy / length, -dx / length, 0.0];
        let vertices = [
            append_vertex(&mut mesh, [points[index][0], points[index][1], 0.0], normal)?,
            append_vertex(&mut mesh, [points[next][0], points[next][1], 0.0], normal)?,
            append_vertex(
                &mut mesh,
                [points[next][0], points[next][1], distance],
                normal,
            )?,
            append_vertex(
                &mut mesh,
                [points[index][0], points[index][1], distance],
                normal,
            )?,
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

    let mut incidences: BTreeMap<([u64; 3], [u64; 3]), usize> = BTreeMap::new();
    for triangle in mesh.indices.chunks_exact(3) {
        for pair in [(0, 1), (1, 2), (2, 0)] {
            let a_index = usize::try_from(triangle[pair.0])
                .expect("u32 render indices fit the platform usize range")
                * 3;
            let b_index = usize::try_from(triangle[pair.1])
                .expect("u32 render indices fit the platform usize range")
                * 3;
            let a = position_key([
                mesh.positions[a_index],
                mesh.positions[a_index + 1],
                mesh.positions[a_index + 2],
            ]);
            let b = position_key([
                mesh.positions[b_index],
                mesh.positions[b_index + 1],
                mesh.positions[b_index + 2],
            ]);
            let key = if a < b { (a, b) } else { (b, a) };
            *incidences.entry(key).or_default() += 1;
        }
    }
    mesh.boundary_edge_count = incidences.values().filter(|count| **count == 1).count();
    mesh.manifold = incidences.values().all(|count| *count == 2);
    Ok(mesh)
}

pub fn validate_render_mesh(mesh: &RenderMesh) -> Result<(), ExtrusionError> {
    if mesh.positions.len() != mesh.normals.len()
        || !mesh.positions.len().is_multiple_of(3)
        || !mesh.indices.len().is_multiple_of(3)
        || mesh
            .positions
            .iter()
            .chain(&mesh.normals)
            .any(|value| !value.is_finite())
    {
        return Err(ExtrusionError::MeshInvalid(
            "Mesh arrays have inconsistent lengths or non-finite values.".to_owned(),
        ));
    }
    let vertex_count = mesh.positions.len() / 3;
    for triangle in mesh.indices.chunks_exact(3) {
        if triangle.iter().any(|index| {
            usize::try_from(*index)
                .map(|value| value >= vertex_count)
                .unwrap_or(true)
        }) {
            return Err(ExtrusionError::MeshInvalid(
                "A mesh index is out of range.".to_owned(),
            ));
        }
        let point = |index: u32| {
            let offset = usize::try_from(index)
                .expect("validated u32 render indices fit the platform usize range")
                * 3;
            [
                mesh.positions[offset],
                mesh.positions[offset + 1],
                mesh.positions[offset + 2],
            ]
        };
        let a = point(triangle[0]);
        let b = point(triangle[1]);
        let c = point(triangle[2]);
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let cross = [
            ab[1] * ac[2] - ab[2] * ac[1],
            ab[2] * ac[0] - ab[0] * ac[2],
            ab[0] * ac[1] - ab[1] * ac[0],
        ];
        if cross[0].hypot(cross[1]).hypot(cross[2]) <= GEOMETRY_EPSILON {
            return Err(ExtrusionError::MeshInvalid(
                "The mesh contains a degenerate triangle.".to_owned(),
            ));
        }
        let normal_offset = usize::try_from(triangle[0])
            .expect("validated u32 render indices fit the platform usize range")
            * 3;
        let normal = [
            mesh.normals[normal_offset],
            mesh.normals[normal_offset + 1],
            mesh.normals[normal_offset + 2],
        ];
        let length = normal[0].hypot(normal[1]).hypot(normal[2]);
        if (length - 1.0).abs() > GEOMETRY_EPSILON
            || cross[0] * normal[0] + cross[1] * normal[1] + cross[2] * normal[2]
                <= GEOMETRY_EPSILON
        {
            return Err(ExtrusionError::MeshInvalid(
                "Mesh normals are not normalized or match an inward winding.".to_owned(),
            ));
        }
    }
    if mesh.boundary_edge_count != 0 || !mesh.manifold {
        return Err(ExtrusionError::MeshInvalid(
            "The position-welded render mesh is not closed and manifold.".to_owned(),
        ));
    }
    Ok(())
}

pub fn extrude_polygon(
    input: &LinearExtrusionInput,
) -> Result<LinearExtrusionOutput, ExtrusionError> {
    if !input.distance.is_finite() || input.distance <= 0.0 {
        return Err(ExtrusionError::DegenerateProfile(
            "Extrusion distance must be finite and greater than zero.".to_owned(),
        ));
    }
    let points = &input.profile.points;
    if points.len() < 3
        || points
            .iter()
            .flatten()
            .any(|coordinate| !coordinate.is_finite())
        || signed_area(points) <= GEOMETRY_EPSILON
    {
        return Err(ExtrusionError::DegenerateProfile(
            "Extrusion requires a finite canonical counterclockwise polygon.".to_owned(),
        ));
    }
    let cap_triangles = triangulate_polygon(&input.profile)?;
    let solid = build_topology(points, input.distance);
    validate_prism_topology(&solid)?;
    let mesh = build_mesh(points, input.distance, &cap_triangles)?;
    validate_render_mesh(&mesh)?;

    let profile_area = signed_area(points);
    let perimeter = points
        .iter()
        .zip(points.iter().cycle().skip(1))
        .take(points.len())
        .map(|(a, b)| (b[0] - a[0]).hypot(b[1] - a[1]))
        .sum::<f64>();
    let min_x = points
        .iter()
        .map(|point| point[0])
        .fold(f64::INFINITY, f64::min);
    let min_y = points
        .iter()
        .map(|point| point[1])
        .fold(f64::INFINITY, f64::min);
    let max_x = points
        .iter()
        .map(|point| point[0])
        .fold(f64::NEG_INFINITY, f64::max);
    let max_y = points
        .iter()
        .map(|point| point[1])
        .fold(f64::NEG_INFINITY, f64::max);
    Ok(LinearExtrusionOutput {
        profile: input.profile.clone(),
        cap_triangles,
        solid,
        mesh,
        metrics: ExtrusionMetrics {
            profile_area,
            perimeter,
            volume: profile_area * input.distance,
            surface_area: 2.0 * profile_area + perimeter * input.distance,
            bounding_box_min: [min_x, min_y, 0.0],
            bounding_box_max: [max_x, max_y, input.distance],
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segments(points: &[[f64; 2]]) -> Vec<[[f64; 2]; 2]> {
        points
            .iter()
            .zip(points.iter().cycle().skip(1))
            .take(points.len())
            .map(|(a, b)| [*a, *b])
            .collect()
    }

    fn output(points: &[[f64; 2]], distance: f64) -> LinearExtrusionOutput {
        let profile = assemble_polygon_profile(&segments(points)).unwrap();
        extrude_polygon(&LinearExtrusionInput { profile, distance }).unwrap()
    }

    fn mesh_area(mesh: &RenderMesh) -> f64 {
        mesh.indices
            .chunks_exact(3)
            .map(|triangle| {
                let point = |index: u32| {
                    let offset = usize::try_from(index).unwrap() * 3;
                    [
                        mesh.positions[offset],
                        mesh.positions[offset + 1],
                        mesh.positions[offset + 2],
                    ]
                };
                let a = point(triangle[0]);
                let b = point(triangle[1]);
                let c = point(triangle[2]);
                let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                let cross = [
                    ab[1] * ac[2] - ab[2] * ac[1],
                    ab[2] * ac[0] - ab[0] * ac[2],
                    ab[0] * ac[1] - ab[1] * ac[0],
                ];
                0.5 * cross[0].hypot(cross[1]).hypot(cross[2])
            })
            .sum()
    }

    fn signed_mesh_volume(mesh: &RenderMesh) -> f64 {
        mesh.indices
            .chunks_exact(3)
            .map(|triangle| {
                let point = |index: u32| {
                    let offset = usize::try_from(index).unwrap() * 3;
                    [
                        mesh.positions[offset],
                        mesh.positions[offset + 1],
                        mesh.positions[offset + 2],
                    ]
                };
                let a = point(triangle[0]);
                let b = point(triangle[1]);
                let c = point(triangle[2]);
                (a[0] * (b[1] * c[2] - b[2] * c[1])
                    + a[1] * (b[2] * c[0] - b[0] * c[2])
                    + a[2] * (b[0] * c[1] - b[1] * c[0]))
                    / 6.0
            })
            .sum()
    }

    #[test]
    fn rectangle_has_expected_topology_mesh_and_independent_metrics() {
        let result = output(&[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]], 2.0);
        assert_eq!(result.solid.vertices.len(), 8);
        assert_eq!(result.solid.edges.len(), 12);
        assert_eq!(result.solid.faces.len(), 6);
        assert_eq!(result.cap_triangles.len(), 2);
        assert_eq!(result.mesh.indices.len() / 3, 12);
        assert_eq!(result.mesh.boundary_edge_count, 0);
        assert!(result.mesh.manifold);
        assert_eq!(result.metrics.volume, 24.0);
        assert_eq!(result.metrics.surface_area, 52.0);
        assert_eq!(result.metrics.bounding_box_min, [0.0, 0.0, 0.0]);
        assert_eq!(result.metrics.bounding_box_max, [4.0, 3.0, 2.0]);
        assert!((signed_mesh_volume(&result.mesh) - 24.0).abs() < GEOMETRY_EPSILON);
        assert!((mesh_area(&result.mesh) - 52.0).abs() < GEOMETRY_EPSILON);
        for point in result.mesh.positions.chunks_exact(3) {
            assert!((0.0..=4.0).contains(&point[0]));
            assert!((0.0..=3.0).contains(&point[1]));
            assert!((0.0..=2.0).contains(&point[2]));
        }
    }

    #[test]
    fn deterministic_triangulation_supports_triangle_rectangle_and_concave_l() {
        let shapes: &[&[[f64; 2]]] = &[
            &[[0.0, 0.0], [4.0, 0.0], [0.0, 3.0]],
            &[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]],
            &[
                [0.0, 0.0],
                [3.0, 0.0],
                [3.0, 1.0],
                [1.0, 1.0],
                [1.0, 3.0],
                [0.0, 3.0],
            ],
        ];
        for points in shapes {
            let result = output(points, 2.0);
            assert_eq!(result.cap_triangles.len(), points.len() - 2);
            assert_eq!(result.mesh.indices.len() / 3, 4 * points.len() - 4);
        }
        let l = output(shapes[2], 2.0);
        assert_eq!(l.metrics.profile_area, 5.0);
        assert_eq!(l.metrics.perimeter, 12.0);
        assert_eq!(l.metrics.volume, 10.0);
        assert_eq!(l.metrics.surface_area, 34.0);
    }

    #[test]
    fn declarations_canonicalize_across_shuffle_and_reversal() {
        let original = segments(&[[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]]);
        let shuffled = vec![original[2], original[0], original[3], original[1]];
        let reversed: Vec<_> = original
            .iter()
            .rev()
            .map(|edge| [edge[1], edge[0]])
            .collect();
        let expected = assemble_polygon_profile(&original).unwrap();
        assert_eq!(assemble_polygon_profile(&shuffled).unwrap(), expected);
        assert_eq!(assemble_polygon_profile(&reversed).unwrap(), expected);
        assert_eq!(
            extrude_polygon(&LinearExtrusionInput {
                profile: expected.clone(),
                distance: 2.0,
            })
            .unwrap(),
            extrude_polygon(&LinearExtrusionInput {
                profile: assemble_polygon_profile(&shuffled).unwrap(),
                distance: 2.0,
            })
            .unwrap()
        );
    }

    #[test]
    fn invalid_graphs_and_non_simple_polygons_are_rejected() {
        assert!(matches!(
            assemble_polygon_profile(&[
                [[0.0, 0.0], [1.0, 0.0]],
                [[1.0, 0.0], [1.0, 1.0]],
                [[1.0, 1.0], [0.0, 1.0]]
            ]),
            Err(ExtrusionError::OpenProfile(_))
        ));
        assert!(matches!(
            assemble_polygon_profile(&[
                [[0.0, 0.0], [1.0, 0.0]],
                [[1.0, 0.0], [0.0, 0.0]],
                [[3.0, 0.0], [4.0, 0.0]]
            ]),
            Err(ExtrusionError::DegenerateProfile(_))
        ));
        assert!(matches!(
            assemble_polygon_profile(&segments(&[[0.0, 0.0], [2.0, 2.0], [0.0, 2.0], [2.0, 0.0]])),
            Err(ExtrusionError::DegenerateProfile(_))
                | Err(ExtrusionError::SelfIntersectingProfile(_))
        ));
    }

    #[test]
    fn exact_connectivity_does_not_snap_nearly_equal_endpoints() {
        let almost_closed = [
            [[0.0, 0.0], [2.0, 0.0]],
            [[2.0, 0.0], [0.0, 2.0]],
            [[0.0, 2.0], [0.0, 1.0e-12]],
        ];
        assert!(matches!(
            assemble_polygon_profile(&almost_closed),
            Err(ExtrusionError::OpenProfile(_))
        ));
    }

    #[test]
    fn distance_rebuild_preserves_xy_and_counts_and_scales_metrics() {
        let points = [[0.0, 0.0], [4.0, 0.0], [4.0, 3.0], [0.0, 3.0]];
        let short = output(&points, 10.0);
        let tall = output(&points, 20.0);
        assert_eq!(short.solid.vertices.len(), tall.solid.vertices.len());
        assert_eq!(short.solid.edges.len(), tall.solid.edges.len());
        assert_eq!(short.solid.faces.len(), tall.solid.faces.len());
        assert_eq!(short.mesh.indices.len(), tall.mesh.indices.len());
        assert_eq!(tall.metrics.volume, short.metrics.volume * 2.0);
        assert_eq!(
            tall.metrics.surface_area - 2.0 * tall.metrics.profile_area,
            2.0 * (short.metrics.surface_area - 2.0 * short.metrics.profile_area)
        );
        for (a, b) in short.solid.vertices.iter().zip(&tall.solid.vertices) {
            assert_eq!(&a.position[..2], &b.position[..2]);
        }
    }

    #[test]
    fn topology_validator_rejects_same_direction_edge_uses() {
        let mut solid = output(&[[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]], 1.0).solid;
        let target_edge = solid.faces[0].outer.edge_uses[0].edge;
        let forward = solid.faces[0].outer.edge_uses[0].forward;
        let paired = solid
            .faces
            .iter_mut()
            .flat_map(|face| &mut face.outer.edge_uses)
            .find(|edge_use| edge_use.edge == target_edge && edge_use.forward != forward)
            .unwrap();
        paired.forward = forward;
        assert!(matches!(
            validate_prism_topology(&solid),
            Err(ExtrusionError::TopologyInvalid(_))
        ));
    }

    #[test]
    fn topology_validator_rejects_all_structural_invariant_classes() {
        let baseline = output(&[[0.0, 0.0], [2.0, 0.0], [2.0, 2.0], [0.0, 2.0]], 1.0).solid;

        let mut invalid_index = baseline.clone();
        invalid_index.faces[0].outer.edge_uses[0].edge = usize::MAX;
        assert!(validate_prism_topology(&invalid_index).is_err());

        let mut repeated_edge = baseline.clone();
        repeated_edge.faces[0].outer.edge_uses[1].edge =
            repeated_edge.faces[0].outer.edge_uses[0].edge;
        assert!(validate_prism_topology(&repeated_edge).is_err());

        let mut open_loop = baseline.clone();
        open_loop.faces[0].outer.edge_uses.pop();
        assert!(validate_prism_topology(&open_loop).is_err());

        let mut zero_area = baseline.clone();
        let collapsed = zero_area.vertices[4].position;
        for vertex in &mut zero_area.vertices[4..8] {
            vertex.position = collapsed;
        }
        assert!(validate_prism_topology(&zero_area).is_err());

        let mut wrong_use_count = baseline.clone();
        wrong_use_count.faces.pop();
        assert!(validate_prism_topology(&wrong_use_count).is_err());

        let mut wrong_euler = baseline;
        wrong_euler.vertices.push(SolidVertex {
            position: [10.0, 10.0, 10.0],
        });
        assert!(validate_prism_topology(&wrong_euler).is_err());
    }

    #[test]
    fn mesh_validator_rejects_array_index_triangle_and_boundary_failures() {
        let baseline = output(&[[0.0, 0.0], [2.0, 0.0], [0.0, 2.0]], 1.0).mesh;

        let mut mismatched = baseline.clone();
        mismatched.normals.pop();
        assert!(validate_render_mesh(&mismatched).is_err());

        let mut invalid_index = baseline.clone();
        invalid_index.indices[0] = u32::MAX;
        assert!(validate_render_mesh(&invalid_index).is_err());

        let mut degenerate = baseline.clone();
        degenerate.indices[1] = degenerate.indices[0];
        assert!(validate_render_mesh(&degenerate).is_err());

        let mut open = baseline;
        open.boundary_edge_count = 1;
        assert!(validate_render_mesh(&open).is_err());
    }
}
