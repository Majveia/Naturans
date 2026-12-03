# Critic defect list

The critic sees **only screenshots**. It never sees code, commit messages, or builder notes.
It scores every image against this list and must name specific defects at specific places.
"Looks great" is not a verdict.

Severity: **0** none · **1** minor (an expert notices) · **2** moderate (a casual viewer notices) · **3** severe (ruins the shot).

| ID | Defect | What to look for |
|---|---|---|
| D01 | **Tiling** | Visible repetition of textures or noise, grid-aligned patterns, cloned features, obvious procedural period |
| D02 | **Banding** | Contour steps in smooth gradients (sky, glow fall-off, nebula edges, fog) |
| D03 | **LOD popping / seams** | Detail discontinuities, cracks or holes between patches, inconsistent detail between adjacent frames of a sequence, impostor edges |
| D04 | **Flat lighting** | No clear key light, missing shadows or occlusion, uniform shading, objects that don't sit on the ground, no contact shadows |
| D05 | **Aliasing** | Jaggies, stair-stepped edges, square or sparkly star points, shimmering-prone thin lines, moiré |
| D06 | **Missing scale cues** | No sense of size: no atmospheric perspective, no reference objects, uniform detail at all distances, wrong apparent motion |
| D07 | **Empty-feeling world** | Barren, lifeless, nothing happening, no ecology, inhabitants, or signs of history; sterile composition |
| D08 | **Cluttered UI** | UI draws the eye, covers content, too large, too many elements, not auto-hidden |
| D09 | **Gray void** | Space that is not truly black: haze, veil, lifted blacks, glow everywhere |
| D10 | **Clipping** | Blown highlights, clipped colour, loss of detail in bright regions, harsh white blobs |
| D11 | **Noise** | Fireflies, grain, visible dither in mid-tones, unconverged ray-march noise, speckle |
| D12 | **Rendering artefacts** | Z-fighting, stretched textures, visible polygon edges on smooth surfaces, NaN/black pixels, halos around objects |
| D13 | **Implausible physics** | Shadow and light direction disagree, inconsistent sun position, impossible scale or orbit geometry, lighting inconsistent across the frame |
| D14 | **Generic / derivative look** | Looks like a stock demo or asset pack; no distinct art direction; resembles a specific famous game, film or logo |
| D15 | **Weak composition** | No focal point, awkward framing, subject cut off, unintended tilt, dead space without purpose |
| D16 | **Colour** | Muddy, oversaturated or washed out; colour casts that read as errors; no palette coherence |

## Verdict format

The critic answers with one JSON object (and nothing that contradicts it):

```json
{
  "sets": {
    "A": { "overall": 0-100, "shots": { "<image name>": { "quality": 0-10, "defects": [ { "id": "D05", "sev": 2, "where": "upper-left star points", "note": "hard square pixels" } ] } } },
    "B": { "...": "same shape" }
  },
  "preference": "A" | "B" | "none",
  "confidence": 0.0-1.0,
  "reasons": [ "three specific, comparative reasons that cite image names and defect IDs" ],
  "top_defects": [ "the three most damaging defects across the preferred set, with image names" ],
  "refs_gaps": [ "only if reference stills are provided: the three biggest quality gaps vs the refs" ]
}
```
