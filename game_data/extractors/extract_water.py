"""Extract the map's pumpable water -- every lake, river and stretch of ocean
a Water Extractor can sit on -- as outline polygons, into
game_data/generated/world/water.json.

Water is authored level geometry, not save data, so it comes from three
offline sources:

1. FGWaterVolume actors (the FModel level export, same dump and parser as
   extract_world_bounds.py). All 270 with geometry carry mResourceClass
   Desc_Water_C: this is exactly the water an extractor accepts. But a volume
   is a convex 3D BOX: it covers the water body AND a generous slice of its
   banks, so its footprint alone says "water is somewhere in here", not
   "water is here".

2. The landscape heightfield (heightmap_dump/, see its README: the game's
   2,289 landscape components, dumped straight from the IoStore files). A
   volume's top face is the water surface; inside the footprint, terrain
   below that surface is under water and terrain above it is bank. This is
   what turns the boxes into real shorelines.

3. The game's own map render (generated/map_highres.png). The heightfield is
   the landscape only -- rocks, cliffs and islands placed as static meshes
   stand in the water without raising it -- so a cell must also be drawn as
   water on the map (at least half its area painted water-blue). That trims
   the meshes back out. The test only applies where the render can tell:
   off the edge of the map image, or where it is black (not rendered), the
   volume + terrain answer stands -- the ocean there is real, pumpable water
   (verified against a save with 240 extractors placed out there).

There is deliberately NO clip to the world perimeter: buildables, extractors
included, can be placed past the damage wall.

Each connected body becomes one entry. Unlike caves, interior rings are
KEPT: the ocean surrounds the land, so the coastline is a hole in the ocean
body, and an island is a hole in its lake.

    py game_data/extractors/extract_water.py [Content root] [heightmap dump dir]

Defaults: the extraction dump and heightmap dump locations below. Run after
extract_map_image.py (it reads the map render).
Without a heightmap dump it skips: water.json is optional, and the Rust
build falls back to worldBounds.json's single water-limit ring.

Shape (water.json):
  {"cellCm": 400, "bodies": [{"id", "kind", "surfaceZ", "areaM2", "bbox",
                              "rings": [[x0, y0, x1, y1, ...], ...]}]}

- id: "water_<x>_<y>", the body's centroid in hundreds of meters (stable
  across re-runs unless the body itself changes).
- kind: "ocean" for the largest body and any other body of 1 km2+ at the
  same sea level (the east coast, cut off by the north-east border wall);
  "lake" otherwise (rivers included -- the game draws no line between them).
- surfaceZ: water surface altitude, world cm (median over the body's cells).
- areaM2: water area (filled cells), square meters.
- bbox: [minX, minY, maxX, maxY], world cm.
- rings: closed loops in world cm (integers, first point not repeated). The
  first is the outer boundary; any others are holes (islands, or the
  coastline for the ocean). Winding is not significant to the renderer.
"""

import json
import math
import os
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_world_bounds as wb  # noqa: E402  (shared FModel dump parser)

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_CONTENT_ROOT = r"C:\Users\plane.DESKTOP-SAH3OHV\Documents\ExtractTest\Exports\FactoryGame_old\Content"
DEFAULT_HEIGHTMAP_DIR = r"C:\Users\plane.DESKTOP-SAH3OHV\Documents\ExtractTest\Heightmaps"
GENERATED = os.path.join(REPO_ROOT, "game_data", "generated")
MAP_IMAGE = os.path.join(GENERATED, "map_highres.png")
OUTPUT_PATH = os.path.join(GENERATED, "world", "water.json")

# 4 m cells: a Water Extractor is ~20 m across, so nothing finer matters, and
# the map render's own water edges are only a few meters sharp.
CELL_CM = 400.0
# Terrain must sit this far below the surface to count as wet -- skips the
# film-thin shallows a volume's top face grazes along its banks.
MIN_DEPTH_CM = 30.0
# Map-water test: a cell counts as drawn water when at least this share of
# its area is water-blue on the map render (sampled on a SUBSAMPLES^2 grid
# per cell -- a 4 m cell is ~4.4 map pixels across).
MIN_DRAWN_FRACTION = 0.5
SUBSAMPLES = 4
# A body smaller than one extractor's footprint (~390 m2) is useless to list.
MIN_AREA_M2 = 400.0
SIMPLIFY_CELLS = 0.75
# A second body counts as ocean when it is this big and sits at sea level.
OCEAN_MIN_AREA_M2 = 1.0e6
OCEAN_LEVEL_TOLERANCE_CM = 300.0

# Landscape heightmap encoding (see heightmap_dump/README.md).
LANDSCAPE_ORIGIN_CM = -50800.0
LANDSCAPE_ZSCALE = 1.0 / 128.0
HEIGHT_MID = 32768.0

# Map projection (rust core geometry.rs / measure.js).
MAP_SIZE = 8192
_SCALE, _DESCALE = 22.887, 20.0
_OFFSET = (18282.5, 20480.0)
_CROP_LO = 4096.0 / _DESCALE
_TO_HIGHRES = MAP_SIZE / (36864.0 / _DESCALE - _CROP_LO)


def to_map_px(world, axis):
    return ((world / _SCALE + _OFFSET[axis]) / _DESCALE - _CROP_LO) * _TO_HIGHRES


# ---------------------------------------------------------------------------
# Heightfield
# ---------------------------------------------------------------------------

def load_heightfield(dump_dir):
    """Stitch every component's heightmap into one 1 m grid (float32 cm,
    NaN where there is no landscape) -> (grid, originX, originY)."""
    with open(os.path.join(dump_dir, "components.json"), encoding="utf-8") as f:
        components = json.load(f)
    base_x = min(c["SectionBaseX"] for c in components)
    base_y = min(c["SectionBaseY"] for c in components)
    size = components[0]["ComponentSizeQuads"] + 1
    width = max(c["SectionBaseX"] for c in components) - base_x + size
    height = max(c["SectionBaseY"] for c in components) - base_y + size
    grid = np.full((height, width), np.nan, np.float32)
    for c in components:
        if not c["texture"]:
            continue
        parent = c["parentTransform"]
        scale = parent["scale"]
        if c["ComponentSizeQuads"] + 1 != size or tuple(c["textureSize"]) != (size, size) or \
                abs(c["scaleBias"]["Z"]) > 0 or abs(c["scaleBias"]["W"]) > 0 or \
                scale["X"] != 100.0 or scale["Y"] != 100.0:
            raise SystemExit(f"Unexpected landscape layout in {c['name']} -- the stitcher assumes "
                             f"one {size}x{size} heightmap per component on a 1 m grid")
        raw = np.fromfile(os.path.join(dump_dir, "textures", c["texture"] + ".bin"), dtype="<u2")
        z = parent["location"]["Z"] + (raw.reshape(size, size).astype(np.float32) - HEIGHT_MID) \
            * LANDSCAPE_ZSCALE * scale["Z"]
        ox, oy = c["SectionBaseX"] - base_x, c["SectionBaseY"] - base_y
        grid[oy:oy + size, ox:ox + size] = z
    origin_x = LANDSCAPE_ORIGIN_CM + base_x * 100.0
    origin_y = LANDSCAPE_ORIGIN_CM + base_y * 100.0
    return grid, origin_x, origin_y


# ---------------------------------------------------------------------------
# Rings (cell-edge tracing, holes kept)
# ---------------------------------------------------------------------------

def trace_rings(mask):
    """Every boundary loop of a boolean mask, in cell-corner coordinates:
    filled cells' sides facing an empty cell, chained into closed loops
    (same scheme as extract_caves.traceRings, but keeping holes)."""
    ys, xs = np.nonzero(mask)
    filled = set(zip(xs.tolist(), ys.tolist()))
    edges = {}
    for cx, cy in filled:
        if (cx, cy - 1) not in filled:
            edges.setdefault((cx, cy), []).append((cx + 1, cy))
        if (cx + 1, cy) not in filled:
            edges.setdefault((cx + 1, cy), []).append((cx + 1, cy + 1))
        if (cx, cy + 1) not in filled:
            edges.setdefault((cx + 1, cy + 1), []).append((cx, cy + 1))
        if (cx - 1, cy) not in filled:
            edges.setdefault((cx, cy + 1), []).append((cx, cy))
    rings = []
    while edges:
        start = next(iter(edges))
        ring = [start]
        current, previous = start, None
        while True:
            options = edges.get(current)
            if not options:
                break
            if len(options) == 1 or previous is None:
                nxt = options.pop()
            else:
                in_x, in_y = current[0] - previous[0], current[1] - previous[1]

                def turn(option):
                    out_x, out_y = option[0] - current[0], option[1] - current[1]
                    return math.atan2(in_x * out_y - in_y * out_x, in_x * out_x + in_y * out_y)

                nxt = min(options, key=turn)
                options.remove(nxt)
            if not edges[current]:
                del edges[current]
            previous, current = current, nxt
            if current == start:
                break
            ring.append(current)
        if len(ring) >= 4:
            rings.append(ring)

    def area(ring):
        return abs(sum(ring[i][0] * ring[(i + 1) % len(ring)][1] - ring[(i + 1) % len(ring)][0] * ring[i][1]
                       for i in range(len(ring)))) / 2

    rings.sort(key=area, reverse=True)  # outer boundary first
    return rings


# ---------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------

def build(content_root, dump_dir):
    warnings = []
    _, volumes, _ = wb.collectSources(content_root, warnings)
    if not volumes:
        raise SystemExit("No FGWaterVolume found under " + content_root)
    heightfield, hf_x, hf_y = load_heightfield(dump_dir)
    print(f"Sources: {len(volumes)} water volumes, heightfield {heightfield.shape[1]}x{heightfield.shape[0]} m "
          f"({100 * np.isfinite(heightfield).mean():.0f}% landscape).")

    vertices = [p for hulls in volumes.values() for hull in hulls for p in hull]
    min_x = min(v[0] for v in vertices) - 2 * CELL_CM
    min_y = min(v[1] for v in vertices) - 2 * CELL_CM
    width = int((max(v[0] for v in vertices) - min_x) / CELL_CM) + 3
    height = int((max(v[1] for v in vertices) - min_y) / CELL_CM) + 3
    centers_x = min_x + (np.arange(width) + 0.5) * CELL_CM
    centers_y = min_y + (np.arange(height) + 0.5) * CELL_CM

    def raster(polygon_world):
        img = Image.new("1", (width, height), 0)
        ImageDraw.Draw(img).polygon([((x - min_x) / CELL_CM, (y - min_y) / CELL_CM) for x, y in polygon_world],
                                    fill=1)
        return np.asarray(img, dtype=bool)

    # 1. Water surface per cell: the highest volume top covering it.
    surface = np.full((height, width), -np.inf, np.float32)
    for hulls in volumes.values():
        for hull in hulls:
            footprint = wb.convexHull2d([(p[0], p[1]) for p in hull])
            if len(footprint) < 3:
                continue
            covered = raster(footprint)
            surface[covered] = np.maximum(surface[covered], max(p[2] for p in hull))
    inside = np.isfinite(surface)

    # 2. Terrain under each cell centre (nearest 1 m sample).
    ix = np.round((centers_x - hf_x) / 100.0).astype(int)
    iy = np.round((centers_y - hf_y) / 100.0).astype(int)
    ok_x = (ix >= 0) & (ix < heightfield.shape[1])
    ok_y = (iy >= 0) & (iy < heightfield.shape[0])
    terrain = np.full((height, width), np.nan, np.float32)
    terrain[np.ix_(ok_y, ok_x)] = heightfield[np.ix_(iy[ok_y], ix[ok_x])]
    below = ~np.isfinite(terrain) | (terrain < surface - MIN_DEPTH_CM)

    # 3. Drawn as water on the game's map: the share of each cell's area the
    #    render paints water-blue. Rocks, cliffs and islands are static
    #    meshes the heightfield doesn't see; the render does.
    image = np.asarray(Image.open(MAP_IMAGE).convert("RGB")).astype(np.int16)
    if image.shape[:2] != (MAP_SIZE, MAP_SIZE):
        raise SystemExit(f"{MAP_IMAGE} is {image.shape[1]}x{image.shape[0]}, expected {MAP_SIZE}x{MAP_SIZE}")
    # Water-blue, or black: the render is black where it shows nothing at
    # all (outside the drawn world), which is no evidence of land. Only
    # large black areas count -- the opening drops the thin dark outline
    # strokes the map draws around features, which would otherwise bridge
    # separate water bodies.
    unrendered = ndimage.binary_opening(image.max(axis=2) < 24, iterations=4)
    blue = ((image[..., 2] > image[..., 0] + 15) & (image[..., 1] > image[..., 0] + 5)) | unrendered
    del image
    drawn_share = np.zeros((height, width), np.float32)
    for sy in range(SUBSAMPLES):
        py = to_map_px(min_y + (np.arange(height) + (sy + 0.5) / SUBSAMPLES) * CELL_CM, 1)
        ok_y = (py >= 0) & (py < MAP_SIZE)
        for sx in range(SUBSAMPLES):
            px = to_map_px(min_x + (np.arange(width) + (sx + 0.5) / SUBSAMPLES) * CELL_CM, 0)
            ok_x = (px >= 0) & (px < MAP_SIZE)
            sample = blue[np.ix_(np.clip(py.astype(int), 0, MAP_SIZE - 1), np.clip(px.astype(int), 0, MAP_SIZE - 1))]
            # Off the image counts as drawn water: nothing to contradict it.
            drawn_share += sample | ~(ok_y[:, None] & ok_x[None, :])
    drawn = drawn_share / (SUBSAMPLES * SUBSAMPLES) >= MIN_DRAWN_FRACTION

    wet = inside & below & drawn
    labels, count = ndimage.label(wet)
    min_cells = MIN_AREA_M2 / (CELL_CM / 100.0) ** 2
    sizes = ndimage.sum(wet, labels, range(1, count + 1))
    keep = [i + 1 for i in np.argsort(-sizes) if sizes[i] >= min_cells]
    print(f"Water: {int(wet.sum())} cells in {count} bodies, {len(keep)} of at least {MIN_AREA_M2:.0f} m2.")

    # Ocean = the largest body plus any other big one at the same sea level:
    # the north-east border wall cuts the east coast's sea off from the main
    # ocean, but it is still the ocean, not a lake.
    sea_level = float(np.median(surface[labels == keep[0]])) if keep else 0.0

    def is_ocean(label, rank):
        if rank == 0:
            return True
        cells = labels == label
        return cells.sum() * (CELL_CM / 100.0) ** 2 >= OCEAN_MIN_AREA_M2 and \
            abs(float(np.median(surface[cells])) - sea_level) <= OCEAN_LEVEL_TOLERANCE_CM

    objects = ndimage.find_objects(labels)
    bodies = []
    for rank, label in enumerate(keep):
        sl = objects[label - 1]
        sub = labels[sl] == label
        # Pad by one cell so tracing sees empty space on every side.
        padded = np.pad(sub, 1)
        oy, ox = sl[0].start - 1, sl[1].start - 1
        rings = []
        for ring in trace_rings(padded):
            ring = wb.simplifyRing(ring, SIMPLIFY_CELLS)
            if len(ring) < 3:
                continue
            world = [(min_x + (cx + ox) * CELL_CM, min_y + (cy + oy) * CELL_CM) for cx, cy in ring]
            flat = []
            for x, y in world:
                flat.append(round(x))
                flat.append(round(y))
            rings.append(flat)
        if not rings:
            continue
        cys, cxs = np.nonzero(sub)
        world_x = min_x + (cxs + sl[1].start + 0.5) * CELL_CM
        world_y = min_y + (cys + sl[0].start + 0.5) * CELL_CM
        surf = surface[sl][sub]
        bodies.append({
            "id": f"water_{round(world_x.mean() / 10000)}_{round(world_y.mean() / 10000)}",
            "kind": "ocean" if is_ocean(label, rank) else "lake",
            "surfaceZ": round(float(np.median(surf))),
            "areaM2": round(float(sub.sum()) * (CELL_CM / 100.0) ** 2),
            "bbox": [round(float(world_x.min() - CELL_CM / 2)), round(float(world_y.min() - CELL_CM / 2)),
                     round(float(world_x.max() + CELL_CM / 2)), round(float(world_y.max() + CELL_CM / 2))],
            "rings": rings,
        })
    # Ids must be unique; a collision (two tiny bodies sharing a 100 m
    # centroid cell) gets a suffix.
    seen = {}
    for body in bodies:
        n = seen.get(body["id"], 0)
        seen[body["id"]] = n + 1
        if n:
            body["id"] += f"_{n}"
    for w in warnings:
        if "water" in w.lower():
            print("  warning:", w)
    return {"cellCm": CELL_CM, "bodies": bodies}


def main():
    argv = sys.argv[1:]
    content_root = argv[0] if len(argv) > 0 else DEFAULT_CONTENT_ROOT
    dump_dir = argv[1] if len(argv) > 1 else DEFAULT_HEIGHTMAP_DIR
    if not os.path.isfile(os.path.join(dump_dir, "components.json")):
        # Optional artifact: the Rust build falls back to the old water-limit
        # ring without it (core/build.rs), so a missing dump is a skip, not a
        # failure of the whole extract_all run.
        print(f"Skipped: no heightmap dump at {dump_dir} (components.json missing).")
        print("  Produce one with game_data/extractors/heightmap_dump (see its README.md),")
        print("  or pass its folder as the second argument.")
        return
    result = build(content_root, dump_dir)
    os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(result, f, separators=(",", ":"))
    total = sum(b["areaM2"] for b in result["bodies"])
    print(f"Wrote {OUTPUT_PATH}: {len(result['bodies'])} bodies, {total / 1e6:.2f} km2, "
          f"{sum(len(b['rings']) for b in result['bodies'])} rings.")


if __name__ == "__main__":
    main()
