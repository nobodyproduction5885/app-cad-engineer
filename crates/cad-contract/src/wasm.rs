use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = processEngineRequest)]
pub fn process_engine_request_wasm(input: &str) -> String {
    crate::command::process_engine_request_json(input)
}
