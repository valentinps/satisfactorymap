# v0.2.3

Buildings and vehicles now look like themselves on the map, and their boxes
finally sit where the game puts them.

## New

- **Building sprites.** Zoomed in, every building is drawn as a top-down image
  of its real in-game model instead of a flat colored box. Each image is
  framed on the building's exact box, so nothing moves: clicking, hovering and
  selecting work exactly as before. Hovering a building lights up its outline
  instead of covering it with a solid box.
- **Vehicles and trains too.** Trucks, tractors, explorers, the Cyber Wagon,
  drones, locomotives and freight cars get their own images. Locomotives and
  freight cars are now listed separately under the Train row.
- **Choose how buildings are drawn.** A new **Buildings** control at the bottom
  of the layers list switches between **Simple** (boxes), **Sprites** (always
  images) and **Auto** (images once you zoom in, the default). Your choice is
  remembered.
- **Close button on tooltips.** A pinned tooltip now has a **×** in its corner.
- **Hide bottlenecks.** While a slow belt line is traced on the map, a banner
  at the top offers **Hide bottlenecks**, which removes the trace and every
  warning pin at once.

## Fixes

- **Buildings that were drawn off-center or at the wrong size are fixed.** The
  game data reader ignored how far each building's box is shifted from its
  origin. Manufacturers are now 18 × 20 m instead of 18 × 13 m, and water
  extractors (4 m), miners (2 m) and oil extractors (1.4 m) are no longer
  offset from where they stand.
- **Street lights** cover their whole arm instead of just the pole, and the
  **Resource Well Pressurizer** covers the whole machine.
- **Conveyor lifts** are drawn 2 × 2 m instead of 1 × 1 m.

## Checksums (SHA-256)

```
{CHECKSUMS}
```
