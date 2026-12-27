use crate::{
    validate_document_v2, CadDocumentV2, CadDocumentV3, ContractError, ErrorCode,
    SketchConstraintV1, SketchConstraintV3, SketchEntityV1, SketchV1,
};
use std::collections::{HashMap, HashSet};

const DOCUMENT_VERSION_V3: u32 = 3;

fn invalid_id(id: &str, path: String) -> Result<(), ContractError> {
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
    invalid_id(id, path.clone())?;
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

fn legacy_constraint(constraint: &SketchConstraintV3) -> Option<SketchConstraintV1> {
    match constraint {
        SketchConstraintV3::Distance(value) => Some(SketchConstraintV1::Distance(value.clone())),
        SketchConstraintV3::FixedPoint(value) => {
            Some(SketchConstraintV1::FixedPoint(value.clone()))
        }
        _ => None,
    }
}

fn line_reference<'a>(
    line_id: &str,
    path: String,
    sketch_id: &str,
    local_entities: &'a HashMap<&str, &'a SketchEntityV1>,
    entity_owners: &HashMap<&str, &str>,
) -> Result<&'a crate::LineEntityV1, ContractError> {
    invalid_id(line_id, path.clone())?;
    let Some(entity) = local_entities.get(line_id) else {
        let (code, message) = if let Some(owner) = entity_owners.get(line_id) {
            (
                ErrorCode::InvalidReference,
                format!(
                    "Line reference '{line_id}' belongs to sketch '{owner}', not sketch '{sketch_id}'."
                ),
            )
        } else {
            (
                ErrorCode::MissingReference,
                format!("Line reference '{line_id}' does not resolve within sketch '{sketch_id}'."),
            )
        };
        return Err(ContractError::new(code, message)
            .at_path(path)
            .with_reference(line_id));
    };
    match entity {
        SketchEntityV1::Line(line) => Ok(line),
        _ => Err(ContractError::new(
            ErrorCode::InvalidReference,
            format!("Reference '{line_id}' must identify a line entity."),
        )
        .at_path(path)
        .with_reference(line_id)),
    }
}

pub fn validate_document_v3(document: &CadDocumentV3) -> Result<(), ContractError> {
    if document.document_version != DOCUMENT_VERSION_V3 {
        return Err(ContractError::new(
            ErrorCode::UnsupportedDocumentVersion,
            format!(
                "Document version '{}' is unsupported; supported version is 3.",
                document.document_version
            ),
        )
        .at_path("$.documentVersion"));
    }

    let legacy_document = CadDocumentV2 {
        document_version: 2,
        units: document.units,
        sketches: document
            .sketches
            .iter()
            .map(|sketch| SketchV1 {
                id: sketch.id.clone(),
                name: sketch.name.clone(),
                plane: sketch.plane,
                entities: sketch.entities.clone(),
                constraints: sketch
                    .constraints
                    .iter()
                    .filter_map(legacy_constraint)
                    .collect(),
            })
            .collect(),
        features: document.features.clone(),
    };
    validate_document_v2(&legacy_document)?;

    let mut ids = HashSet::new();
    let mut entity_owners = HashMap::new();
    for sketch in &document.sketches {
        for entity in &sketch.entities {
            entity_owners.insert(entity.id(), sketch.id.as_str());
        }
    }

    for (sketch_index, sketch) in document.sketches.iter().enumerate() {
        let sketch_path = format!("$.sketches[{sketch_index}]");
        register_id(&mut ids, &sketch.id, format!("{sketch_path}.id"))?;
        let local_entities: HashMap<&str, &SketchEntityV1> = sketch
            .entities
            .iter()
            .map(|entity| (entity.id(), entity))
            .collect();
        for (entity_index, entity) in sketch.entities.iter().enumerate() {
            register_id(
                &mut ids,
                entity.id(),
                format!("{sketch_path}.entities[{entity_index}].id"),
            )?;
        }
        for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
            let path = format!("{sketch_path}.constraints[{constraint_index}]");
            register_id(&mut ids, constraint.id(), format!("{path}.id"))?;
            match constraint {
                SketchConstraintV3::Distance(_) | SketchConstraintV3::FixedPoint(_) => {}
                SketchConstraintV3::Horizontal(value) => {
                    line_reference(
                        &value.line_id,
                        format!("{path}.lineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                }
                SketchConstraintV3::Vertical(value) => {
                    line_reference(
                        &value.line_id,
                        format!("{path}.lineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                }
                SketchConstraintV3::Parallel(value) => {
                    line_reference(
                        &value.first_line_id,
                        format!("{path}.firstLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                    line_reference(
                        &value.second_line_id,
                        format!("{path}.secondLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                }
                SketchConstraintV3::Perpendicular(value) => {
                    line_reference(
                        &value.first_line_id,
                        format!("{path}.firstLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                    line_reference(
                        &value.second_line_id,
                        format!("{path}.secondLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                }
                SketchConstraintV3::EqualLength(value) => {
                    line_reference(
                        &value.first_line_id,
                        format!("{path}.firstLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                    line_reference(
                        &value.second_line_id,
                        format!("{path}.secondLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                }
                SketchConstraintV3::Angle(value) => {
                    line_reference(
                        &value.first_line_id,
                        format!("{path}.firstLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                    line_reference(
                        &value.second_line_id,
                        format!("{path}.secondLineId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                    if !value.value.is_finite()
                        || value.value <= -std::f64::consts::PI
                        || value.value >= std::f64::consts::PI
                    {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            "Directed angle must be finite radians strictly inside -pi < value < pi.",
                        )
                        .at_path(format!("{path}.value"))
                        .with_reference(&value.id));
                    }
                }
            }
        }
    }
    for (feature_index, feature) in document.features.iter().enumerate() {
        register_id(
            &mut ids,
            feature.id(),
            format!("$.features[{feature_index}].id"),
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn valid_document() -> serde_json::Value {
        json!({
            "documentVersion":3,"units":"millimeter",
            "sketches":[{"id":"s","name":"S","plane":"xy","entities":[
                {"type":"line","id":"a","start":{"x":0.0,"y":0.0},"end":{"x":2.0,"y":0.0}},
                {"type":"line","id":"b","start":{"x":2.0,"y":0.0},"end":{"x":2.0,"y":2.0}},
                {"type":"circle","id":"circle","center":{"x":5.0,"y":5.0},"radius":1.0}
            ],"constraints":[
                {"type":"horizontal","id":"h","lineId":"a"},
                {"type":"perpendicular","id":"p","firstLineId":"a","secondLineId":"b"},
                {"type":"angle","id":"angle","firstLineId":"a","secondLineId":"b","value":std::f64::consts::FRAC_PI_2}
            ]}],"features":[]
        })
    }

    #[test]
    fn validates_all_line_relation_reference_and_angle_rules() {
        let document: CadDocumentV3 = serde_json::from_value(valid_document()).unwrap();
        assert!(validate_document_v3(&document).is_ok());

        let mut wrong_kind = valid_document();
        wrong_kind["sketches"][0]["constraints"][0]["lineId"] = json!("circle");
        let error = validate_document_v3(&serde_json::from_value(wrong_kind).unwrap()).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidReference);
        assert_eq!(
            error.path.as_deref(),
            Some("$.sketches[0].constraints[0].lineId")
        );

        let mut malformed_angle = valid_document();
        malformed_angle["sketches"][0]["constraints"][2]["value"] = json!(std::f64::consts::PI);
        let error =
            validate_document_v3(&serde_json::from_value(malformed_angle).unwrap()).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidNumber);
    }

    #[test]
    fn rejects_cross_sketch_and_duplicate_relation_ids() {
        let mut value = valid_document();
        value["sketches"].as_array_mut().unwrap().push(json!({
            "id":"other","name":"Other","plane":"xy",
            "entities":[{"type":"line","id":"foreign","start":{"x":0.0,"y":0.0},"end":{"x":1.0,"y":1.0}}],
            "constraints":[]
        }));
        value["sketches"][0]["constraints"][0]["lineId"] = json!("foreign");
        let error = validate_document_v3(&serde_json::from_value(value).unwrap()).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidReference);

        let mut duplicate = valid_document();
        duplicate["sketches"][0]["constraints"][1]["id"] = json!("h");
        let error = validate_document_v3(&serde_json::from_value(duplicate).unwrap()).unwrap_err();
        assert_eq!(error.code, ErrorCode::DuplicateId);
    }
}
