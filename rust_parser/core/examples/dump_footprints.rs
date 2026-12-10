//! Dumps every building class's drawn footprint rectangle in its own actor
//! frame, for the building-sprite bake (game_data/extractors/
//! bake_building_sprites.py). It goes through the same functions the map
//! payload uses, so a sprite baked over this rectangle covers exactly the
//! rect the map draws.
//!
//!     cargo run --example dump_footprints > footprints.json
//!
//! Output: {ClassName: [centerXCm, centerYCm, halfXCm, halfYCm]}. Half
//! extents run along actor X (the rect's "width") and actor Y ("depth").

use sav_core::gamedata;
use sav_core::mapdata::geometry::{
    footprint_center_offset_world_cm, footprint_pixels, meters_to_pixel_length,
};

fn main() {
    let px_per_cm = meters_to_pixel_length(1.0) / 100.0;
    let identity = [0.0, 0.0, 0.0, 1.0];
    let mut out = serde_json::Map::new();
    for class_name in gamedata::get().buildings.keys() {
        let type_path = format!("/Game/{0}.{0}", class_name);
        let Some([half_x_px, half_y_px]) = footprint_pixels(&type_path) else {
            continue;
        };
        let [cx, cy] = footprint_center_offset_world_cm(&type_path, identity).unwrap_or([0.0, 0.0]);
        out.insert(
            class_name.clone(),
            serde_json::json!([cx, cy, half_x_px / px_per_cm, half_y_px / px_per_cm]),
        );
    }
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
}
