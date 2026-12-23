// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
// SPDX-FileCopyrightText: 2026 Amritpal Singh <amrit3701@gmail.com>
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

      const ambientColor = dataView.getUint32(offset, true);
      const diffuseColor = dataView.getUint32(offset + 4, true);
      const specularColor = dataView.getUint32(offset + 8, true);
      const emissiveColor = dataView.getUint32(offset + 12, true);

      // Color components are packed as little-endian uint32: [A, B, G, R]
      const diffB = buffer[offset + 5] / 255;
      const diffG = buffer[offset + 6] / 255;
      const diffR = buffer[offset + 7] / 255;

      const specB = buffer[offset + 9] / 255;
      const specG = buffer[offset + 10] / 255;
      const specR = buffer[offset + 11] / 255;

      const shininess = dataView.getFloat32(offset + 16, true);
      const transparency = dataView.getFloat32(offset + 20, true);

      appearances.push({
        ambientColor,
        diffuseColor,
        specularColor,
        emissiveColor,
        diffuseRgb: [diffR, diffG, diffB],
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
    const diffuseColor = dataView.getUint32(offset + 4, true);
    const diffB = buffer[offset + 5] !== undefined ? buffer[offset + 5] / 255 : 0.8;
    const diffG = buffer[offset + 6] !== undefined ? buffer[offset + 6] / 255 : 0.8;
    const diffR = buffer[offset + 7] !== undefined ? buffer[offset + 7] / 255 : 0.8;
    const shininess = dataView.getFloat32(offset + 16, true);
    const transparency = dataView.getFloat32(offset + 20, true);
    appearances.push({
      diffuseColor,
      diffuseRgb: [diffR, diffG, diffB],
      shininess: Number.isFinite(shininess) ? Math.max(0, Math.min(1, shininess)) : 0.2,
      transparency: Number.isFinite(transparency) ? Math.max(0, Math.min(1, transparency)) : 0.0
    });
  }
  return appearances;
}

export function readColorList(buffer) {
  const colors = [];
  if (!buffer || buffer.length < 4) {
    return colors;
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const count = view.getUint32(0, true);
  let offset = 4;
  for (let i = 0; i < count && offset + 4 <= buffer.length; i++) {
    colors.push(view.getUint32(offset, true));
    offset += 4;
  }
  return colors;
}
export function intToRgba(colorInt) {
  const r = ((colorInt >>> 24) & 0xFF) / 255;
  const g = ((colorInt >>> 16) & 0xFF) / 255;
  const b = ((colorInt >>> 8) & 0xFF) / 255;
  const a = (colorInt & 0xFF) / 255;
  return [r, g, b, a];
}

/**
 * Detects and culls degenerate B-Rep faces from tessellated meshes.
 * In corrupt CAD geometry (e.g. self-intersecting wires or invalid topological boundaries),
 * OpenCASCADE's 2D Delaunay mesher can erroneously triangulate across empty space / mechanical voids,
 * creating huge artificial sheets with unshared boundary edges spanning across the solid.
 *
 * This function detects faces with unshared boundary edges exceeding 25mm and 50% of the solid dimensions,
 * removes their triangles from the index buffer, and marks their brep_faces entry as invalid (first=1, last=0),
 * updating triangle offsets for all subsequent faces.
 *
 * @param {Object} mesh The OCCT mesh object with attributes, index, and brep_faces
 * @returns {boolean} True if any degenerate faces were culled, false otherwise
 */
export function cullDegenerateFaces(mesh) {
  if (!mesh || !mesh.attributes || !mesh.attributes.position || !mesh.index || !mesh.brep_faces) return false;
  let pos = mesh.attributes.position.array;
  let idx = mesh.index.array;
  if (!pos || !idx || idx.length === 0 || mesh.brep_faces.length === 0) return false;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const maxDim = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  if (maxDim < 1.0) return false;

  const scale = 50; // 0.02mm tolerance for clustering
  const vKey = (x, y, z) => (Math.round(x * scale) + '_' + Math.round(y * scale) + '_' + Math.round(z * scale));
  const qMap = new Map();
  const vertCluster = new Int32Array(pos.length / 3);
  const clusterReps = [];
  for (let i = 0; i < pos.length / 3; i++) {
    const k = vKey(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    let cId = qMap.get(k);
    if (cId === undefined) {
      cId = clusterReps.length;
      qMap.set(k, cId);
      clusterReps.push(i);
    }
    vertCluster[i] = cId;
  }

  const edgeCount = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const c0 = vertCluster[idx[t]];
    const c1 = vertCluster[idx[t + 1]];
    const c2 = vertCluster[idx[t + 2]];
    if (c0 === c1 || c1 === c2 || c2 === c0) continue;
    for (const [u, v] of [[c0, c1], [c1, c2], [c2, c0]]) {
      const k = u < v ? `${u}_${v}` : `${v}_${u}`;
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    }
  }

  const degenFaceSet = new Set();
  for (let fIdx = 0; fIdx < mesh.brep_faces.length; fIdx++) {
    const f = mesh.brep_faces[fIdx];
    if (f.last < f.first) continue;

    let maxBoundaryEdgeLen = 0;
    for (let t = f.first; t <= f.last; t++) {
      const c0 = vertCluster[idx[t * 3]];
      const c1 = vertCluster[idx[t * 3 + 1]];
      const c2 = vertCluster[idx[t * 3 + 2]];
      for (const [u, v] of [[c0, c1], [c1, c2], [c2, c0]]) {
        const k = u < v ? `${u}_${v}` : `${v}_${u}`;
        if (edgeCount.get(k) === 1) {
          const rU = clusterReps[u], rV = clusterReps[v];
          const d = Math.hypot(pos[rU * 3] - pos[rV * 3], pos[rU * 3 + 1] - pos[rV * 3 + 1], pos[rU * 3 + 2] - pos[rV * 3 + 2]);
          if (d > maxBoundaryEdgeLen) maxBoundaryEdgeLen = d;
        }
      }
    }

    if (maxBoundaryEdgeLen > 25.0 && (maxBoundaryEdgeLen / maxDim) > 0.5) {
      degenFaceSet.add(fIdx);
    }
  }

  if (degenFaceSet.size === 0) {
    mesh.isCulled = true;
    return false;
  }

  const newIdx = [];
  let currentTriIndex = 0;

  for (let fIdx = 0; fIdx < mesh.brep_faces.length; fIdx++) {
    const face = mesh.brep_faces[fIdx];
    if (face.last < face.first) continue;

    if (degenFaceSet.has(fIdx)) {
      face.first = 1;
      face.last = 0;
      continue;
    }

    const start = currentTriIndex;
    for (let t = face.first; t <= face.last; t++) {
      newIdx.push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]);
      currentTriIndex++;
    }
    face.first = start;
    face.last = currentTriIndex - 1;
  }

  mesh.index.array = (idx instanceof Uint32Array) ? Uint32Array.from(newIdx) : new Uint32Array(newIdx);
  mesh.isCulled = true;
  return true;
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
  if (!posArray || !idxArray || idxArray.length === 0 || idxArray.length > 500000) {
    return { positions: posArray, indices: idxArray, normals: normArray, isHealed: false };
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
    return { positions, indices, normals, isHealed: false };
  }

  // 4. Graph-theoretic Eulerian matching:
  // If the boundary graph has odd-degree vertices (open slits or cracks where faces failed to meet),
  // pair odd vertices by minimum Euclidean distance to make all degrees even.
  const initialAdj = new Map();
  boundaryEdges.forEach(([u, v]) => {
    initialAdj.set(u, (initialAdj.get(u) || []).concat(v));
    initialAdj.set(v, (initialAdj.get(v) || []).concat(u));
  });

  const oddVerts = [];
  for (const [v, nbrs] of initialAdj.entries()) {
    if (nbrs.length % 2 !== 0) oddVerts.push(v);
  }

  if (oddVerts.length > 0) {
    const matched = new Set();
    for (let i = 0; i < oddVerts.length; i++) {
      const u = oddVerts[i];
      if (matched.has(u)) continue;
      let bestDist = Infinity;
      let bestV = -1;
      for (let j = i + 1; j < oddVerts.length; j++) {
        const v = oddVerts[j];
        if (matched.has(v)) continue;
        const uOrig = clusterReps[u], vOrig = clusterReps[v];
        const dx = positions[uOrig * 3] - positions[vOrig * 3];
        const dy = positions[uOrig * 3 + 1] - positions[vOrig * 3 + 1];
        const dz = positions[uOrig * 3 + 2] - positions[vOrig * 3 + 2];
        const d = Math.hypot(dx, dy, dz);
        if (d < bestDist) {
          bestDist = d;
          bestV = v;
        }
      }
      if (bestV !== -1) {
        matched.add(u);
        matched.add(bestV);
        boundaryEdges.push([u, bestV]);
      }
    }
  }

  // 5. Extract boundary loops using robust Eulerian cycle decomposition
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
    return { positions, indices, normals, isHealed: false };
  }

  const posOut = Array.from(positions);
  const idxOut = Array.from(indices);
  const normOut = normals ? Array.from(normals) : null;

  for (const loop of loops) {
    if (loop.length < 3) continue;

    // Safety: only heal small micro-cracks (< 2mm max edge, < 3mm loop diameter).
    // Never bridge across mechanical voids, hollow cylinders, ports, or open shells.
    let loopMaxEdge = 0;
    let lMinX = Infinity, lMinY = Infinity, lMinZ = Infinity;
    let lMaxX = -Infinity, lMaxY = -Infinity, lMaxZ = -Infinity;
    for (let i = 0; i < loop.length; i++) {
      const u = clusterReps[loop[i]];
      const v = clusterReps[loop[(i + 1) % loop.length]];
      const d = Math.hypot(positions[u * 3] - positions[v * 3], positions[u * 3 + 1] - positions[v * 3 + 1], positions[u * 3 + 2] - positions[v * 3 + 2]);
      if (d > loopMaxEdge) loopMaxEdge = d;
      for (const pt of [u, v]) {
        const px = positions[pt * 3], py = positions[pt * 3 + 1], pz = positions[pt * 3 + 2];
        if (px < lMinX) lMinX = px; if (px > lMaxX) lMaxX = px;
        if (py < lMinY) lMinY = py; if (py > lMaxY) lMaxY = py;
        if (pz < lMinZ) lMinZ = pz; if (pz > lMaxZ) lMaxZ = pz;
      }
    }
    const loopDiameter = Math.hypot(lMaxX - lMinX, lMaxY - lMinY, lMaxZ - lMinZ);
    if (loopMaxEdge > 2.0 || loopDiameter > 3.0) continue;

    // Check directed orientation of the loop compared to existing mesh
    let uvCount = 0, vuCount = 0;
    for (let i = 0; i < loop.length; i++) {
      const u = loop[i];
      const v = loop[(i + 1) % loop.length];
      uvCount += (directedMeshEdges.get(`${u}_${v}`) || 0);
      vuCount += (directedMeshEdges.get(`${v}_${u}`) || 0);
    }
    // If the mesh has more u->v, the boundary cap must have v->u to close the loop
    const capReversed = (uvCount > vuCount);

    if (loop.length === 3) {
      const v0 = clusterReps[loop[0]];
      const v1 = clusterReps[loop[1]];
      const v2 = clusterReps[loop[2]];
      if (capReversed) {
        idxOut.push(v2, v1, v0);
      } else {
        idxOut.push(v0, v1, v2);
      }
      continue;
    }

    // 1. Try planar ear-clipping triangulation if normal is well-defined
    let triangulated = null;
    let invertWinding = false;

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
    if (normLen > 1e-6 && typeof THREE !== 'undefined' && THREE.ShapeUtils) {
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
        const uvC = directedMeshEdges.get(`${u}_${v}`) || 0;
        const vuC = directedMeshEdges.get(`${v}_${u}`) || 0;
        const capWantsUtoV = (vuC > uvC);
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
      continue;
    }

    // 2. 3D Advancing-front ear clipping with compactness scoring
    let currentLoop = [...loop];
    let loopVertices = currentLoop.map(cId => {
      const origV = clusterReps[cId];
      return {
        cId,
        origV,
        x: positions[origV * 3],
        y: positions[origV * 3 + 1],
        z: positions[origV * 3 + 2]
      };
    });

    let safety = loopVertices.length * 2;
    while (loopVertices.length > 3 && safety-- > 0) {
      let bestEar = -1;
      let bestScore = Infinity;

      for (let i = 0; i < loopVertices.length; i++) {
        const prev = loopVertices[(i - 1 + loopVertices.length) % loopVertices.length];
        const curr = loopVertices[i];
        const next = loopVertices[(i + 1) % loopVertices.length];

        const ax = curr.x - prev.x, ay = curr.y - prev.y, az = curr.z - prev.z;
        const bx = next.x - curr.x, by = next.y - curr.y, bz = next.z - curr.z;
        const cx = next.x - prev.x, cy = next.y - prev.y, cz = next.z - prev.z;

        const lA = Math.hypot(ax, ay, az);
        const lB = Math.hypot(bx, by, bz);
        const lC = Math.hypot(cx, cy, cz);
        if (lA < 1e-6 || lB < 1e-6 || lC < 1e-6) continue;

        const nxC = ay * bz - az * by;
        const nyC = az * bx - ax * bz;
        const nzC = ax * by - ay * bx;
        const area2 = Math.hypot(nxC, nyC, nzC);

        // Compactness score: prefer equilateral-like triangles
        const score = (lA + lB + lC) * (lC / (area2 + 1e-6));
        if (score < bestScore) {
          bestScore = score;
          bestEar = i;
        }
      }

      if (bestEar !== -1 && bestScore < 1000) {
        const prev = loopVertices[(bestEar - 1 + loopVertices.length) % loopVertices.length];
        const curr = loopVertices[bestEar];
        const next = loopVertices[(bestEar + 1) % loopVertices.length];

        if (capReversed) {
          idxOut.push(next.origV, curr.origV, prev.origV);
        } else {
          idxOut.push(prev.origV, curr.origV, next.origV);
        }

        loopVertices.splice(bestEar, 1);
      } else {
        break;
      }
    }

    if (loopVertices.length === 3) {
      if (capReversed) {
        idxOut.push(loopVertices[2].origV, loopVertices[1].origV, loopVertices[0].origV);
      } else {
        idxOut.push(loopVertices[0].origV, loopVertices[1].origV, loopVertices[2].origV);
      }
    } else if (loopVertices.length > 3) {
      // 3. Robust centroid fan fallback for any remaining loop of any length
      let cx = 0, cy = 0, cz = 0;
      for (const v of loopVertices) {
        cx += v.x; cy += v.y; cz += v.z;
      }
      cx /= loopVertices.length;
      cy /= loopVertices.length;
      cz /= loopVertices.length;

      const cVertIdx = posOut.length / 3;
      posOut.push(cx, cy, cz);

      if (normOut) {
        let nxC = 0, nyC = 0, nzC = 0;
        for (const v of loopVertices) {
          if (normals && v.origV * 3 + 2 < normals.length) {
            nxC += normals[v.origV * 3];
            nyC += normals[v.origV * 3 + 1];
            nzC += normals[v.origV * 3 + 2];
          }
        }
        const lNorm = Math.hypot(nxC, nyC, nzC) || 1;
        normOut.push(nxC / lNorm, nyC / lNorm, nzC / lNorm);
      }

      for (let i = 0; i < loopVertices.length; i++) {
        const u = loopVertices[i];
        const v = loopVertices[(i + 1) % loopVertices.length];
        if (capReversed) {
          idxOut.push(v.origV, u.origV, cVertIdx);
        } else {
          idxOut.push(u.origV, v.origV, cVertIdx);
        }
      }
    }
  }

  return {
    positions: new Float32Array(posOut),
    indices: new Uint32Array(idxOut),
    normals: normOut ? new Float32Array(normOut) : null,
    isHealed: true
  };
}

export function linearRgbToColor(rgb) {
  return new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]);
}

// faceColors: [{color, transparency}] per b-rep face, in the order of brepFaces
// (occt-import-js triangle ranges). Any mismatch gives one material in `color`.
export function buildMesh(geometry, brepFaces, faceColors, color) {
  if (!faceColors || !brepFaces || brepFaces.length !== faceColors.length) {
    return new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({color: color}));
  }

  const materials = [];
  const materialIndexByKey = new Map();
  let groupStart = 0;
  let groupCount = 0;
  let groupIndex = -1;
  for (let i = 0; i < brepFaces.length; i++) {
    const entry = faceColors[i];
    const key = entry.color.getHex() + ':' + entry.transparency;
    let materialIndex = materialIndexByKey.get(key);
    if (materialIndex === undefined) {
      materialIndex = materials.length;
      const material = new THREE.MeshPhongMaterial({color: entry.color});
      if (entry.transparency > 0) {
        material.transparent = true;
        material.opacity = 1 - entry.transparency;
      }
      materials.push(material);
      materialIndexByKey.set(key, materialIndex);
    }
    const start = brepFaces[i].first * 3;
    const count = (brepFaces[i].last - brepFaces[i].first + 1) * 3;
    if (materialIndex === groupIndex && start === groupStart + groupCount) {
      groupCount += count;
      continue;
    }
    if (groupIndex !== -1) {
      geometry.addGroup(groupStart, groupCount, groupIndex);
    }
    groupStart = start;
    groupCount = count;
    groupIndex = materialIndex;
  }
  if (groupIndex !== -1) {
    geometry.addGroup(groupStart, groupCount, groupIndex);
  }
  return new THREE.Mesh(geometry, materials);
}
