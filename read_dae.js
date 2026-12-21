import { cal_item_xyz, cal_item_size, cal_item_center_simple, cal_item_center } from "./tools/calculate.js";
import { mat3, mat4, vec3 } from "gl-matrix";
import { fetchTimelineText, parseTimelineCollada } from "./tools/timeline-render-runtime.js";

// Multiple boards and wheels share the same local geometry. Decode and
// validate the XML once, then transform a separate vertex buffer per instance.
function readGeometry(geometry, id) {
  const vertices = geometry.querySelector("vertices");
  function readVectors(semantic) {
    const source = vertices?.querySelector(`input[semantic="${semantic}"]`)?.getAttribute("source");
    const array = source && geometry.querySelector(`source[id="${source.slice(1)}"] float_array`);
    if (!array) throw new Error(`Timeline geometry ${id} has no ${semantic} source`);
    const values = new Float32Array(array.textContent.trim().split(/\s+/));
    if (values.length % 3 || !values.every(Number.isFinite)) {
      throw new Error(`Timeline geometry ${id} has invalid ${semantic} data`);
    }
    return values;
  }

  const positions = readVectors("POSITION");
  const normals = readVectors("NORMAL");
  const indices = [];
  const vertexCount = Math.min(positions.length, normals.length) / 3;
  for (const triangle of geometry.querySelectorAll("triangles")) {
    const input = triangle.querySelector('input[semantic="VERTEX"]');
    if (input?.getAttribute("offset") !== "0") continue;
    for (const value of triangle.querySelector("p").textContent.trim().split(/\s+/)) {
      const index = Number(value);
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
        throw new Error(`Timeline geometry ${id} has an invalid vertex index`);
      }
      indices.push(index);
    }
  }
  return { positions, normals, indices: new Uint32Array(indices) };
}

function instantiateGeometry(source, world, name, componentName) {
  const normalMatrix = mat3.normalFromMat4(mat3.create(), world);
  if (!normalMatrix) throw new Error(`Timeline geometry ${name} has a singular transform`);
  const positions = new Float32Array(source.positions.length);
  const normals = new Float32Array(source.normals.length);
  const v = vec3.create();
  for (let i = 0; i < positions.length; i += 3) {
    vec3.set(v, source.positions[i], source.positions[i + 1], source.positions[i + 2]);
    vec3.transformMat4(v, v, world);
    positions.set(v, i);
  }
  for (let i = 0; i < normals.length; i += 3) {
    vec3.set(v, source.normals[i], source.normals[i + 1], source.normals[i + 2]);
    vec3.transformMat3(v, v, normalMatrix);
    vec3.normalize(v, v);
    normals.set(v, i);
  }
  return { positions, normals, indices: source.indices, name, componentName };
}

export async function geometryData(path, { signal } = {}) {
  const doc = parseTimelineCollada(await fetchTimelineText(path, { signal, preferGzip: import.meta.env?.PROD }));
  const roots = doc.querySelector("visual_scene > node").querySelectorAll(':scope > node:not([name^="skp_camera"])');
  const nodes = new Map();
  for (const node of doc.querySelectorAll("library_nodes > node")) {
    nodes.set(node.getAttribute("id"), node);
  }
  const sources = new Map();
  for (const geometry of doc.querySelectorAll("library_geometries > geometry")) {
    sources.set(geometry.getAttribute("id"), { geometry });
  }

  const meshes = [];
  const bounds = [];
  let sliceStart = performance.now();
  async function walkNode(node, parent, output, groupInstance) {
    // Serial traversal preserves the physical board order. Return control to
    // the browser between batches so it can present the gallery and take input.
    if (performance.now() - sliceStart >= 8) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      sliceStart = performance.now();
    }

    const matrix = node.querySelector(":scope > matrix");
    let world = parent;
    if (matrix) {
      const local = mat4.fromValues(...matrix.textContent.trim().split(/\s+/).map(Number));
      mat4.transpose(local, local);
      world = mat4.multiply(mat4.create(), parent, local);
    }
    for (const child of node.querySelectorAll(":scope > node")) {
      await walkNode(child, world, output, true);
    }

    const id = node.querySelector(":scope > instance_node")?.getAttribute("url")?.slice(1);
    const reference = nodes.get(id);
    if (reference && groupInstance) {
      const children = [];
      await walkNode(reference, world, children, false);
      // The rotation pivot includes the component's own meshes and the
      // hardware immediately attached to it.
      const parts = children.flatMap(child => child.meshes ?? [child]).filter(child => child.positions);
      const positions = new Float32Array(parts.reduce((n, part) => n + part.positions.length, 0));
      let offset = 0;
      for (const part of parts) {
        positions.set(part.positions, offset);
        offset += part.positions.length;
      }
      output.push({
        name: reference.getAttribute("name") || id,
        id,
        meshes: children,
        size: positions.length ? cal_item_size(positions) : undefined,
        center: positions.length ? cal_item_center(positions) : undefined,
      });
    } else if (reference) {
      await walkNode(reference, world, output, false);
    }

    const geometryId = node.querySelector(":scope > instance_geometry")?.getAttribute("url")?.slice(1);
    const source = sources.get(geometryId);
    if (!source) return;
    source.data ??= readGeometry(source.geometry, geometryId);
    const mesh = instantiateGeometry(source.data, world, geometryId, node.getAttribute("name"));
    if (!mesh.positions.every(Number.isFinite)) throw new Error("Timeline model has invalid positions");
    output.push(mesh);
    // Retain just the extrema instead of flattening the whole model again.
    const { minX, minY, minZ, maxX, maxY, maxZ } = cal_item_xyz(mesh.positions);
    bounds.push(minX, minY, minZ, maxX, maxY, maxZ);
  }

  const rotation = mat4.fromYRotation(mat4.create(), Math.PI / 2);
  mat4.rotateX(rotation, rotation, -Math.PI / 2);
  for (const root of roots) await walkNode(root, rotation, meshes, true);
  if (!bounds.length) throw new Error("Timeline model has no valid geometry");
  return { meshes, size: cal_item_size(bounds), center: cal_item_center_simple(bounds) };
}
