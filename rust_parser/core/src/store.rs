//! SaveStore: the whole parsed save, kept compact on the Rust side.
//! Python-facing handles hold Arc<SaveStore> + indices (see py/).

use crate::reader::{DataRef, StrRef};
use crate::save_header::SaveFileInfo;
use crate::version_data::VersionData;

#[derive(Debug, Clone)]
pub struct ObjectRef {
    pub level_name: StrRef,
    pub path_name: StrRef,
}

#[derive(Debug)]
pub enum Header {
    Actor(ActorHeader),
    Component(ComponentHeader),
}

#[derive(Debug)]
pub struct ActorHeader {
    pub type_path: StrRef,
    pub root_object: StrRef,
    pub instance_name: StrRef,
    pub flags: u32,
    pub need_transform: bool,
    pub rotation: [f32; 4],
    pub position: [f32; 3],
    pub scale: [f32; 3],
    pub was_placed_in_level: bool,
    /// Offset in `SaveStore.data` of the 40-byte rotation/position/scale block.
    pub transform_off: usize,
}

#[derive(Debug)]
pub struct ComponentHeader {
    pub class_name: StrRef,
    pub root_object: StrRef,
    pub instance_name: StrRef,
    pub flags: u32,
    pub parent_actor_name: StrRef,
}

impl Header {
    pub fn instance_name(&self) -> StrRef {
        match self {
            Header::Actor(a) => a.instance_name,
            Header::Component(c) => c.instance_name,
        }
    }
}

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

/// One parsed property list (the unit parseProperties returns). Each entry
/// carries both the value and the retained type metadata so the Python-shape
/// [prop, propTypes] pairs can be reconstructed exactly.
#[derive(Debug, Default)]
pub struct PropList {
    pub props: Vec<Property>,
}

#[derive(Debug)]
pub struct Property {
    pub name: StrRef,
    pub value: PropertyValue,
    pub meta: Vec<Meta>, // retainedPropertyType (starts [name, type, ...])
}

/// Elements of Python's retainedPropertyType lists.
#[derive(Debug)]
pub enum Meta {
    Str(StrRef),
    U8(u8),
    U32(u32),
    U64(u64),
    Null,
    Bytes(DataRef),
    List(Vec<Meta>),
    /// MapProperty with StructProperty values appends `propTypess` (one
    /// propTypes list per entry); reconstructed from the stored PropLists.
    MapStructPropTypes,
}

#[derive(Debug)]
pub enum ByteVal {
    U8(u8),
    Str(StrRef),
}

#[derive(Debug)]
pub enum TextValue {
    /// [flags, 255, isTextCultureInvariant, s]
    NoneHistory { flags: u32, invariant: u32, s: StrRef },
    /// [flags, 0, namespace, key, value]
    Base { flags: u32, namespace: StrRef, key: StrRef, value: StrRef },
    /// [flags, 3, uuid, format, [[argName, argValue, argFlags], ...]]
    ArgumentFormat { flags: u32, uuid: StrRef, format: StrRef, args: Vec<(StrRef, StrRef, u32)> },
    /// [flags, 11, tableId, textKey]
    StringTable { flags: u32, table_id: StrRef, text_key: StrRef },
}

#[derive(Debug)]
pub enum SetValues {
    U32(Vec<u32>),
    Guid(Vec<[u64; 2]>),
    Refs(Vec<ObjectRef>),
}

#[derive(Debug)]
pub enum ArrayValue {
    I32(Vec<i32>),
    I64(Vec<i64>),
    U8(Vec<u8>),
    F32(Vec<f32>),
    F64(Vec<f64>),
    Str(Vec<StrRef>),
    SoftObj(Vec<(ObjectRef, u32)>),
    Refs(Vec<ObjectRef>),
    Text(Vec<TextValue>),
    LinearColor(Vec<[f32; 4]>),
    Vector(Vec<[f64; 3]>),
    Guid(Vec<[u64; 2]>),
    /// Opaque modded blob: one bytes value then None-padding to arrayCount.
    Opaque { blob: DataRef, array_count: u32 },
    /// Array of structs: each element converts to [innerProps, innerPropTypes].
    Structs(Vec<PropList>),
}

#[derive(Debug)]
pub enum InvItemProps {
    One,
    Two,
    Props { type_path: StrRef, props: PropList },
    /// COMPAT EXPERIMENT: pre-1.0 (save version < 44) itemState reference pair.
    LegacyRef { level: StrRef, path: StrRef },
}

#[derive(Debug)]
pub enum StructValue {
    InventoryItem { item_name: StrRef, item_properties: InvItemProps },
    LinearColor([f32; 4]),
    Vector2D([f64; 2]),
    Vector([f64; 3]),
    Quat([f64; 4]),
    Box { vals: [f64; 6], flag: bool },
    FluidBox(f32),
    RailroadTrackPosition(ObjectRef, f32, f32),
    DateTime(i64),
    ClientIdentityInfo { uuid: StrRef, identities: Vec<(u8, DataRef)> },
    Raw(DataRef),
    Props(PropList),
}

#[derive(Debug)]
pub enum MapKey {
    IntVector([i32; 3]),
    Ref(ObjectRef),
    I32(i32),
    Str(StrRef),
}

#[derive(Debug)]
pub enum MapVal {
    Props(PropList),
    Bool(u8),
    I32(i32),
    I64(i64),
    U8(u8),
    F64(f64),
    Ref(ObjectRef),
    /// StrProperty/NameProperty/EnumProperty values (modded saves --
    /// e.g. string-to-string config maps).
    Str(StrRef),
}

#[derive(Debug)]
pub enum PropertyValue {
    Bool(u8),
    Byte { enum_name: Option<StrRef>, value: ByteVal },
    Int8(u8),
    Int(i32),
    UInt32(u32),
    Int64(i64),
    Float(f32),
    Double(f64),
    Enum { enum_name: Option<StrRef>, value: StrRef },
    Str(StrRef),
    Text(TextValue),
    Set { set_type: StrRef, values: SetValues },
    Object(ObjectRef),
    SoftObject(ObjectRef, u32),
    Array(ArrayValue),
    Struct(StructValue),
    Map(Vec<(MapKey, MapVal)>),
}

// ---------------------------------------------------------------------------
// Objects / actor-specific trailing data
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub struct LightweightInstance {
    pub rotation: [f64; 4],
    pub position: [f64; 3],
    pub swatch: ObjectRef,
    pub pattern: ObjectRef,
    pub primary_color: [f32; 4],
    pub secondary_color: [f32; 4],
    pub paint_finish: ObjectRef,
    pub pattern_rotation: u8,
    pub recipe: ObjectRef,
    pub blueprint_proxy: ObjectRef,
    /// Converts to a (prop, propTypes) TUPLE (Python parity).
    pub data_property: Option<PropList>,
    pub service_provider: Option<u8>,
    pub player_info_table_index: Option<PlayerIdx>,
    /// Byte extent of this packed record in `SaveStore.data` (starts at the
    /// rotation doubles, covers everything through the trailer).
    pub record_off: usize,
    pub record_len: u32,
}

impl LightweightInstance {
    /// A dismantled instance. The game keeps its slot (so later indices stay
    /// put) and writes it out blanked: no recipe, no swatch, default colors,
    /// player index -1, but with its last transform still in place. Only the
    /// empty recipe is checked: every live instance carries one, and the
    /// other blank fields don't exist in older subsystem versions.
    pub fn is_removed(&self) -> bool {
        self.recipe.path_name.is_empty()
    }
}

#[derive(Debug)]
pub enum PlayerIdx {
    I32(i32), // headerSaveVersion >= 57
    U8(u8),
}

/// One type-path group inside the FGLightweightBuildableSubsystem blob.
#[derive(Debug)]
pub struct LightweightGroup {
    pub type_path: StrRef,
    /// Offset in `SaveStore.data` of this group's u32 instance count.
    pub count_field_off: usize,
    /// Offset just past the group's last instance record (insertion point).
    pub end_off: usize,
    pub instances: Vec<LightweightInstance>,
}

#[derive(Debug)]
pub struct ChainBelt {
    pub belt: ObjectRef,
    /// Offset in `SaveStore.data` of the first element double (elements are
    /// contiguous 72-byte 3×3 f64 records, world-space).
    pub elements_off: usize,
    /// numElements × 3×3 doubles.
    pub elements: Vec<[[f64; 3]; 3]>,
    pub a: u32,
    pub b: u32,
    pub c: u32,
    pub lead_item_index: i32,
    pub tail_item_index: i32,
}

/// One item riding a belt, in the per-belt record format (pre-chain saves and
/// the chained-belt delete write-back; see `ActorSpecific::ConveyorBelt`).
#[derive(Debug)]
pub struct BeltItem {
    /// The record's leading u32, as the game wrote it.
    pub length: u32,
    pub item_path: StrRef,
    /// Raw per-item state record, as on [`ChainItem`].
    pub state: Option<DataRef>,
    /// Distance along the belt, in centimetres.
    pub position: f32,
}

/// One slot of a conveyor chain's ring buffer: the item riding it.
#[derive(Debug)]
pub struct ChainItem {
    /// The item's class path (`/Game/.../Desc_IronPlate.Desc_IronPlate_C`).
    pub item_path: StrRef,
    /// Raw bytes of the item's per-item state record when it has one -- a
    /// jetpack's fuel level, a weapon's magazine, a gas mask's filter. Kept
    /// verbatim (never decoded) so a writer can copy it straight back out.
    pub state: Option<DataRef>,
    /// Distance along the chain, in centimetres.
    pub chain_offset: f32,
}

#[derive(Debug)]
pub enum ActorSpecific {
    None,
    /// Conveyor belt/lift items, the pre-chain per-belt format: [u32
    /// InventoryItem padding, item class, position along the belt]. Dormant
    /// on current saves (chain actors own belt items since 1.0), but the
    /// delete engine writes records back here when a chain is deleted -- the
    /// game reads them when it rebuilds chains on load.
    ConveyorBelt {
        items: Vec<BeltItem>,
        /// Offset in `SaveStore.data` of the belt's u32 item count.
        count_field_off: usize,
        /// Offset just past the last item record (insertion point).
        end_off: usize,
    },
    /// GameMode / GameState: list of ObjectReference
    RefList(Vec<ObjectRef>),
    /// BP_PlayerState_C trailing size 1, type 3: bare int
    PlayerStateType(u8),
    /// BP_PlayerState_C 0xF1: [clientType, clientData]
    PlayerStateClient { client_type: u8, data: DataRef },
    /// DroneTransport / modded actors / modded player state: raw bytes
    RawBytes(DataRef),
    /// CircuitSubsystem: [[circuitId, ref], ...]
    Circuits(Vec<(u32, ObjectRef)>),
    /// PowerLine: [source, target]
    PowerLine(ObjectRef, ObjectRef),
    /// Locomotive/FreightWagon: [[], previous, next]
    Train { previous: ObjectRef, next: ObjectRef },
    /// Wheeled vehicles: [[name, bytes(105)], ...]
    Vehicles(Vec<(StrRef, DataRef)>),
    /// FGLightweightBuildableSubsystem: [version, [path, instances], ...]
    Lightweight {
        version: u32,
        /// Offset in `SaveStore.data` of the subsystem's u32 group count.
        group_count_field_off: usize,
        /// Offset just past the last group (new-group insertion point).
        groups_end_off: usize,
        items: Vec<LightweightGroup>,
    },
    /// FGConveyorChainActor*: 7-element list
    ConveyorChain {
        chain_actor: ObjectRef,
        belts: Vec<ChainBelt>,
        items: Vec<ChainItem>,
        cu32: u32,
        maximum_items: i32,
        chain_lead_item_index: i32,
        chain_tail_item_index: i32,
    },
    /// FGItemPickup_Spawnable: bool
    PickupSpawnable(bool),
    /// Inventory/connection components: bool
    ComponentTrailing(bool),
}

#[derive(Debug)]
pub struct Object {
    pub object_game_version: u32,
    pub should_migrate_object_refs_to_persistent_flag: bool,
    pub per_object_version_data: Option<VersionData>,
    /// Actors only: (parentObjectReference, [componentReference, ...])
    pub actor_reference_associations: Option<(ObjectRef, Vec<ObjectRef>)>,
    pub properties: PropList,
    pub actor_specific: ActorSpecific,
}

/// Byte offsets (into `SaveStore.data`) of the count/size fields and splice
/// points the save editor needs when inserting or removing objects.
#[derive(Debug)]
pub struct LevelSpans {
    /// The u64 objectHeaderAndCollectableSize field.
    pub header_size_field_off: usize,
    /// Just past the last object header (before the persistent flag /
    /// collectables#1, which are inside the measured size region).
    pub headers_insert_off: usize,
    /// The u64 allObjectsSize field.
    pub objects_size_field_off: usize,
    /// The u32 objectCount at the start of the object-body blob (the u32
    /// actorAndComponentCount lives at header_size_field_off + 8).
    pub object_count_field_off: usize,
    /// Just past the last object body (object_start + all_objects_size).
    pub bodies_insert_off: usize,
}

#[derive(Debug)]
pub struct Level {
    /// None for the persistent level.
    pub level_name: Option<StrRef>,
    pub headers: Vec<Header>,
    /// Persistent level only.
    pub level_persistent_flag: Option<bool>,
    pub collectables1: Option<Vec<ObjectRef>>,
    /// Index-aligned with `headers`. `None` after `drop_object_model` frees
    /// the parsed model; re-parse individual objects via `parse_object_at`
    /// (spans/headers/data stay index-aligned and retained).
    pub objects: Option<Vec<Object>>,
    /// The level-default UE5 object version handed to every `parse_object`
    /// call (-1 when absent); retained so spans can be re-parsed on demand.
    pub object_ue5_version: i32,
    pub level_save_version: u32,
    pub collectables2: Vec<ObjectRef>,
    pub save_object_version_data: Option<VersionData>,
    /// (off, len) of each header record (including its u32 headerType),
    /// index-aligned with `headers`. `off` is `usize` (u32 on wasm32) so the
    /// body can exceed 4GB natively; `len` (one record) stays u32.
    pub header_spans: Vec<(usize, u32)>,
    /// (off, len) of each object body record (from the u32 gameVersion
    /// through the v53+ trailing version block), index-aligned with `objects`.
    pub object_spans: Vec<(usize, u32)>,
    pub spans: LevelSpans,
}

impl Level {
    /// The full parsed object model. Panics if it was dropped or never built
    /// (a lean parse). Production code re-parses single objects on demand via
    /// `SaveStore::parse_object_at`; this eager accessor is used only by tests
    /// that load a full store.
    pub fn parsed_objects(&self) -> &[Object] {
        self.objects.as_deref().expect("object model absent (lean or dropped store)")
    }
}

#[derive(Debug)]
pub struct Partition {
    pub name: StrRef,
    pub i: u32,
    pub grid_hex: u32,
    pub levels: Vec<(StrRef, u32)>,
}

pub struct SaveStore {
    /// Retained decompressed body (truncated to uncompressedSize, possibly
    /// padded with 4 zero bytes for the "Missing final array count" quirk).
    /// All StrRef/DataRef values index into this buffer.
    pub data: Vec<u8>,
    pub info: SaveFileInfo,
    pub persistent_level_version_data: Option<VersionData>,
    pub partitions: Vec<Partition>,
    pub levels: Vec<Level>,
    pub a_level_name: StrRef,
    pub drop_pod_refs: Vec<ObjectRef>,
    pub extra_refs: Vec<ObjectRef>,
    /// satisfactoryCalculatorInteractiveMapExtras parity (owned strings:
    /// mixes typePaths from data with literal quirk markers).
    pub calculator_extras: Vec<String>,
    /// Raw uncompressed .sav header (bytes 0..body_offset of the original
    /// file), retained so an edited save can be re-exported.
    pub file_header: Vec<u8>,
    /// True when the "Missing final array count" quirk appended 4 zero bytes
    /// to `data`; export must strip them to match the original body.
    pub padded: bool,
    /// Retained so dropped objects can be re-parsed on demand from their
    /// spans without threading tables through every query signature.
    pub tables: crate::object::ClassTables,
}

impl SaveStore {
    #[inline]
    pub fn s(&self, r: StrRef) -> String {
        r.to_string(&self.data)
    }

    /// A store with no levels, objects or collectables: "no save loaded".
    /// Running the payload collectors over it yields the vanilla world --
    /// every pickup uncollected, every crash site unopened, nothing built --
    /// which is what the map shows before a save is loaded (see
    /// mapdata::build_static_payload_json).
    pub fn empty() -> Self {
        SaveStore {
            data: Vec::new(),
            info: crate::save_header::SaveFileInfo {
                save_header_type: 0,
                save_version: 0,
                build_version: 0,
                save_name: String::new(),
                map_name: String::new(),
                map_options: String::new(),
                session_name: String::new(),
                play_duration_in_seconds: 0,
                save_date_time_in_ticks: 0,
                session_visibility: 0,
                editor_object_version: 0,
                mod_metadata: String::new(),
                is_modded_save: false,
                save_identifier: String::new(),
                save_data_hash: [0, 0],
                is_creative_mode_enabled: false,
            },
            persistent_level_version_data: None,
            partitions: Vec::new(),
            levels: Vec::new(),
            a_level_name: crate::reader::EMPTY_STR,
            drop_pod_refs: Vec::new(),
            extra_refs: Vec::new(),
            calculator_extras: Vec::new(),
            file_header: Vec::new(),
            padded: false,
            tables: crate::object::ClassTables { conveyor_belts: Vec::new() },
        }
    }

    pub fn has_object_model(&self) -> bool {
        self.levels.iter().all(|l| l.objects.is_some())
    }

    /// Free the parsed per-object model (the bulk of a loaded save's heap:
    /// ~1.5-2GB on a 600k-object save). Headers, spans and `data` stay, so
    /// queries, the payload/index builder and edits all re-parse single
    /// objects on demand. No-op on an already-lean store.
    pub fn drop_object_model(&mut self) {
        for level in &mut self.levels {
            level.objects = None;
        }
    }
}
