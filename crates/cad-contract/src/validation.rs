use crate::command::EngineRequestV1;
use crate::document::{
    CadDocumentV1, EntityPointReferenceV1, FeatureV1, Point2V1, SketchConstraintV1, SketchEntityV1,
};
use crate::error::{ContractError, ErrorCode};
use std::collections::{HashMap, HashSet};

const DOCUMENT_VERSION: u32 = 1;
const PROTOCOL_VERSION: u32 = 1;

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

fn validate_number(value: f64, path: String, requirement: &str) -> Result<(), ContractError> {
    if !value.is_finite() {
        return Err(ContractError::new(
            ErrorCode::InvalidNumber,
            format!("{requirement}; received a non-finite number."),
        )
        .at_path(path));
    }
    Ok(())
}

fn validate_point(point: Point2V1, path: &str) -> Result<(), ContractError> {
    validate_number(
        point.x,
        format!("{path}.x"),
        "Point coordinates must be finite",
    )?;
    validate_number(
        point.y,
        format!("{path}.y"),
        "Point coordinates must be finite",
    )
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

fn validate_reference(
    reference: &EntityPointReferenceV1,
    path: &str,
    containing_sketch_id: &str,
    sketch_entities: &HashMap<&str, &SketchEntityV1>,
    entity_owners: &HashMap<&str, &str>,
) -> Result<(), ContractError> {
    validate_id(&reference.entity_id, format!("{path}.entityId"))?;
    let Some(entity) = sketch_entities.get(reference.entity_id.as_str()) else {
        if let Some(owner_sketch_id) = entity_owners.get(reference.entity_id.as_str()) {
            return Err(ContractError::new(
                ErrorCode::InvalidReference,
                format!(
                    "Entity '{}' belongs to sketch '{}'; v1 constraints in sketch '{}' may reference only entities in that same sketch.",
                    reference.entity_id, owner_sketch_id, containing_sketch_id
                ),
            )
            .at_path(format!("{path}.entityId"))
            .with_reference(&reference.entity_id));
        }
        return Err(ContractError::new(
            ErrorCode::MissingReference,
            format!(
                "Point reference targets missing entity '{}'.",
                reference.entity_id
            ),
        )
        .at_path(format!("{path}.entityId"))
        .with_reference(&reference.entity_id));
    };

    if !entity.supports_point(reference.point) {
        return Err(ContractError::new(
            ErrorCode::InvalidReference,
            format!(
                "Point '{:?}' is not valid for entity '{}'.",
                reference.point, reference.entity_id
            ),
        )
        .at_path(format!("{path}.point"))
        .with_reference(&reference.entity_id));
    }
    Ok(())
}

pub fn validate_document(document: &CadDocumentV1) -> Result<(), ContractError> {
    if document.document_version != DOCUMENT_VERSION {
        return Err(ContractError::new(
            ErrorCode::UnsupportedDocumentVersion,
            format!(
                "Document version '{}' is unsupported; supported version is 1.",
                document.document_version
            ),
        )
        .at_path("$.documentVersion"));
    }

    let mut ids = HashSet::new();
    let mut sketch_ids = HashSet::new();
    let mut entity_owners = HashMap::new();

    for (sketch_index, sketch) in document.sketches.iter().enumerate() {
        let sketch_path = format!("$.sketches[{sketch_index}]");
        register_id(&mut ids, &sketch.id, format!("{sketch_path}.id"))?;
        sketch_ids.insert(sketch.id.as_str());

        for (entity_index, entity) in sketch.entities.iter().enumerate() {
            let entity_path = format!("{sketch_path}.entities[{entity_index}]");
            register_id(&mut ids, entity.id(), format!("{entity_path}.id"))?;
            entity_owners.insert(entity.id(), sketch.id.as_str());

            match entity {
                SketchEntityV1::Line(line) => {
                    validate_point(line.start, &format!("{entity_path}.start"))?;
                    validate_point(line.end, &format!("{entity_path}.end"))?;
                    if line.start == line.end {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            format!("Line '{}' has coincident endpoints.", line.id),
                        )
                        .at_path(format!("{entity_path}.end")));
                    }
                }
                SketchEntityV1::Circle(circle) => {
                    validate_point(circle.center, &format!("{entity_path}.center"))?;
                    validate_number(
                        circle.radius,
                        format!("{entity_path}.radius"),
                        "Circle radius must be finite and greater than zero",
                    )?;
                    if circle.radius <= 0.0 {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            "Circle radius must be greater than zero.",
                        )
                        .at_path(format!("{entity_path}.radius")));
                    }
                }
                SketchEntityV1::Arc(arc) => {
                    validate_point(arc.center, &format!("{entity_path}.center"))?;
                    validate_number(
                        arc.radius,
                        format!("{entity_path}.radius"),
                        "Arc radius must be finite and greater than zero",
                    )?;
                    validate_number(
                        arc.start_angle,
                        format!("{entity_path}.startAngle"),
                        "Arc angles must be finite radians",
                    )?;
                    validate_number(
                        arc.end_angle,
                        format!("{entity_path}.endAngle"),
                        "Arc angles must be finite radians",
                    )?;
                    if arc.radius <= 0.0 {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            "Arc radius must be greater than zero.",
                        )
                        .at_path(format!("{entity_path}.radius")));
                    }
                    if arc.start_angle == arc.end_angle {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            "Arc span must not be zero.",
                        )
                        .at_path(format!("{entity_path}.endAngle")));
                    }
                }
            }
        }

        for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
            let constraint_path = format!("{sketch_path}.constraints[{constraint_index}]");
            register_id(&mut ids, constraint.id(), format!("{constraint_path}.id"))?;
        }
    }

    for (sketch_index, sketch) in document.sketches.iter().enumerate() {
        let sketch_entities: HashMap<&str, &SketchEntityV1> = sketch
            .entities
            .iter()
            .map(|entity| (entity.id(), entity))
            .collect();
        for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
            let constraint_path =
                format!("$.sketches[{sketch_index}].constraints[{constraint_index}]");
            match constraint {
                SketchConstraintV1::Distance(distance) => {
                    validate_reference(
                        &distance.first,
                        &format!("{constraint_path}.first"),
                        &sketch.id,
                        &sketch_entities,
                        &entity_owners,
                    )?;
                    validate_reference(
                        &distance.second,
                        &format!("{constraint_path}.second"),
                        &sketch.id,
                        &sketch_entities,
                        &entity_owners,
                    )?;
                    validate_number(
                        distance.value,
                        format!("{constraint_path}.value"),
                        "Distance must be finite and non-negative",
                    )?;
                    if distance.value < 0.0 {
                        return Err(ContractError::new(
                            ErrorCode::InvalidNumber,
                            "Distance must be non-negative.",
                        )
                        .at_path(format!("{constraint_path}.value")));
                    }
                }
                SketchConstraintV1::FixedPoint(fixed) => {
                    validate_reference(
                        &fixed.point,
                        &format!("{constraint_path}.point"),
                        &sketch.id,
                        &sketch_entities,
                        &entity_owners,
                    )?;
                    validate_point(fixed.position, &format!("{constraint_path}.position"))?;
                }
            }
        }
    }

    for (feature_index, feature) in document.features.iter().enumerate() {
        let feature_path = format!("$.features[{feature_index}]");
        register_id(&mut ids, feature.id(), format!("{feature_path}.id"))?;
        match feature {
            FeatureV1::Extrude(extrude) => {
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
                validate_number(
                    extrude.distance,
                    format!("{feature_path}.distance"),
                    "Extrude distance must be finite and greater than zero",
                )?;
                if extrude.distance <= 0.0 {
                    return Err(ContractError::new(
                        ErrorCode::InvalidNumber,
                        "Extrude distance must be greater than zero.",
                    )
                    .at_path(format!("{feature_path}.distance")));
                }
            }
        }
    }

    Ok(())
}

pub fn validate_request(request: &EngineRequestV1) -> Result<(), ContractError> {
    if request.protocol_version != PROTOCOL_VERSION {
        return Err(ContractError::new(
            ErrorCode::UnsupportedProtocolVersion,
            format!(
                "Protocol version '{}' is unsupported; supported version is 1.",
                request.protocol_version
            ),
        )
        .at_path("$.protocolVersion"));
    }
    validate_id(&request.request_id, "$.requestId".to_owned())?;
    match &request.command {
        crate::command::EngineCommandV1::ValidateDocument { document } => {
            validate_document(document).map_err(|mut error| {
                error.path = error
                    .path
                    .map(|path| path.replacen('$', "$.command.document", 1));
                error
            })
        }
    }
}
