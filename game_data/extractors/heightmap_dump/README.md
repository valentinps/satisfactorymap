# heightmap_dump

Dumps every landscape heightmap of `GameLevel01` straight from the game's
IoStore files. `extract_water.py` turns them into the pumpable-water layer.

## Why not FModel?

Each `_Generated_/*.umap` world cell holds one or two landscape streaming
proxies, and every proxy names its 16 heightmap textures `Heightmap_0` to
`Heightmap_15`. FModel saves a texture by its object name only, so all
~2,300 heightmaps overwrite each other into the same 16 files. This tool
writes each one under a unique name, together with its placement.

## Build (once)

Needs the .NET 10 SDK (`winget install Microsoft.DotNet.SDK.10`). From this folder:

```sh
git clone --depth 1 https://github.com/FabianFG/CUE4Parse.git
CUE4PARSE_SKIP_NATIVE=1 dotnet build -c Release -p:CUE4PARSE_SKIP_NATIVE=1
```

`CUE4PARSE_SKIP_NATIVE` skips CUE4Parse's CMake-built native helpers. Instead,
the run passes in the Oodle and zlib-ng DLLs that FModel already downloaded
into its data folder.

## Run

```sh
dotnet bin/Release/net10.0/HeightmapDump.dll \
  "<install>/FactoryGame/Content/Paks" \
  "<out dir>" \
  <EGame int> \
  "<FModel data dir>/oodle-data-shared.dll" \
  "<FModel data dir>/zlib-ng2.dll"
```

- `<EGame int>` is the engine version as CUE4Parse's `EGame` value. Use the
  same number as `UeVersion` in FModel's `AppSettings.json` for the game's
  directory (`84279296` = `GAME_UE5_6` as of this writing).
- No AES key or mappings file is needed for Satisfactory.
- It runs in a few minutes and writes about 80 MB.

Then point `extract_water.py` at the output folder (second argument, or
`DEFAULT_HEIGHTMAP_DIR` in the script).

## Output

- `textures/<package>__<proxy>__<texture>.bin`: one per heightmap, as raw
  uint16 little-endian heights, `SizeX * SizeY`, row-major. Each value is
  decoded from the BGRA8 texture's R:G pair (`R << 8 | G`).
- `components.json`: one entry per `LandscapeComponent`, with its
  `SectionBaseX/Y` (grid position in quads), `ComponentSizeQuads`,
  `HeightmapScaleBias`, the texture key, and its own and its parent's (the
  proxy root's) relative transform.

## Placement (as of the 1.x landscape)

Every component is 127 quads (128 vertices) with its own 128x128 heightmap,
and all proxy roots share scale 100 and Z 100. So:

- world X/Y (cm) = −50800 + (SectionBase + i) × 100
- world Z (cm) = 100 + (raw − 32768) / 128 × 100

`extract_water.py` stitches the components on exactly these assumptions. It
refuses to run if any component breaks them.
