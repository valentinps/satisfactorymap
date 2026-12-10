#!/usr/bin/env python3
# Bakes a top-down sprite of every building into one atlas, for the map's
# textured-footprint rendering (map/static/map/webgl_layer.js).
#
# Each sprite is an orthographic view from straight above of the building's
# meshes, framed on EXACTLY the rectangle the map draws for that class: the
# rectangles come from `cargo run --example dump_footprints` (rust_parser/
# core), the same functions the map payload uses, so a sprite can never
# shift a building off its drawn footprint.
#
# Inputs, both from FModel (see game_data/README.md):
#   --models  the "Content" folder of a Models export (glTF 2.0 .glb, one per
#             StaticMesh, textures embedded) of FactoryGame/Buildable.
#   --props   one or more "Content" folders of a Properties (.json) export of
#             FactoryGame/Buildable: the Build_*_C blueprints, which say which
#             meshes a building is made of and where they sit. Some blueprints
#             only come out of a full export, so several roots may be given;
#             the first one holding a file wins.
#
# Output (map/static/map/icons/sprites/, packed with the icons by
# package_game_data.py):
#   buildings.png   RGBA atlas, straight (non-premultiplied) alpha.
#   buildings.json  {"size": [w, h], "sprites": {ClassName: [x, y, w, h]}} in
#                   atlas pixels. Sprite column 0 is the footprint's actor-X
#                   minimum, row 0 its actor-Y MAXIMUM (see webgl_layer.js
#                   RECT_VS for why that matches the rect's corner order).
#
# Shading: Satisfactory's factory master material is not in the export (only
# its parameters are), so this is an approximation of it. A factory mesh's
# paint region is picked by which third of its UV0 space a face lies in --
# the game samples TX_DefaultMasks_01 (three vertical B/G/R bands) with UV0.
# Bands are painted with the default swatch's primary and secondary colors
# and an unpainted steel grey, times the mesh's baked AO, a soft sun and a
# height cue. Textured materials (decals, signs) use their base color.
#
# Usage:
#   py game_data/extractors/bake_building_sprites.py \
#       --models <Exports>/FactoryGame/Content --props <Exports>/FactoryGame/Content \
#       [--only Build_ConstructorMk1_C ...] [--ppm 12] [--preview sheet.png]
#
# Needs moderngl (a headless OpenGL 3.3 context; any desktop GPU).

import argparse
import io
import json
import math
import os
import re
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[2]
OUT_DIR = REPO / "map" / "static" / "map" / "icons" / "sprites"
BUILDINGS_JSON = REPO / "game_data" / "generated" / "docs" / "buildings.json"

# Default swatch (the game's "FICSIT" preset), sRGB 0-255.
PRIMARY = (250, 149, 73)
SECONDARY = (95, 102, 140)
STEEL = (138, 140, 146)
UNTEXTURED = (150, 150, 150)

MAX_SPRITE_PX = 384  # the giants (space elevator, particle accelerator) cap here
MIN_SPRITE_PX = 48
PADDING = 8  # mip levels down to ~8x minification stay inside the gutter

# --------------------------------------------------------------------------
# glTF binary reader (just what FModel writes: one buffer, plain accessors).

_CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


class Glb:
    def __init__(self, path):
        b = Path(path).read_bytes()
        n = struct.unpack("<I", b[12:16])[0]
        self.j = json.loads(b[20:20 + n])
        self.bin = b[20 + n + 8:]

    def _view(self, i):
        bv = self.j["bufferViews"][i]
        o = bv.get("byteOffset", 0)
        return self.bin[o:o + bv["byteLength"]], bv.get("byteStride")

    def accessor(self, i):
        a = self.j["accessors"][i]
        data, stride = self._view(a["bufferView"])
        dt = np.dtype(_CT[a["componentType"]])
        nc = _NC[a["type"]]
        off = a.get("byteOffset", 0)
        if stride and stride != dt.itemsize * nc:
            arr = np.ndarray((a["count"], nc), dt, data, off, (stride, dt.itemsize)).copy()
        else:
            arr = np.frombuffer(data, dt, a["count"] * nc, off).reshape(a["count"], nc).copy()
        if a.get("normalized"):
            arr = arr.astype(np.float32) / np.iinfo(dt).max
        return arr

    def image(self, i):
        return Image.open(io.BytesIO(self._view(self.j["images"][i]["bufferView"])[0]))


# --------------------------------------------------------------------------
# Transforms, all in the actor frame (UE axes, cm). Matrices are 4x4 acting
# on column vectors.

def _rotator_matrix(r):
    p, y, rl = (math.radians(r.get(k, 0.0)) for k in ("Pitch", "Yaw", "Roll"))
    sp, cp, sy, cy, sr, cr = math.sin(p), math.cos(p), math.sin(y), math.cos(y), math.sin(rl), math.cos(rl)
    # FRotationMatrix rows are the rotated X, Y, Z axes.
    x_axis = (cp * cy, cp * sy, sp)
    y_axis = (sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp)
    z_axis = (-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp)
    return np.array([x_axis, y_axis, z_axis]).T


def _quat_matrix(q):
    x, y, z, w = q.get("X", 0.0), q.get("Y", 0.0), q.get("Z", 0.0), q.get("W", 1.0)
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def _compose(rot3, loc, scale):
    m = np.eye(4)
    m[:3, :3] = rot3 @ np.diag(scale)
    m[:3, 3] = loc
    return m


def _vec(d, default):
    if not d:
        return np.array(default, float)
    return np.array([d.get("X", default[0]), d.get("Y", default[1]), d.get("Z", default[2])], float)


# --------------------------------------------------------------------------
# Which meshes make up a building.

# Component types that are visual parts of the finished building. Holograms,
# indicators and build-effect meshes are skipped.
_SKIP_NAME_PARTS = ("holo", "clearance", "indicator", "buildeffect", "preview", "_lod")


def _object_name(ref):
    # "SceneComponent'Build_X_C:Foo_GEN_VARIABLE'" -> "Foo_GEN_VARIABLE";
    # "SCS_Node'Build_X_C:SimpleConstructionScript_0.SCS_Node_12'" -> "SCS_Node_12"
    s = (ref or {}).get("ObjectName", "") if isinstance(ref, dict) else str(ref or "")
    if "'" in s:
        s = s.split("'")[1]
    return re.split(r"[:.]", s)[-1]


def _asset_json(asset_path, props_roots):
    """'/Game/FactoryGame/X/Build_Foo.0' -> the first <root>/FactoryGame/X/Build_Foo.json that exists."""
    rel = asset_path.split(".")[0]
    if not rel.startswith("/Game/"):
        return None  # a native (C++) class: nothing to inherit from the export
    for root in props_roots:
        f = Path(root) / (rel[len("/Game/"):] + ".json")
        if f.exists():
            return f
    return None


_COMPONENT_SKIP_TYPES = {"SCS_Node", "SimpleConstructionScript", "BlueprintGeneratedClass",
                         "InheritableComponentHandler", "FGBuildableSparseDataObject"}


def _blueprint_components(bp_json_path, props_roots, depth=0):
    """(components, parents, instances) of a Build_ blueprint, its parent
    blueprints' merged in underneath: components {name: properties}, the
    attachment tree {child name: parent name}, and the lightweight Instances
    list. A child blueprint only stores what it changes -- the Power Tower
    Platform's PoleMeshProxy names no mesh, it inherits the tower's -- so
    same-named components merge, child properties over the parent's."""
    objs = json.loads(Path(bp_json_path).read_text(encoding="utf-8"))
    comps, parents, instances = {}, {}, None
    cls = next((o for o in objs if isinstance(o, dict) and o.get("Type") == "BlueprintGeneratedClass"), None)
    sup = cls and (cls.get("Super") or cls.get("SuperStruct"))
    if sup and depth < 8:
        parent_file = _asset_json(sup.get("ObjectPath", ""), props_roots)
        if parent_file:
            pc, pp, pi = _blueprint_components(parent_file, props_roots, depth + 1)
            comps = {k: dict(v) for k, v in pc.items()}
            parents, instances = dict(pp), pi
    nodes = {}
    for o in objs:
        if not isinstance(o, dict):
            continue
        p = o.get("Properties") or {}
        if "Instances" in p:
            instances = p["Instances"]
        t = o.get("Type") or ""
        if t == "SCS_Node":
            nodes[o.get("Name")] = p
            continue
        if t in _COMPONENT_SKIP_TYPES or (o.get("Name") or "").startswith("Default__"):
            continue
        if not any(k in p for k in ("StaticMesh", "SkeletalMesh", "SkinnedAsset", "RelativeLocation", "RelativeRotation", "RelativeScale3D", "AttachParent")) \
                and "Template" not in o and not (o.get("Name") or "").endswith("_GEN_VARIABLE"):
            continue
        name = o.get("Name")
        merged = comps.get(name, {})
        merged.update(p)
        comps[name] = merged
        if p.get("AttachParent"):
            parents[name] = _object_name(p["AttachParent"])
    # The construction script's tree: each node's ChildNodes attach under
    # its component; a root node may attach to an inherited or native one.
    for node in nodes.values():
        tmpl = _object_name(node.get("ComponentTemplate"))
        for child in node.get("ChildNodes") or []:
            child_node = nodes.get(_object_name(child))
            if child_node:
                parents[_object_name(child_node.get("ComponentTemplate"))] = tmpl
        attach = node.get("ParentComponentOrVariableName")
        if attach and attach != "None":
            parents.setdefault(tmpl, attach)
    return comps, parents, instances


def building_meshes(bp_json_path, props_roots=(), skeletal=True):
    """[(mesh asset path '/Game/...', 4x4 actor-frame matrix)] for a Build_ blueprint."""
    comps, parents, instances = _blueprint_components(bp_json_path, list(props_roots) or [Path(bp_json_path).parents[3]])

    def resolve(name):
        # Attachments name either the component or its SCS variable.
        if name in comps:
            return name
        if name + "_GEN_VARIABLE" in comps:
            return name + "_GEN_VARIABLE"
        return None

    def local_matrix(p):
        rot = _rotator_matrix(p["RelativeRotation"]) if p.get("RelativeRotation") else np.eye(3)
        return _compose(rot, _vec(p.get("RelativeLocation"), (0, 0, 0)), _vec(p.get("RelativeScale3D"), (1, 1, 1)))

    def world_matrix(name, depth=0):
        m = local_matrix(comps[name])
        parent = resolve(parents.get(name, "")) if name in parents else None
        if parent and parent != name and depth < 32:
            m = world_matrix(parent, depth + 1) @ m
        return m

    def hidden(name, depth=0):
        p = comps[name]
        if p.get("bHiddenInGame") or p.get("bVisible") is False:
            return True
        parent = resolve(parents.get(name, "")) if name in parents else None
        return bool(parent and parent != name and depth < 32 and hidden(parent, depth + 1))

    out = []
    for name, p in comps.items():
        # Skeletal meshes (the power storage's top, miners' drills...) export
        # in their bind pose, in model space: drawn like static ones.
        keys = ("StaticMesh", "SkeletalMesh", "SkinnedAsset") if skeletal else ("StaticMesh",)
        ref = next((p[k] for k in keys if isinstance(p.get(k), dict)), None)
        mesh = ref.get("ObjectPath") if ref else None
        if not mesh or any(s in name.lower() for s in _SKIP_NAME_PARTS) or hidden(name):
            continue
        out.append((mesh, world_matrix(name)))
    # Lightweight buildables (foundations, walls, mergers...) list their
    # meshes on an AbstractInstanceDataObject instead of as components.
    for inst in instances or []:
        mesh = (inst.get("StaticMesh") or {}).get("ObjectPath")
        if not mesh:
            continue
        t = inst.get("RelativeTransform") or {}
        out.append((mesh, _compose(_quat_matrix(t.get("Rotation") or {}),
                                   _vec(t.get("Translation"), (0, 0, 0)),
                                   _vec(t.get("Scale3D"), (1, 1, 1)))))
    return out


def mesh_file(models_root, asset_path):
    # "/Game/FactoryGame/Buildable/X/Mesh/SM_Foo.2" -> <models>/FactoryGame/Buildable/X/Mesh/SM_Foo.glb
    rel = asset_path.split(".")[0]
    if rel.startswith("/Game/"):
        rel = rel[len("/Game/"):]
    return Path(models_root) / (rel + ".glb")


# --------------------------------------------------------------------------
# Rendering.

VS = """
#version 330
in vec3 in_pos; in vec3 in_nrm; in vec2 in_uv;
uniform vec4 u_box;  // actor-frame x0 x1 y0 y1, cm
uniform vec2 u_zr;   // actor-frame z range, cm
out vec3 v_nrm; out vec2 v_uv; out float v_h;
void main() {
  float nx = (in_pos.x - u_box.x) / (u_box.y - u_box.x) * 2.0 - 1.0;
  float ny = (in_pos.y - u_box.z) / (u_box.w - u_box.z) * 2.0 - 1.0;
  float h = (in_pos.z - u_zr.x) / max(u_zr.y - u_zr.x, 1.0);
  gl_Position = vec4(nx, ny, clamp(1.0 - 2.0 * h, -1.0, 1.0), 1.0);
  v_nrm = in_nrm; v_uv = in_uv; v_h = clamp(h, 0.0, 1.0);
}"""

FS = """
#version 330
in vec3 v_nrm; in vec2 v_uv; in float v_h;
uniform sampler2D u_tex;
uniform int u_kind;       // 0 factory paint (u_tex = AO), 1 base color, 2 flat
uniform float u_cutoff;   // alpha-mask cutoff, <0 = opaque
uniform vec2 u_mirror;    // per axis: 1 = the texture's AddressX/Y is TA_Mirror
uniform vec3 u_primary; uniform vec3 u_secondary; uniform vec3 u_steel;
out vec4 o;
void main() {
  vec3 n = normalize(v_nrm);
  if (!gl_FrontFacing) n = -n;
  float sun = clamp(dot(n, normalize(vec3(-0.35, 0.45, 1.0))), 0.0, 1.0);
  float light = (0.45 + 0.55 * sun) * mix(0.72, 1.08, v_h);
  vec3 c;
  // TA_Mirror: the FICSIT foundation's top spans UV -0.45..0.45 and relies
  // on it to come out as one symmetric panel.
  vec2 uv = mix(v_uv, 1.0 - abs(mod(v_uv, 2.0) - 1.0), u_mirror);
  if (u_kind == 0) {
    float b = fract(v_uv.x);
    vec3 paint = b < 1.0 / 3.0 ? u_primary : (b < 2.0 / 3.0 ? u_secondary : u_steel);
    float ao = texture(u_tex, uv).r;
    c = paint * mix(0.35, 1.0, ao);
  } else if (u_kind == 1) {
    vec4 t = texture(u_tex, uv);
    if (u_cutoff >= 0.0 && t.a < u_cutoff) discard;
    c = t.rgb;
  } else {
    // No texture survived the export (the material's parent chain is not
    // resolved): paint bands without AO.
    float b = fract(v_uv.x);
    c = b < 1.0 / 3.0 ? u_primary : (b < 2.0 / 3.0 ? u_secondary : u_steel);
  }
  o = vec4(c * light, 1.0);
}"""


def _srgb_to_linear(c):
    c = np.asarray(c, float) / 255.0
    return tuple(np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4))


class Renderer:
    def __init__(self, texture_json):
        import moderngl
        self._texture_json = texture_json  # texture asset name -> its properties .json
        self.mgl = moderngl
        self.ctx = moderngl.create_standalone_context()
        self.prog = self.ctx.program(vertex_shader=VS, fragment_shader=FS)
        # Shading runs in linear light; the framebuffer is converted on read.
        self.prog["u_primary"].value = _srgb_to_linear(PRIMARY)
        self.prog["u_secondary"].value = _srgb_to_linear(SECONDARY)
        self.prog["u_steel"].value = _srgb_to_linear(STEEL)
        self._glb = {}
        self._tex = {}

    def _load(self, path):
        if path not in self._glb:
            self._glb[path] = Glb(path) if path.exists() else None
        return self._glb[path]

    def _mirror(self, glb, image_index):
        name = glb.j["images"][image_index].get("name")
        path = self._texture_json.get(name)
        if path is None:
            return (0.0, 0.0)
        text = path.read_text(encoding="utf-8")
        flags = []
        for axis in ("AddressX", "AddressY"):
            i = text.find('"' + axis + '"')
            flags.append(1.0 if i >= 0 and "TA_Mirror" in text[i:i + 40] else 0.0)
        return tuple(flags)

    def _texture(self, glb_path, glb, image_index, srgb):
        key = (glb_path, image_index)
        if key not in self._tex:
            im = glb.image(image_index).convert("RGBA")
            if srgb:
                arr = np.asarray(im).astype(np.float32) / 255.0
                rgb = arr[..., :3]
                arr[..., :3] = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
                t = self.ctx.texture(im.size, 4, arr.astype(np.float32).tobytes(), dtype="f4")
            else:
                t = self.ctx.texture(im.size, 4, im.tobytes())
            t.build_mipmaps()
            t.repeat_x = t.repeat_y = True
            self._tex[key] = t
        return self._tex[key]

    def render(self, parts, box_cm, ppm):
        """parts: [(glb Path, 4x4 matrix)]. box_cm: (x0, x1, y0, y1). -> RGBA PIL image or None."""
        x0, x1, y0, y1 = box_cm
        # Small buildings get extra density so they keep some detail.
        scale = max(ppm / 100.0, MIN_SPRITE_PX / max(1.0, min(x1 - x0, y1 - y0)))
        w = max(1, round((x1 - x0) * scale))
        h = max(1, round((y1 - y0) * scale))
        s = min(1.0, MAX_SPRITE_PX / max(w, h))
        w, h = max(1, round(w * s)), max(1, round(h * s))
        ss = 4
        draws = []
        zmin, zmax = math.inf, -math.inf
        for path, m in parts:
            glb = self._load(path)
            if glb is None:
                continue
            nm = np.linalg.inv(m[:3, :3]).T
            for mesh in glb.j.get("meshes", []):
                for prim in mesh["primitives"]:
                    a = prim["attributes"]
                    pos = glb.accessor(a["POSITION"]).astype(np.float64) * 100.0
                    pos = pos[:, [0, 2, 1]]  # glTF (x, up, z) -> UE (X, Y, Z)
                    pos = pos @ m[:3, :3].T + m[:3, 3]
                    nrm = glb.accessor(a["NORMAL"])[:, [0, 2, 1]] if "NORMAL" in a else np.tile([0, 0, 1.0], (len(pos), 1))
                    nrm = nrm @ nm.T
                    uv = glb.accessor(a["TEXCOORD_0"]) if "TEXCOORD_0" in a else np.zeros((len(pos), 2))
                    idx = glb.accessor(prim["indices"]).ravel() if "indices" in prim else np.arange(len(pos))
                    # Mirroring transforms flip winding; culling is off anyway.
                    zmin, zmax = min(zmin, pos[:, 2].min()), max(zmax, pos[:, 2].max())
                    draws.append((path, glb, prim, pos, nrm, uv, idx))
        if not draws:
            return None
        ctx = self.ctx
        fbo = ctx.framebuffer(ctx.renderbuffer((w * ss, h * ss), 4, dtype="f2"),
                              ctx.depth_renderbuffer((w * ss, h * ss)))
        fbo.use()
        ctx.clear(0, 0, 0, 0)
        ctx.enable(self.mgl.DEPTH_TEST)
        ctx.disable(self.mgl.CULL_FACE)
        self.prog["u_box"].value = (x0, x1, y0, y1)
        self.prog["u_zr"].value = (float(zmin), float(zmax))
        for path, glb, prim, pos, nrm, uv, idx in draws:
            mat = glb.j["materials"][prim["material"]] if "material" in prim else {}
            if mat.get("alphaMode") == "BLEND":
                continue  # decal normals, glass: let what's below show
            pbr = mat.get("pbrMetallicRoughness") or {}
            kind, tex, cutoff, mirror = 2, None, -1.0, (0.0, 0.0)
            if "baseColorTexture" in pbr:
                kind = 1
                src = glb.j["textures"][pbr["baseColorTexture"]["index"]]["source"]
                tex = self._texture(path, glb, src, True)
                mirror = self._mirror(glb, src)
                if mat.get("alphaMode") == "MASK":
                    cutoff = mat.get("alphaCutoff", 0.5)
            elif "occlusionTexture" in mat:
                kind = 0
                src = glb.j["textures"][mat["occlusionTexture"]["index"]]["source"]
                tex = self._texture(path, glb, src, False)
                mirror = self._mirror(glb, src)
            self.prog["u_kind"].value = kind
            self.prog["u_cutoff"].value = cutoff
            self.prog["u_mirror"].value = mirror
            if tex is not None:
                tex.use(0)
            vbo = ctx.buffer(np.hstack([pos, nrm, uv]).astype("f4").tobytes())
            ibo = ctx.buffer(idx.astype("u4").tobytes())
            vao = ctx.vertex_array(self.prog, [(vbo, "3f 3f 2f", "in_pos", "in_nrm", "in_uv")], ibo)
            vao.render()
            vao.release(); vbo.release(); ibo.release()
        raw = np.frombuffer(fbo.read(components=4, dtype="f2"), np.float16).reshape(h * ss, w * ss, 4).astype(np.float32)
        fbo.release()
        # GL row 0 is the bottom (actor-Y minimum); flip so row 0 = Y max.
        raw = raw[::-1]
        # Box-filter the supersampling in linear premultiplied space, then
        # un-premultiply and encode sRGB.
        raw[..., :3] *= raw[..., 3:4]
        raw = raw.reshape(h, ss, w, ss, 4).mean(axis=(1, 3))
        a = raw[..., 3:4]
        rgb = np.where(a > 1e-4, raw[..., :3] / np.maximum(a, 1e-4), 0.0)
        rgb = np.clip(rgb, 0.0, 1.0)
        rgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * rgb ** (1 / 2.4) - 0.055)
        out = np.concatenate([rgb, a], axis=2)
        return Image.fromarray((np.clip(out, 0, 1) * 255 + 0.5).astype(np.uint8), "RGBA")


def _bleed(im, rounds=4):
    """Copy edge colors into fully transparent neighbors so bilinear/mipmapped
    sampling doesn't pull black fringes in at silhouette edges."""
    a = np.asarray(im).astype(np.float32)
    rgb, alpha = a[..., :3], a[..., 3] > 0
    for _ in range(rounds):
        acc = np.zeros_like(rgb)
        cnt = np.zeros(alpha.shape, np.float32)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            sh_a = np.roll(alpha, (dy, dx), (0, 1))
            sh_c = np.roll(rgb, (dy, dx), (0, 1))
            acc += sh_c * sh_a[..., None]
            cnt += sh_a
        fill = (~alpha) & (cnt > 0)
        rgb[fill] = acc[fill] / cnt[fill, None]
        alpha = alpha | fill
    a[..., :3] = rgb
    return Image.fromarray(a.astype(np.uint8), "RGBA")


def pack(sprites):
    """Shelf-pack {name: image} -> (atlas image, {name: [x, y, w, h]})."""
    items = sorted(sprites.items(), key=lambda kv: (-kv[1].height, -kv[1].width))
    total = sum((im.width + PADDING * 2) * (im.height + PADDING * 2) for _, im in items)
    width = 1024
    while width * width < total * 1.15:
        width *= 2
    x = y = shelf = 0
    rects = {}
    for name, im in items:
        w, h = im.width + PADDING * 2, im.height + PADDING * 2
        if x + w > width:
            x, y, shelf = 0, y + shelf, 0
        rects[name] = [x + PADDING, y + PADDING, im.width, im.height]
        x += w
        shelf = max(shelf, h)
    # WebGL2 mipmaps non-power-of-two textures, so no rounding up: a
    # 4096-wide atlas is ~64MB on the GPU per 4096 rows with mips.
    height = y + shelf
    atlas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    for name, im in items:
        r = rects[name]
        atlas.paste(im, (r[0], r[1]))
    return atlas, rects


def load_footprints(path):
    if path:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    out = subprocess.run(["cargo", "run", "-q", "--example", "dump_footprints"],
                         cwd=REPO / "rust_parser" / "core", capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


# Classes that keep the plain box. Angular walls: their mesh spans one side
# of the actor (X 0..8m) while the footprint is centered, so the render
# would be off -- and a wall seen from above is a line anyway.
NO_SPRITE_PARTS = ("_Angular_",)
# Vehicles: not Build_ classes, and their boxes are the hand-sized
# VEHICLE_FOOTPRINTS_METERS_BY_TYPE_PATH table in the Rust core (read from
# consts.rs, so the sprite frame always matches the drawn box), centered on
# the actor. Each lists the meshes to draw, by name part: the static mesh is
# the body without wheels, the skeletal one the wheels and frame. The golf
# carts are left out -- their skeletal mesh exports at the wrong scale.
VEHICLE_MESHES = {
    "BP_Truck_C": ("Truck_static", "SK_Truck_01", "SK_Truck_Trunk"),
    "BP_FluidTruck_C": ("SM_TruckFluid_01", "SK_Truck_01", "SK_Truck_Trunk"),
    "BP_Tractor_C": ("SM_Tractor_01", "SK_Tractor."),
    "BP_Explorer_C": ("SM_Explorer_01", "SK_Explorer."),
    "Testa_BP_WB_C": ("SK_Cyberwagon_01",),
    "BP_Locomotive_C": ("SK_Locomotive",),
    "BP_FreightWagon_C": ("SK_Freight_Wagon",),
    "BP_DroneTransport_C": ("SK_DroneTransport_01",),
}
CONSTS_RS = REPO / "rust_parser" / "core" / "src" / "mapdata" / "consts.rs"


def vehicle_footprints():
    """{class: ("/Game/... blueprint asset", [0, 0, halfX cm, halfY cm])} for VEHICLE_MESHES."""
    src = CONSTS_RS.read_text(encoding="utf-8")
    table = src[src.index("VEHICLE_FOOTPRINTS_METERS_BY_TYPE_PATH"):]
    table = table[:table.index("];")]
    out = {}
    for path, length, width in re.findall(r'\("([^"]+)",\s*\(([\d.]+),\s*([\d.]+)\)\)', table):
        cls = path.rsplit(".", 1)[1]
        if cls in VEHICLE_MESHES:
            out[cls] = (path.rsplit(".", 1)[0], [0.0, 0.0, float(length) * 50.0, float(width) * 50.0])
    return out


# Classes whose skeletal meshes are a jumble in bind pose: static ones only.
NO_SKELETAL = {"Build_SpaceElevator_C"}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--models", required=True, help="Content folder of the FModel Models (.glb) export")
    ap.add_argument("--props", required=True, nargs="+", help="Content folder(s) of the FModel Properties (.json) export")
    ap.add_argument("--footprints", help="dump_footprints output (default: run cargo)")
    ap.add_argument("--ppm", type=float, default=12.0, help="sprite pixels per meter")
    ap.add_argument("--only", nargs="*", help="bake just these classes (preview runs)")
    ap.add_argument("--preview", help="also write a labelled contact sheet here")
    ap.add_argument("--out", default=str(OUT_DIR))
    args = ap.parse_args()

    footprints = load_footprints(args.footprints)
    bp_files, texture_json = {}, {}
    for root in args.props:
        for dirpath, _, files in os.walk(Path(root) / "FactoryGame" / "Buildable"):
            for f in files:
                if not f.endswith(".json"):
                    continue
                if f.startswith("Build_"):
                    bp_files.setdefault(f[:-5] + "_C", Path(dirpath) / f)
                elif os.path.exists(os.path.join(dirpath, f[:-5] + ".png")) or "Texture" in dirpath:
                    texture_json.setdefault(f[:-5], Path(dirpath) / f)

    vehicles = vehicle_footprints()
    for cls, (asset, fp) in vehicles.items():
        footprints[cls] = fp
        f = _asset_json(asset + ".0", args.props)
        if f:
            bp_files[cls] = f

    classes = args.only or sorted(footprints)
    renderer = Renderer(texture_json)
    sprites, skipped = {}, []
    for cls in classes:
        if any(k in cls for k in NO_SPRITE_PARTS):
            skipped.append((cls, "excluded (NO_SPRITE_PARTS)"))
            continue
        if cls not in footprints:
            skipped.append((cls, "no drawn footprint"))
            continue
        bp = bp_files.get(cls)
        if bp is None:
            skipped.append((cls, "no blueprint json"))
            continue
        parts = [(mesh_file(args.models, mesh), m) for mesh, m in building_meshes(bp, args.props, cls not in NO_SKELETAL)
                 if cls not in VEHICLE_MESHES or any(k in mesh for k in VEHICLE_MESHES[cls])]
        missing = [str(p) for p, _ in parts if not p.exists()]
        cx, cy, hx, hy = footprints[cls]
        im = renderer.render(parts, (cx - hx, cx + hx, cy - hy, cy + hy), args.ppm)
        if im is None:
            skipped.append((cls, "no meshes" + (f" ({len(missing)} missing .glb)" if missing else "")))
            continue
        if np.asarray(im)[..., 3].max() == 0:
            skipped.append((cls, "nothing inside the footprint"))
            continue
        sprites[cls] = _bleed(im)
        if missing:
            print(f"  {cls}: {len(missing)} mesh(es) missing, e.g. {missing[0]}", file=sys.stderr)

    atlas, rects = pack(sprites)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    atlas.save(out / "buildings.png", optimize=True)
    (out / "buildings.json").write_text(json.dumps({"size": list(atlas.size), "sprites": rects}, indent=0), encoding="utf-8")
    print(f"{len(sprites)} sprites -> {out / 'buildings.png'} {atlas.size}; skipped {len(skipped)}")
    for cls, why in skipped:
        print(f"  skipped {cls}: {why}")

    if args.preview:
        cell = 200
        cols = 6
        names = list(sprites)
        sheet = Image.new("RGBA", (cols * cell, ((len(names) + cols - 1) // cols) * (cell + 14)), (40, 44, 52, 255))
        from PIL import ImageDraw
        d = ImageDraw.Draw(sheet)
        for i, n in enumerate(names):
            im = sprites[n]
            s = min((cell - 8) / im.width, (cell - 8) / im.height)
            im2 = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
            cx0, cy0 = (i % cols) * cell, (i // cols) * (cell + 14)
            d.rectangle([cx0 + 4, cy0 + 4, cx0 + 4 + im2.width, cy0 + 4 + im2.height], fill=(70, 76, 90, 255))
            sheet.alpha_composite(im2, (cx0 + 4, cy0 + 4))
            d.text((cx0 + 4, cy0 + cell - 2), n.replace("Build_", "")[:30], fill=(220, 220, 220, 255))
        sheet.save(args.preview)


if __name__ == "__main__":
    main()
