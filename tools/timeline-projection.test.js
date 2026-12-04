import test from "node:test";
import assert from "node:assert/strict";
import { mat4 } from "gl-matrix";
import { createCanvasProjector, getRotations, projectBoardOutline, worldToCanvasPos } from "./calculate.js";

test("one projector snapshots layout dimensions once and matches perspective projection", () => {
    const view = mat4.lookAt(mat4.create(), [0, 0, -100], [0, 0, 0], [0, 1, 0]);
    const projection = mat4.perspective(mat4.create(), Math.PI / 6, 0.5, 1, 1000);
    const world = mat4.fromYRotation(mat4.create(), Math.PI / 12);
    let reads = 0;
    const canvas = { get clientWidth() { reads++; return 400; }, get clientHeight() { reads++; return 800; } };
    const project = createCanvasProjector(view, projection, world, canvas);
    assert.equal(reads, 2);
    for (const point of [[0, 0, 0], [5, -10, 3], [-7, 2, -2]]) {
        const actual = project(...point);
        const expected = worldToCanvasPos(point, view, projection, world, { clientWidth: 400, clientHeight: 800 });
        assert(Math.abs(actual.x - expected[0]) < 0.0001);
        assert(Math.abs(actual.y - expected[1]) < 0.0001);
    }
    assert.equal(reads, 2);
    const initial = project(5, 0, 0);
    mat4.identity(world);
    assert.deepEqual(project(5, 0, 0), initial);
});

test("the plate glow traces the outer vertices after applying the board and scene transforms", () => {
    const boardPositions = new Float32Array([
        -0.25, -0.5, 0, 0.25, -0.5, 0, 0.25, 0.5, 0, -0.25, 0.5, 0,
        0, 0, 0.1, 0.25, 0.5, 0,
    ]);
    const boardMatrix = mat4.fromTranslation(mat4.create(), [0.25, 0, 0]);
    const data = {
        matrix_world: mat4.fromZRotation(mat4.create(), Math.PI / 2),
        matrix_view: mat4.create(),
        matrix_projection: mat4.create(),
        canvas: { clientWidth: 200, clientHeight: 100 },
    };
    assert.equal(projectBoardOutline({ boardPositions, boardMatrix }, data),
        "M50.00 25.00L150.00 25.00L150.00 50.00L50.00 50.00Z");
});

test("rotation extraction remains synchronous and does not reuse result objects", () => {
    const first = getRotations(mat4.fromYRotation(mat4.create(), Math.PI / 6));
    const second = getRotations(mat4.create());
    assert(Math.abs(first.ry - 30) < 0.0001);
    assert.deepEqual(second, { rx: 0, ry: 0, rz: 0 });
    assert(Math.abs(first.ry - 30) < 0.0001);
});
