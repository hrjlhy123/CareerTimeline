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
        assert.equal(title.nextBurstCheck, Infinity, "The UI controls the short firework lifetime");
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
            world.step(0.2, 1 / 30);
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

test("settled drift checks for a burst at the same elapsed time as full-speed flight", () => {
    for (const fps of [30, 60]) {
        const world = scene(0);
        const bubble = world.add();
        bubble.rising = false;
        for (let frame = 1; frame < 25 * fps; frame++) {
            assert.deepEqual(world.step(1 / fps, 1 / fps), []);
        }
        assert.deepEqual(world.step(1 / fps, 1 / fps), [{ type: "burst", body: bubble }]);
    }
});

test("larger neighbours merge more easily, after contact time, with conserved volume", () => {
    function pair(size) {
        const world = scene(0.15);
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

test("merge chances range from 10 to 20 percent per attempt, including repeat attempts", () => {
    for (const [size, chance] of [[0.93, 0.10], [1, 0.15], [1.4, 0.20]]) {
        let roll = chance + 0.0001;
        const world = scene(() => roll);
        const a = world.add(), b = world.add();
        a.size = b.size = size;
        world.resize(desktop);
        a.contacts.set(b, { remaining: 0, touching: true });
        assert.equal(world.step(1 / 60).length, 0);
        assert(a.contacts.get(b).remaining >= 10, "A failed attempt starts another wait");
        roll = chance - 0.0001;
        fuse(world, a, b);
        assert.equal(world.bodies.length, 1);
    }
});

test("the final invitation survives later merges in either order", () => {
    for (const finalIndex of [0, 1]) {
        const world = scene(0.09);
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

// Skip the random dwell time, leaving growth and collision handling intact.
function fuse(world, a, b) {
    Object.assign(b, { x: a.x, y: a.y, layer: a.layer, z: a.z });
    a.cooldown = b.cooldown = 0;
    a.contacts.set(b, { remaining: 0, touching: true });
    const event = world.step(1 / 60).find(e => e.type === "merge");
    assert.equal(event?.absorbed, b);
    return event.body;
}

test("four invitations unlock volume growth beyond the original desktop and phone caps", () => {
    for (const viewport of [desktop, phone]) {
        let roll = 0.99;
        const world = scene(() => roll, viewport);
        const add = () => {
            roll = 0.99;
            const body = world.add();
            roll = 0.09;
            return body;
        };
        const first = add();
        const initial = first.diameter;
        const oldLimit = viewport.mobile ? 182 : 307.5;
        fuse(world, first, add());
        fuse(world, first, add());
        assert.equal(first.diameter, oldLimit);
        fuse(world, first, add());
        assert.equal(first.count, 4);
        const growth = viewport.mobile ? 1 : (4 / 3) ** 0.15;
        assert(Math.abs(first.diameter - initial * Math.cbrt(4) * growth) < 0.01);
        assert(first.diameter > oldLimit);
    }
});

test("merging two pairs counts all four bubbles and respects the responsive diameter cap", () => {
    const world = scene(0.09);
    const first = world.add();
    const initial = first.diameter;
    fuse(world, first, world.add());
    const second = fuse(world, world.add(), world.add());
    fuse(world, first, second);
    assert.equal(first.count, 4);
    const desktopDiameter = first.diameter;
    assert(Math.abs(desktopDiameter - initial * Math.cbrt(4) * (4 / 3) ** 0.15) < 0.01);
    world.resize(phone);
    assert(Math.abs(first.diameter - initial * 132 / 205 * Math.cbrt(4)) < 0.01);
    world.resize(desktop);
    assert.equal(first.diameter, desktopDiameter);
    for (let i = 4; i < 80; ++i) fuse(world, first, world.add());
    assert.equal(first.diameter, 810);
    world.resize(phone);
    assert.equal(first.diameter, 351);
    world.resize({ ...phone, width: 372, pageWidth: 390 });
    assert.equal(first.diameter, 351, "Mobile previews use the page width, not the inset dialog width");
    world.step(2);
    assert(first.diameter * first.depthScale <= 351);
    assert(first.x - first.diameter / 2 >= 0);
    world.resize({ ...desktop, height: 700 });
    assert.equal(first.diameter, 630);
    world.resize({ ...desktop, width: 2000, height: 1800 });
    assert(Math.abs(first.diameter - initial * Math.cbrt(80) * (80 / 3) ** 0.15) < 0.01);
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

test("single bubbles check every 25 seconds and reach 20 percent at two minutes", () => {
    const chances = [0.120833, 0.141667, 0.1625, 0.183333, 0.20, 0.20];
    for (const [i, chance] of chances.entries()) {
        for (const offset of [-0.0001, 0.0001]) {
            let roll = 1;
            const world = scene(() => roll);
            const bubble = world.add();
            assert.deepEqual(world.step(25 * i), []);
            roll = chance + offset;
            assert.deepEqual(world.step(24), []);
            for (let frame = 0; frame < 143; ++frame) assert.deepEqual(world.step(1 / 144), []);
            const events = world.step(1 / 144);
            assert.deepEqual(events, offset < 0 ? [{ type: "burst", body: bubble }] : []);
        }
    }
});

test("burst rates follow the merged count until the bubble reaches the viewport cap", () => {
    for (const [count, min, max, viewport = desktop] of [
        [3, 0.10, 0.20], [4, 0.05, 0.10], [6, 0.05, 0.10],
        [7, 0.02, 0.05], [10, 0.02, 0.05], [11, 0.01, 0.02],
        [20, 0.01, 0.02], [21, 0.005, 0.01],
        [30, 0.002, 0.005], [20, 0.002, 0.005, phone],
    ]) {
        for (const check of [25, 125]) {
            const chance = check === 25 ? min + (max - min) * 25 / 120 : max;
            for (const offset of [0.00001, -0.00001]) {
                let roll = 0.5;
                const world = scene(() => roll, viewport);
                const bubble = world.add();
                for (let i = 1; i < count; i++) {
                    const next = world.add();
                    roll = 0.09;
                    fuse(world, bubble, next);
                    roll = 0.5;
                }
                assert.equal(bubble.diameter === bubble.maxDiameter, min === 0.002);
                world.step(check - 1);
                roll = chance + offset;
                assert.equal(world.step(1)[0]?.type, offset < 0 ? "burst" : undefined,
                    `count=${count}, check=${check}, roll=${roll}`);
            }
        }
    }
});

test("a merge restarts the burst clock and held time does not count", () => {
    let roll = 0.8;
    const world = scene(() => roll);
    const first = world.add();
    world.step(124);
    const second = world.add();
    roll = 0.05;
    fuse(world, first, second);
    assert.equal(first.age, 0);
    assert.equal(first.nextBurstCheck, 25);
    first.held = true;
    assert.deepEqual(world.step(30), []);
    first.held = false;
    roll = 0.13;
    assert.deepEqual(world.step(49), []);
    assert.deepEqual(world.step(1), [{ type: "burst", body: first }]);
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
    b.nextBurstCheck = Infinity;
    assert(!world.step(100).some(e => e.type === "merge" || e.type === "burst"));
    assert.deepEqual([a.x, a.y, a.z, a.age], [x, y, z, age]);
    assert.equal(world.bodies.length, 2);
});
