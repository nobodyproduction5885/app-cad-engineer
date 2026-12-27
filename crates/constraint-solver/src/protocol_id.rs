use std::cmp::Ordering;

/// Compare protocol identifiers by their UTF-8 bytes.
///
/// This is the locale-independent ordering required at native, WASM, and
/// typed-client protocol boundaries.
pub fn compare_protocol_ids(left: &str, right: &str) -> Ordering {
    left.as_bytes().cmp(right.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct ProtocolIdOrderFixture {
        contract: String,
        ids: Vec<String>,
        expected: Vec<String>,
    }

    #[test]
    fn shared_fixture_uses_utf8_bytewise_order() {
        let fixture: ProtocolIdOrderFixture = serde_json::from_str(include_str!(
            "../../../fixtures/cad-engine/protocol-id-order.json"
        ))
        .expect("shared protocol ID fixture must parse");
        assert_eq!(fixture.contract, "utf8-bytewise-lexicographic");

        let mut actual = fixture.ids;
        actual.sort_by(|left, right| compare_protocol_ids(left, right));
        assert_eq!(actual, fixture.expected);
    }
}
