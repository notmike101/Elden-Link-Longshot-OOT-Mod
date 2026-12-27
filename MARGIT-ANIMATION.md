# Margit: proving animation playback

**Historical experiment, Longshot 4.2.0.** A private Stalfos clone played attack 3000 in place of its idle animation. The experiment did not add an attack state, enable a weapon sensor or test damage.

## Three independent failure modes

1. **Rig admission.** The bare replacement lacked names the donor expected. Combining the two joint sets preserved the visible skin and satisfied the name checks. Untracked joints retained their rest transforms.
2. **Rotation convention.** A moving but folded pose was not a skin-weight failure. The consumer interpreted the rotation channels differently from the writer. Changing skeleton flags alone did not fix it. The successful conversion used continuous Euler angles and chose the equivalent representation nearest the previous frame.
3. **Writer capacity.** A large clip exceeded the writer's string-offset range. Converting smaller track groups preserved the joint names without reducing the sample rate. This was a private converter experiment, not a capability of the public build tools.

The experiment kept extracted travel separate from the in-place pose. It converted the coordinate basis once, matched joints by name and preserved transforms from skipped ancestors.

## Why a correct slot name was not enough

With the replacement resource first, the body reported the expected idle state but the model stayed at rest. With the replacement last, the attack moved. A separate test left the copied actor row unchanged and still got motion. The effective animation component mattered more than a matching row listing in this test.

A direct play request failed for a state that the native controller could enter. A redirect changed the next native request. Installing cancellation too early kept the previous appearance state. A held rate persisted where a one-shot rate did not. At the measured 60 Hz update rate, six updates at half speed advanced three source frames.

## What passed

The comparison covered 50 samples each for the hand, wand and two tail joints. All 200 local rotations agreed within 0.005 degrees per angle. Captures showed windup, strike and recovery. No check established that a native request would arrive at a chosen combo boundary.

The donor's weapon joint still rested during this proof. The [rig investigation](MARGIT-FIGHT-ACTOR.md) explains why successful playback did not establish physical contact.

## References and related checks

The experiment used the [versioned spline reader](https://docs.rs/havok-formats/0.10.0/havok_formats/spline/). Compare the [4.2.0 actor guide](https://git.magicbean.dev/MagicBeanDev/Longshot/src/tag/v4.2.0/docs/modding/actors.md) with the [current motion code](encounter/src/margit-motion.ts). From the repository root, `node --test tests/margit-motion.test.mjs` exercises the current movement calculations. It does not reproduce the private bake.
