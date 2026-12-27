# Margit fight actor: collision and rig investigation

**Historical design review, game build `e0f3ccfa`.** This review compared three donors and earlier test results. It did not run a new fight. The preliminary health proposal came from the prototype, not the current encounter.

## Donor choice

The Stalfos trial already had evidence for native guards, hits, lock-on and replay. Dinolfos had fewer joint dependencies but still relied on the wrong hand and forearm axes. Iron Knuckle had fewer active sensors but many more helper joints and armour transitions. Neither alternative solved the grip problem.

The clone inherited behaviour and physics references. Its replacement model supplied the actual skeleton. Inheritance did not provide a second animated skeleton or an anatomical mapping. Registering a separate enemy kept those changes away from ordinary field opponents.

## Admission versus motion

The checker treated several missing modifier labels as advisory because even the donor skeleton lacked them. Missing donor joints referenced by animation, behaviour or checked pack members could prevent registration. The first animation diagnostic could conceal further physics dependencies. Changing one active reference did not remove older members from the pack.

The bare replacement and Stalfos shared only three joint names. A combined rig with 301 entries passed the name requirement. The idle-slot experiment drove the visible hand and cane but left the donor weapon on a separate, stationary branch. A stock action could produce the reverse mismatch.

## Alignment and verification

The cane's long axis and the metal box's long axis were perpendicular. The measured visible span was about 4.28 m against 2.60 m for the native box. A rename could align neither direction nor reach.

- Fit the striking section, not every vertex. Compare both ends of the contact shape against the visible weapon.
- Transform the visible joint into model space. Apply the calibrated grip and basis there. Convert through the actual donor parent. Local rotations alone do not transfer between different hierarchies.
- Check the forearm, torso, waist and both upper arms separately. Keep actor-relative contacts independent of individual feet.
- Test body spacing, target cursor, hit reactions, ragdoll, effects and drop origin separately. A correct trail does not prove correct damage.

The original acceptance plan paired a visible near miss with a hit, a shield block with an unguarded hit and a lunge with target tracking. It also required native attribution, immunity, incoming body contact, death and a fresh rematch. The [later integration notes](encounter/FIGHT-ACTOR-INTEGRATION.md) separate those results from this proposal.

The [4.2.0 content guide](https://git.magicbean.dev/MagicBeanDev/Longshot/src/tag/v4.2.0/docs/modding/content.md) describes the model and actor boundary. The public [strike calculations](encounter/src/margit-strike.ts) and [strike tests](tests/margit-strike.test.mjs) provide a separate check of the current geometry.
