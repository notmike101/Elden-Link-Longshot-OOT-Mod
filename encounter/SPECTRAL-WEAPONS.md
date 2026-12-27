# Spectral weapons: placement and selection evidence

**Historical investigation.** The isolated test verified one additional command alongside the original staff paths. It did not establish autonomous selection, projectile flight, melee contact or production readiness.

## Coordinate spaces

The source study compared a skinned model-space weapon with a static grip-local prop. Each weapon used one weighted joint. A static prop already included the inverse bind. Applying it again, centring the mesh by its bounds or reflecting it twice displaced the grip.

The gold metal and crystal used different opacity. The crystal needed a separate brighter treatment. Base colour and transparency remained legible without relying on the source shader. Inspect the visible weapon throughout draw, movement, impact, withdrawal and recovery. A correct grip at rest does not establish clearance during a blend.

## What the isolated command proved

One fixture actor played a staff strike, the two-release throw motion, the same staff strike, a triple and a jump. The repeated staff sample matched. The largest reported angular difference among the selected hand checks was 0.000034 degrees.

The fixture redirected a future request while the actor stayed out of reach. The new action had no melee event. This proved that the extra action could coexist with the original commands. It did not prove normal behaviour or authorize redirecting a fall during gameplay.

## Where geometry changed the conclusion

- The double throw had two separate releases, one second apart at source rate. The earlier catalogue's shorter interval was a design estimate.
- The knife extended roughly 1.13 m from its grip. Reusing the full cane box would have given it invisible reach. Grip-relative length was not distance from the actor.
- The phase-change hammer used a temporary scale that the rigid conversion did not retain. Removing it shortened the outer reach by up to 0.62 m. The visible head and the contact calculation therefore needed the same transform.
- Several proposed strike poses crossed the floor. Moving the sound or flash would not correct the mesh. Ground contact, impact timing and an area effect require separate evidence.

See the [selector review](../MARGIT-SELECTOR.md), [carrier tests](SPECTRAL-CARRIERS.md) and [strike implementation](src/margit-strike.ts). Keep mounted-build checks separate from the original fixture results.
