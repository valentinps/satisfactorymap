#!/usr/bin/env python3
# Extracts recipes/items/buildings/buildingCategories out of the game's
# Docs.json (the Satisfactory Editor SDK reflection dump) into small generated
# JSON files that are actually cheap to load at runtime/build time. Docs.json
# itself is a ~10MB UTF-16 dump of every reflected UClass in the game
# (buildable physics params, schematics, customization swatches, etc) -- most
# of it is irrelevant to us, so this is a one-shot build step, not something
# read directly by the server or the map frontend. The local copy lives at
# game_data/docs.json (lowercase; copied from the game install's
# Satisfactory\CommunityResources\Docs\en-US.json). Re-run whenever it is
# updated (new game patch).
#
# Usage: py game_data/extractors/extract_docs_json.py [path/to/docs.json]
#
# Category rule (kept simple on purpose so new NativeClass groups in future
# game updates fall into a sane bucket without needing this script to know
# their name up front):
#   - NativeClass group is FGCustomizationRecipe -> skipped entirely
#     (skins/patterns/swatches, not craftable recipes, and mostly have no
#     real mDisplayName anyway).
#   - NativeClass group is FGSchematic -> schematics.json (milestones, MAM
#     research nodes, alternate-recipe unlocks, AWESOME Shop products, HUB
#     tutorial upgrades -- everything the save's SchematicManager records as
#     "purchased", used by the map's progression panels).
#   - NativeClass group is FGResourceDescriptor -> resources.json (raw
#     resources -- ore/fluid/etc -- are their own small, fixed set: only 13
#     entries total, all with a real mDisplayName/icon. Kept separate from
#     items.json rather than folded in since they're not craftable/holdable
#     the way a normal item is -- see resources.json's own doc comment).
#   - NativeClass group is FGRecipe -> recipes.json.
#   - Otherwise, per entry: ClassName starting with "Build_" -> buildings.json,
#     anything else -> items.json (this naturally covers FGItemDescriptor and
#     its subtypes, ammo, consumables, and also equipment/weapons/vehicles,
#     since those are all inventory-holdable descriptors prefixed Desc_/Equip_).
#   - Entries with no mDisplayName are dropped (noise -- e.g. FGBuildingDescriptor
#     is a separate, mostly-empty shell group distinct from the real buildable
#     classes that carry the actual display name/size/etc).
#
# Build menu category rule: the build-menu category/subcategory/sort-order for
# a buildable is NOT on the Build_*_C buildable class itself -- it's on its
# FGBuildingDescriptor companion class (Desc_*_C), which is otherwise dropped
# above (empty mDisplayName). The two are linked only by naming convention, not
# an explicit field, so buildingCategories.json is keyed by the resolved
# Build_*_C name: strip "Desc_", swap in "Build_", and fall back through a
# handful of known irregular-naming patterns (see resolveBuildClassName). A
# few descriptors (~4, out of 547) are themselves stale/legacy and never
# resolve to a real buildable -- those are dropped with a printed warning
# rather than guessed at.

import json
import re
import sys
from pathlib import Path

DOCS_JSON_PATH = Path(__file__).parent.parent / "docs.json"
OUTPUT_DIR = Path(__file__).parent.parent / "generated" / "docs"

SKIPPED_NATIVE_CLASS_SUFFIXES = ("FGCustomizationRecipe'",)
RECIPE_NATIVE_CLASS_SUFFIX = "FGRecipe'"
SCHEMATIC_NATIVE_CLASS_SUFFIX = "FGSchematic'"
RESOURCE_NATIVE_CLASS_SUFFIX = "FGResourceDescriptor'"
BUILDING_DESCRIPTOR_NATIVE_CLASS_SUFFIX = "FGBuildingDescriptor'"

# Descriptor ClassName -> real buildable ClassName, for the handful of cases
# where the naming convention (Desc_X_C -> Build_X_C) doesn't hold: typos in
# the game's own class names, Mk2/Mk3 missing an underscore, a renamed asset,
# or an old descriptor that grew a "_2" suffix on the real building.
KNOWN_DESCRIPTOR_TO_BUILD_CORRECTIONS = {
   "Desc_WalkwayTurn_C": "Build_WalkwayTrun_C",  # yes, "Trun" -- typo in the game's own class name
   "Desc_xmassLights_C": "Build_XmassLightsLine_C",
   "Desc_PowerPoleWallMk2_C": "Build_PowerPoleWall_Mk2_C",
   "Desc_PowerPoleWallMk3_C": "Build_PowerPoleWall_Mk3_C",
   "Desc_PowerPoleWallDoubleMk2_C": "Build_PowerPoleWallDouble_Mk2_C",
   "Desc_PowerPoleWallDoubleMk3_C": "Build_PowerPoleWallDouble_Mk3_C",
   "Foundation_ConcretePolished_8x2_C": "Build_Foundation_ConcretePolished_8x2_2_C",
   "Desc_CatwalkTurn_C": "Build_CatwalkCorner_C",  # the buildable was renamed "Corner", the descriptor wasn't
   # The descriptor's "_Steel" suffix has no counterpart on the real buildable.
   "Desc_Wall_Window_8x4_03_Steel_C": "Build_Wall_Window_8x4_03_C",
   # The descriptors use a "4x*" size token, but the real buildable (a
   # FGBuildableFoundationLightweight, displayName "Half Foundation") uses "8x*".
   "Desc_QuarterPipeMiddle_Ficsit_4x1_C": "Build_QuarterPipeMiddle_Ficsit_8x1_C",
   "Desc_QuarterPipeMiddle_Ficsit_4x2_C": "Build_QuarterPipeMiddle_Ficsit_8x2_C",
   "Desc_QuarterPipeMiddle_Ficsit_4x4_C": "Build_QuarterPipeMiddle_Ficsit_8x4_C",
}

# Fixed-size fields: present when the buildable has one unchanging footprint.
DIMENSION_FIELDS = ("mWidth", "mDepth", "mHeight", "mAngularDepth")
# Variable-length fields: present on belts/pipes/wire/beams/rail/lifts, where
# the player picks the actual length at build time.
ADAPTIVE_LENGTH_FIELDS = (
   "mMeshLength", "mMeshHeight", "mDefaultLength", "mMaxLength", "mLength",
   "mCachedLength", "mMaxPowerTowerLength", "mLengthPerCost",
   "mFlowIndicatorMinimumPipeLength", "mOpposingConnectionClearance",
)

QUOTED_PATH_RE = re.compile(r'"([^"]+)"')
INGREDIENT_RE = re.compile(r'ItemClass="[^"]*\.([A-Za-z0-9_]+)\'"\s*,\s*Amount=([\d.]+)')
CLEARANCE_BOX_RE = re.compile(
   r"ClearanceBox=\(Min=\(X=([\-\d.]+),Y=([\-\d.]+),Z=([\-\d.]+)\),"
   r"Max=\(X=([\-\d.]+),Y=([\-\d.]+),Z=([\-\d.]+)\)"
)
CLEARANCE_ROTATION_RE = re.compile(
   r"RelativeTransform=\(Rotation=\(X=([\-\d.]+),Y=([\-\d.]+),Z=([\-\d.]+),W=([\-\d.]+)\)"
)
CLEARANCE_TRANSLATION_RE = re.compile(
   r"Translation=\(X=([\-\d.]+),Y=([\-\d.]+),Z=([\-\d.]+)\)"
)
BUILD_CATEGORY_PATH_RE = re.compile(r"BuildCategories/(Sub_\w+)/(SC_\w+)\.")
GRID_DIMENSIONS_RE = re.compile(r"\(X=([\-\d.]+),Y=([\-\d.]+),Z=([\-\d.]+)\)")
# The three Blueprint Designer tiers are the only classes in Docs.json with an
# mDimensions field at all (verified against the full dump) -- it's in 8m
# foundation-grid squares, not raw centimeters like mWidth/mDepth/mHeight, so
# it needs its own scale factor rather than reusing DIMENSION_FIELDS.
BLUEPRINT_DESIGNER_GRID_UNIT_CM = 800.0
# e.g. "Desc_Wall_Concrete_8x1_Tris_C" -- the descriptor puts the size before
# the Tris/FlipTris tag, the real buildable puts it after (Build_Wall_Concrete_Tris_8x1_C).
TRIS_SIZE_SWAP_RE = re.compile(r"^Desc_(.+)_(\d+x\d+)_(Tris|FlipTris)_C$")
# mPersistentBigIcon looks like
# "Texture2D /Game/FactoryGame/Resource/Parts/IronPlate/UI/IconDesc_IronPlates_256.IconDesc_IronPlates_256"
# (missing for a handful of entries, given as the literal string "None").
ICON_PATH_RE = re.compile(r"^Texture2D (/Game/[^.]+)\.")


def formatIconPath(raw: str) -> str | None:
   match = ICON_PATH_RE.match(raw or "")
   return match.group(1)[len("/Game"):] if match else None


def loadDocsJson(path: Path) -> list:
   with open(path, encoding="utf-16") as handle:
      return json.load(handle)


def shortClassNamesFromPathList(raw: str) -> list:
   # Turns a UE array-of-quoted-asset-paths string, e.g.
   # ("/Game/.../Build_Foo.Build_Foo_C","/Script/FactoryGame.FGBar") into
   # ["Build_Foo_C", "FGBar"]. Some fields (mRecipes, mSubCategories) wrap
   # each path in a typed reference -- "...BlueprintGeneratedClass'/Game/...
   # .Build_Foo_C'" -- leaving a trailing apostrophe inside the quotes, so
   # that's stripped too.
   return [path.rstrip("'").rsplit(".", 1)[-1] for path in QUOTED_PATH_RE.findall(raw)]


def parseItemAmountList(raw: str) -> list:
   # Parses mIngredients/mProduct strings like
   # ((ItemClass="...Desc_IronIngot.Desc_IronIngot_C'",Amount=3)) into
   # [{"item": "Desc_IronIngot_C", "amount": 3.0}].
   return [
      {"item": itemClass, "amount": float(amount)}
      for itemClass, amount in INGREDIENT_RE.findall(raw)
   ]


def parseClearanceBoxes(raw: str) -> list:
   # Parses mClearanceData into a list of boxes as given by the game (no
   # attempt to remap axes to width/depth/height). A box may carry a
   # RelativeTransform rotation quaternion -- e.g. both Barriers' boxes are
   # yawed 90 degrees relative to the actor -- captured per box as "rotation"
   # so footprint code can put the box back into the actor's frame. Its
   # "translation" (cm, applied after the rotation) is captured too: a
   # Manufacturer's second box sits 7m along -Y, a Water Extractor's 4m along
   # +Y, so without it footprints come out the wrong size and off-center.
   if not raw:
      return []
   boxes = []
   boxMatches = list(CLEARANCE_BOX_RE.finditer(raw))
   for i, boxMatch in enumerate(boxMatches):
      minX, minY, minZ, maxX, maxY, maxZ = boxMatch.groups()
      box = {
         "min": {"x": float(minX), "y": float(minY), "z": float(minZ)},
         "max": {"x": float(maxX), "y": float(maxY), "z": float(maxZ)},
      }
      # The box's own transform sits between it and the next box entry.
      segmentEnd = boxMatches[i + 1].start() if i + 1 < len(boxMatches) else len(raw)
      rotation = CLEARANCE_ROTATION_RE.search(raw, boxMatch.end(), segmentEnd)
      if rotation:
         qx, qy, qz, qw = (float(v) for v in rotation.groups())
         box["rotation"] = {"x": qx, "y": qy, "z": qz, "w": qw}
      translation = CLEARANCE_TRANSLATION_RE.search(raw, boxMatch.end(), segmentEnd)
      if translation:
         tx, ty, tz = (float(v) for v in translation.groups())
         if tx or ty or tz:
            box["translation"] = {"x": tx, "y": ty, "z": tz}
      boxes.append(box)
   return boxes


def extractDimensions(entry: dict) -> dict:
   dimensions = {
      field[1:]: float(entry[field])
      for field in DIMENSION_FIELDS
      if entry.get(field)
   }
   if not dimensions:
      match = GRID_DIMENSIONS_RE.match(entry.get("mDimensions") or "")
      if match:
         (gridX, gridY, _gridZ) = (float(value) for value in match.groups())
         dimensions = {"Width": gridX * BLUEPRINT_DESIGNER_GRID_UNIT_CM, "Depth": gridY * BLUEPRINT_DESIGNER_GRID_UNIT_CM}
   return dimensions


def extractAdaptiveLength(entry: dict) -> dict:
   return {
      field[1:]: float(entry[field])
      for field in ADAPTIVE_LENGTH_FIELDS
      if entry.get(field)
   }


def extractRecipe(entry: dict) -> dict:
   recipe = {
      "displayName": entry.get("mDisplayName", ""),
      "ingredients": parseItemAmountList(entry.get("mIngredients", "")),
      "product": parseItemAmountList(entry.get("mProduct", "")),
      "producedIn": shortClassNamesFromPathList(entry.get("mProducedIn", "")),
      "durationSeconds": float(entry["mManufactoringDuration"]) if entry.get("mManufactoringDuration") else None,
   }
   # Variable-power recipes: the machine's draw oscillates over the production
   # cycle between mVariablePowerConsumptionConstant and Constant+Factor MW,
   # overriding the building's own base mPowerConsumption. Constant-power
   # recipes carry the do-nothing defaults Constant=0/Factor<=1 (a couple use
   # Factor=0 instead of 1) and get no field at all. Note: recipes made only
   # in constant-power machines get this field stripped again in a later pass
   # -- see stripVariablePowerFromConstantPowerMachines.
   variableConstant = float(entry["mVariablePowerConsumptionConstant"]) if entry.get("mVariablePowerConsumptionConstant") else 0.0
   variableFactor = float(entry["mVariablePowerConsumptionFactor"]) if entry.get("mVariablePowerConsumptionFactor") else 0.0
   if variableFactor > 1.0:
      recipe["variablePowerRangeMW"] = [variableConstant, variableConstant + variableFactor]
   return recipe


# e.g. "BlueprintGeneratedClass /Game/FactoryGame/Schematics/Research/Quartz_RS/
# Research_Quartz_1_2.Research_Quartz_1_2_C" -- the folder token ("Quartz_RS")
# is the only place a MAM research node records which research tree it belongs
# to (the BPD_ResearchTree_* assets aren't in Docs.json at all).
RESEARCH_TREE_PATH_RE = re.compile(r"/Schematics/Research/([A-Za-z0-9]+)_RS/")


def extractSchematic(entry: dict) -> dict:
   schematic = {
      "displayName": entry.get("mDisplayName", ""),
      # e.g. "EST_Milestone" -> "Milestone"; the save-side consumer switches
      # on this to route each purchased schematic into the right panel.
      "type": (entry.get("mType") or "").removeprefix("EST_"),
      "techTier": int(entry["mTechTier"]) if entry.get("mTechTier") else 0,
      "menuPriority": float(entry["mMenuPriority"]) if entry.get("mMenuPriority") else 0.0,
      "cost": parseItemAmountList(entry.get("mCost", "")),
   }
   treeMatch = RESEARCH_TREE_PATH_RE.search(entry.get("FullName", ""))
   if treeMatch:
      schematic["researchTree"] = treeMatch.group(1)
   # AWESOME Shop products carry their shop-tab grouping here (SC_RSS_*_C
   # classes); those category classes have no Docs.json entry of their own,
   # so the short ClassName is all there is to key a display label on.
   shopCategories = shortClassNamesFromPathList(entry.get("mSubCategories", ""))
   if shopCategories:
      schematic["shopCategories"] = shopCategories
   recipes = []
   giveItems = []
   for unlock in entry.get("mUnlocks", []):
      if unlock.get("Class") == "BP_UnlockRecipe_C":
         recipes.extend(shortClassNamesFromPathList(unlock.get("mRecipes", "")))
      # Some AWESOME Shop products (ammo packs, one-off item bundles) hand
      # over items directly instead of unlocking a recipe.
      elif unlock.get("Class") == "BP_UnlockGiveItem_C":
         giveItems.extend(parseItemAmountList(unlock.get("mItemsToGive", "")))
   if recipes:
      schematic["unlockRecipes"] = recipes
   if giveItems:
      schematic["giveItems"] = giveItems
   return schematic


def extractItem(entry: dict) -> dict:
   return {
      "displayName": entry.get("mDisplayName", ""),
      "description": entry.get("mDescription", ""),
      "stackSize": entry.get("mStackSize", ""),
      "stackSizeCount": int(entry["mCachedStackSize"]) if entry.get("mCachedStackSize") else None,
      "icon": formatIconPath(entry.get("mPersistentBigIcon", "")),
   }


def extractBuilding(entry: dict) -> dict:
   building = {
      "displayName": entry.get("mDisplayName", ""),
      "description": entry.get("mDescription", ""),
      "dimensions": extractDimensions(entry),
      "clearance": parseClearanceBoxes(entry.get("mClearanceData", "")),
      "adaptiveLength": extractAdaptiveLength(entry),
      # Filled in later from the FGBuildingDescriptor pass -- Build_*_C
      # entries never carry mPersistentBigIcon themselves.
      "icon": None,
   }
   # Rated power consumption in MW at 100% clock speed. The three machines
   # whose draw oscillates continuously (Particle Accelerator, Converter,
   # Quantum Encoder) have mPowerConsumption=0 and instead expose the game's
   # own min/max estimate across their recipes -- kept as a range here. Both
   # fields are omitted when there's no (or zero) draw: mPowerConsumption is
   # an explicit 0 on plenty of non-consumers (generators, storage, valves,
   # the Resource Well Extractor satellite), so a zero is treated the same as
   # the field being absent rather than emitted as a misleading "0 MW" entry.
   estimatedMax = float(entry["mEstimatedMaximumPowerConsumption"]) if entry.get("mEstimatedMaximumPowerConsumption") else 0.0
   basePower = float(entry["mPowerConsumption"]) if entry.get("mPowerConsumption") else 0.0
   if estimatedMax > 0.0:
      estimatedMin = float(entry["mEstimatedMininumPowerConsumption"]) if entry.get("mEstimatedMininumPowerConsumption") else 0.0
      building["powerConsumptionRangeMW"] = [estimatedMin, estimatedMax]
   elif basePower > 0.0:
      building["powerConsumptionMW"] = basePower
   return building


def resolveBuildClassName(descriptorClassName: str, buildClassNames: set) -> str | None:
   guess = "Build_" + descriptorClassName[len("Desc_"):] if descriptorClassName.startswith("Desc_") else "Build_" + descriptorClassName
   if guess in buildClassNames:
      return guess
   lowerLookup = {name.lower(): name for name in buildClassNames}
   if guess.lower() in lowerLookup:
      return lowerLookup[guess.lower()]
   trisMatch = TRIS_SIZE_SWAP_RE.match(descriptorClassName)
   if trisMatch:
      base, size, trisTag = trisMatch.groups()
      reordered = f"Build_{base}_{trisTag}_{size}_C"
      if reordered in buildClassNames:
         return reordered
   corrected = KNOWN_DESCRIPTOR_TO_BUILD_CORRECTIONS.get(descriptorClassName)
   if corrected in buildClassNames:
      return corrected
   return None


def extractBuildCategory(entry: dict) -> dict | None:
   match = BUILD_CATEGORY_PATH_RE.search(entry.get("mSubCategories", ""))
   if not match:
      return None
   return {
      "topCategory": match.group(1),
      "subCategory": match.group(2),
      "menuPriority": float(entry["mMenuPriority"]) if entry.get("mMenuPriority") else None,
   }


def extractBuildingCategoriesAndIcons(docsData: list, buildClassNames: set) -> tuple:
   # Building-menu category and icon both live on the FGBuildingDescriptor
   # companion class (Desc_*_C), not on the buildable itself -- see module
   # docstring -- so both are resolved to their Build_*_C name in one pass.
   categories = {}
   icons = {}
   unresolved = []
   for nativeClassGroup in docsData:
      if not nativeClassGroup.get("NativeClass", "").endswith(BUILDING_DESCRIPTOR_NATIVE_CLASS_SUFFIX):
         continue
      for entry in nativeClassGroup.get("Classes", []):
         descriptorClassName = entry.get("ClassName")
         category = extractBuildCategory(entry)
         icon = formatIconPath(entry.get("mPersistentBigIcon", ""))
         if not descriptorClassName or (not category and not icon):
            continue
         buildClassName = resolveBuildClassName(descriptorClassName, buildClassNames)
         if buildClassName is None:
            unresolved.append(descriptorClassName)
            continue
         if category:
            categories[buildClassName] = category
         if icon:
            icons[buildClassName] = icon
   if unresolved:
      print(f"buildingCategories: {len(unresolved)} descriptor(s) did not resolve to a buildable, skipped: {unresolved}")
   return categories, icons


def extractAll(docsData: list) -> tuple:
   recipes = {}
   items = {}
   buildings = {}
   resources = {}
   schematics = {}
   for nativeClassGroup in docsData:
      nativeClassName = nativeClassGroup.get("NativeClass", "")
      if nativeClassName.endswith(SKIPPED_NATIVE_CLASS_SUFFIXES):
         continue
      if nativeClassName.endswith(SCHEMATIC_NATIVE_CLASS_SUFFIX):
         for entry in nativeClassGroup.get("Classes", []):
            className = entry.get("ClassName")
            if className and entry.get("mDisplayName"):
               schematics[className] = extractSchematic(entry)
         continue
      if nativeClassName.endswith(RECIPE_NATIVE_CLASS_SUFFIX):
         for entry in nativeClassGroup.get("Classes", []):
            className = entry.get("ClassName")
            if className and entry.get("mDisplayName"):
               recipes[className] = extractRecipe(entry)
         continue
      if nativeClassName.endswith(RESOURCE_NATIVE_CLASS_SUFFIX):
         for entry in nativeClassGroup.get("Classes", []):
            className = entry.get("ClassName")
            if className and entry.get("mDisplayName"):
               resources[className] = extractItem(entry)
         continue
      for entry in nativeClassGroup.get("Classes", []):
         className = entry.get("ClassName")
         if not className or not entry.get("mDisplayName"):
            continue
         if className.startswith("Build_"):
            buildings[className] = extractBuilding(entry)
         else:
            items[className] = extractItem(entry)
   return (recipes, items, buildings, resources, schematics)


def stripVariablePowerFromConstantPowerMachines(recipes: dict, buildings: dict) -> None:
   # The mVariablePowerConsumption* fields also carry real-looking values on a
   # couple of recipes made in ordinary constant-power machines -- the phase-5
   # Space Elevator parts in the Blender/Manufacturer -- but the game ignores
   # them there (confirmed in-game: those machines hold their flat 75/55 MW
   # while producing them). Only FGBuildableManufacturerVariablePower machines
   # actually apply recipe-driven variable power, and those are exactly the
   # buildings extracted with a powerConsumptionRangeMW (the game's estimated
   # min/max across recipes only exists for variable-power machines), so the
   # field is dropped from any recipe none of whose producers is one.
   for recipe in recipes.values():
      if "variablePowerRangeMW" not in recipe:
         continue
      producesInVariablePowerMachine = any(
         "powerConsumptionRangeMW" in buildings.get(producer, {})
         for producer in recipe.get("producedIn", [])
      )
      if not producesInVariablePowerMachine:
         del recipe["variablePowerRangeMW"]


def writeJson(path: Path, data: dict) -> None:
   path.parent.mkdir(parents=True, exist_ok=True)
   with open(path, "w", encoding="utf-8") as handle:
      json.dump(data, handle, indent=2, ensure_ascii=False, sort_keys=True)
      handle.write("\n")


def main() -> None:
   docsPath = Path(sys.argv[1]) if len(sys.argv) > 1 else DOCS_JSON_PATH
   docsData = loadDocsJson(docsPath)
   recipes, items, buildings, resources, schematics = extractAll(docsData)
   stripVariablePowerFromConstantPowerMachines(recipes, buildings)
   buildingCategories, buildingIcons = extractBuildingCategoriesAndIcons(docsData, set(buildings.keys()))
   for className, icon in buildingIcons.items():
      buildings[className]["icon"] = icon
   writeJson(OUTPUT_DIR / "recipes.json", recipes)
   writeJson(OUTPUT_DIR / "items.json", items)
   writeJson(OUTPUT_DIR / "buildings.json", buildings)
   writeJson(OUTPUT_DIR / "resources.json", resources)
   writeJson(OUTPUT_DIR / "buildingCategories.json", buildingCategories)
   writeJson(OUTPUT_DIR / "schematics.json", schematics)
   print(f"recipes: {len(recipes)}, items: {len(items)}, buildings: {len(buildings)}, resources: {len(resources)}, "
         f"buildingCategories: {len(buildingCategories)}, schematics: {len(schematics)}")


if __name__ == "__main__":
   main()
