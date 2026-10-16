// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';

export function readShapeAppearance(buffer) {
  if (!buffer || buffer.length < 4) return [];
  const appearances = [];
  const dataView = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = dataView.getUint32(0, true);

  // In FreeCAD V3 format:
  // - First 4 bytes: uint32 count
  // - Then count entries of 24-byte structs:
  //     [ambient(4), diffuse(4), specular(4), emissive(4), shininess(float), transparency(float)]
  // - Followed by image/uuid strings at offset 4 + count * 24
  if (count > 0 && buffer.length >= 4 + count * 24) {
    for (let i = 0; i < count; i++) {
      const offset = 4 + i * 24;

      // Color components are packed as little-endian uint32: [A, B, G, R]
      // Byte layout: +0=A, +1=B, +2=G, +3=R
      const diffA = buffer[offset + 4] / 255;
      const diffB = buffer[offset + 5] / 255;
      const diffG = buffer[offset + 6] / 255;
      const diffR = buffer[offset + 7] / 255;

      const specA = buffer[offset + 8] / 255;
      const specB = buffer[offset + 9] / 255;
      const specG = buffer[offset + 10] / 255;
      const specR = buffer[offset + 11] / 255;

      const shininess = dataView.getFloat32(offset + 16, true);
      const transparency = dataView.getFloat32(offset + 20, true);

      appearances.push({
        diffuseRgb: [diffR, diffG, diffB],
        diffuseColor: [diffR, diffG, diffB, diffA],
        specularRgb: [specR, specG, specB],
        shininess: Number.isFinite(shininess) ? Math.max(0, Math.min(1, shininess)) : 0.2,
        transparency: Number.isFinite(transparency) ? Math.max(0, Math.min(1, transparency)) : 0.0
      });
    }
    return appearances;
  }

  // Fallback for legacy 24-byte entries without count header
  const entrySize = 24;
  const numEntries = Math.floor(buffer.length / entrySize);
  for (let i = 0; i < numEntries; i++) {
    const offset = i * entrySize;
    const diffA = buffer[offset + 4] !== undefined ? buffer[offset + 4] / 255 : 1.0;
    const diffB = buffer[offset + 5] !== undefined ? buffer[offset + 5] / 255 : 0.8;
    const diffG = buffer[offset + 6] !== undefined ? buffer[offset + 6] / 255 : 0.8;
    const diffR = buffer[offset + 7] !== undefined ? buffer[offset + 7] / 255 : 0.8;
    const shininess = dataView.getFloat32(offset + 16, true);
    const transparency = dataView.getFloat32(offset + 20, true);
    appearances.push({
      diffuseRgb: [diffR, diffG, diffB],
      diffuseColor: [diffR, diffG, diffB, diffA],
      shininess: Number.isFinite(shininess) ? Math.max(0, Math.min(1, shininess)) : 0.2,
      transparency: Number.isFinite(transparency) ? Math.max(0, Math.min(1, transparency)) : 0.0
    });
  }
  return appearances;
}

export function intToRgba(colorInt) {
  const r = ((colorInt >>> 24) & 0xFF) / 255;
  const g = ((colorInt >>> 16) & 0xFF) / 255;
  const b = ((colorInt >>> 8) & 0xFF) / 255;
  const a = (colorInt & 0xFF) / 255;
  return [r, g, b, a];
}

/**
 * Automatically detects and heals open boundary loops (cracks/gaps/missing faces)
 * in tessellated CAD meshes, restoring 2-manifold closed watertight status so that
 * section cuts and stencil capping do not bleed into hollow voids or inner cavities.
 *
 * @param {Float32Array|Array} posArray Vertex positions [x, y, z, ...]
 * @param {Uint32Array|Array} idxArray Triangle indices [i0, i1, i2, ...]
 * @param {Float32Array|Array|null} normArray Vertex normals [nx, ny, nz, ...] (optional)
 * @returns {{ positions: Float32Array, indices: Uint32Array, normals: Float32Array|null }}
 */
export function healMeshHoles(posArray, idxArray, normArray = null) {
  if (!posArray || !idxArray || idxArray.length === 0 || idxArray.length > 150000) {
    return { positions: posArray, indices: idxArray, normals: normArray };
  }

  const positions = posArray;
  const indices = idxArray;
  const normals = normArray;
  const vertCount = positions.length / 3;

  // 1. Spatially cluster vertices with 0.02 mm tolerance to match shared boundary edges across separate faces
  const scale = 50; // 1 / 0.02 mm
  const vKey = (x, y, z) => (Math.round(x * scale) + '_' + Math.round(y * scale) + '_' + Math.round(z * scale));
  const qMap = new Map();
  const vertCluster = new Int32Array(vertCount);
  const clusterReps = [];

  for (let i = 0; i < vertCount; i++) {
    const k = vKey(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    let cId = qMap.get(k);
    if (cId === undefined) {
      cId = clusterReps.length;
      qMap.set(k, cId);
      clusterReps.push(i);
    }
    vertCluster[i] = cId;
  }

  // 2. Count undirected edges and directed edge balance
  const undirectedMap = new Map();
  const directedMeshEdges = new Map();
  for (let t = 0; t < indices.length; t += 3) {
    const c0 = vertCluster[indices[t]];
    const c1 = vertCluster[indices[t + 1]];
    const c2 = vertCluster[indices[t + 2]];
    if (c0 === c1 || c1 === c2 || c2 === c0) continue;

    for (let [u, v] of [[c0, c1], [c1, c2], [c2, c0]]) {
      const undirKey = u < v ? `${u}_${v}` : `${v}_${u}`;
      undirectedMap.set(undirKey, (undirectedMap.get(undirKey) || 0) + 1);
      directedMeshEdges.set(`${u}_${v}`, (directedMeshEdges.get(`${u}_${v}`) || 0) + 1);
    }
  }

  // 3. Find boundary edges (undirected count === 1)
  const boundaryEdges = [];
  for (const [key, count] of undirectedMap.entries()) {
    if (count === 1) {
      const sep = key.indexOf('_');
      const u = parseInt(key.substring(0, sep), 10);
      const v = parseInt(key.substring(sep + 1), 10);
      boundaryEdges.push([u, v]);
    }
  }

  // If already watertight, return original arrays directly with zero overhead
  if (boundaryEdges.length === 0) {
    return { positions, indices, normals };
  }

  // 4. Extract boundary loops using robust Eulerian cycle decomposition
  const adj = new Map();
  boundaryEdges.forEach(([u, v], eIdx) => {
    if (!adj.has(u)) adj.set(u, []);
    if (!adj.has(v)) adj.set(v, []);
    adj.get(u).push({ nbr: v, eIdx });
    adj.get(v).push({ nbr: u, eIdx });
  });

  const usedEdges = new Uint8Array(boundaryEdges.length);
  const loops = [];

  for (let i = 0; i < boundaryEdges.length; i++) {
    if (usedEdges[i]) continue;

    const path = [boundaryEdges[i][0]];
    const posInPath = new Map();
    posInPath.set(boundaryEdges[i][0], 0);

    let curr = boundaryEdges[i][0];
    while (true) {
      const incident = adj.get(curr);
      if (!incident) break;
      let foundEdge = -1;
      let nextNode = -1;
      for (const edge of incident) {
        if (!usedEdges[edge.eIdx]) {
          foundEdge = edge.eIdx;
          nextNode = edge.nbr;
          break;
        }
      }
      if (foundEdge === -1) break;
      usedEdges[foundEdge] = 1;

      if (posInPath.has(nextNode)) {
        const startIdx = posInPath.get(nextNode);
        const cycle = path.slice(startIdx);
        if (cycle.length >= 3) {
          loops.push(cycle);
        }
        for (let p = startIdx; p < path.length; p++) {
          posInPath.delete(path[p]);
        }
        path.length = startIdx;
        curr = nextNode;
        path.push(curr);
        posInPath.set(curr, path.length - 1);
      } else {
        path.push(nextNode);
        posInPath.set(nextNode, path.length - 1);
        curr = nextNode;
      }
      if (path.length > 5000) break;
    }
  }

  if (loops.length === 0) {
    return { positions, indices, normals };
  }

  const posOut = Array.from(positions);
  const idxOut = Array.from(indices);
  const normOut = normals ? Array.from(normals) : null;

  for (const loop of loops) {
    if (loop.length < 3) continue;

    // 1. Try planar ear-clipping triangulation (avoids creating centroid vertices and handles concave polygons cleanly)
    let triangulated = null;
    let invertWinding = false;

    // Compute normal using Newell's method
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < loop.length; i++) {
      const cA = clusterReps[loop[i]];
      const cB = clusterReps[loop[(i + 1) % loop.length]];
      const xA = positions[cA * 3], yA = positions[cA * 3 + 1], zA = positions[cA * 3 + 2];
      const xB = positions[cB * 3], yB = positions[cB * 3 + 1], zB = positions[cB * 3 + 2];
      nx += (yA - yB) * (zA + zB);
      ny += (zA - zB) * (xA + xB);
      nz += (xA - xB) * (yA + yB);
    }
    const normLen = Math.hypot(nx, ny, nz);
    if (normLen > 1e-6) {
      const normal = new THREE.Vector3(nx / normLen, ny / normLen, nz / normLen);
      let uAxis = new THREE.Vector3(1, 0, 0);
      if (Math.abs(normal.dot(uAxis)) > 0.9) uAxis = new THREE.Vector3(0, 1, 0);
      const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
      uAxis.crossVectors(vAxis, normal).normalize();

      const pts2d = loop.map(cId => {
        const origV = clusterReps[cId];
        const px = positions[origV * 3], py = positions[origV * 3 + 1], pz = positions[origV * 3 + 2];
        return new THREE.Vector2(
          px * uAxis.x + py * uAxis.y + pz * uAxis.z,
          px * vAxis.x + py * vAxis.y + pz * vAxis.z
        );
      });

      const tris = THREE.ShapeUtils.triangulateShape(pts2d, []);
      if (tris && tris.length > 0) {
        triangulated = tris;
        const u = loop[0], v = loop[1];
        const uvCount = directedMeshEdges.get(`${u}_${v}`) || 0;
        const vuCount = directedMeshEdges.get(`${v}_${u}`) || 0;
        const capWantsUtoV = (vuCount > uvCount);
        for (const [t0, t1, t2] of tris) {
          if ((t0 === 0 && t1 === 1) || (t1 === 0 && t2 === 1) || (t2 === 0 && t0 === 1)) {
            if (!capWantsUtoV) invertWinding = true;
            break;
          } else if ((t0 === 1 && t1 === 0) || (t1 === 1 && t2 === 0) || (t2 === 1 && t0 === 0)) {
            if (capWantsUtoV) invertWinding = true;
            break;
          }
        }
      }
    }

    if (triangulated) {
      for (const [t0, t1, t2] of triangulated) {
        const v0 = clusterReps[loop[t0]];
        const v1 = clusterReps[loop[t1]];
        const v2 = clusterReps[loop[t2]];
        if (invertWinding) {
          idxOut.push(v0, v2, v1);
        } else {
          idxOut.push(v0, v1, v2);
        }
      }
    } else if (loop.length <= 6) {
      // Fallback: only for small convex-like loops
      let cx = 0, cy = 0, cz = 0;
      for (const cId of loop) {
        const origV = clusterReps[cId];
        cx += positions[origV * 3];
        cy += positions[origV * 3 + 1];
        cz += positions[origV * 3 + 2];
      }
      cx /= loop.length;
      cy /= loop.length;
      cz /= loop.length;

      const cVertIdx = posOut.length / 3;
      posOut.push(cx, cy, cz);

      if (normOut) {
        let nx = 0, ny = 0, nz = 0;
        for (const cId of loop) {
          const origV = clusterReps[cId];
          nx += normals[origV * 3];
          ny += normals[origV * 3 + 1];
          nz += normals[origV * 3 + 2];
        }
        const lNorm = Math.hypot(nx, ny, nz) || 1;
        normOut.push(nx / lNorm, ny / lNorm, nz / lNorm);
      }

      for (let i = 0; i < loop.length; i++) {
        const u = loop[i];
        const v = loop[(i + 1) % loop.length];
        const uOrig = clusterReps[u];
        const vOrig = clusterReps[v];

        const uvCount = directedMeshEdges.get(`${u}_${v}`) || 0;
        const vuCount = directedMeshEdges.get(`${v}_${u}`) || 0;

        if (uvCount > vuCount) {
          idxOut.push(vOrig, uOrig, cVertIdx);
        } else {
          idxOut.push(uOrig, vOrig, cVertIdx);
        }
      }
    }
  }

  return {
    positions: new Float32Array(posOut),
    indices: new Uint32Array(idxOut),
    normals: normOut ? new Float32Array(normOut) : null
  };
}
