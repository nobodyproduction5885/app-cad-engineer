use crate::{
    validate_document, CadDocumentV1, CadDocumentV2, ContractError, ErrorCode, ExtrudeOperationV2,
    FeatureV2, SketchConstraintV1, SketchEntityV1,
};
use std::collections::HashSet;

const DOCUMENT_VERSION_V2: u32 = 2;

fn validate_id(id: &str, path: String) -> Result<(), ContractError> {
    if id.is_empty() || id.trim() != id {
        return Err(ContractError::new(
            ErrorCode::InvalidId,
            "IDs must be non-empty strings without leading or trailing whitespace.",
        )
        .at_path(path));
    }
    Ok(())
}

fn register_id(ids: &mut HashSet<String>, id: &str, path: String) -> Result<(), ContractError> {
    validate_id(id, path.clone())?;
    if !ids.insert(id.to_owned()) {
        return Err(ContractError::new(
            ErrorCode::DuplicateId,
            format!("ID '{id}' is duplicated; IDs must be unique document-wide."),
        )
        .at_path(path)
        .with_reference(id));
    }
    Ok(())
}

pub fn validate_document_v2(document: &CadDocumentV2) -> Result<(), ContractError> {
    if document.document_version != DOCUMENT_VERSION_V2 {
        return Err(ContractError::new(
            ErrorCode::UnsupportedDocumentVersion,
            format!(
                "Document version '{}' is unsupported; supported version is 2.",
                document.document_version
            ),
        )
        .at_path("$.documentVersion"));
    }

    validate_document(&CadDocumentV1 {
        document_version: 1,
        units: document.units,
        sketches: document.sketches.clone(),
        features: Vec::new(),
    })?;

    let mut ids = HashSet::new();
    let sketch_ids: HashSet<&str> = document
        .sketches
        .iter()
        .map(|sketch| sketch.id.as_str())
        .collect();
    for (sketch_index, sketch) in document.sketches.iter().enumerate() {
        let sketch_path = format!("$.sketches[{sketch_index}]");
        register_id(&mut ids, &sketch.id, format!("{sketch_path}.id"))?;
        for (entity_index, entity) in sketch.entities.iter().enumerate() {
            let id = match entity {
                SketchEntityV1::Line(value) => &value.id,
                SketchEntityV1::Circle(value) => &value.id,
                SketchEntityV1::Arc(value) => &value.id,
            };
            register_id(
                &mut ids,
                id,
                format!("{sketch_path}.entities[{entity_index}].id"),
            )?;
        }
        for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
            let id = match constraint {
                SketchConstraintV1::Distance(value) => &value.id,
                SketchConstraintV1::FixedPoint(value) => &value.id,
            };
            register_id(
                &mut ids,
                id,
                format!("{sketch_path}.constraints[{constraint_index}].id"),
            )?;
        }
    }

    let all_seed_body_ids: HashSet<&str> = document
        .features
        .iter()
        .filter_map(|feature| match feature {
            FeatureV2::Extrude(extrude) if extrude.operation == ExtrudeOperationV2::NewBody => {
                Some(extrude.id.as_str())
            }
            _ => None,
        })
        .collect();
    let mut established_bodies = HashSet::new();
    for (feature_index, feature) in document.features.iter().enumerate() {
        let feature_path = format!("$.features[{feature_index}]");
        register_id(&mut ids, feature.id(), format!("{feature_path}.id"))?;
        let FeatureV2::Extrude(extrude) = feature;
        validate_id(&extrude.sketch_id, format!("{feature_path}.sketchId"))?;
        if !sketch_ids.contains(extrude.sketch_id.as_str()) {
            return Err(ContractError::new(
                ErrorCode::MissingReference,
                format!(
                    "Feature '{}' references missing sketch '{}'.",
                    extrude.id, extrude.sketch_id
                ),
            )
            .at_path(format!("{feature_path}.sketchId"))
            .with_reference(&extrude.sketch_id));
        }
        if !extrude.distance.is_finite() || extrude.distance <= 0.0 {
            return Err(ContractError::new(
                ErrorCode::InvalidNumber,
                "Extrude distance must be finite and greater than zero.",
            )
            .at_path(format!("{feature_path}.distance"))
            .with_reference(&extrude.id));
        }
        match extrude.operation {
            ExtrudeOperationV2::NewBody => {
                if extrude.target_body_id.is_some() {
                    return Err(ContractError::new(
                        ErrorCode::InvalidReference,
                        "A new-body extrusion forbids targetBodyId.",
                    )
                    .at_path(format!("{feature_path}.targetBodyId"))
                    .with_reference(&extrude.id));
                }
                established_bodies.insert(extrude.id.as_str());
            }
            ExtrudeOperationV2::Join | ExtrudeOperationV2::Cut => {
                let Some(target_body_id) = extrude.target_body_id.as_deref() else {
                    return Err(ContractError::new(
                        ErrorCode::MissingTargetBody,
                        "A join or cut extrusion requires targetBodyId.",
                    )
                    .at_path(format!("{feature_path}.targetBodyId"))
                    .with_reference(&extrude.id));
                };
                validate_id(target_body_id, format!("{feature_path}.targetBodyId"))?;
                if !established_bodies.contains(target_body_id) {
                    let (code, message) = if all_seed_body_ids.contains(target_body_id) {
                        (
                            ErrorCode::InvalidFeatureOrder,
                            format!(
                                "Feature '{}' targets future body '{}'; target bodies must be established earlier in feature order.",
                                extrude.id, target_body_id
                            ),
                        )
                    } else {
                        (
                            ErrorCode::MissingTargetBody,
                            format!(
                                "Feature '{}' targets missing body '{}'.",
                                extrude.id, target_body_id
                            ),
                        )
                    };
                    return Err(ContractError::new(code, message)
                        .at_path(format!("{feature_path}.targetBodyId"))
                        .with_reference(target_body_id));
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(value: serde_json::Value) -> CadDocumentV2 {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn validates_ordered_body_lineage_and_operation_targets() {
        let document = parse(json!({
            "documentVersion":2,"units":"millimeter",
            "sketches":[{"id":"s","name":"S","plane":"xy","entities":[
                {"type":"line","id":"a","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":0.0}},
                {"type":"line","id":"b","start":{"x":1.0,"y":0.0},"end":{"x":0.0,"y":1.0}},
                {"type":"line","id":"c","start":{"x":0.0,"y":1.0},"end":{"x":0.0,"y":0.0}}
            ],"constraints":[]}],
            "features":[
                {"type":"extrude","id":"seed","name":"Seed","sketchId":"s","distance":2.0,"operation":"new-body"},
                {"type":"extrude","id":"join","name":"Join","sketchId":"s","distance":2.0,"operation":"join","targetBodyId":"seed"}
            ]
        }));
        assert!(validate_document_v2(&document).is_ok());
    }

    #[test]
    fn rejects_future_missing_and_forbidden_targets() {
        let base = json!({"documentVersion":2,"units":"millimeter","sketches":[{
            "id":"s","name":"S","plane":"xy","entities":[
                {"type":"line","id":"a","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":0.0}},
                {"type":"line","id":"b","start":{"x":1.0,"y":0.0},"end":{"x":0.0,"y":1.0}},
                {"type":"line","id":"c","start":{"x":0.0,"y":1.0},"end":{"x":0.0,"y":0.0}}
            ],"constraints":[]
        }],"features":[]});
        let mut future = base.clone();
        future["features"] = json!([
            {"type":"extrude","id":"cut","name":"Cut","sketchId":"s","distance":1.0,"operation":"cut","targetBodyId":"seed"},
            {"type":"extrude","id":"seed","name":"Seed","sketchId":"s","distance":1.0,"operation":"new-body"}
        ]);
        let parsed: CadDocumentV2 = serde_json::from_value(future).unwrap();
        assert_eq!(
            validate_document_v2(&parsed).unwrap_err().code,
            ErrorCode::InvalidFeatureOrder
        );

        let mut missing = base.clone();
        missing["features"] = json!([
            {"type":"extrude","id":"cut","name":"Cut","sketchId":"s","distance":1.0,"operation":"cut","targetBodyId":"absent"}
        ]);
        let parsed: CadDocumentV2 = serde_json::from_value(missing).unwrap();
        assert_eq!(
            validate_document_v2(&parsed).unwrap_err().code,
            ErrorCode::MissingTargetBody
        );

        let mut forbidden_value = base;
        forbidden_value["features"] = json!([
            {"type":"extrude","id":"seed","name":"Seed","sketchId":"s","distance":1.0,"operation":"new-body","targetBodyId":"seed"}
        ]);
        let forbidden: Result<CadDocumentV2, _> = serde_json::from_value(forbidden_value);
        assert!(forbidden.is_ok());
        assert_eq!(
            validate_document_v2(&forbidden.unwrap()).unwrap_err().code,
            ErrorCode::InvalidReference
        );
    }
}
