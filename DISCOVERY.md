# Runtime and asset investigation

**Historical research, Longshot 4.2.0.** This investigation predates the adult Field encounter. See the [project overview](README.md) for the current build and distribution scope.

## Where the work belongs

The builder identified `e0f3ccfa` as the supported game build. The host ran recompiled game code with a Vulkan renderer. The trial needed no changes to the original game image.

- **Profile:** The launcher controlled permissions, selected mods and kept test saves separate. The build check alone could not prove that a profile ran a given version.
- **Boot:** Component references and behaviour data in the actor pack defined the native actor. Deriving a separate type allowed a trial without changing every instance of the parent. A replacement model still needed compatible bones, materials and references.
- **Gameplay:** The script could observe native actions, animation slots, targets, damage and guards. Playing an attack did not give it a collision volume. Writing health directly would bypass the guard and damage checks that the trial needed.
- **Persistence:** A temporary spawn and a per-playthrough store avoided story flags. In-memory progress did not prove that the next disk load would restore a clear.
- **Audio:** The host accepted playable WAV and Ogg Vorbis files. A bank or an animation event alone did not identify a playable cue.

## What the source checks established

The initial installation contained archives, not loose character resources. A later inventory of separate loose inputs identified containers for models, textures, motion and speech. Header checks established the container families only. They could not identify the correct rig, action, speech event or permission to use any of them.

The archive review distinguished unpacking from executable patching. An operation can change an installation even when the executable stays intact. The investigation did not use an unpacker or change the installation. The public workflow starts with [private inputs](docs/private-inputs.md), not acquisition or extraction.

## Preview versus native integration

A Blender 5.2.1 calibration used an original two-joint rig with two named actions and an embedded PNG. Selecting the second action produced twelve samples and seven distinct meshes. The resulting preview passed the builder check.

This established that a named GLB action could reach the world renderer. It did not establish native skinning, source-specific animation coverage, weapon attachment or collision. See the [preview measurements](IMPORT.md) and the [original field trial](VALIDATION.md).

## Public references

The [runtime overview](https://longshot.magicbean.dev/about/recomp/) explains the host architecture. The [4.2.0 mod guides](https://git.magicbean.dev/MagicBeanDev/Longshot/src/tag/v4.2.0/docs/modding) document the original API. Compare the [profile and pack guide](https://longshot.magicbean.dev/mod-packs/) with the [current manifest](encounter/mod.toml). The [published licence terms](https://store.steampowered.com/eula/1245620_eula_0) are separate from technical compatibility.
