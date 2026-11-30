// Dumps every landscape heightmap of Satisfactory's GameLevel01 straight from
// the game's IoStore files, under unique names, plus the placement data needed
// to assemble them into one world heightfield.
//
//   HeightmapDump <PaksDir> <OutDir> <EGameInt> <OodleDll> <ZlibDll>
//
// Output: <OutDir>/textures/<package>__<texture>.bin  (uint16 LE heights,
//         SizeX*SizeY, row-major, decoded from the BGRA8 R:G pair)
//         <OutDir>/components.json (one entry per LandscapeComponent)
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets;
using CUE4Parse.UE4.Assets.Exports;
using CUE4Parse.UE4.Assets.Exports.Component.Landscape;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.Core.Math;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Objects.UObject;
using CUE4Parse.UE4.Versions;
using Newtonsoft.Json;

if (args.Length < 5)
{
    Console.Error.WriteLine("usage: HeightmapDump <PaksDir> <OutDir> <EGameInt> <OodleDll> <ZlibDll>");
    return 2;
}
var (paks, outDir, game, oodle, zlib) = (args[0], args[1], (EGame)int.Parse(args[2]), args[3], args[4]);
Directory.CreateDirectory(Path.Combine(outDir, "textures"));

OodleHelper.Initialize(new OodleDotNet.Oodle(oodle));
ZlibHelper.Initialize(new ZlibngDotNet.Zlibng(zlib));

var provider = new DefaultFileProvider(paks, SearchOption.TopDirectoryOnly, true, new VersionContainer(game));
provider.Initialize();
provider.SubmitKey(new FGuid(), new FAesKey(new byte[32]));
Console.WriteLine($"mounted {provider.Files.Count} files");

const string prefix = "factorygame/content/factorygame/map/gamelevel01/persistent_level/_generated_/";
var packages = provider.Files.Keys
    .Where(k => k.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && k.EndsWith(".umap", StringComparison.OrdinalIgnoreCase))
    .OrderBy(k => k)
    .ToList();
Console.WriteLine($"{packages.Count} generated level packages");

FVector Vec(UObject o, string name, FVector fallback)
{
    return o.TryGetValue(out FVector v, name) ? v : fallback;
}

object Transform(UObject? c) => c == null ? null! : new
{
    location = Vec(c, "RelativeLocation", FVector.ZeroVector),
    rotation = c.TryGetValue(out FRotator r, "RelativeRotation") ? new { r.Pitch, r.Yaw, r.Roll } : new { Pitch = 0f, Yaw = 0f, Roll = 0f },
    scale = Vec(c, "RelativeScale3D", FVector.OneVector),
};

var components = new List<object>();
var written = new HashSet<string>();
int failures = 0;
foreach (var path in packages)
{
    IPackage pkg;
    try
    {
        pkg = provider.LoadPackage(path);
    }
    catch (Exception e)
    {
        Console.Error.WriteLine($"load failed {path}: {e.Message}");
        failures++;
        continue;
    }
    var pkgName = Path.GetFileNameWithoutExtension(path);
    foreach (var export in pkg.GetExports())
    {
        if (export is not ULandscapeComponent comp)
            continue;
        UObject? parent = comp.TryGetValue(out FPackageIndex attach, "AttachParent") ? attach.Load() : null;
        string? ownerName = comp.Outer?.Name.Text;
        UTexture2D? tex = comp.TryGetValue(out FPackageIndex texIndex, "HeightmapTexture") ? texIndex.Load<UTexture2D>() : null;
        string? texKey = null;
        if (tex != null)
        {
            texKey = $"{pkgName}__{tex.Outer?.Name.Text}__{tex.Name}";
            if (written.Add(texKey))
            {
                var mip = tex.GetFirstMip();
                var data = mip?.BulkData?.Data;
                if (mip == null || data == null || data.Length < mip.SizeX * mip.SizeY * 4)
                {
                    Console.Error.WriteLine($"no mip data: {texKey} ({tex.Format})");
                    failures++;
                    texKey = null;
                }
                else
                {
                    var heights = new byte[mip.SizeX * mip.SizeY * 2];
                    for (int i = 0; i < mip.SizeX * mip.SizeY; i++)
                    {
                        // BGRA8: height = R << 8 | G  (written little-endian)
                        heights[i * 2] = data[i * 4 + 1];
                        heights[i * 2 + 1] = data[i * 4 + 2];
                    }
                    File.WriteAllBytes(Path.Combine(outDir, "textures", texKey + ".bin"), heights);
                }
            }
        }
        components.Add(new
        {
            package = pkgName,
            proxy = ownerName,
            name = comp.Name,
            comp.SectionBaseX,
            comp.SectionBaseY,
            comp.ComponentSizeQuads,
            comp.SubsectionSizeQuads,
            comp.NumSubsections,
            scaleBias = new { comp.HeightmapScaleBias.X, comp.HeightmapScaleBias.Y, comp.HeightmapScaleBias.Z, comp.HeightmapScaleBias.W },
            texture = texKey,
            textureSize = tex == null ? null : new[] { tex.PlatformData.SizeX, tex.PlatformData.SizeY },
            transform = Transform(comp),
            parent = parent?.Name,
            parentTransform = Transform(parent),
        });
    }
}
File.WriteAllText(Path.Combine(outDir, "components.json"), JsonConvert.SerializeObject(components, Formatting.Indented));
Console.WriteLine($"components: {components.Count}, textures: {written.Count}, failures: {failures}");
return 0;
