const angularFrequency = 10.56;
const horizontalDecay = 12.06;
const verticalDecay = 10.71;
const reboundTimeScale = 3;

function stepSpring(position, velocity, destination, elapsed, decay) {
    const offset = position - destination;
    const phase = angularFrequency * elapsed;
    const sinOverFrequency = Math.sin(phase) / angularFrequency;
    const cosine = Math.cos(phase);
    const envelope = Math.exp(-decay * elapsed);
    const restoringForce = (decay ** 2 + angularFrequency ** 2) * offset;
    return [
        destination + (offset * cosine + (velocity + decay * offset) * sinOverFrequency) * envelope,
        (velocity * cosine - (decay * velocity + restoringForce) * sinOverFrequency) * envelope,
    ];
}

function timeUntilRebound(offset, velocity, decay) {
    const crossing = Math.atan2(-offset * angularFrequency, velocity + decay * offset);
    const turn = Math.atan2(velocity * angularFrequency, decay * velocity + (decay ** 2 + angularFrequency ** 2) * offset);
    const crossingPhase = (crossing + Math.PI) % Math.PI;
    const turnPhase = (turn + Math.PI) % Math.PI;
    // Slow down at the first turning point beyond the target, where velocity is zero.
    return (turnPhase > crossingPhase ? turnPhase : turnPhase + Math.PI) / angularFrequency;
}

export function createProjectBubbleMotion() {
    const travel = { x: 0, y: 0 };

    function visibleVelocity(axis, velocity) {
        return travel[axis] > 0 ? velocity : velocity / reboundTimeScale;
    }

    function springTime(axis, elapsed) {
        const approach = Math.min(travel[axis], elapsed);
        travel[axis] -= approach;
        return approach + (elapsed - approach) / reboundTimeScale;
    }

    return {
        reset() {
            travel.x = travel.y = 0;
        },
        retarget(state, x, y) {
            state.vx = visibleVelocity("x", state.vx);
            state.vy = visibleVelocity("y", state.vy);
            travel.x = timeUntilRebound(state.x - x, state.vx, horizontalDecay);
            travel.y = timeUntilRebound(state.y - y, state.vy, verticalDecay);
        },
        advance(state, target, elapsed) {
            [state.x, state.vx] = stepSpring(state.x, state.vx, target.x, springTime("x", elapsed), horizontalDecay);
            [state.y, state.vy] = stepSpring(state.y, state.vy, target.y, springTime("y", elapsed), verticalDecay);

            const speed = Math.hypot(visibleVelocity("x", state.vx), visibleVelocity("y", state.vy));
            const settled = Math.hypot(target.x - state.x, target.y - state.y) < 0.35 && speed < 3;
            if (settled) {
                state.x = target.x;
                state.y = target.y;
                state.vx = state.vy = 0;
            }
            return settled;
        },
    };
}
