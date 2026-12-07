import { vec3, vec4, quat, mat4 } from "gl-matrix";

export function cal_item_xyz(positions) {
  let minX = Infinity, maxX = -Infinity
  let minY = Infinity, maxY = -Infinity
  let minZ = Infinity, maxZ = -Infinity

  for (let i = 0; i < positions.length; i += 3) {
    let x = positions[i], y = positions[i + 1], z = positions[i + 2]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }

  return {
    minX: minX,
    maxX: maxX,
    minY: minY,
    maxY: maxY,
    minZ: minZ,
    maxZ: maxZ,
  }
}

export function cal_item_size(positions) {
  let minX, maxX, minY, maxY, minZ, maxZ

  ({ minX, maxX, minY, maxY, minZ, maxZ } = cal_item_xyz(positions))

  let dx, dy, dz

  dx = maxX - minX
  dy = maxY - minY
  dz = maxZ - minZ

  return [dx, dy, dz]
}

export function cal_item_center_simple(positions) {
  let minX, maxX, minY, maxY, minZ, maxZ

  ({ minX, maxX, minY, maxY, minZ, maxZ } = cal_item_xyz(positions))

  let centerX = (minX + maxX) / 2
  let centerY = (minY + maxY) / 2
  let centerZ = (minZ + maxZ) / 2

  return [centerX, centerY, centerZ]
}

const angleSets = []
const angles = [-30, 0, 30].map(deg => deg * Math.PI / 180)
for (let ax of angles) {
  for (let ay of angles) {
    for (let az of angles) {
      // 排除没有旋转（纯AABB）
      if (ax === 0 && ay === 0 && az === 0) continue
      angleSets.push([ax, ay, az])
    }
  }
}

export function cal_item_center(positions) {
  const points = []
  for (let i = 0; i < positions.length; i += 3) {
    points.push(vec3.fromValues(positions[i], positions[i + 1], positions[i + 2]))
  }

  const centers = []

  for (const [rx, ry, rz] of angleSets) {
    const transform = mat4.create()
    mat4.fromZRotation(transform, rz)
    mat4.rotateY(transform, transform, ry)
    mat4.rotateX(transform, transform, rx)

    const rotated = points.map(p => vec3.transformMat4(vec3.create(), p, transform))

    // 获取旋转后 AABB
    const bounds = cal_item_xyz(flattenVecArray(rotated))
    const cx = (bounds.minX + bounds.maxX) / 2
    const cy = (bounds.minY + bounds.maxY) / 2
    const cz = (bounds.minZ + bounds.maxZ) / 2
    const center = vec3.fromValues(cx, cy, cz)

    // 反转回原始空间
    const inv = mat4.invert(mat4.create(), transform)
    vec3.transformMat4(center, center, inv)
    centers.push(center)
  }

  // 计算最终中心点（平均）
  const avg = vec3.create()
  centers.forEach(c => vec3.add(avg, avg, c))
  vec3.scale(avg, avg, 1 / centers.length)

  return [avg[0], avg[1], avg[2]]
}

function flattenVecArray(vecs) {
  const out = []
  for (let v of vecs) out.push(v[0], v[1], v[2])
  return out
}

const projectionScratch = mat4.create();
const positionScratch = vec4.create();
const rotationScratch = quat.create();

// Build once per DOM update, after layout reads, then project all label centres
// without touching the DOM or rebuilding the same view/projection matrix.
export function createCanvasProjector(matrix_view, matrix_projection, matrix_world, canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const mvp = mat4.create();
  const point = vec4.create();
  mat4.multiply(mvp, matrix_view, matrix_world);
  mat4.multiply(mvp, matrix_projection, mvp);
  return (x, y, z) => {
    vec4.set(point, x, y, z, 1);
    vec4.transformMat4(point, point, mvp);
    if (!point[3]) return { x: NaN, y: NaN };
    return {
      x: (point[0] / point[3] * 0.5 + 0.5) * width,
      y: (1 - (point[1] / point[3] * 0.5 + 0.5)) * height,
    };
  };
}

export function getBoardLabelPlane(positions, initialRotation) {
  if (!positions?.length) return null;
  const rotation = mat4.fromXRotation(mat4.create(), initialRotation);
  const upright = new Float32Array(positions.length);
  const point = vec3.create();
  for (let i = 0; i < positions.length; i += 3) {
    vec3.transformMat4(point, positions.subarray(i, i + 3), rotation);
    upright.set(point, i);
  }
  const { minX, maxX, minY, maxY, minZ } = cal_item_xyz(upright);
  // With the belt rolled horizontally, screen right runs along -Y and down along +X.
  const plane = mat4.set(mat4.create(),
    0, minY - maxY, 0, 0,
    maxX - minX, 0, 0, 0,
    0, 0, 1, 0,
    minX, maxY, minZ, 1,
  );
  mat4.fromXRotation(rotation, -initialRotation);
  return mat4.multiply(plane, rotation, plane);
}

export function createBoardLabelProjector(data, labelWidth, labelHeight) {
  const halfWidth = data.canvas.clientWidth / 2;
  const halfHeight = data.canvas.clientHeight / 2;
  const toScreen = mat4.fromTranslation(mat4.create(), [halfWidth, halfHeight, 0]);
  mat4.scale(toScreen, toScreen, [halfWidth, -halfHeight, 1]);
  mat4.multiply(toScreen, toScreen, data.matrix_projection);
  mat4.multiply(toScreen, toScreen, data.matrix_view);
  mat4.multiply(toScreen, toScreen, data.matrix_world);
  const projected = mat4.create();
  const labelScale = [1 / labelWidth, 1 / labelHeight, 1];

  return ({ boardMatrix, boardLabelPlane }) => {
    if (!boardLabelPlane || !labelWidth || !labelHeight) return "";
    mat4.multiply(projected, toScreen, boardMatrix);
    mat4.multiply(projected, projected, boardLabelPlane);

    // The signed screen-space area changes sign when the face turns away.
    const depth = projected[15];
    if (depth <= 0) return "";
    const x = projected[12] / depth;
    const y = projected[13] / depth;
    const rightX = projected[0] - x * projected[3];
    const rightY = projected[1] - y * projected[3];
    const downX = projected[4] - x * projected[7];
    const downY = projected[5] - y * projected[7];
    if (rightX * downY - rightY * downX <= 0) return "";

    mat4.scale(projected, projected, labelScale);
    mat4.multiplyScalar(projected, projected, 1 / depth);
    return `matrix3d(${projected.join(",")})`;
  };
}

// The convex plate's screen-space outline includes the bevel and changes as it turns.
export function projectBoardOutline({ boardPositions, boardMatrix }, data) {
  if (!boardPositions?.length) return "";
  const world = mat4.multiply(mat4.create(), data.matrix_world, boardMatrix);
  const project = createCanvasProjector(data.matrix_view, data.matrix_projection, world, data.canvas);
  const points = [];
  for (let i = 0; i < boardPositions.length; i += 3) {
    const point = project(boardPositions[i], boardPositions[i + 1], boardPositions[i + 2]);
    if (Number.isFinite(point.x) && Number.isFinite(point.y)) points.push(point);
  }
  points.sort((a, b) => a.x - b.x || a.y - b.y);

  function hullSide(orderedPoints) {
    const side = [];
    for (const point of orderedPoints) {
      while (side.length >= 2) {
        const a = side.at(-2);
        const b = side.at(-1);
        const turn = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
        if (turn > 0) break;
        side.pop();
      }
      side.push(point);
    }
    return side.slice(0, -1);
  }

  const outline = [...hullSide(points), ...hullSide(points.reverse())];
  if (outline.length < 3) return "";
  return `M${outline.map(({ x, y }) => `${x.toFixed(2)} ${y.toFixed(2)}`).join("L")}Z`;
}

export function worldToCanvasPos(point3D, matrix_view, matrix_projection, matrix_world, canvas) {
  const mvp = projectionScratch
  // console.log(`point3D, matrix_view, matrix_projection, matrix_world, canvas:`, point3D, matrix_view, matrix_projection, matrix_world, canvas)
  mat4.multiply(mvp, matrix_view, matrix_world)
  mat4.multiply(mvp, matrix_projection, mvp)

  const pos = positionScratch;
  vec4.set(pos, point3D[0], point3D[1], point3D[2], 1)
  vec4.transformMat4(pos, pos, mvp)
  if (pos[3] === 0) return null

  pos[0] /= pos[3]
  pos[1] /= pos[3]

  const x = (pos[0] * 0.5 + 0.5) * canvas.clientWidth
  const y = (1 - (pos[1] * 0.5 + 0.5)) * canvas.clientHeight

  return [x, y]
}

export function getCoordinates(positions, matrix_view, matrix_projection, matrix_world, canvas) {
  let x, y
  // console.log("positions:", positions)
  for (let i = 0; i < positions.length; i += 3) {
    const point = [positions[i], positions[i + 1], positions[i + 2]];
    const canvasPos = worldToCanvasPos(point, matrix_view, matrix_projection, matrix_world, canvas);
    if (!canvasPos) continue;

    [x, y] = canvasPos;
  }

  return {
    x: x,
    y: y,
  };
}

export function quatToEuler(q) {
  const [x, y, z, w] = q;
  const out = [];

  const sinr_cosp = 2 * (w * x + y * z);
  const cosr_cosp = 1 - 2 * (x * x + y * y);
  out[0] = Math.atan2(sinr_cosp, cosr_cosp);

  const sinp = 2 * (w * y - z * x);
  out[1] = Math.abs(sinp) >= 1 ? Math.sign(sinp) * Math.PI / 2 : Math.asin(sinp);

  const siny_cosp = 2 * (w * z + x * y);
  const cosy_cosp = 1 - 2 * (y * y + z * z);
  out[2] = Math.atan2(siny_cosp, cosy_cosp);

  return out;
}

export function getRotations(matrix_world) {
  const q = rotationScratch;
  mat4.getRotation(q, matrix_world);
  const angles = quatToEuler(q); // 弧度
  const [rx, ry, rz] = angles.map(rad => rad * 180 / Math.PI); // 转角度
  return { rx, ry, rz };
}
