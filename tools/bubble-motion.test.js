import test from "node:test";
import assert from "node:assert/strict";
import { createBubbleWorld } from "./bubble-motion.js";
import { axialStretch, fusionProfile } from "./bubble-fusion.js";

const desktop = { width: 1440, height: 900, top: 14, right: 12, mobile: false };
const phone = { width: 390, height: 844, top: 74, right: 12, mobile: true };

function scene(roll = 0.5, viewport = desktop) {
    const world = createBubbleWorld(typeof roll === "function" ? roll : () => roll);
    world.resize(viewport);
    return world;
}

test("smaller invitations ascend faster with lateral drift and varying buoyancy", () => {
    function sample(scale) {
        const rolls = [scale];
        const world = scene(() => rolls.shift() ?? 0.6);
        const b = world.add();
        const positions = [];
        const speeds = [];
        for (let i = 0; i < 13; i++) {
            world.step(1);
            positions.push(b.x);
            speeds.push(b.vy);
        }
        assert(Math.max(...positions) - Math.min(...positions) > 18);
        assert(Math.max(...speeds) - Math.min(...speeds) > 6);
        return b;
    }
    assert(sample(0).y + 150 < sample(0.99).y);
});

test("projected circles on separated planes can pass without colliding", () => {
    const world = scene();
    const a = world.add(), middle = world.add(), b = world.add();
    assert.deepEqual(world.bodies.map(body => body.layer), [0, 1, 2]);
    world.remove(middle);
    assert(b.z - a.z > a.diameter);
    Object.assign(a, { x: 1250, y: 300, vy: 20 });
    Object.assign(b, { x: 1250, y: 301, vy: -20 });
    assert.deepEqual(world.step(1 / 60), []);
    assert.equal(a.contacts.size, 0);
});

test("firework bubbles drift from their spawn points on the same depth planes as reminders", () => {
    for (const viewport of [desktop, phone]) {
        const world = scene(0.6, viewport);
        const x = viewport.width / 2;
        const title = world.add(null, { x, y: 410, diameter: 174 });
        const reminder = world.add();
        const rear = world.add(null, { x, y: 410, diameter: 100 });
        assert.deepEqual([title.layer, reminder.layer, rear.layer], [0, 1, 2]);
        assert.deepEqual([title.x, title.y, title.diameter], [x, 410, 174]);
        const depths = Array.from({ length: 10 }, () => {
            world.step(0.2);
            return title.depth;
        });
        assert.equal(title.contacts.size, 0, "Depth separates overlapping projections");
        assert(Math.abs(title.x - x) > 1 && title.y < 400);
        assert(Math.max(...depths) - Math.min(...depths) > 0.05);
        assert(rear.depth > title.depth);
        assert.equal(title.expires, Infinity, "The UI controls the short firework lifetime");
    }
});

test("fireworks rebound against each other and reminders without absorbing either message", () => {
    for (const pair of ["title-title", "title-timed", "timed-title"]) {
        const world = scene(0);
        const [a, b] = pair.split("-").map(type => world.add(null,
            type === "title" ? { x: 1280, y: 130, diameter: 205 } : undefined));
        Object.assign(a, { x: 1280, y: 130, rising: false });
        Object.assign(b, { x: 1280, y: 293, vy: -40 });
        const events = world.step(1 / 60);
        assert.deepEqual(events.map(event => event.type), ["bounce", "bounce"], pair);
        assert(a.vz < 0 && b.vz > 0);
        assert(a.contacts.has(b));
        a.contacts.get(b).remaining = 0;
        assert(!world.step(1 / 60).some(event => event.type === "merge"));
        world.remove(b);
        assert.equal(a.contacts.size, 0);
    }
});

test("each impact can rebound during a merge countdown, with less strain as it slows", () => {
    const world = scene();
    const a = world.add();
    const b = world.add();
    Object.assign(a, { x: 1280, y: 130, rising: false });
    Object.assign(b, { x: 1280, y: 302, vy: -40 });
    const events = world.step(1 / 60);
    assert.deepEqual(events.map(e => e.type), ["bounce", "bounce"]);
    // The pair is now separating along its 3D normal, even if both are
    // still moving up the screen.
    assert(a.vz < 0 && b.vz > 0);
    const normalSpeed = (b.vx - a.vx) * (b.x - a.x) + (b.vy - a.vy) * (b.y - a.y)
        + (b.vz - a.vz) * (b.z - a.z);
    assert(normalSpeed > 0 && normalSpeed < 40 * a.diameter);
    assert.equal(world.bodies.length, 2);
    const countdown = a.contacts.get(b).remaining;
    const next = world.step(0.6).filter(event => event.body === a);
    assert.equal(next.length, 1);
    assert(next[0].strain > 0 && next[0].strain < events[0].strain);
    assert(a.contacts.get(b).remaining < countdown);
    assert.equal(world.step(0.6).length, 0, "Resting pressure should not repeatedly squash the pair.");
});

test("a slow touch has no bounce, and even a fast hit only slightly squeezes the film", () => {
    function impact(speed) {
        const world = scene();
        const a = world.add(), b = world.add();
        Object.assign(a, { x: 1100, y: 280, rising: false });
        Object.assign(b, { x: 1303, y: 280, z: 0, layer: 0, vx: -speed, rising: false });
        return world.step(0.001);
    }
    assert.deepEqual(impact(3), []);
    const normal = impact(32)[0].strain;
    const fast = impact(150)[0].strain;
    assert(normal > 0 && normal < fast && fast <= 0.03);
});

test("a settled cluster keeps drifting in three dimensions on desktop and phone", () => {
    for (const viewport of [desktop, phone]) {
        const world = scene(0.65, viewport);
        for (let i = 0; i < 3; i++) {
            world.add();
            world.step(40);
        }
        const samples = Array.from({ length: 40 }, () => {
            world.step(0.2);
            return world.bodies.map(({ x, y, z, depth }) => ({ x, y, z, depth }));
        });
        assert.equal(world.bodies.length, 3);
        world.bodies.forEach((body, i) => {
            assert(!body.rising);
            for (const key of ["x", "y", "z", "depth"]) {
                const values = samples.map(snapshot => snapshot[i][key]);
                const drift = Math.max(...values) - Math.min(...values);
                assert(drift > (key === "depth" ? 0.05 : 2), key + " should not be pinned");
            }
        });
    }
});

test("larger neighbours merge more easily, after contact time, with conserved volume", () => {
    function pair(size) {
        const world = scene();
        const a = world.add(), b = world.add();
        a.size = b.size = size;
        world.resize(desktop);
        Object.assign(a, { x: 1300, y: 130, rising: false });
        Object.assign(b, { x: 1300, y: 282, rising: false });
        world.step(3);
        assert.equal(world.bodies.length, 2);
        return world;
    }
    const large = pair(1.06), small = pair(0.94);
    const initial = large.bodies[0].diameter;
    assert(large.step(9).some(e => e.type === "merge"));
    assert.equal(large.bodies.length, 1);
    assert(Math.abs(large.bodies[0].diameter - initial * Math.cbrt(2)) < 0.01);
    assert.equal(small.step(9).length, 0);
    assert.equal(small.bodies.length, 2);
});

test("the final invitation survives later merges in either order", () => {
    for (const finalIndex of [0, 1]) {
        const world = scene(0.16);
        const pair = [world.add(), world.add()];
        const final = pair[finalIndex];
        final.mergePriority = 3;
        const other = pair[1 - finalIndex];
        other.mergePriority = 2;
        pair[0].contacts.set(pair[1], { remaining: 0, touching: true });
        const [event] = world.step(1 / 60);
        assert.equal(event.type, "merge");
        assert.equal(event.body, final);
        assert.equal(event.absorbed, other);
        assert.deepEqual(world.bodies, [final]);
    }
});

test("a flat contact opens into a smooth neck and joins the first oval without a jump", () => {
    for (const distance of [0, 170, 230]) {
        const profile = ms => fusionProfile(130, 100, distance, 146, ms);
        assert(profile(140).contact > profile(0).contact);
        assert.equal(profile(140).rupture, 0);
        assert(profile(190).rupture > 0 && profile(190).rupture < 1);
        assert.equal(profile(235).rupture, 1);
        let waist = 0;
        for (let ms = 0; ms <= 440; ms += 5) {
            const { left, right } = profile(ms);
            assert([...left, ...right].every(Number.isFinite));
            assert.equal(left.at(-1), right.at(-1));
            assert(left.at(-1) >= waist);
            waist = left.at(-1);
            if (ms >= 230) {
                // The two halves share a horizontal tangent at the open waist.
                assert.equal(left.at(-3), waist);
                assert.equal(right.at(-3), waist);
            }
        }
        const oval = profile(440);
        assert.deepEqual(oval.left, oval.right);
        assert.equal(oval.left[0], 146 * axialStretch(0));
        assert.equal(waist, 146 / Math.sqrt(axialStretch(0)));
    }
});

test("post-merge stretch alternates axes with decaying amplitude and settles at unity", () => {
    let previous = axialStretch(0) - 1;
    for (let i = 1; i <= 5; ++i) {
        const amplitude = axialStretch(i * Math.PI / 19) - 1;
        assert(amplitude * previous < 0);
        assert(Math.abs(amplitude) < Math.abs(previous));
        previous = amplitude;
    }
    assert.equal(axialStretch(1), 1);
});

test("only 15 percent are assigned a delayed burst, independent of refresh rate", () => {
    for (const roll of [0.149, 0.15]) {
        const world = scene(roll);
        const b = world.add();
        assert.equal(world.step(34).length, 0);
        for (let i = 0; i < 144; i++) world.step(1 / 144);
        const events = world.step(61);
        if (roll < 0.15) {
            assert.equal(events[0].type, "burst");
            assert.equal(events[0].body, b);
            assert.equal(world.bodies.length, 0);
        } else {
            assert.equal(b.expires, Infinity);
            assert.equal(events.length, 0);
        }
    }
});

test("mobile editing stays in bounds and freezes bursting and merging", () => {
    const world = scene(0.1);
    const a = world.add();
    world.step(10);
    world.resize(phone);
    assert(a.diameter >= 123 && a.diameter <= 141);
    world.setEditing(a, true);
    a.held = true;
    const { x, y, z, age } = a;
    assert(a.diameter >= 200);
    assert(x + a.diameter / 2 <= phone.width - phone.right);
    assert(y - a.diameter / 2 >= phone.top);
    const b = world.add();
    b.expires = Infinity;
    assert(!world.step(100).some(e => e.type === "merge" || e.type === "burst"));
    assert.deepEqual([a.x, a.y, a.z, a.age], [x, y, z, age]);
    assert.equal(world.bodies.length, 2);
});
