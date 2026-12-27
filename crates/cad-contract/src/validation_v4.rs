use crate::{
    validate_document_v3, CadDocumentV3, CadDocumentV4, ContractError, ErrorCode,
    SketchConstraintV3, SketchConstraintV4, SketchEntityV1, SketchV3,
};
use std::collections::{HashMap, HashSet};

const DOCUMENT_VERSION_V4: u32 = 4;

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

fn legacy_constraint(constraint: &SketchConstraintV4) -> Option<SketchConstraintV3> {
    match constraint {
        SketchConstraintV4::Distance(value) => Some(SketchConstraintV3::Distance(value.clone())),
        SketchConstraintV4::FixedPoint(value) => {
            Some(SketchConstraintV3::FixedPoint(value.clone()))
        }
        SketchConstraintV4::Horizontal(value) => {
            Some(SketchConstraintV3::Horizontal(value.clone()))
        }
        SketchConstraintV4::Vertical(value) => Some(SketchConstraintV3::Vertical(value.clone())),
        SketchConstraintV4::Parallel(value) => Some(SketchConstraintV3::Parallel(value.clone())),
        SketchConstraintV4::Perpendicular(value) => {
            Some(SketchConstraintV3::Perpendicular(value.clone()))
        }
        SketchConstraintV4::EqualLength(value) => {
            Some(SketchConstraintV3::EqualLength(value.clone()))
        }
        SketchConstraintV4::Angle(value) => Some(SketchConstraintV3::Angle(value.clone())),
        SketchConstraintV4::RadialDimension(_)
        | SketchConstraintV4::EqualRadius(_)
        | SketchConstraintV4::Concentric(_) => None,
    }
}

fn curve_reference<'a>(
    curve_id: &str,
    path: String,
    sketch_id: &str,
    local_entities: &'a HashMap<&str, &'a SketchEntityV1>,
    entity_owners: &HashMap<&str, &str>,
) -> Result<&'a SketchEntityV1, ContractError> {
    invalid_id(curve_id, path.clone())?;
    let Some(entity) = local_entities.get(curve_id) else {
        let (code, message) = if let Some(owner) = entity_owners.get(curve_id) {
            (
                ErrorCode::InvalidReference,
                format!(
                    "Curve reference '{curve_id}' belongs to sketch '{owner}', not sketch '{sketch_id}'."
                ),
            )
        } else {
            (
                ErrorCode::MissingReference,
                format!(
                    "Curve reference '{curve_id}' does not resolve within sketch '{sketch_id}'."
                ),
            )
        };
        return Err(ContractError::new(code, message)
            .at_path(path)
            .with_reference(curve_id));
    };
    match entity {
        SketchEntityV1::Circle(_) | SketchEntityV1::Arc(_) => Ok(entity),
        SketchEntityV1::Line(_) => Err(ContractError::new(
            ErrorCode::InvalidReference,
            format!("Reference '{curve_id}' must identify a circle or arc entity."),
        )
        .at_path(path)
        .with_reference(curve_id)),
    }
}

fn validate_binary_curves(
    first_curve_id: &str,
    second_curve_id: &str,
    path: &str,
    sketch_id: &str,
    local_entities: &HashMap<&str, &SketchEntityV1>,
    entity_owners: &HashMap<&str, &str>,
) -> Result<(), ContractError> {
    curve_reference(
        first_curve_id,
        format!("{path}.firstCurveId"),
        sketch_id,
        local_entities,
        entity_owners,
    )?;
    curve_reference(
        second_curve_id,
        format!("{path}.secondCurveId"),
        sketch_id,
        local_entities,
        entity_owners,
    )?;
    if first_curve_id == second_curve_id {
        return Err(ContractError::new(
            ErrorCode::InvalidReference,
            "Binary curve constraints must reference two distinct entities.",
        )
        .at_path(format!("{path}.secondCurveId"))
        .with_reference(second_curve_id));
    }
    Ok(())
}

/// Validate document-v4 source without invoking geometry or solving.
pub fn validate_document_v4(document: &CadDocumentV4) -> Result<(), ContractError> {
    if document.document_version != DOCUMENT_VERSION_V4 {
        return Err(ContractError::new(
            ErrorCode::UnsupportedDocumentVersion,
            format!(
                "Document version '{}' is unsupported; supported version is 4.",
                document.document_version
            ),
        )
        .at_path("$.documentVersion"));
    }

    let legacy_document = CadDocumentV3 {
        document_version: 3,
        units: document.units,
        sketches: document
            .sketches
            .iter()
            .map(|sketch| SketchV3 {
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
    validate_document_v3(&legacy_document)?;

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
                SketchConstraintV4::RadialDimension(value) => {
                    curve_reference(
                        &value.curve_id,
                        format!("{path}.curveId"),
                        &sketch.id,
                        &local_entities,
                        &entity_owners,
                    )?;
                    if !value.value.is_finite() || value.value <= 0.0 {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            "Radial dimension value must be finite and strictly positive.",
                        )
                        .at_path(format!("{path}.value"))
                        .with_reference(&value.id));
                    }
                }
                SketchConstraintV4::EqualRadius(value) => validate_binary_curves(
                    &value.first_curve_id,
                    &value.second_curve_id,
                    &path,
                    &sketch.id,
                    &local_entities,
                    &entity_owners,
                )?,
                SketchConstraintV4::Concentric(value) => validate_binary_curves(
                    &value.first_curve_id,
                    &value.second_curve_id,
                    &path,
                    &sketch.id,
                    &local_entities,
                    &entity_owners,
                )?,
                SketchConstraintV4::Distance(_)
                | SketchConstraintV4::FixedPoint(_)
                | SketchConstraintV4::Horizontal(_)
                | SketchConstraintV4::Vertical(_)
                | SketchConstraintV4::Parallel(_)
                | SketchConstraintV4::Perpendicular(_)
                | SketchConstraintV4::EqualLength(_)
                | SketchConstraintV4::Angle(_) => {}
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

    fn valid_document() -> CadDocumentV4 {
        serde_json::from_value(json!({
            "documentVersion":4,"units":"millimeter","sketches":[{
                "id":"s","name":"S","plane":"xy","entities":[
                    {"type":"circle","id":"outer","center":{"x":0.0,"y":0.0},"radius":3.0},
                    {"type":"arc","id":"inner","center":{"x":0.25,"y":-0.2},"radius":1.0,"startAngle":0.0,"endAngle":1.0}
                ],"constraints":[
                    {"type":"radial-dimension","id":"diameter","curveId":"outer","mode":"diameter","value":6.0},
                    {"type":"equal-radius","id":"equal","firstCurveId":"outer","secondCurveId":"inner"},
                    {"type":"concentric","id":"center","firstCurveId":"outer","secondCurveId":"inner"}
                ]
            }],"features":[]
        })).unwrap()
    }

    #[test]
    fn validates_radial_curve_contract_without_solving() {
        assert!(validate_document_v4(&valid_document()).is_ok());
    }

    #[test]
    fn rejects_nonpositive_and_self_referential_curve_constraints() {
        let mut nonpositive = valid_document();
        let SketchConstraintV4::RadialDimension(value) =
            &mut nonpositive.sketches[0].constraints[0]
        else {
            unreachable!()
        };
        value.value = 0.0;
        assert_eq!(
            validate_document_v4(&nonpositive).unwrap_err().code,
            ErrorCode::InvalidNumber
        );

        let mut self_reference = valid_document();
        let SketchConstraintV4::EqualRadius(value) = &mut self_reference.sketches[0].constraints[1]
        else {
            unreachable!()
        };
        value.second_curve_id = value.first_curve_id.clone();
        assert_eq!(
            validate_document_v4(&self_reference).unwrap_err().code,
            ErrorCode::InvalidReference
        );
    }
}
