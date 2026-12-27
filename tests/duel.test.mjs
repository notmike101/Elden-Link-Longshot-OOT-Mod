import assert from 'node:assert/strict';
import test from 'node:test';
import { Duel, distance, bearing, Tactics, trajectory, spells } from '../encounter/src/duel.ts';

test('only active encounters can finish and only one summon may be pending', () => {
    const d = new Duel(false);

    assert.equal(d.stage, 'Available');
    assert.equal(d.finish(true), false);
    assert.equal(d.activate(), false);
    assert.equal(d.begin(), true);
    assert.equal(d.stage, 'Initializing');
    assert.equal(d.begin(), false);
    assert.equal(d.activate(), true);
    assert.equal(d.stage, 'Active');
    assert.equal(d.activate(), false);
    assert.equal(d.finish(false), true);
    assert.equal(d.stage, 'PlayerDefeated');
    assert.equal(d.finish(true), false);
    assert.equal(d.cleared, false);
    assert.equal(d.rematchAvailable, false);
});
test('a completed encounter cannot begin while its rematch is unavailable', () => {
    const locked = new Duel(true, false).reset();

    assert.equal(locked.stage, 'Completed');
    assert.equal(locked.cleared, true);
    assert.equal(locked.begin(), false);
    locked.rematchAvailable = true;
    assert.equal(locked.begin(), true);
    assert.equal(locked.stage, 'Initializing');
});
test('100 consecutive rematches retain the clear only', () => {
    let d = new Duel(false);

    for (let n = 0; n < 101; n++) {
        assert.equal(d.stage, n ? 'Completed' : 'Available');
        assert.equal(d.rematchAvailable, n > 0);
        assert.equal(d.opening, 0);
        assert.equal(d.tactics.choose(1, 0, 4, 0, 'Walk'), undefined);
        d.tactics.tick(2);
        assert.equal(d.tactics.choose(1, 0, 4, 0, 'Walk'), 'dart');
        assert.equal(d.swings + d.guards + d.delay, 0);
        d.begin();
        d.activate();
        d.createOpening(1);
        d.tactics.commit('sword', 1);
        d.tactics.respite = 3;
        d.swings = 2;
        d.guards = 1;
        d.delay = 0.3;
        assert.equal(d.phase, 1);
        assert.equal(d.advance(21, 40), false);
        assert.equal(d.advance(20, 40), true);
        assert.equal(d.advance(15, 40), false);
        assert.equal(d.phase, 2);
        assert.ok(d.finish(n % 2 === 0));
        assert.equal(d.stage, n % 2 === 0 ? 'BossDefeated' : 'PlayerDefeated');
        assert.equal(d.begin(), false);
        assert.equal(d.rematchAvailable, true);
        assert.ok(d.cleared);
        d = d.reset();
    }
});
test('XZ radius and direction use the game convention', () => {
    const o = { x: 0, y: 5, z: 0 };

    assert.equal(distance(o, { x: 3, y: 1, z: 4 }), 5);
    assert.equal(bearing(o, { x: 4, y: 0, z: 0 }), 90);
});

test('jump phases do not stack delays and earlier guards change the next single attack', () => {
    const d = new Duel(false);

    assert.equal(d.windup('JumpAttack_St', 3), 0.48);
    assert.equal(d.windup('JumpAttack_Lp', 3), 0);
    assert.equal(d.windup('JumpAttack', 1), 0);
    assert.equal(d.swings, 1);
    d.guards = 2;
    assert.equal(d.windup('WeaponAttackChance', 2), 0.62);
    assert.equal(d.guards, 0);
    assert.equal(d.windup('WeaponTripleAttackChance', 2), 0.32);
    d.advance(12, 24);
    assert.equal(d.windup('WeaponTripleAttackChance', 2), 0.15);
});

test('casts respect recent hits, native attacks, edge pressure and phase gating', () => {
    const t = new Tactics();

    assert.equal(t.choose(1, 0, 6, 0, 'Walk'), undefined);
    t.tick(2);

    for (const [r, d, m] of [[1, 0, 'Walk'], [6, 14, 'Run'], [4, 1, 'JumpAttack'], [11, 0, 'Walk']]) {
        assert.equal(t.choose(1, 0, r, d, m), undefined);
    }

    t.respite = 1.8;
    assert.equal(t.choose(2, 3, 4, 0, 'Walk'), undefined);
    t.tick(2);
    assert.equal(t.choose(1, 0, 6, 0, 'Walk'), 'dart');
    t.commit('dart', 1);
    assert.equal(t.choose(2, 2, 4, 0, 'Run'), undefined);
    t.tick(8);
    assert.equal(t.choose(1, 2, 4, 0, 'Run'), 'sword');
    assert.equal(t.choose(2, 2, 4, 0, 'Run'), 'maul');
});
test('the three weapons cross their committed point along distinct paths', () => {
    const o = { x: 0, y: 0, z: 0 };
    const p = { x: 0, y: 0, z: 5 };

    for (const name of Object.keys(spells)) {
        const path = Array.from({ length: 101 }, (_, i) => trajectory(name, o, p, i / 100));

        assert.ok(path.some((q) => distance(p, q) < 0.1 && q.y < 0.7));
        assert.ok(path.every((q) => Object.values(q).every(Number.isFinite)));

        if (name === 'dart') {
            assert.ok(path[100].z > p.z);
        }

        if (name === 'maul') {
            assert.ok(path.every((q) => distance(q, p) === 0));
        }

        if (name === 'sword') {
            assert.ok(path[0].x > 1 && path[100].x < -1);
        }
    }
});
test('only one guarded player sword can score before a counter window closes', () => {
    const d = new Duel(false);
    /**
     * Attempt a Kokiri Sword counter against the current opening.
     *
     * @returns {boolean} Whether the opening was consumed.
     */
    const contact = () => d.counter('player', 'Weapon_Sword_Kokiri');

    d.createOpening(1);
    assert.equal(contact(), false);
    d.begin();
    d.activate();
    d.createOpening(0.5);
    assert.equal(d.counter('player', 'Weapon_Bow'), false);
    assert.equal(d.counter('other', 'Weapon_Sword_Kokiri'), false);
    assert.equal(d.counter('player', null), false);
    d.tick(0.42);
    assert.equal(contact(), true);
    assert.equal(contact(), false);
    d.createOpening(0.5);
    d.tick(0.51);
    assert.equal(contact(), false);
    d.createOpening(0.5);
    d.finish(true);
    assert.equal(contact(), false);
});
