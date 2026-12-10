//! collectBuildings + the lightweight-buildable helpers -- port of
//! sav_map_data.py lines ~906-1037 (_findLightweightBuildableGroups,
//! _lightweightBeamLengthCm, _newBuildingBucket, _appendBuildingInstance,
//! collectBuildings).

use crate::extract::{find_prop, vector_prop};
use crate::mapdata::categories::{categorize_subcategory, categorize_type_path, is_hidden_class};
use crate::mapdata::consts::*;
use crate::mapdata::geometry::{
    footprint_center_offset_world_cm, footprint_for_instance, footprint_pixels, project_xy,
    world_z_to_meters,
};
use crate::mapdata::jsonval::{jnum, py_hypot};
use crate::mapdata::names::readable_label;
use crate::mapdata::props;
use crate::mapdata::scan::{SaveScan, Slot};
use crate::store::*;
use indexmap::IndexMap;
use serde_json::{json, Map, Value};

fn f3(v: [f32; 3]) -> [f64; 3] {
    [v[0] as f64, v[1] as f64, v[2] as f64]
}

fn f4(v: [f32; 4]) -> [f64; 4] {
    [v[0] as f64, v[1] as f64, v[2] as f64, v[3] as f64]
}

/// _findLightweightBuildableGroups: the FGLightweightBuildableSubsystem
/// actor's decoded actorSpecificInfo minus the leading lightweightVersion --
/// [(buildItemTypePath, [instance, ...]), ...].
pub(crate) fn find_lightweight_buildable_groups<'s>(
    scan: &'s SaveScan<'_>,
) -> &'s [LightweightGroup] {
    match scan.lightweight_subsystem_object().map(|o| &o.actor_specific) {
        Some(ActorSpecific::Lightweight { items, .. }) => items,
        _ => &[],
    }
}

/// _lightweightBeamLengthCm: BeamLength (FloatProperty, centimeters, f32
/// widened to f64) off the per-instance data property; None when the
/// property is absent or the instance carries no data property at all.
/// (Python `if not lightweightDataProperty` only fires on None -- the
/// converted (properties, propertyTypes) tuple is always truthy.)
fn lightweight_beam_length_cm(instance: &LightweightInstance, data: &[u8]) -> Option<f64> {
    let pl = instance.data_property.as_ref()?;
    props::float(pl, data, b"BeamLength")
}

struct Bucket {
    label: String,
    points: Vec<Value>,
    ids: Vec<Value>,
    footprint_pixels: Option<[f64; 2]>,
    /// Sparse pointIndex -> flat rotated-silhouette polygon, in point
    /// insertion order (a Python dict with int keys; orjson OPT_NON_STR_KEYS
    /// serializes them as decimal strings).
    tilted_footprints: Vec<(usize, Vec<f64>)>,
    max_footprint_radius: f64,
    /// Conveyor lifts only: per-point height in meters (the length of the
    /// mTopTransform translation), parallel to `ids`. Empty for every other
    /// type, and then left out of the JSON.
    lift_heights: Vec<Value>,
}

/// Matches the Mk-numbered lift classes only -- "Lift" alone also hits
/// Build_FoundationPassthrough_Lift_C (a floor hole). Same anchor as
/// filters.js's CONVEYOR_LIFT_CLASS_PATTERN.
fn is_conveyor_lift(type_path: &str) -> bool {
    type_path.contains("Build_ConveyorLiftMk")
}

/// A lift's height in meters: its mTopTransform translation is the top end,
/// actor-local, in centimeters. Its length is the lift's run whatever the
/// actor's rotation (lifts going down have a negative Z). 0 when the
/// object won't parse or carries no top transform.
fn conveyor_lift_height_m(scan: &SaveScan, slot: Slot) -> f64 {
    let data = scan.data();
    let Some(object) = scan.parse_object(slot) else { return 0.0 };
    match find_prop(&object.properties, data, b"mTopTransform") {
        Some(PropertyValue::Struct(StructValue::Props(pl))) => match vector_prop(pl, data, b"Translation") {
            Some([x, y, z]) => (x * x + y * y + z * z).sqrt() / 100.0,
            None => 0.0,
        },
        _ => 0.0,
    }
}

/// _newBuildingBucket.
fn new_building_bucket(type_path: &str) -> Bucket {
    let footprint = footprint_pixels(type_path);
    Bucket {
        label: readable_label(type_path),
        points: Vec::new(),
        ids: Vec::new(),
        tilted_footprints: Vec::new(),
        lift_heights: Vec::new(),
        // math.hypot(a, b) if footprint is not None else 0.0.
        max_footprint_radius: match footprint {
            Some([a, b]) => py_hypot(a, b),
            None => 0.0,
        },
        footprint_pixels: footprint,
    }
}

/// _appendBuildingInstance.
fn append_building_instance(
    bucket: &mut Bucket,
    type_path: &str,
    rotation: [f64; 4],
    position: [f64; 3],
    instance_id: String,
    beam_length_cm: Option<f64>,
) {
    // The point is where the footprint is drawn centered, so it goes at the
    // footprint's center, which for a few buildings isn't the actor origin.
    let (mut x, mut y) = (position[0], position[1]);
    if bucket.footprint_pixels.is_some() {
        if let Some([ox, oy]) = footprint_center_offset_world_cm(type_path, rotation) {
            x += ox;
            y += oy;
        }
    }
    let [px, py] = project_xy(x, y);
    let (yaw, tilted_polygon) = footprint_for_instance(
        type_path,
        rotation,
        bucket.footprint_pixels.as_ref(),
        beam_length_cm,
    );
    if let Some(polygon) = tilted_polygon {
        // max(hypot(p[i], p[i+1]) for pairs) -- Python max fold: the first
        // value wins ties, strictly-greater replaces.
        let mut polygon_radius = py_hypot(polygon[0], polygon[1]);
        for i in (2..polygon.len()).step_by(2) {
            let radius = py_hypot(polygon[i], polygon[i + 1]);
            if radius > polygon_radius {
                polygon_radius = radius;
            }
        }
        bucket.tilted_footprints.push((bucket.ids.len(), polygon));
        if polygon_radius > bucket.max_footprint_radius {
            bucket.max_footprint_radius = polygon_radius;
        }
    }
    bucket.points.push(jnum(px));
    bucket.points.push(jnum(py));
    bucket.points.push(jnum(yaw));
    bucket.points.push(jnum(world_z_to_meters(position[2])));
    bucket.ids.push(Value::String(instance_id));
}

/// collectBuildings -- payload["buildingCategories"].
pub fn collect_buildings(scan: &SaveScan) -> Value {
    let data = scan.data();
    let line_rendered = line_rendered_type_paths();
    // category -> typePath -> bucket, both insertion-ordered (Python dict
    // semantics): category/typePath order follows each typePath's FIRST
    // instance, bucket contents follow per-typePath save order.
    let mut category_buckets: IndexMap<&'static str, IndexMap<String, Bucket>> = IndexMap::new();

    for (_, seq_headers) in &scan.actor_seqs_by_type_path {
        // The bucket's key bytes come from its first actor; use that actor's
        // StrRef so wide (UTF-16) type paths decode exactly like Python str.
        let type_path = scan.actor(seq_headers[0].1).type_path.to_string(data);
        // The HUB (Build_TradingPost) is deliberately NOT excluded here: it
        // renders as a real 14x26m building (Special -> "The HUB", clearance
        // data from buildings.json) alongside collect_hub's icon pin.
        if line_rendered.contains(type_path.as_str())
            || EXCLUDED_BUILDING_TYPE_PATHS.contains(&type_path.as_str())
            || is_hidden_class(&type_path)
        {
            continue;
        }
        if VEHICLE_ICONS_BY_TYPE_PATH.iter().any(|(p, _)| *p == type_path) {
            continue; // Surfaced by collectVehicles, not an "Unknown" building.
        }
        if !(type_path.contains("/Buildable/") || type_path.contains("/Build_")) {
            continue;
        }
        let category = categorize_type_path(&type_path);
        let bucket = category_buckets
            .entry(category)
            .or_default()
            .entry(type_path.clone())
            .or_insert_with(|| new_building_bucket(&type_path));
        let is_lift = is_conveyor_lift(&type_path);
        for &(_, slot) in seq_headers {
            let actor = scan.actor(slot);
            if is_lift {
                bucket.lift_heights.push(jnum(conveyor_lift_height_m(scan, slot)));
            }
            append_building_instance(
                bucket,
                &type_path,
                f4(actor.rotation),
                f3(actor.position),
                props::lossy(actor.instance_name.bytes(data)),
                None,
            );
        }
    }

    for group in find_lightweight_buildable_groups(scan) {
        let type_path = group.type_path.to_string(data);
        if line_rendered.contains(type_path.as_str())
            || EXCLUDED_BUILDING_TYPE_PATHS.contains(&type_path.as_str())
            || is_hidden_class(&type_path)
        {
            continue;
        }
        let category = categorize_type_path(&type_path);
        let bucket = category_buckets
            .entry(category)
            .or_default()
            .entry(type_path.clone())
            .or_insert_with(|| new_building_bucket(&type_path));
        // `idx` counts removed slots too: it's the record's index in the
        // group, which the editor's lightweight refs address.
        for (idx, instance) in group.instances.iter().enumerate() {
            if instance.is_removed() {
                continue;
            }
            append_building_instance(
                bucket,
                &type_path,
                instance.rotation,
                instance.position,
                format!("LightweightBuildable:{}:{}", type_path, idx),
                lightweight_beam_length_cm(instance, data),
            );
        }
    }

    let mut building_categories: Vec<Value> = Vec::new();
    for (category, type_buckets) in category_buckets {
        let mut types: Vec<Value> = Vec::new();
        for (type_path, bucket) in type_buckets {
            let footprint: Value = match bucket.footprint_pixels {
                Some([a, b]) => json!([jnum(a), jnum(b)]),
                None => Value::Null,
            };
            // `bucket["tiltedFootprints"] or None`: {} -> None.
            let tilted: Value = if bucket.tilted_footprints.is_empty() {
                Value::Null
            } else {
                let mut map = Map::new();
                for (idx, polygon) in bucket.tilted_footprints {
                    map.insert(
                        idx.to_string(),
                        Value::Array(polygon.into_iter().map(jnum).collect()),
                    );
                }
                Value::Object(map)
            };
            let mut entry = json!({
                "typePath": type_path,
                "label": bucket.label,
                "points": bucket.points,
                "ids": bucket.ids,
                "footprintPixels": footprint,
                "tiltedFootprints": tilted,
                "maxFootprintRadius": jnum(bucket.max_footprint_radius),
                "renderType": if bucket.footprint_pixels.is_some() { "rect" } else { "circle" },
                "subcategory": categorize_subcategory(&type_path),
            });
            if !bucket.lift_heights.is_empty() {
                entry["liftHeights"] = Value::Array(bucket.lift_heights);
            }
            types.push(entry);
        }
        building_categories.push(json!({"category": category, "types": types}));
    }
    Value::Array(building_categories)
}
