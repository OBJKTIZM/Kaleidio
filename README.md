# Kaleidio

A simulator for kaleidoscopes that build solid shapes. Three tapered mirrors meet at a point, and their reflections fold one small triangle into a cube, a dodecahedron, a star or a sphere floating inside a larger dome.

![A liquid solid seen through the front of the device](cover.jpg)

The idea comes from US patent 6,089,722 (expired). Kaleidio adds a liquid version: seal the pointed tip, fill it with dyed liquid, and its level surface becomes the cut. Tilt the device and one shape morphs into the next.

**[Open Kaleidio](https://objktizm.github.io/Kaleidio/)**

## Run it locally

From this folder:

```bash
python3 -m http.server 8766
```

Then open <http://localhost:8766>. There is nothing to install or build. Three.js loads from a CDN, so you need to be online.

## What it does

- **Device:** the kaleidoscope as an object you can orbit. The padlock fixes the view looking in, so it turns with the device.
- **Eyepiece:** what your eye sees, ray traced through the real mirror geometry. Wrong angles break the image, as they would in glass.
- **Shape:** three mirror families, and one triangle to pick any shape in each. Corners are the main solids, inside are the in-betweens, outside are the stars.
- **Build:** panels cut to the shape, a plate inside longer mirrors, or the liquid tip with waves and sloshing. Click the liquid to ripple it.
- **Panel slots:** light through a slit in a mirror draws a wire cage around the solid.
- **Templates:** every panel at full size in mm, as SVG or DXF.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The page and its controls. |
| `css/style.css` | Its styles. |
| `js/geometry.js` | Vectors, the mirror families and the chamber they make. Pure maths. |
| `js/shaders.js` | The ray tracer, in GLSL. |
| `js/drawing.js` | Flat drawings, written out as SVG and DXF. |
| `js/main.js` | State, device model, liquid, templates and controls. |
| `docs/development.md` | How it works, and what to watch for when changing it. |
| `docs/US6089722.pdf` | The patent. |
