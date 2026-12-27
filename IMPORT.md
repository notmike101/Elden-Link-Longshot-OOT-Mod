# Animated GLB preview: calibration results

**Historical experiment, Blender 5.2.1 and Longshot 4.2.0.** The preview was a separate development tool, not an import step in the [current build](docs/build-install.md). It did not open game archives or implement combat.

## Method

An original test rig used one skin, two joints, an embedded 2 × 2 PNG and 68 triangles. The preview used metres, Y up and a named action. Blender evaluated the skin at each sample time. Each distinct mesh became a static pose. The preview loaded the poses sequentially and displayed one at a time with scene occlusion.

At 12 Hz, one second produced twelve samples but only seven distinct meshes. The renderer expanded each mesh to 204 vertices and reported 7,360 bytes per pose. The estimate matched the measurement: 36 bytes per expanded vertex plus four bytes per texel.

The field run completed a loop. Separate captures showed the textured rig upright and bent. A later multi-action test also selected the requested action. These tests established visual playback only.

## Why this did not become the combat pipeline

- Storing each pose separately duplicated vertices and textures. A 1,024-square RGBA texture alone cost about 4 MiB per unique pose. The tested host had a 64 MB aggregate model budget.
- The preview limited itself to 240 samples and 24 seconds. A shorter clip or a lower sample rate reduced the cost but also reduced motion detail.
- Embedded PNGs supplied base colour. The preview lacked native lighting, skeletal interpolation, animation events and hitboxes.
- Sampling the entire root preserved travel. A loop could jump to the starting position. Fixed placement on a slope could leave the model above or below ground.

A native actor instead needs a compatible model, materials, a skeleton and the bones that its components reference. Successful animation conversion alone does not establish those properties. See the [later actor investigation](MARGIT-FIGHT-ACTOR.md).

## Scope of the evidence

Compare the [4.2.0 content guide](https://git.magicbean.dev/MagicBeanDev/Longshot/src/tag/v4.2.0/docs/modding/content.md) with the [Blender extension release notes](https://github.com/Grimrukh/soulstruct-blender/releases). A format listed for import does not establish export support or native playback. The calibration used an original rig, not that extension.
