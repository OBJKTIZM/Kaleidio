# Development notes

## Geometry

- The apex is at the origin. Three mirror edges leave it: E1 (2-fold), E2 (3-fold) and E3 (n-fold). Mirrors meet at 90° on E1, 60° on E2 and 180°/n on E3.
- Panels keep the patent's numbers: 10 spans E1–E2, 30 spans E2–E3, 20 spans E3–E1.

| Family | n | Panel angles 10 / 30 / 20 | Most bounces |
| --- | --- | --- | --- |
| Tetrahedral | 3 | 54.736° / 70.529° / 54.736° | 6 |
| Octahedral | 4 | 35.264° / 54.736° / 45° | 9 |
| Icosahedral | 5 | 20.905° / 37.377° / 31.717° | 15 |

- The shape is the direction of the rear cut, stored as weights on E1–E3 (`state.cutW`). It is the point on the triangle control. Negative weights fall outside it and make stars.
- The patent's angles (21 / 37.75 / 32) are rounded. They fold to about 90.3° / 59.9° / 35.8°, so the far reflections do not quite line up.
- "Your lines" are angles measured from a hand trace of the patent's Fig. 8. They are further off, and useful for seeing what a cutting error does.
- A panel slot sits where the cage's face plane creases a mirror. If the plane's normal lies in the mirror there is no edge, so no slot.

## How it is put together

- `computeGeometry(s)` turns a state into the whole chamber, or into `{ err }` with a message for the user.
- `tryUpdate(patch)` is the one way to change the design. It refuses a patch whose geometry fails, then rebuilds everything.
- The chamber is five planes: three mirrors, rear (index 3) and front (index 4). `trace()` in `shaders.js` bounces each pixel's ray inside it. `traceCPU()` in `main.js` does the same for the statistics; keep them in step.
- Device meshes are built in geometry space. The front opening runs the same `trace()` from the orbit camera.
- The locked view has its own camera, worked out in the device's frame. The orbit camera is left alone.

## Liquid

- The level plane holds a constant volume, so its depth scales with the cube root of Π dot(n, Ei).
- Sloshing is a damped spring on the surface normal. Waves are a 2D wave equation on a 64 × 64 grid over the rear window.
- The walls have zero slope, which is what makes the ripples line up across every reflection.
- A click on the liquid is traced through the mirrors (`liquidAt`) to the spot it shows, and `pokeLiquid` presses a soft dimple there for a moment. Narrower dimples than `pokeShapes` makes die before they are seen.
- The wave update needs its own output buffer. Writing in place kills the waves.
- The step is limited (0.35 of a cell) and so is the viscosity term (0.15). Glycerin blows up without both limits.
- Dragging the triangle turns the device far faster than a hand would. The turn rate is capped, and damping rises with lag, to keep it calm.

## Watch for

- A ray that lands where two mirrors meet must still make its second bounce. `trace()` tracks the last plane hit (`last`) for this. Without it, thin white streaks appear.
- Browsers pause animation in hidden tabs. `kaleidio.advance(seconds)` in the console steps the liquid and renders.
- The side panels should not scroll at 1280 × 720.

## Not done

- Template sizes are the inner mirror faces. There is no allowance for glass thickness at the joints.
- Names of in-between solids are approximate.
