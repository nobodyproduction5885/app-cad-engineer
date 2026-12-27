//! WebAssembly API bindings for geometry kernel

use crate::{
    brep::BRep,
    csg::CsgBuilder,
    nurbs::{NurbsCurve, NurbsSurface},
    primitives,
};
use nalgebra::Point3;
use wasm_bindgen::prelude::*;

/// Initialize panic hook for better error messages in WASM
#[wasm_bindgen(start)]
pub fn init_panic_hook() {
    console_error_panic_hook::set_once();
}

/// Log a message to the browser console
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console)]
    fn log(s: &str);
}

/// A wrapper for BRep that can be used from JavaScript
#[wasm_bindgen]
pub struct WasmBRep {
    inner: BRep,
}

impl Default for WasmBRep {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmBRep {
    /// Create a new empty B-rep
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self { inner: BRep::new() }
    }

    /// Create a box primitive
    #[wasm_bindgen(js_name = createBox)]
    pub fn create_box(width: f64, height: f64, depth: f64) -> Result<WasmBRep, JsValue> {
        primitives::create_box(width, height, depth)
            .map(|brep| WasmBRep { inner: brep })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Create a sphere primitive
    #[wasm_bindgen(js_name = createSphere)]
    pub fn create_sphere(radius: f64, segments: usize, rings: usize) -> Result<WasmBRep, JsValue> {
        primitives::create_sphere(radius, segments, rings)
            .map(|brep| WasmBRep { inner: brep })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Create a cylinder primitive
    #[wasm_bindgen(js_name = createCylinder)]
    pub fn create_cylinder(radius: f64, height: f64, segments: usize) -> Result<WasmBRep, JsValue> {
        primitives::create_cylinder(radius, height, segments)
            .map(|brep| WasmBRep { inner: brep })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Get the number of vertices
    #[wasm_bindgen(js_name = vertexCount)]
    pub fn vertex_count(&self) -> usize {
        self.inner.vertices.len()
    }

    /// Get the number of edges
    #[wasm_bindgen(js_name = edgeCount)]
    pub fn edge_count(&self) -> usize {
        self.inner.edges.len()
    }

    /// Get the number of faces
    #[wasm_bindgen(js_name = faceCount)]
    pub fn face_count(&self) -> usize {
        self.inner.faces.len()
    }

    /// Get the volume
    pub fn volume(&self) -> f64 {
        self.inner.volume()
    }

    /// Get the surface area
    #[wasm_bindgen(js_name = surfaceArea)]
    pub fn surface_area(&self) -> f64 {
        self.inner.surface_area()
    }

    /// Check if the B-rep is closed
    #[wasm_bindgen(js_name = isClosed)]
    pub fn is_closed(&self) -> bool {
        self.inner.is_closed()
    }

    /// Validate the B-rep
    pub fn validate(&self) -> Result<(), JsValue> {
        self.inner
            .validate()
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Export as JSON
    #[wasm_bindgen(js_name = toJSON)]
    pub fn to_json(&self) -> Result<String, JsValue> {
        serde_json::to_string(&self.inner).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Import from JSON
    #[wasm_bindgen(js_name = fromJSON)]
    pub fn from_json(json: &str) -> Result<WasmBRep, JsValue> {
        serde_json::from_str(json)
            .map(|brep| WasmBRep { inner: brep })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Get vertices as a flat array [x, y, z, x, y, z, ...]
    #[wasm_bindgen(js_name = getVertices)]
    pub fn get_vertices(&self) -> Vec<f64> {
        let mut result = Vec::with_capacity(self.inner.vertices.len() * 3);
        for vertex in &self.inner.vertices {
            result.push(vertex.position.x);
            result.push(vertex.position.y);
            result.push(vertex.position.z);
        }
        result
    }

    /// Get edges as a flat array [start, end, start, end, ...]
    #[wasm_bindgen(js_name = getEdges)]
    pub fn get_edges(&self) -> Vec<usize> {
        let mut result = Vec::with_capacity(self.inner.edges.len() * 2);
        for edge in &self.inner.edges {
            result.push(edge.start);
            result.push(edge.end);
        }
        result
    }
}

/// A wrapper for NURBS curves that can be used from JavaScript
#[wasm_bindgen]
pub struct WasmNurbsCurve {
    inner: NurbsCurve,
}

#[wasm_bindgen]
impl WasmNurbsCurve {
    /// Create a new NURBS curve
    #[wasm_bindgen(constructor)]
    pub fn new(
        control_points: &[f64],
        weights: &[f64],
        knots: &[f64],
        degree: usize,
    ) -> Result<WasmNurbsCurve, JsValue> {
        if !control_points.len().is_multiple_of(3) {
            return Err(JsValue::from_str(
                "Control points must be in groups of 3 (x, y, z)",
            ));
        }

        let points: Vec<Point3<f64>> = control_points
            .chunks(3)
            .map(|chunk| Point3::new(chunk[0], chunk[1], chunk[2]))
            .collect();

        NurbsCurve::new(points, weights.to_vec(), knots.to_vec(), degree)
            .map(|curve| WasmNurbsCurve { inner: curve })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    /// Evaluate the curve at parameter t
    pub fn evaluate(&self, t: f64) -> Vec<f64> {
        let point = self.inner.evaluate(t);
        vec![point.x, point.y, point.z]
    }

    /// Sample the curve at regular intervals
    pub fn sample(&self, num_samples: usize) -> Vec<f64> {
        let points = self.inner.sample(num_samples);
        let mut result = Vec::with_capacity(points.len() * 3);
        for point in points {
            result.push(point.x);
            result.push(point.y);
            result.push(point.z);
        }
        result
    }
}

/// A wrapper for NURBS surfaces that can be used from JavaScript
#[wasm_bindgen]
pub struct WasmNurbsSurface {
    inner: NurbsSurface,
}

#[wasm_bindgen]
impl WasmNurbsSurface {
    /// Sample the surface on a regular grid
    pub fn sample(&self, samples_u: usize, samples_v: usize) -> Vec<f64> {
        let points = self.inner.sample(samples_u, samples_v);
        let mut result = Vec::with_capacity(samples_u * samples_v * 3);
        for row in points {
            for point in row {
                result.push(point.x);
                result.push(point.y);
                result.push(point.z);
            }
        }
        result
    }

    /// Evaluate the surface at parameters (u, v)
    pub fn evaluate(&self, u: f64, v: f64) -> Vec<f64> {
        let point = self.inner.evaluate(u, v);
        vec![point.x, point.y, point.z]
    }
}

/// CSG operations for JavaScript
#[wasm_bindgen]
pub struct WasmCsgBuilder {
    builder: CsgBuilder,
}

impl Default for WasmCsgBuilder {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmCsgBuilder {
    /// Create a new CSG builder
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            builder: CsgBuilder::new(),
        }
    }

    /// Start with a solid
    pub fn solid(mut self, brep: &WasmBRep) -> Self {
        self.builder = self.builder.solid(brep.inner.clone());
        self
    }

    /// Add a union operation
    pub fn union(mut self, brep: &WasmBRep) -> Self {
        self.builder = self.builder.union(brep.inner.clone());
        self
    }

    /// Add an intersection operation
    pub fn intersection(mut self, brep: &WasmBRep) -> Self {
        self.builder = self.builder.intersection(brep.inner.clone());
        self
    }

    /// Add a difference operation
    pub fn difference(mut self, brep: &WasmBRep) -> Self {
        self.builder = self.builder.difference(brep.inner.clone());
        self
    }

    /// Build and evaluate the CSG tree
    pub fn build(self) -> Result<WasmBRep, JsValue> {
        self.builder
            .build()
            .map(|brep| WasmBRep { inner: brep })
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

/// Module information
#[wasm_bindgen]
pub fn version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[wasm_bindgen]
pub fn info() -> String {
    format!(
        "Geometry Kernel v{} - NURBS, B-rep, CSG operations",
        env!("CARGO_PKG_VERSION")
    )
}
