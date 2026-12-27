//! Source-only document-v5 validation. Legacy readers remain independent.
use crate::*;
use std::collections::{HashMap, HashSet};

fn legacy(c: &SketchConstraintV5) -> Option<SketchConstraintV4> {
    match c {
        SketchConstraintV5::Distance(v) => Some(SketchConstraintV4::Distance(v.clone())),
        SketchConstraintV5::FixedPoint(v) => Some(SketchConstraintV4::FixedPoint(v.clone())),
        SketchConstraintV5::Horizontal(v) => Some(SketchConstraintV4::Horizontal(v.clone())),
        SketchConstraintV5::Vertical(v) => Some(SketchConstraintV4::Vertical(v.clone())),
        SketchConstraintV5::Parallel(v) => Some(SketchConstraintV4::Parallel(v.clone())),
        SketchConstraintV5::Perpendicular(v) => Some(SketchConstraintV4::Perpendicular(v.clone())),
        SketchConstraintV5::EqualLength(v) => Some(SketchConstraintV4::EqualLength(v.clone())),
        SketchConstraintV5::Angle(v) => Some(SketchConstraintV4::Angle(v.clone())),
        SketchConstraintV5::RadialDimension(v) => {
            Some(SketchConstraintV4::RadialDimension(v.clone()))
        }
        SketchConstraintV5::EqualRadius(v) => Some(SketchConstraintV4::EqualRadius(v.clone())),
        SketchConstraintV5::Concentric(v) => Some(SketchConstraintV4::Concentric(v.clone())),
        _ => None,
    }
}

pub fn validate_document_v5(document: &CadDocumentV5) -> Result<(), ContractError> {
    if document.document_version != 5 {
        return Err(ContractError::new(
            ErrorCode::UnsupportedDocumentVersion,
            "Document v5 requires documentVersion 5.",
        )
        .at_path("$.documentVersion"));
    }
    validate_document_v4(&CadDocumentV4 {
        document_version: 4,
        units: document.units,
        features: document.features.clone(),
        sketches: document
            .sketches
            .iter()
            .map(|s| SketchV4 {
                id: s.id.clone(),
                name: s.name.clone(),
                plane: s.plane,
                entities: s.entities.clone(),
                constraints: s.constraints.iter().filter_map(legacy).collect(),
            })
            .collect(),
    })
    .map_err(|mut error| {
        // Legacy validation operates on a filtered view. Restore source indices.
        if let Some(path) = &error.path {
            for (si, sketch) in document.sketches.iter().enumerate() {
                for (filtered, (original, _)) in sketch
                    .constraints
                    .iter()
                    .enumerate()
                    .filter(|(_, c)| legacy(c).is_some())
                    .enumerate()
                {
                    let prefix = format!("$.sketches[{si}].constraints[{filtered}]");
                    if let Some(suffix) = path.strip_prefix(&prefix) {
                        error.path =
                            Some(format!("$.sketches[{si}].constraints[{original}]{suffix}"));
                        return error;
                    }
                }
            }
        }
        error
    })?;
    let mut ids = HashSet::new();
    let owners: HashMap<_, _> = document
        .sketches
        .iter()
        .flat_map(|s| s.entities.iter().map(move |e| (e.id(), s.id.as_str())))
        .collect();
    for s in &document.sketches {
        ids.insert(s.id.as_str());
        for e in &s.entities {
            ids.insert(e.id());
        }
    }
    for f in &document.features {
        ids.insert(f.id());
    }
    for (si, sketch) in document.sketches.iter().enumerate() {
        let local: HashMap<_, _> = sketch.entities.iter().map(|e| (e.id(), e)).collect();
        for (ci, constraint) in sketch.constraints.iter().enumerate() {
            let path = format!("$.sketches[{si}].constraints[{ci}]");
            let id = constraint.id();
            if id.is_empty() || id.trim() != id {
                return Err(ContractError::new(
                    ErrorCode::InvalidId,
                    "Constraint ID must be nonempty without surrounding whitespace.",
                )
                .at_path(format!("{path}.id")));
            }
            if !ids.insert(id) {
                return Err(ContractError::new(
                    ErrorCode::DuplicateId,
                    "IDs must be unique document-wide.",
                )
                .at_path(format!("{path}.id"))
                .with_reference(id));
            }
            let entity = |id: &str, field: &str| -> Result<&SketchEntityV1, ContractError> {
                local.get(id).copied().ok_or_else(|| {
                    ContractError::new(
                        if owners.contains_key(id) {
                            ErrorCode::InvalidReference
                        } else {
                            ErrorCode::MissingReference
                        },
                        "Incidence reference must resolve in the same sketch.",
                    )
                    .at_path(format!("{path}.{field}"))
                    .with_reference(id)
                })
            };
            let point = |r: &EntityPointReferenceV1, field: &str| -> Result<(), ContractError> {
                if !entity(&r.entity_id, field)?.supports_point(r.point) {
                    return Err(ContractError::new(
                        ErrorCode::InvalidReference,
                        "Unsupported point role for this entity.",
                    )
                    .at_path(format!("{path}.{field}.point"))
                    .with_reference(&r.entity_id));
                }
                Ok(())
            };
            let invalid = |field: &str| {
                ContractError::new(
                    ErrorCode::InvalidReference,
                    "Incidence requires distinct supported handles and the specified entity kind.",
                )
                .at_path(format!("{path}.{field}"))
                .with_reference(id)
            };
            match constraint {
                SketchConstraintV5::Coincident(v) => {
                    point(&v.first, "first")?;
                    point(&v.second, "second")?;
                    if v.first == v.second {
                        return Err(invalid("second"));
                    }
                }
                SketchConstraintV5::PointOnLine(v) => {
                    point(&v.point, "point")?;
                    if !matches!(entity(&v.line_id, "lineId")?, SketchEntityV1::Line(_))
                        || v.point.entity_id == v.line_id
                    {
                        return Err(invalid("lineId"));
                    }
                }
                SketchConstraintV5::PointOnCircle(v) => {
                    point(&v.point, "point")?;
                    if !matches!(entity(&v.circle_id, "circleId")?, SketchEntityV1::Circle(_))
                        || v.point.entity_id == v.circle_id
                    {
                        return Err(invalid("circleId"));
                    }
                }
                _ => {}
            }
        }
    }
    Ok(())
}
