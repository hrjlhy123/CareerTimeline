// Lengths are in CSS pixels in the dock's own coordinate system (it can rotate).
// Depth is measured in the same units, so projected circles can pass one another.
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
const TAU = 2 * Math.PI;
const LAYER_SPACING = 0.54;
const MIN_IMPACT_SPEED = 4; // CSS pixels per second, along the contact normal
const BURST_INTERVAL = 25; // seconds of active motion
const BURST_RAMP = 120;
const DESKTOP_GROWTH_EXPONENT = 0.15;
const initialSize = fraction => 1 + (fraction - 0.5) * (26 / 205);
const sizeFraction = size => clamp((size - initialSize(0)) / (initialSize(1) - initialSize(0)), 0, 1);

function burstRange({ count, diameter, maxDiameter }) {
    if (count <= 3) return [0.10, 0.20];
    if (diameter >= maxDiameter) return [0.002, 0.005];
    if (count <= 6) return [0.05, 0.10];
    if (count <= 10) return [0.02, 0.05];
    if (count <= 20) return [0.01, 0.02];
    return [0.005, 0.01];
}

export function createBubbleWorld(random = Math.random) {
    const bodies = [];
    let bounds, unit;
    const between = (a, b) => a + (b - a) * random();

    function shouldBurst(body) {
        // Allow for rounding at a frame boundary. Use the scheduled age so
        // neither the interval nor the probability drifts with frame rate.
        const check = body.nextBurstCheck;
        if (body.age + 1e-8 < check) return false;
        body.nextBurstCheck += BURST_INTERVAL;
        const [min, max] = burstRange(body);
        return random() < min + (max - min) * Math.min(1, check / BURST_RAMP);
    }

    function size(body) {
        const { width, height, right, top, mobile, pageWidth = width } = bounds;
        const limit = Math.max(1, Math.min(width - right - 6, height - top - 6));
        let diameter = unit * body.size;
        // Keep the original sizes through three invitations. The number of
        // distinct prompts is independent of how many bubbles have joined.
        if (body.count < 4) {
            if (mobile) diameter = Math.min(diameter, 182);
            else if (!body.isTitle) diameter = Math.min(diameter, 1.5 * unit);
        } else if (!mobile) {
            // Scale only the diameter. Future merges still add the original volumes.
            diameter *= (body.count / 3) ** DESKTOP_GROWTH_EXPONENT;
        }
        body.maxDiameter = body.count >= 4 ? Math.min(limit, 0.9 * (mobile ? pageWidth : height)) : limit;
        body.diameter = Math.min(body.editing ? Math.max(206, diameter) : diameter, body.maxDiameter);
    }

    function contain(body) {
        const r = body.diameter / 2;
        // A small moving cushion keeps the outermost bubbles off the hard
        // viewport edges even when neighbours press them into the corner.
        const right = Math.max(r + 4, bounds.width - bounds.right - r - body.driftX);
        const top = Math.min(bounds.height - r, bounds.top + r + body.driftY);
        const z0 = body.layer * LAYER_SPACING * unit;
        const x = clamp(body.x, r + 4, right);
        const entering = body.rising && !body.isTitle;
        const y = clamp(body.y, top, bounds.height + (entering ? r : -r));
        const z = clamp(body.z, z0 - unit * 0.17, z0 + unit * 0.17);
        if (x !== body.x) body.vx = 0;
        if (y !== body.y) body.vy = 0;
        if (z !== body.z) body.vz = 0;
        body.x = x;
        body.y = y;
        body.z = z;
        body.depth = z / (LAYER_SPACING * unit);
        body.depthScale = Math.min(1 - body.depth * 0.045, body.maxDiameter / body.diameter);
    }

    function resize(next) {
        const prev = bounds, prevUnit = unit;
        bounds = next;
        unit = next.mobile ? 132 : 205;
        for (const b of bodies) {
            size(b);
            b.x = next.width - (prev.width - b.x) * next.width / prev.width;
            b.y *= next.height / prev.height;
            b.z *= unit / prevUnit;
            b.driftX *= unit / prevUnit;
            b.driftY *= unit / prevUnit;
            contain(b);
        }
    }

    // Firework bubbles start inside the gallery. Reminders enter from below.
    function add(element, origin) {
        const counts = [0, 0, 0];
        for (const b of bodies) counts[b.layer]++;
        const layer = counts.indexOf(Math.min(...counts));
        const relativeSize = origin ? origin.diameter / unit : initialSize(random());
        const b = {
            element, layer, isTitle: Boolean(origin), count: 1,
            homeX: origin ? origin.x / bounds.width : null,
            size: relativeSize, travelTime: 16 + sizeFraction(relativeSize) * 9,
            phase: random() * TAU, frequency: between(0.8, 1.3),
            age: 0, nextBurstCheck: origin ? Infinity : BURST_INTERVAL, contacts: new Map(),
            rising: true, held: false, editing: false, cooldown: 0, mergePriority: 0,
            z: layer * LAYER_SPACING * unit, vx: 0, vy: 0, vz: 0,
            driftX: 0, driftY: 0,
        };
        size(b);
        b.x = origin?.x ?? bounds.width - bounds.right - b.diameter / 2 - between(0.12, 0.38) * unit;
        b.y = origin?.y ?? bounds.height + b.diameter / 2;
        contain(b);
        bodies.push(b);
        return b;
    }

    function remove(b) {
        const index = bodies.indexOf(b);
        if (index === -1) return;
        bodies.splice(index, 1);
        for (const other of bodies) other.contacts.delete(b);
    }

    function setEditing(b, editing) {
        b.editing = editing;
        size(b);
        if (editing) {
            b.rising = false;
            b.vx = b.vy = b.vz = 0;
            b.driftX = b.driftY = 0;
            if (bounds.mobile) b.y = bounds.top + b.diameter / 2;
        }
        contain(b);
    }

    function float(b, dt) {
        const t = b.age * b.frequency;
        const waveX = Math.sin(t + b.phase) + 0.4 * Math.sin(1.83 * t - b.phase);
        const waveY = Math.cos(1.4 * t + b.phase) + 0.5 * Math.cos(2.6 * t - b.phase);
        const waveZ = Math.sin(0.93 * t - b.phase) + 0.35 * Math.cos(1.61 * t + b.phase);
        const r = b.diameter / 2;
        const x = b.isTitle ? bounds.width * b.homeX
            : bounds.width - bounds.right - r - unit * (0.12 + 0.39 * b.layer);
        const y = bounds.top + r + unit * (0.09 + 0.18 * b.layer);
        const speed = (bounds.height - bounds.top) / b.travelTime;
        if (b.y <= y + speed * 0.48) b.rising = false;
        b.driftX = unit * (0.047 - 0.03 * waveX);
        b.driftY = unit * (0.046 + 0.028 * waveY);
        const goalX = x + unit * (b.rising ? 0.11 : 0.045) * waveX;
        const goalY = y + unit * 0.042 * waveY;
        const goalZ = unit * (b.layer * LAYER_SPACING + 0.095 * waveZ);
        const pull = delta => 3.4 * clamp(delta, -unit * 0.17, unit * 0.17);
        b.vx += (pull(goalX - b.x) - 3.2 * b.vx) * dt;
        b.vy += (b.rising
            ? 2.5 * (-speed + Math.min(8, speed * 0.3) * waveY - b.vy)
            : pull(goalY - b.y) - 3.2 * b.vy) * dt;
        b.vz += (13 * (goalZ - b.z) - 6.2 * b.vz) * dt;
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.z += b.vz * dt;
        contain(b);
    }

    function merge(a, b, events) {
        // Keep the more advanced invitation and its film, regardless of arrival order.
        if (b.mergePriority > a.mergePriority) [a, b] = [b, a];
        const old = { x: a.x, y: a.y, diameter: a.diameter, depthScale: a.depthScale };
        const volume = a.size ** 3 + b.size ** 3;
        const share = b.size ** 3 / volume;
        a.x += (b.x - a.x) * share;
        a.y += (b.y - a.y) * share;
        a.z += (b.z - a.z) * share;
        a.layer = Math.min(a.layer, b.layer);
        // Only cap the displayed diameter so resizing can recover the full volume.
        a.size = Math.cbrt(volume);
        a.count += b.count;
        a.age = 0;
        a.nextBurstCheck = BURST_INTERVAL;
        a.vx = a.vy = a.vz = 0;
        a.cooldown = 1;
        a.contacts.clear();
        a.rising = false;
        remove(b);
        size(a);
        contain(a);
        events.push({ type: "merge", body: a, absorbed: b, old });
    }

    function collide(a, b, dt, events) {
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const distance = Math.hypot(dx, dy, dz);
        const overlap = (a.diameter + b.diameter) / 2 - distance;
        if (overlap < -unit * 0.06) {
            a.contacts.delete(b);
            return;
        }
        // A pair can separate and hit again during the same merge countdown.
        let contact = a.contacts.get(b);
        if (overlap >= 0 && !(a.held && b.held)) {
            contact ??= { remaining: between(4, 14), touching: false };
            const nx = distance ? dx / distance : 0;
            const ny = distance ? dy / distance : 1;
            const nz = distance ? dz / distance : 0;
            const correction = Math.min(overlap * 0.62, unit * 0.025);
            const share = a.held ? 0 : b.held ? 1 : b.size ** 3 / (a.size ** 3 + b.size ** 3);
            const approach = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny + (a.vz - b.vz) * nz;
            const impact = contact.touching ? 0 : Math.max(0, approach - MIN_IMPACT_SPEED);
            const impulse = Math.max(0, approach) + impact * 0.42;
            contact.touching = true;
            for (const [body, weight] of [[a, -share], [b, 1 - share]]) {
                if (body.held) continue;
                body.x += nx * weight * correction;
                body.y += ny * weight * correction;
                body.z += nz * weight * correction;
                body.vx += nx * weight * impulse;
                body.vy += ny * weight * impulse;
                body.vz += nz * weight * impulse;
                body.rising = false;
                contain(body);
                if (impact > 0 && body.cooldown <= 0) {
                    const strain = Math.min(0.03, impact * 0.00065) * Math.hypot(nx, ny);
                    events.push({ type: "bounce", body, angle: Math.atan2(ny, nx), strain });
                }
            }
        } else if (contact && overlap < 0) {
            contact.touching = false;
        }
        if (!contact) return;
        // Short-lived title messages share the collision response, but only
        // timed invitations can combine their prompts and lifetimes.
        if (!a.isTitle && !b.isTitle && !a.held && !b.held && a.cooldown <= 0 && b.cooldown <= 0) {
            contact.remaining -= dt;
            if (contact.remaining <= 0) {
                // Roll once per dwell interval, never per animation frame.
                const meanSize = (a.size + b.size) / 2;
                if (random() < 0.10 + 0.10 * sizeFraction(meanSize)) return merge(a, b, events);
                contact.remaining = between(10, 26);
            }
        }
        a.contacts.set(b, contact);
    }

    function step(seconds, maxStep = 1 / 60) {
        const events = [];
        // Substeps keep the springs consistent on slower displays.
        while (seconds > 0) {
            const dt = Math.min(seconds, maxStep);
            seconds -= dt;
            for (let i = bodies.length - 1; i >= 0; --i) {
                const b = bodies[i];
                if (b.held) {
                    b.vx = b.vy = b.vz = 0;
                    continue;
                }
                b.age += dt;
                b.cooldown -= dt;
                if (shouldBurst(b)) {
                    remove(b);
                    events.push({ type: "burst", body: b });
                } else float(b, dt);
            }
            for (let i = 0; i < bodies.length; ++i) {
                const a = bodies[i];
                for (let j = bodies.length - 1; j > i && bodies[i] === a; --j) {
                    collide(a, bodies[j], dt, events);
                }
            }
        }
        return events;
    }

    return { bodies, add, remove, resize, setEditing, step };
}
