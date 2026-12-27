//! Source-only document-v6 validation. Legacy readers remain independent.

use crate::document::{CadDocumentV5, SketchConstraintV5, SketchEntityV1, SketchV5};
use crate::document_v6::{CadDocumentV6, SketchConstraintV6, TangentConstraintV6};
use crate::{
    validate_document_v5, ContractError, EntityPointReferenceV1, EntityPointV1, ErrorCode,
};
use std::collections::{HashMap, HashSet};

fn legacy(constraint: &SketchConstraintV6) -> Option<SketchConstraintV5> {
    match constraint {
        SketchConstraintV6::Distance(value) => Some(SketchConstraintV5::Distance(value.clone())),
        SketchConstraintV6::FixedPoint(value) => {
            Some(SketchConstraintV5::FixedPoint(value.clone()))
        }
        SketchConstraintV6::Horizontal(value) => {
            Some(SketchConstraintV5::Horizontal(value.clone()))
        }
        SketchConstraintV6::Vertical(value) => Some(SketchConstraintV5::Vertical(value.clone())),
        SketchConstraintV6::Parallel(value) => Some(SketchConstraintV5::Parallel(value.clone())),
        SketchConstraintV6::Perpendicular(value) => {
            Some(SketchConstraintV5::Perpendicular(value.clone()))
        }
        SketchConstraintV6::EqualLength(value) => {
            Some(SketchConstraintV5::EqualLength(value.clone()))
        }
        SketchConstraintV6::Angle(value) => Some(SketchConstraintV5::Angle(value.clone())),
        SketchConstraintV6::RadialDimension(value) => {
            Some(SketchConstraintV5::RadialDimension(value.clone()))
        }
        SketchConstraintV6::EqualRadius(value) => {
            Some(SketchConstraintV5::EqualRadius(value.clone()))
        }
        SketchConstraintV6::Concentric(value) => {
            Some(SketchConstraintV5::Concentric(value.clone()))
        }
        SketchConstraintV6::Coincident(value) => {
            Some(SketchConstraintV5::Coincident(value.clone()))
        }
        SketchConstraintV6::PointOnLine(value) => {
            Some(SketchConstraintV5::PointOnLine(value.clone()))
        }
        SketchConstraintV6::PointOnCircle(value) => {
            Some(SketchConstraintV5::PointOnCircle(value.clone()))
        }
        SketchConstraintV6::Tangent(_) => None,
    }
}

fn point_role(point: EntityPointV1) -> &'static str {
    match point {
        EntityPointV1::Start => "start",
        EntityPointV1::End => "end",
        EntityPointV1::Center => "center",
    }
}

fn same_handle(first: &EntityPointReferenceV1, second: &EntityPointReferenceV1) -> bool {
    first.entity_id == second.entity_id && first.point == second.point
}

fn same_coincident_component(
    first: &EntityPointReferenceV1,
    second: &EntityPointReferenceV1,
    constraints: &[SketchConstraintV6],
) -> bool {
    let mut frontier = vec![first.clone()];
    let mut visited: Vec<EntityPointReferenceV1> = Vec::new();

    while let Some(current) = frontier.pop() {
        if same_handle(&current, second) {
            return true;
        }
        if visited.iter().any(|seen| same_handle(seen, &current)) {
            continue;
        }
        visited.push(current.clone());

        for constraint in constraints {
            let SketchConstraintV6::Coincident(coincident) = constraint else {
                continue;
            };
            if same_handle(&coincident.first, &current)
                && !visited
                    .iter()
                    .any(|seen| same_handle(seen, &coincident.second))
            {
                frontier.push(coincident.second.clone());
            }
            if same_handle(&coincident.second, &current)
                && !visited
                    .iter()
                    .any(|seen| same_handle(seen, &coincident.first))
            {
                frontier.push(coincident.first.clone());
            }
        }
    }

    false
}

fn validate_tangent(
    tangent: &TangentConstraintV6,
    path: &str,
    sketch_entities: &HashMap<&str, &SketchEntityV1>,
    entity_owners: &HashMap<&str, &str>,
    constraints: &[SketchConstraintV6],
) -> Result<(), ContractError> {
    let resolve = |reference: &EntityPointReferenceV1,
                   field: &str|
     -> Result<&SketchEntityV1, ContractError> {
        sketch_entities
            .get(reference.entity_id.as_str())
            .copied()
            .ok_or_else(|| {
                ContractError::new(
                    if entity_owners.contains_key(reference.entity_id.as_str()) {
                        ErrorCode::InvalidReference
                    } else {
                        ErrorCode::MissingReference
                    },
                    "Tangent endpoint reference must resolve in the same sketch.",
                )
                .at_path(format!("{path}.{field}.entityId"))
                .with_reference(&reference.entity_id)
            })
    };

    let first_entity = resolve(&tangent.first, "first")?;
    let second_entity = resolve(&tangent.second, "second")?;

    if tangent.first.entity_id == tangent.second.entity_id {
        return Err(ContractError::new(
            ErrorCode::InvalidReference,
            "Tangent must reference two distinct entities.",
        )
        .at_path(format!("{path}.second.entityId"))
        .with_reference(&tangent.second.entity_id));
    }

    let endpoint = |reference: &EntityPointReferenceV1,
                    entity: &SketchEntityV1,
                    field: &str|
     -> Result<&'static str, ContractError> {
        if !matches!(reference.point, EntityPointV1::Start | EntityPointV1::End) {
            return Err(ContractError::new(
                ErrorCode::InvalidReference,
                "Tangent supports only line and arc start/end handles.",
            )
            .at_path(format!("{path}.{field}.point"))
            .with_reference(&reference.entity_id));
        }
        match entity {
            SketchEntityV1::Line(_) => Ok("line"),
            SketchEntityV1::Arc(_) => Ok("arc"),
            SketchEntityV1::Circle(_) => Err(ContractError::new(
                ErrorCode::InvalidReference,
                "Tangent requires exactly one line endpoint and one arc endpoint.",
            )
            .at_path(format!("{path}.{field}.entityId"))
            .with_reference(&reference.entity_id)),
        }
    };

    let first_kind = endpoint(&tangent.first, first_entity, "first")?;
    let second_kind = endpoint(&tangent.second, second_entity, "second")?;
    if first_kind == second_kind {
        return Err(ContractError::new(
            ErrorCode::InvalidReference,
            "Tangent requires exactly one line endpoint and one arc endpoint.",
        )
        .at_path(format!("{path}.second.entityId"))
        .with_reference(&tangent.second.entity_id));
    }

    if !same_coincident_component(&tangent.first, &tangent.second, constraints) {
        return Err(ContractError::new(
            ErrorCode::InvalidReference,
            format!(
                "Tangent endpoints {}.{} and {}.{} must already belong to one explicit Coincident component.",
                tangent.first.entity_id,
                point_role(tangent.first.point),
                tangent.second.entity_id,
                point_role(tangent.second.point)
            ),
        )
        .at_path(format!("{path}.second"))
        .with_reference(&tangent.second.entity_id));
    }

    Ok(())
}

pub fn validate_document_v6(document: &CadDocumentV6) -> Result<(), ContractError> {
    if document.document_version != 6 {
        return Err(ContractError::new(
            ErrorCode::UnsupportedDocumentVersion,
            "Document v6 requires documentVersion 6.",
        )
        .at_path("$.documentVersion"));
    }

    validate_document_v5(&CadDocumentV5 {
        document_version: 5,
        units: document.units,
        features: document.features.clone(),
        sketches: document
            .sketches
            .iter()
            .map(|sketch| SketchV5 {
                id: sketch.id.clone(),
                name: sketch.name.clone(),
                plane: sketch.plane,
                entities: sketch.entities.clone(),
                constraints: sketch.constraints.iter().filter_map(legacy).collect(),
            })
            .collect(),
    })
    .map_err(|mut error| {
        if let Some(path) = &error.path {
            for (sketch_index, sketch) in document.sketches.iter().enumerate() {
                for (filtered, (original, _)) in sketch
                    .constraints
                    .iter()
                    .enumerate()
                    .filter(|(_, constraint)| legacy(constraint).is_some())
                    .enumerate()
                {
                    let prefix = format!("$.sketches[{sketch_index}].constraints[{filtered}]");
                    if let Some(suffix) = path.strip_prefix(&prefix) {
                        error.path = Some(format!(
                            "$.sketches[{sketch_index}].constraints[{original}]{suffix}"
                        ));
                        return error;
                    }
                }
            }
        }
        error
    })?;

    let entity_owners: HashMap<_, _> = document
        .sketches
        .iter()
        .flat_map(|sketch| {
            sketch
                .entities
                .iter()
                .map(move |entity| (entity.id(), sketch.id.as_str()))
        })
        .collect();

    let mut occupied_ids: HashSet<&str> = HashSet::new();
    for sketch in &document.sketches {
        occupied_ids.insert(sketch.id.as_str());
        for entity in &sketch.entities {
            occupied_ids.insert(entity.id());
        }
        for constraint in &sketch.constraints {
            if !matches!(constraint, SketchConstraintV6::Tangent(_)) {
                occupied_ids.insert(constraint.id());
            }
        }
    }
    for feature in &document.features {
        occupied_ids.insert(feature.id());
    }

    for (sketch_index, sketch) in document.sketches.iter().enumerate() {
        let sketch_entities: HashMap<_, _> = sketch
            .entities
            .iter()
            .map(|entity| (entity.id(), entity))
            .collect();

        for (constraint_index, constraint) in sketch.constraints.iter().enumerate() {
            let SketchConstraintV6::Tangent(tangent) = constraint else {
                continue;
            };
            let path = format!("$.sketches[{sketch_index}].constraints[{constraint_index}]");
            if tangent.id.is_empty() || tangent.id.trim() != tangent.id {
                return Err(ContractError::new(
                    ErrorCode::InvalidId,
                    "Constraint ID must be nonempty without surrounding whitespace.",
                )
                .at_path(format!("{path}.id")));
            }
            if !occupied_ids.insert(tangent.id.as_str()) {
                return Err(ContractError::new(
                    ErrorCode::DuplicateId,
                    "IDs must be unique document-wide.",
                )
                .at_path(format!("{path}.id"))
                .with_reference(&tangent.id));
            }
            validate_tangent(
                tangent,
                &path,
                &sketch_entities,
                &entity_owners,
                &sketch.constraints,
            )?;
        }
    }

    Ok(())
}
