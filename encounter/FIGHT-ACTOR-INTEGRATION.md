# From a display rig to a fight actor

**Historical integration plan, Longshot 4.2.0.** This was an inventory and acceptance plan, not a successful fight. The actor and package changed after the inventory.

## Which proof applied to which build?

Two files with similar names held different skeletons. The display model had 152 joints. The combined test model had 301, including the donor weapon joint. Renaming a file did not change its internal model and texture references. An animation check against one model could not approve the other.

The initial combat candidate used ten native attack clips. A separate branch experiment covered 17 proposed beats with 41 takes. It measured about 3.23 micrometres of worst sampled anchor error across the two banks. That result concerned geometry on the test rig. It did not prove that the native controller could select each take or stop a string.

## Integration order

1. Verify the internal model identity, textures, rest pose, joint order and skin bindings together. Keep the original field enemy unchanged.
2. Check the chosen animation on the active actor. A command can request a differently named clip. Multiple commands can share a clip. An idle replacement must not stand in for an attack.
3. Compare the visible grip and both ends of the physical striking section. Repeat after blending and travel. Test the torso and arms independently.
4. Check native contact ownership, guard, immunity, reaction and recovery before adding extra weapons. The right-hand test says nothing about a left-hand strike or a projectile.
5. Compare the requested phase transition with the actual animation and audio change. A health threshold alone does not prove the phase began.
6. Repeat the attempt after a loss, withdrawal, map change and clear. Check that late spawns and expired effects cannot join the rematch.

The original ten clips omitted locomotion, turns, guard, recoil, damage and death. A donor fallback could move helper joints while the visible skin stood still. See the [rig investigation](../MARGIT-FIGHT-ACTOR.md) and [verification scenarios](FIGHT-VERIFICATION.md).
