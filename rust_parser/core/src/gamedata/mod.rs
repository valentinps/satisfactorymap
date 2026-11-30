//! Embedded static game data: the generated tables from game_data/ compiled
//! into the binary via include_str! and parsed once on first use. Single
//! source of truth stays in the repo's game_data/ directory; compiling this
//! crate therefore requires game_data extracted (same prerequisite the app
//! itself has always had).
//!
//! Two sources, split by who writes them:
//!
//! - game_data/curated/*.json: hand-maintained inputs, committed. Nothing
//!   generates these; they are edited by a person.
//! - game_data/generated/{docs,world}/*.json: everything game_data/extract_all.py
//!   produces -- gitignored, and shipped separately in game_data.zip (see
//!   game_data/README.md). docs/ comes from the game's Docs.json
//!   (documented in game_data/SCHEMA.md); world/ from the FModel level-export
//!   dump. Neither is in the repository, so a clone must run extract_all.py
//!   or unpack the archive before this crate will compile.

use indexmap::IndexMap;
use serde::Deserialize;
use std::sync::OnceLock;

/// {pathName: (descClass, purityName, (x,y,z), coreName|null)}
pub type ResourcePurityMap = IndexMap<String, (String, String, [f64; 3], Option<String>)>;

/// {pathName: (x,y,z)}
pub type SlugMap = IndexMap<String, [f64; 3]>;

/// {pathName: (id, quat, pos, metadata)} -- somersloops / mercer spheres /
/// crash sites all share this shape; metadata is heterogeneous.
pub type CollectibleMap =
    IndexMap<String, (String, [f64; 4], [f64; 3], serde_json::Map<String, serde_json::Value>)>;

#[derive(Deserialize)]
pub struct PowerSlugs {
    pub blue: SlugMap,
    pub yellow: SlugMap,
    pub purple: SlugMap,
}

/// creatures.json: official display name + icon per creature class (see
/// game_data/extractors/extract_spawners.py). The map uses this table as the
/// roster of what counts as a creature; it does NOT take names from it --
/// two Forest Spitter variants share a displayName here, so species are named
/// through readable_label instead (see collect_spawners).
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatureInfo {
    pub display_name: String,
    pub icon: Option<String>,
}

/// creatureSpawners.json: {creatureShortClass|"unknown": {instancePathName: [x,y,z]}}
pub type CreatureSpawnerMap = IndexMap<String, IndexMap<String, [f64; 3]>>;

/// worldBounds.json's `perimeter`: the safe side of the map's damaging edge
/// (see game_data/extractors/extract_world_bounds.py). Static world geometry
/// -- identical for every save, like the creature spawners.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Perimeter {
    /// Closed loop in world cm; the first point is NOT repeated at the end.
    pub polygon: Vec<[f64; 2]>,
    /// World cm: the damage slabs start above this / below this. None if the
    /// dump ever stops carrying one of them.
    pub ceiling_z: Option<f64>,
    pub floor_z: Option<f64>,
}

/// worldBounds.json's `water`: where the swimmable, extractor-valid water
/// ends -- which is nowhere near where the rendered ocean ends.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaterLimit {
    /// Closed loop in world cm; first point NOT repeated.
    pub outer_ring: Vec<[f64; 2]>,
    /// [minX, minY, maxX, maxY] over every water volume.
    pub extent_bbox: [f64; 4],
    /// [minX, minY, maxX, maxY] of the rendered ocean planes (far larger).
    pub visual_ocean_bbox: Option<[f64; 4]>,
}

#[derive(Deserialize)]
pub struct WorldBounds {
    pub perimeter: Perimeter,
    pub water: WaterLimit,
}

/// caves.json: one connected cave system, traced from the cooked level data
/// (see game_data/extractors/extract_caves.py). Static world geometry -- the
/// same for every save, like the creature spawners.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cave {
    pub id: String,
    /// The game's own name for the cave, when it named it; else None (the
    /// payload numbers those instead).
    pub name: Option<String>,
    /// [minX, minY, maxX, maxY] in world cm.
    pub bbox: [f64; 4],
    /// [minZ, maxZ] in world cm; None when no source carried a Z.
    pub z_range: Option<[f64; 2]>,
    pub area_m2: f64,
    /// Atmosphere volume actor names inside this cave (traceability only).
    #[allow(dead_code)]
    pub volumes: Vec<String>,
    /// Outer rings, each a flat [x0, y0, x1, y1, ...] loop in world cm; the
    /// first point is NOT repeated at the end.
    pub rings: Vec<Vec<f64>>,
}

#[derive(Deserialize)]
pub struct Caves {
    pub caves: Vec<Cave>,
}

/// water.json: one connected body of pumpable water -- a lake, river or
/// stretch of ocean a Water Extractor accepts -- traced from the game's water
/// volumes, the landscape heightfield and the map render (see
/// game_data/extractors/extract_water.py). Static world geometry.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaterBody {
    pub id: String,
    /// "ocean" or "lake" (rivers included).
    pub kind: String,
    /// Water surface altitude, world cm.
    pub surface_z: f64,
    pub area_m2: f64,
    /// [minX, minY, maxX, maxY] in world cm.
    #[allow(dead_code)]
    pub bbox: [f64; 4],
    /// Flat [x0, y0, x1, y1, ...] loops in world cm, first point NOT repeated.
    /// The first is the outer boundary; the rest are holes (islands, or the
    /// coastline for the ocean).
    pub rings: Vec<Vec<f64>>,
}

/// Empty when the build had no water.json (see build.rs).
#[derive(Deserialize)]
pub struct Water {
    pub bodies: Vec<WaterBody>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypePaths {
    pub conveyor_belts: Vec<String>,
    pub miners: Vec<String>,
    pub mined_resources: Vec<String>,
    pub power_line: Vec<String>,
    pub crash_site: String,
}

pub struct GameData {
    // -- game_data/generated/world/ (FModel level-export extracts) --
    pub resource_purity: ResourcePurityMap,
    pub power_slugs: PowerSlugs,
    pub somersloops: CollectibleMap,
    pub mercer_spheres: CollectibleMap,
    pub crash_sites: CollectibleMap,
    /// {itemFullPath: [(count, (x,y,z), instanceName)]}
    pub free_dropped_items: IndexMap<String, Vec<(i64, [f64; 3], String)>>,
    pub readable_name_corrections: IndexMap<String, String>,
    pub type_paths: TypePaths,
    pub world_bounds: WorldBounds,
    pub caves: Caves,
    pub water: Water,

    // -- game_data/generated/docs/ + game_data/curated/ --
    // Kept as ordered JSON maps: consumers pick the fields they need, and
    // iteration order must match Python's json.load dict order.
    pub building_categories: serde_json::Map<String, serde_json::Value>,
    pub category_labels: serde_json::Map<String, serde_json::Value>,
    pub category_overrides: serde_json::Map<String, serde_json::Value>,
    pub buildings: serde_json::Map<String, serde_json::Value>,
    pub items: serde_json::Map<String, serde_json::Value>,
    pub recipes: serde_json::Map<String, serde_json::Value>,
    pub schematics: serde_json::Map<String, serde_json::Value>,
    pub game_phases: serde_json::Map<String, serde_json::Value>,
    // -- game_data/generated/world/ (see extract_spawners.py) --
    pub creatures: IndexMap<String, CreatureInfo>,
    pub creature_spawners: CreatureSpawnerMap,
}

macro_rules! embed {
    ($path:literal) => {
        include_str!(concat!("../../../../game_data/", $path))
    };
}

fn parse<T: serde::de::DeserializeOwned>(name: &str, s: &str) -> T {
    serde_json::from_str(s).unwrap_or_else(|e| panic!("embedded {} is invalid: {}", name, e))
}

/// The embedded tables, parsed on first use.
pub fn get() -> &'static GameData {
    static DATA: OnceLock<GameData> = OnceLock::new();
    DATA.get_or_init(|| GameData {
        resource_purity: parse("resourcePurity.json", embed!("generated/world/resourcePurity.json")),
        power_slugs: parse("powerSlugs.json", embed!("generated/world/powerSlugs.json")),
        somersloops: parse("somersloops.json", embed!("generated/world/somersloops.json")),
        mercer_spheres: parse("mercerSpheres.json", embed!("generated/world/mercerSpheres.json")),
        crash_sites: parse("crashSites.json", embed!("generated/world/crashSites.json")),
        free_dropped_items: parse(
            "freeDroppedItems.json",
            embed!("generated/world/freeDroppedItems.json"),
        ),
        readable_name_corrections: parse(
            "readableNameCorrections.json",
            embed!("curated/readableNameCorrections.json"),
        ),
        type_paths: parse("typePaths.json", embed!("curated/typePaths.json")),
        world_bounds: parse("worldBounds.json", embed!("generated/world/worldBounds.json")),
        caves: parse("caves.json", embed!("generated/world/caves.json")),
        water: parse("water.json", include_str!(concat!(env!("OUT_DIR"), "/water.json"))),
        building_categories: parse(
            "buildingCategories.json",
            embed!("generated/docs/buildingCategories.json"),
        ),
        category_labels: parse("categoryLabels.json", embed!("curated/categoryLabels.json")),
        category_overrides: parse("categoryOverrides.json", embed!("curated/categoryOverrides.json")),
        buildings: parse("buildings.json", embed!("generated/docs/buildings.json")),
        items: parse("items.json", embed!("generated/docs/items.json")),
        recipes: parse("recipes.json", embed!("generated/docs/recipes.json")),
        schematics: parse("schematics.json", embed!("generated/docs/schematics.json")),
        game_phases: parse("gamePhases.json", embed!("generated/docs/gamePhases.json")),
        creatures: parse("creatures.json", embed!("generated/world/creatures.json")),
        creature_spawners: parse(
            "creatureSpawners.json",
            embed!("generated/world/creatureSpawners.json"),
        ),
    })
}

mod item_icons {
    include!(concat!(env!("OUT_DIR"), "/item_icon_stems.rs"));
}

/// Whether icons/items/<stem>.png was extracted (compile-time snapshot of
/// the icons dir -- see build.rs; replaces Python's per-call
/// os.path.exists).
pub fn has_item_icon(stem: &str) -> bool {
    item_icons::ITEM_ICON_STEMS.binary_search(&stem).is_ok()
}

impl crate::object::ClassTables {
    /// ClassTables from the embedded tables (the Python binding instead
    /// receives them from sav_data at call time; both originate from
    /// sav_data.data.CONVEYOR_BELTS).
    pub fn embedded() -> Self {
        crate::object::ClassTables { conveyor_belts: get().type_paths.conveyor_belts.clone() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_tables_parse_and_have_expected_sizes() {
        let d = get();
        assert_eq!(d.readable_name_corrections.len(), 935);
        assert_eq!(d.type_paths.conveyor_belts.len(), 12);
        assert_eq!(d.type_paths.miners.len(), 7);
        assert_eq!(d.type_paths.mined_resources.len(), 4);
        assert_eq!(d.type_paths.power_line.len(), 2);
        assert!(d.type_paths.crash_site.contains("BP_DropPod"));
        assert!(d.resource_purity.len() > 500, "resource purity {}", d.resource_purity.len());
        assert!(d.power_slugs.blue.len() > 100);
        assert!(d.power_slugs.yellow.len() > 100);
        assert!(d.power_slugs.purple.len() > 50);
        assert!(d.somersloops.len() > 80, "somersloops {}", d.somersloops.len());
        assert!(d.mercer_spheres.len() > 200);
        assert!(d.crash_sites.len() > 90);
        assert!(d.free_dropped_items.len() >= 50);
        // The map's edge: a closed polygon around a ~7.9 x 7.0 km area, and a
        // water ring inside the same order of magnitude. Loose bounds -- this
        // guards against an empty/garbled table, not against a map change.
        let perimeter = &d.world_bounds.perimeter;
        assert!(perimeter.polygon.len() >= 4, "perimeter {:?}", perimeter.polygon.len());
        assert!(perimeter.ceiling_z.unwrap_or(0.0) > 0.0);
        assert!(perimeter.floor_z.unwrap_or(0.0) < 0.0);
        let width = perimeter.polygon.iter().map(|p| p[0]).fold(f64::MIN, f64::max)
            - perimeter.polygon.iter().map(|p| p[0]).fold(f64::MAX, f64::min);
        assert!((500_000.0..1_500_000.0).contains(&width), "perimeter width {width}");
        assert!(d.world_bounds.water.outer_ring.len() >= 4);
        assert!(d.caves.caves.len() > 50, "caves {}", d.caves.caves.len());
        assert!(d.caves.caves.iter().all(|c| !c.rings.is_empty()));
        // Every ring is a flat x,y list of at least a triangle.
        assert!(d
            .caves
            .caves
            .iter()
            .all(|c| c.rings.iter().all(|r| r.len() >= 6 && r.len() % 2 == 0)));
        assert!(d.buildings.len() > 400);
        assert!(d.recipes.len() > 300);
        assert!(d.schematics.len() > 200);
        assert!(!d.game_phases.is_empty());
        assert!(d.creatures.len() >= 20, "creatures {}", d.creatures.len());
        let spawner_total: usize = d.creature_spawners.values().map(|m| m.len()).sum();
        assert!(spawner_total > 2000, "creature spawners {spawner_total}");
        // Every spawner class has a name row (the extractor warns otherwise).
        assert!(d
            .creature_spawners
            .keys()
            .all(|c| c == "unknown" || d.creatures.contains_key(c)));
        // Purity names are enum names.
        let (_, purity, _, _) = d.resource_purity.values().next().unwrap();
        assert!(["UNKNOWN", "IMPURE", "NORMAL", "PURE"].contains(&purity.as_str()));
    }

    #[test]
    fn class_tables_embedded_matches_sav_data() {
        let t = crate::object::ClassTables::embedded();
        assert!(t.conveyor_belts.iter().all(|p| p.contains("Conveyor")));
    }
}
