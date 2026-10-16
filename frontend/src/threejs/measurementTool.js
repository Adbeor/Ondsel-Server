// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';

export const COLOR_ITEM1 = 0x00b4d8; // Technical CAD Cyan (crisp, pleasant, non-glare)
export const COLOR_ITEM2 = 0xf59e0b; // Precision Amber
export const COLOR_ACCENT = 0xeab308; // Technical Gold
export const COLOR_DIMENSION_LIGHT = 0x111827; // Deep dark charcoal / black for light theme dimensions
export const COLOR_DIMENSION_DARK = 0xffffff;  // Crisp pure white for dark theme dimensions

/**
 * Distance from point P to line segment A -> B.
 */
export function distancePointToSegment(P, A, B, outClosest = null) {
  const AB = new THREE.Vector3().subVectors(B, A);
  const AP = new THREE.Vector3().subVectors(P, A);
  const abLenSq = AB.lengthSq();
  if (abLenSq < 1e-8) {
    if (outClosest) outClosest.copy(A);
    return P.distanceTo(A);
  }
  let t = AP.dot(AB) / abLenSq;
  t = Math.max(0, Math.min(1, t));
  const closest = new THREE.Vector3().copy(A).addScaledVector(AB, t);
  if (outClosest) outClosest.copy(closest);
  return P.distanceTo(closest);
}

/**
 * Fast cached topology for contiguous CAD face extraction on meshes
 */
export function getMeshTopology(mesh) {
  if (mesh.userData._cadFaceTopology) {
    return mesh.userData._cadFaceTopology;
  }

  const geometry = mesh.geometry;
  if (!geometry || !geometry.attributes.position) return null;

  const pos = geometry.attributes.position;
  const index = geometry.index;
  const triCount = index ? index.count / 3 : pos.count / 3;

  if (triCount === 0) return null;

  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox || new THREE.Box3().setFromBufferAttribute(pos);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxDim = Math.max(size.x, size.y, size.z, 1.0);
  const quant = Math.max(1e-4, maxDim * 1e-4);
  const invQuant = 1.0 / quant;

  const getVertexKey = (x, y, z) => {
    return `${Math.round(x * invQuant)}_${Math.round(y * invQuant)}_${Math.round(z * invQuant)}`;
  };

  const triangles = new Array(triCount);
  const edgeToTriangles = new Map();
  const vKeyToPos = new Map();

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();

  for (let i = 0; i < triCount; i++) {
    const ia = index ? index.getX(i * 3) : i * 3;
    const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
    const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;

    vA.fromBufferAttribute(pos, ia);
    vB.fromBufferAttribute(pos, ib);
    vC.fromBufferAttribute(pos, ic);

    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    const normal = new THREE.Vector3().crossVectors(e1, e2).normalize();
    const d = normal.dot(vA);

    const ka = getVertexKey(vA.x, vA.y, vA.z);
    const kb = getVertexKey(vB.x, vB.y, vB.z);
    const kc = getVertexKey(vC.x, vC.y, vC.z);

    if (!vKeyToPos.has(ka)) vKeyToPos.set(ka, vA.clone());
    if (!vKeyToPos.has(kb)) vKeyToPos.set(kb, vB.clone());
    if (!vKeyToPos.has(kc)) vKeyToPos.set(kc, vC.clone());

    const eAB = ka < kb ? `${ka}#${kb}` : `${kb}#${ka}`;
    const eBC = kb < kc ? `${kb}#${kc}` : `${kc}#${kb}`;
    const eCA = kc < ka ? `${kc}#${ka}` : `${ka}#${kc}`;

    triangles[i] = {
      index: i,
      indices: [ia, ib, ic],
      vKeys: [ka, kb, kc],
      normal,
      d,
      edges: [eAB, eBC, eCA]
    };

    for (const ek of [eAB, eBC, eCA]) {
      let list = edgeToTriangles.get(ek);
      if (!list) {
        list = [];
        edgeToTriangles.set(ek, list);
      }
      list.push(i);
    }
  }

  // Precompute crease / feature edge graph (for instant circular rim & edge tracing)
  const creaseAdjacency = new Map();
  const creaseEdgeSet = new Set();

  for (const [ek, tris] of edgeToTriangles.entries()) {
    let isCrease = false;
    if (tris.length === 1) {
      isCrease = true; // Open boundary edge
    } else if (tris.length === 2) {
      const n1 = triangles[tris[0]].normal;
      const n2 = triangles[tris[1]].normal;
      if (n1.dot(n2) < 0.985) {
        isCrease = true; // Sharp crease edge (e.g. hole rim, edge or cylinder shoulder)
      }
    }

    if (isCrease) {
      creaseEdgeSet.add(ek);
      const [ka, kb] = ek.split('#');
      if (!creaseAdjacency.has(ka)) creaseAdjacency.set(ka, []);
      if (!creaseAdjacency.has(kb)) creaseAdjacency.set(kb, []);
      creaseAdjacency.get(ka).push({ nbrKey: kb, edgeKey: ek });
      creaseAdjacency.get(kb).push({ nbrKey: ka, edgeKey: ek });
    }
  }

  // Precompute which triangles belong to multi-triangle flat planar faces (size > 2)
  const planarTrianglesSet = new Set();
  const visitedPlanar = new Set();
  for (let i = 0; i < triCount; i++) {
    if (visitedPlanar.has(i)) continue;
    const comp = [i];
    const q = [i];
    visitedPlanar.add(i);
    const n0 = triangles[i].normal;
    while (q.length > 0) {
      const cur = q.shift();
      for (const ek of triangles[cur].edges) {
        for (const ni of (edgeToTriangles.get(ek) || [])) {
          if (!visitedPlanar.has(ni) && triangles[ni].normal.dot(n0) > 0.9998) {
            visitedPlanar.add(ni);
            comp.push(ni);
            q.push(ni);
          }
        }
      }
    }
    if (comp.length > 2) {
      for (const idx of comp) planarTrianglesSet.add(idx);
    }
  }

  const topology = {
    triangles,
    edgeToTriangles,
    vKeyToPos,
    creaseAdjacency,
    creaseEdgeSet,
    planarTrianglesSet,
    pos,
    quant,
    maxDim
  };

  mesh.userData._cadFaceTopology = topology;
  return topology;
}

/**
 * Extracts the exact contiguous planar CAD face containing the hit triangle
 */
export function extractCADPlanarFace(mesh, seedTriangleIndex, hitPoint, cameraRayDirection = null) {
  if (!mesh || !mesh.geometry) return null;
  const topology = getMeshTopology(mesh);
  if (!topology) return null;

  const { triangles, edgeToTriangles, pos, quant } = topology;
  if (seedTriangleIndex < 0 || seedTriangleIndex >= triangles.length) return null;

  const seedTri = triangles[seedTriangleIndex];
  const seedNormalLocal = seedTri.normal;
  const seedD = seedTri.d;

  // Breadth-First Search for contiguous coplanar triangles
  const queue = [seedTriangleIndex];
  const visited = new Set([seedTriangleIndex]);
  const faceTriangles = [seedTri];

  // Coplanar tolerances:
  // Normal alignment: dot product >= 0.998 (~3.6 deg)
  // Distance of vertices to seed plane: |normal · v - d| <= distTol
  const distTol = Math.max(0.015, quant * 4.0);
  const maxTriangles = 30000;

  const ptA = new THREE.Vector3();
  const ptB = new THREE.Vector3();
  const ptC = new THREE.Vector3();

  while (queue.length > 0 && faceTriangles.length < maxTriangles) {
    const curIdx = queue.shift();
    const curTri = triangles[curIdx];

    for (const edgeKey of curTri.edges) {
      const neighbors = edgeToTriangles.get(edgeKey);
      if (!neighbors) continue;

      for (const nbrIdx of neighbors) {
        if (visited.has(nbrIdx)) continue;

        const nbrTri = triangles[nbrIdx];

        // Check normal alignment
        if (nbrTri.normal.dot(seedNormalLocal) < 0.998) continue;

        // Check distance of vertices to seed plane
        const [ia, ib, ic] = nbrTri.indices;
        ptA.fromBufferAttribute(pos, ia);
        ptB.fromBufferAttribute(pos, ib);
        ptC.fromBufferAttribute(pos, ic);

        if (Math.abs(seedNormalLocal.dot(ptA) - seedD) > distTol) continue;
        if (Math.abs(seedNormalLocal.dot(ptB) - seedD) > distTol) continue;
        if (Math.abs(seedNormalLocal.dot(ptC) - seedD) > distTol) continue;

        visited.add(nbrIdx);
        faceTriangles.push(nbrTri);
        queue.push(nbrIdx);
      }
    }
  }

  // Calculate world normal
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  let worldNormal = seedNormalLocal.clone().applyMatrix3(normalMatrix).normalize();
  if (cameraRayDirection && cameraRayDirection.dot(worldNormal) > 0) {
    worldNormal.negate();
  }

  // Extract outer and inner boundary perimeter edges
  const edgeCounts = new Map();
  const edgeVertexWorld = new Map();

  for (const tri of faceTriangles) {
    for (let k = 0; k < 3; k++) {
      const ek = tri.edges[k];
      edgeCounts.set(ek, (edgeCounts.get(ek) || 0) + 1);

      if (!edgeVertexWorld.has(ek)) {
        const ia = tri.indices[k];
        const ib = tri.indices[(k + 1) % 3];
        const wA = new THREE.Vector3().fromBufferAttribute(pos, ia).applyMatrix4(mesh.matrixWorld);
        const wB = new THREE.Vector3().fromBufferAttribute(pos, ib).applyMatrix4(mesh.matrixWorld);
        edgeVertexWorld.set(ek, [wA, wB]);
      }
    }
  }

  const boundarySegments = [];
  for (const [ek, count] of edgeCounts.entries()) {
    if (count === 1) {
      const [wA, wB] = edgeVertexWorld.get(ek);
      boundarySegments.push(wA, wB);
    }
  }

  // Build world position buffer geometry for face triangles
  const vertexPositions = new Float32Array(faceTriangles.length * 9);
  let vOffset = 0;
  const tempW = new THREE.Vector3();

  for (const tri of faceTriangles) {
    for (let k = 0; k < 3; k++) {
      tempW.fromBufferAttribute(pos, tri.indices[k]).applyMatrix4(mesh.matrixWorld);
      vertexPositions[vOffset++] = tempW.x;
      vertexPositions[vOffset++] = tempW.y;
      vertexPositions[vOffset++] = tempW.z;
    }
  }

  const faceGeometry = new THREE.BufferGeometry();
  faceGeometry.setAttribute('position', new THREE.BufferAttribute(vertexPositions, 3));
  faceGeometry.computeVertexNormals();

  let boundaryGeometry = null;
  if (boundarySegments.length > 0) {
    boundaryGeometry = new THREE.BufferGeometry().setFromPoints(boundarySegments);
  }

  // Collect sample points (boundary + surface) for partial cut visibility testing
  const samplePoints = [];
  if (hitPoint) {
    samplePoints.push(hitPoint.clone());
  }

  // 1. Boundary perimeter samples
  const bCount = boundarySegments.length;
  if (bCount > 0) {
    const bStep = Math.max(1, Math.floor(bCount / 120));
    for (let i = 0; i < bCount; i += bStep) {
      samplePoints.push(boundarySegments[i].clone());
    }
  }

  // 2. Surface / interior samples from triangles
  const tCount = faceTriangles.length;
  if (tCount > 0) {
    const tStep = Math.max(1, Math.floor(tCount / 80));
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    for (let i = 0; i < tCount; i += tStep) {
      const tri = faceTriangles[i];
      vA.fromBufferAttribute(pos, tri.indices[0]).applyMatrix4(mesh.matrixWorld);
      vB.fromBufferAttribute(pos, tri.indices[1]).applyMatrix4(mesh.matrixWorld);
      vC.fromBufferAttribute(pos, tri.indices[2]).applyMatrix4(mesh.matrixWorld);
      const centroid = new THREE.Vector3().add(vA).add(vB).add(vC).multiplyScalar(1 / 3);
      samplePoints.push(centroid);
    }
  }

  return {
    mesh,
    seedTriangleIndex,
    trianglesCount: faceTriangles.length,
    triangleIndicesSet: visited,
    normal: worldNormal,
    faceGeometry,
    boundaryGeometry,
    boundarySegments,
    samplePoints,
    hitPoint: hitPoint.clone()
  };
}

/**
 * Evaluates whether a CAD planar face has any visible portion remaining on screen under section plane.
 * Returns true if at least one sample point has distance >= -0.005.
 * Returns false only if every single sample point is in the cut-away half-space.
 */
export function isFaceVisibleUnderPlane(faceData, plane) {
  if (!faceData || !plane) return true;
  const samples = faceData.samplePoints;
  if (samples && samples.length > 0) {
    for (let i = 0; i < samples.length; i++) {
      if (plane.distanceToPoint(samples[i]) >= -0.005) {
        return true;
      }
    }
    return false;
  }
  if (faceData.hitPoint) {
    return plane.distanceToPoint(faceData.hitPoint) >= -0.005;
  }
  return true;
}

/**
 * Evaluates whether a CAD straight edge has any visible portion remaining under section plane.
 */
export function isEdgeVisibleUnderPlane(edgeData, plane) {
  if (!edgeData || !plane) return true;
  if (edgeData.p1 && plane.distanceToPoint(edgeData.p1) >= -0.005) return true;
  if (edgeData.p2 && plane.distanceToPoint(edgeData.p2) >= -0.005) return true;
  if (edgeData.midpoint && plane.distanceToPoint(edgeData.midpoint) >= -0.005) return true;
  return false;
}

/**
 * Evaluates whether a CAD cylinder or hole has any visible portion remaining under section plane.
 */
export function isCylinderVisibleUnderPlane(cylData, plane) {
  if (!cylData || !plane) return true;
  if (cylData.isCutCircle) return true;

  // 1. Analytical test:
  // The signed distance of any point on the cylinder (radius R, axis a, centers C_bottom/C_top)
  // to plane (n, d) is at most:
  // dist_max = max(plane.distanceToPoint(C_bottom), plane.distanceToPoint(C_top)) + R * ||n x a||
  const R = cylData.radius || 0;
  const axis = cylData.axis;
  const c1 = cylData.topCenter || cylData.rimCenter || cylData.center;
  const c2 = cylData.bottomCenter || cylData.otherRimCenter || cylData.center || c1;

  if (c1 && axis && R > 0) {
    const dotAxis = Math.min(1.0, Math.max(-1.0, plane.normal.dot(axis)));
    const sinAngle = Math.sqrt(Math.max(0, 1.0 - dotAxis * dotAxis));
    const radialSpan = R * sinAngle;

    const d1 = plane.distanceToPoint(c1);
    const d2 = c2 ? plane.distanceToPoint(c2) : d1;
    const maxAxisDist = Math.max(d1, d2);
    const maxCylinderDist = maxAxisDist + radialSpan;

    // If even the furthest point on the cylinder is behind the plane,
    // the cylinder is 100% cut away and completely invisible.
    if (maxCylinderDist < -0.005) {
      return false;
    }
  }

  // 2. Mesh vertices test:
  // If the cylinder has associated mesh triangles, check if at least one vertex is visible.
  if (cylData.mesh && cylData.mesh.geometry && cylData.triangleIndicesSet && cylData.triangleIndicesSet.size > 0) {
    const pos = cylData.mesh.geometry.attributes.position;
    const idxAttr = cylData.mesh.geometry.index;
    const matrixWorld = cylData.mesh.matrixWorld;
    if (pos) {
      const tempV = new THREE.Vector3();
      let hasVisibleVert = false;
      const triIndices = Array.from(cylData.triangleIndicesSet);
      const step = Math.max(1, Math.floor(triIndices.length / 80));
      for (let i = 0; i < triIndices.length; i += step) {
        const triIdx = triIndices[i];
        for (let k = 0; k < 3; k++) {
          const ptr = triIdx * 3 + k;
          const vertIdx = idxAttr ? idxAttr.getX(ptr) : ptr;
          if (vertIdx < pos.count) {
            tempV.fromBufferAttribute(pos, vertIdx).applyMatrix4(matrixWorld);
            if (plane.distanceToPoint(tempV) >= -0.005) {
              hasVisibleVert = true;
              break;
            }
          }
        }
        if (hasVisibleVert) break;
      }
      return hasVisibleVert;
    }
  }

  // Fallback: test available reference points
  const pts = [
    cylData.topCenter,
    cylData.bottomCenter,
    cylData.rimCenter,
    cylData.otherRimCenter,
    cylData.center,
    cylData.hitPoint
  ].filter(Boolean);
  for (let i = 0; i < pts.length; i++) {
    if (plane.distanceToPoint(pts[i]) >= -0.005) return true;
  }
  return false;
}

/**
 * Finds optimal visible 3D anchor for badge/rings on a cylinder clipped by section plane.
 */
export function findVisibleCylinderAnchor(cylData, plane) {
  if (!cylData) return null;
  const defaultPt = cylData.topCenter || cylData.rimCenter || cylData.center || cylData.hitPoint;
  if (!plane) return defaultPt;

  // If the cylinder is completely cut away by the section plane, there is no visible anchor
  if (!isCylinderVisibleUnderPlane(cylData, plane)) {
    return null;
  }

  // 1. If default point (topCenter/rimCenter) is visible, use it
  if (defaultPt && plane.distanceToPoint(defaultPt) >= -0.005) {
    return defaultPt;
  }

  // 2. If bottomCenter is visible, use it
  if (cylData.bottomCenter && plane.distanceToPoint(cylData.bottomCenter) >= -0.005) {
    return cylData.bottomCenter;
  }

  // 3. If plane cuts transversely (perpendicular to axis), check cut center Pcut on axis
  if (cylData.axis && (cylData.topCenter || cylData.center)) {
    const denom = plane.normal.dot(cylData.axis);
    if (Math.abs(denom) >= 0.98) {
      const P0 = cylData.center || cylData.topCenter;
      const t = -(plane.normal.dot(P0) + plane.constant) / denom;
      const Pcut = P0.clone().addScaledVector(cylData.axis, t);
      const maxSpan = (cylData.depth > 0.05 ? cylData.depth * 0.6 : cylData.radius * 2);
      if (Pcut.distanceTo(P0) <= maxSpan * 1.5 && plane.distanceToPoint(Pcut) >= -0.005) {
        return Pcut;
      }
    }
  }

  // 4. If cylinder axis passes through visible half-space, find point on axis closest to hitPoint
  if (cylData.axis && (cylData.center || cylData.topCenter) && cylData.hitPoint) {
    const P0 = cylData.center || cylData.topCenter;
    const projAxis = P0.clone().addScaledVector(cylData.axis, cylData.hitPoint.clone().sub(P0).dot(cylData.axis));
    if (plane.distanceToPoint(projAxis) >= -0.005) {
      return projAxis;
    }
  }

  // 5. Fallback to hitPoint if visible (e.g. for badge leader line when axis itself is clipped)
  if (cylData.hitPoint && plane.distanceToPoint(cylData.hitPoint) >= -0.005) {
    return cylData.hitPoint;
  }

  // 6. If cylinder has visible mesh triangles, anchor to the most visible vertex
  if (cylData.mesh && cylData.mesh.geometry && cylData.triangleIndicesSet && cylData.triangleIndicesSet.size > 0) {
    const pos = cylData.mesh.geometry.attributes.position;
    const idxAttr = cylData.mesh.geometry.index;
    const matrixWorld = cylData.mesh.matrixWorld;
    if (pos) {
      const tempV = new THREE.Vector3();
      const triIndices = Array.from(cylData.triangleIndicesSet);
      const step = Math.max(1, Math.floor(triIndices.length / 80));
      let bestPt = null;
      let maxDist = -Infinity;
      for (let i = 0; i < triIndices.length; i += step) {
        const triIdx = triIndices[i];
        for (let k = 0; k < 3; k++) {
          const ptr = triIdx * 3 + k;
          const vertIdx = idxAttr ? idxAttr.getX(ptr) : ptr;
          if (vertIdx < pos.count) {
            tempV.fromBufferAttribute(pos, vertIdx).applyMatrix4(matrixWorld);
            const d = plane.distanceToPoint(tempV);
            if (d >= -0.005 && d > maxDist) {
              maxDist = d;
              bestPt = tempV.clone();
            }
          }
        }
      }
      if (bestPt) return bestPt;
    }
  }

  return null;
}

/**
 * 2D Algebraic Circle Fit (Kåsa / Pratt method)
 * Solves (u - uc)^2 + (v - vc)^2 = r^2 analytically from an array of 2D points {u, v}
 */
export function fitCircle2D(points) {
  const n = points.length;
  if (n < 3) return null;

  let sumU = 0;
  let sumV = 0;
  for (let i = 0; i < n; i++) {
    sumU += points[i].u;
    sumV += points[i].v;
  }
  const meanU = sumU / n;
  const meanV = sumV / n;

  let Mxx = 0, Myy = 0, Mxy = 0, Mxz = 0, Myz = 0;
  for (let i = 0; i < n; i++) {
    const x = points[i].u - meanU;
    const y = points[i].v - meanV;
    const z = x * x + y * y;
    Mxx += x * x;
    Myy += y * y;
    Mxy += x * y;
    Mxz += x * z;
    Myz += y * z;
  }
  Mxx /= n;
  Myy /= n;
  Mxy /= n;
  Mxz /= n;
  Myz /= n;

  const det = Mxx * Myy - Mxy * Mxy;
  if (Math.abs(det) < 1e-12) return null;

  const xc = (Mxz * Myy - Myz * Mxy) / (2 * det);
  const yc = (Myz * Mxx - Mxz * Mxy) / (2 * det);
  const r = Math.sqrt(Math.max(1e-8, xc * xc + yc * yc + Mxx + Myy));
  const uc = meanU + xc;
  const vc = meanV + yc;

  // Compute standard deviation of residuals and maximum residual
  let sumResSq = 0;
  let maxResidual = 0;
  for (let i = 0; i < n; i++) {
    const d = Math.hypot(points[i].u - uc, points[i].v - vc);
    const diff = Math.abs(d - r);
    if (diff > maxResidual) maxResidual = diff;
    sumResSq += diff * diff;
  }
  const sigma = Math.sqrt(sumResSq / n);

  return {
    uc,
    vc,
    r,
    sigma,
    maxResidual,
    relError: sigma / r
  };
}

/**
 * Computes circumscribed circle passing through 3 points in 3D
 */
export function circumcenter3D(A, B, C) {
  const a = new THREE.Vector3().subVectors(B, A);
  const b = new THREE.Vector3().subVectors(C, A);
  const axb = new THREE.Vector3().crossVectors(a, b);
  const lenAxBSq = axb.lengthSq();
  if (lenAxBSq < 1e-10) return null;

  const term = new THREE.Vector3()
    .subVectors(
      new THREE.Vector3(b.x, b.y, b.z).multiplyScalar(a.lengthSq()),
      new THREE.Vector3(a.x, a.y, a.z).multiplyScalar(b.lengthSq())
    );
  const offset = new THREE.Vector3().crossVectors(term, axb).multiplyScalar(1 / (2 * lenAxBSq));
  const center = new THREE.Vector3(A.x, A.y, A.z).add(offset);
  const radius = center.distanceTo(A);
  const normal = axb.clone().normalize();
  const { U, V } = getOrthonormalBasis(normal);

  return {
    center,
    radius,
    diameter: radius * 2,
    normal,
    U,
    V
  };
}

/**
 * Cleanly formats a number, avoiding -0.0
 */
export function formatNum(n, decimals = 2) {
  if (Math.abs(n) < 1e-5) return (0).toFixed(decimals);
  return n.toFixed(decimals);
}

/**
 * Cleanly formats 3D vector coordinates, avoiding (-0.0, -0.0, 0.0)
 */
export function formatVec3(v, decimals = 1) {
  if (!v) return '(0.0, 0.0, 0.0)';
  const fx = formatNum(v.x, decimals);
  const fy = formatNum(v.y, decimals);
  const fz = formatNum(v.z, decimals);
  return `(${fx}, ${fy}, ${fz})`;
}

/**
 * Enforces a canonical, deterministic positive direction for cylindrical axes
 * Prioritizes +Z > +Y > +X to prevent sign flips between identical parts
 */
export function canonicalizeAxis(axis) {
  if (!axis) return axis;
  const eps = 1e-4;
  if (axis.z > eps) return axis;
  if (axis.z < -eps) return axis.negate();
  if (axis.y > eps) return axis;
  if (axis.y < -eps) return axis.negate();
  if (axis.x < -eps) return axis.negate();
  return axis;
}

/**
 * Computes an exact, robust orthonormal basis (U, V) perpendicular to normal N.
 * Guaranteed to never divide by zero or produce NaNs for any 3D vector.
 */
export function getOrthonormalBasis(normal) {
  const U = new THREE.Vector3();
  if (Math.abs(normal.z) < 0.9) {
    U.crossVectors(normal, new THREE.Vector3(0, 0, 1)).normalize();
  } else {
    U.crossVectors(normal, new THREE.Vector3(1, 0, 0)).normalize();
  }
  const V = new THREE.Vector3().crossVectors(normal, U).normalize();
  return { U, V };
}

/**
 * Creates a true 3D volumetric cylindrical rod between p1 and p2.
 * Clean, subtle CAD dimension lines.
 */
export function createThickLineMesh(p1, p2, radius = 0.85, colorHex = 0x00b4d8, depthTest = true, isDimension = false) {
  const dir = new THREE.Vector3().subVectors(p2, p1);
  const length = dir.length();
  if (length < 1e-3) return new THREE.Group();

  const geom = new THREE.CylinderGeometry(radius, radius, length, 12, 1);
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    depthTest: depthTest,
    depthWrite: false, // Prevents z-fighting and self-occlusion with coplanar CAD faces
    polygonOffset: true,
    polygonOffsetFactor: isDimension ? -5 : -3,
    polygonOffsetUnits: isDimension ? -5 : -3
  });
  const mesh = new THREE.Mesh(geom, mat);
  const midpoint = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
  mesh.position.copy(midpoint);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
  mesh.renderOrder = isDimension ? 3025 : 3020;
  if (isDimension) {
    mesh.userData.isDimensionLine = true;
  }
  return mesh;
}

/**
 * Calculates adaptive ring ribbon half-width proportional to radius.
 * Proportional thickness: ~2.0% of radius.
 * Solid floor (0.08 mm) so tiny holes remain crisp and visible.
 * Clean ceiling (2.5 mm) so large cylinders don't become disproportionate.
 */
export function getAdaptiveRingHalfWidth(radius, isHover = false) {
  const prop = radius * 0.02;
  const halfW = Math.max(0.08, Math.min(2.5, prop));
  return isHover ? halfW * 0.85 : halfW;
}

/**
 * Creates a smooth 3D ribbon ring (annular band) along a circle with adaptive physical width.
 * Clean, discrete circular rims that never vanish into coplanar surfaces.
 */
export function createThickRingMesh(centerPt, U, V, radius, halfWidth = null, colorHex = 0x00b4d8, isHover = false, renderOrder = 3018, depthTest = true, startAngle = 0, endAngle = Math.PI * 2) {
  if (halfWidth === null || halfWidth === undefined) {
    halfWidth = getAdaptiveRingHalfWidth(radius, isHover);
  }
  // Ensure ring never covers more than 25% of radius (prevents inner hole collapse)
  halfWidth = Math.min(halfWidth, radius * 0.25);

  const angleSpan = endAngle - startAngle;
  const segments = Math.max(16, Math.round(64 * (Math.abs(angleSpan) / (Math.PI * 2))));
  const positions = new Float32Array((segments + 1) * 2 * 3);
  const indices = [];

  const rInner = Math.max(radius * 0.05, radius - halfWidth);
  const rOuter = radius + halfWidth;

  let vOffset = 0;
  for (let i = 0; i <= segments; i++) {
    const theta = startAngle + (i / segments) * angleSpan;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const pIn = centerPt.clone()
      .addScaledVector(U, rInner * cos)
      .addScaledVector(V, rInner * sin);
    positions[vOffset++] = pIn.x;
    positions[vOffset++] = pIn.y;
    positions[vOffset++] = pIn.z;

    const pOut = centerPt.clone()
      .addScaledVector(U, rOuter * cos)
      .addScaledVector(V, rOuter * sin);
    positions[vOffset++] = pOut.x;
    positions[vOffset++] = pOut.y;
    positions[vOffset++] = pOut.z;

    if (i < segments) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2);
      indices.push(base + 1, base + 3, base + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setIndex(indices);
  geom.computeVertexNormals();

  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    side: THREE.DoubleSide,
    depthTest: depthTest,
    depthWrite: false, // Prevents z-fighting
    transparent: true,
    opacity: isHover ? 0.85 : 0.95,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4
  });

  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = renderOrder;
  return mesh;
}

/**
 * Computes principal 3D planar dimensions of a face (span and minimum span).
 * Used for dynamic proportional scaling of boundary tubes, normal arrows, and click pins.
 */
export function getFaceDimensions(faceData) {
  if (!faceData) return { span: 10.0, minSpan: 10.0 };
  let faceBox = null;
  if (faceData.faceGeometry) {
    if (!faceData.faceGeometry.boundingBox) {
      faceData.faceGeometry.computeBoundingBox();
    }
    faceBox = faceData.faceGeometry.boundingBox;
  }

  if ((!faceBox || faceBox.isEmpty()) && faceData.boundarySegments && faceData.boundarySegments.length > 0) {
    faceBox = new THREE.Box3();
    for (let i = 0; i < faceData.boundarySegments.length; i++) {
      faceBox.expandByPoint(faceData.boundarySegments[i]);
    }
  }

  if ((!faceBox || faceBox.isEmpty()) && faceData.samplePoints && faceData.samplePoints.length > 0) {
    faceBox = new THREE.Box3();
    for (let i = 0; i < faceData.samplePoints.length; i++) {
      faceBox.expandByPoint(faceData.samplePoints[i]);
    }
  }

  if (faceBox && !faceBox.isEmpty()) {
    const size = faceBox.getSize(new THREE.Vector3());
    const dims = [size.x, size.y, size.z].sort((a, b) => b - a);
    const dMax = dims[0];
    const dMid = dims[1];
    const span = Math.max(0.1, dMax);
    const minSpan = Math.max(0.1, dMid > 0.005 ? dMid : dMax);
    return { span, minSpan };
  }

  return { span: 10.0, minSpan: 10.0 };
}

/**
 * Creates an adaptive normal vector arrow group indicating face or plane orientation.
 * Contains a canonical unit arrow (shaft + cone head) oriented along normal,
 * which adapts to camera zoom (screen pixels) and is strictly capped by face dimensions.
 */
export function createAdaptiveArrowGroup(point, normal, colorHex, faceSpan, faceMinSpan, depthTest = true, renderOrder = 3017) {
  const group = new THREE.Group();
  group.name = 'adaptiveNormalArrow';
  group.position.copy(point);

  // Align group along normal: local +Y points in direction of normal
  const up = new THREE.Vector3(0, 1, 0);
  const n = (normal && normal.isVector3) ? normal.clone().normalize() : up.clone();
  const quat = new THREE.Quaternion();
  if (n.y < -0.9999) {
    quat.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  } else if (n.y > 0.9999) {
    quat.identity();
  } else {
    quat.setFromUnitVectors(up, n);
  }
  group.quaternion.copy(quat);

  const baseTotalLen = 10.0;
  const baseConeLen = 2.8;
  const baseShaftLen = baseTotalLen - baseConeLen; // 7.2
  const baseShaftR = 0.35;
  const baseConeR = 0.95;

  // 1. Shaft cylinder
  const shaftGeom = new THREE.CylinderGeometry(baseShaftR, baseShaftR, baseShaftLen, 12, 1);
  const shaftMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    depthTest: depthTest,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5
  });
  const shaftMesh = new THREE.Mesh(shaftGeom, shaftMat);
  shaftMesh.position.set(0, baseShaftLen * 0.5, 0);
  shaftMesh.renderOrder = renderOrder;
  group.add(shaftMesh);

  // 2. Cone head
  const coneGeom = new THREE.ConeGeometry(baseConeR, baseConeLen, 16);
  const coneMat = new THREE.MeshBasicMaterial({
    color: colorHex,
    depthTest: depthTest,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -5,
    polygonOffsetUnits: -5
  });
  const coneMesh = new THREE.Mesh(coneGeom, coneMat);
  coneMesh.position.set(0, baseShaftLen + baseConeLen * 0.5, 0);
  coneMesh.renderOrder = renderOrder;
  group.add(coneMesh);

  group.userData.adaptive = {
    type: 'arrow',
    worldPoint: point.clone(),
    featureLength: Math.min(faceMinSpan, faceSpan),
    targetPixels: 34.0, // 34 pixels target on screen
    maxRatio: 0.65,     // At most 65% of face dimension (never overwhelms face)
    minWorld: 0.06,     // Minimum world length
    maxWorld: 14.0,     // Maximum world length
    baseLength: baseTotalLen
  };

  return group;
}

/**
 * Computes shortest distance and closest points between two 3D lines (C1, A1) and (C2, A2)
 */
export function computeClosestPointsBetweenLines(C1, A1, C2, A2) {
  const w = new THREE.Vector3().subVectors(C1, C2);
  const a = A1.dot(A1);
  const b = A1.dot(A2);
  const c = A2.dot(A2);
  const d = A1.dot(w);
  const e = A2.dot(w);
  const denom = a * c - b * b;

  if (denom < 1e-5) {
    // Parallel lines: pick C1 and its orthogonal projection onto line 2
    const t = e / c;
    const P1 = C1.clone();
    const P2 = C2.clone().addScaledVector(A2, t);
    return { P1, P2, distance: P1.distanceTo(P2), isParallel: true, angleDeg: 0.0 };
  }

  const s = (b * e - c * d) / denom;
  const t = (a * e - b * d) / denom;

  const P1 = C1.clone().addScaledVector(A1, s);
  const P2 = C2.clone().addScaledVector(A2, t);
  const acuteAngleRad = Math.acos(Math.min(1.0, Math.abs(b)));
  const angleDeg = (acuteAngleRad * 180) / Math.PI;

  return { P1, P2, distance: P1.distanceTo(P2), isParallel: false, angleDeg };
}

/**
 * Computes closest points between two 3D line segments (p1a -> p1b) and (p2a -> p2b)
 */
export function closestPointsBetweenSegments(p1a, p1b, p2a, p2b) {
  const u = new THREE.Vector3().subVectors(p1b, p1a);
  const v = new THREE.Vector3().subVectors(p2b, p2a);
  const w = new THREE.Vector3().subVectors(p1a, p2a);

  const a = u.dot(u);
  const b = u.dot(v);
  const c = v.dot(v);
  const d = u.dot(w);
  const e = v.dot(w);
  const D = a * c - b * b;

  let sc, sN, sD = D;
  let tc, tN, tD = D;

  if (D < 1e-7) {
    sN = 0.0;
    sD = 1.0;
    tN = e;
    tD = c;
  } else {
    sN = (b * e - c * d);
    tN = (a * e - b * d);
    if (sN < 0.0) {
      sN = 0.0;
      tN = e;
      tD = c;
    } else if (sN > sD) {
      sN = sD;
      tN = e + b;
      tD = c;
    }
  }

  if (tN < 0.0) {
    tc = 0.0;
    if (-d < 0.0) sN = 0.0;
    else if (-d > a) sN = sD;
    else {
      sN = -d;
      sD = a;
    }
  } else if (tN > tD) {
    tc = 1.0;
    if ((-d + b) < 0.0) sN = 0.0;
    else if ((-d + b) > a) sN = sD;
    else {
      sN = (-d + b);
      sD = a;
    }
  } else {
    tc = (Math.abs(tN) < 1e-7) ? 0.0 : tN / tD;
  }

  sc = (Math.abs(sN) < 1e-7) ? 0.0 : sN / sD;

  const pt1 = new THREE.Vector3().addVectors(p1a, u.clone().multiplyScalar(sc));
  const pt2 = new THREE.Vector3().addVectors(p2a, v.clone().multiplyScalar(tc));
  return { pt1, pt2, dist: pt1.distanceTo(pt2), sc, tc };
}

/**
 * Detects whether the clicked/hovered point is near a CAD vertex / corner,
 * checking corner vertices (crease edge junctions, valence >= 2), edge endpoints, or mesh vertices.
 */
export function detectCADVertex(mesh, seedTriangleIndex, hitPoint, snapDist = 15.0) {
  if (!mesh || !mesh.geometry || seedTriangleIndex === undefined || seedTriangleIndex < 0) return null;
  const topology = getMeshTopology(mesh);
  const pos = mesh.geometry.attributes.position;
  if (!pos) return null;

  // 1. If topology is available, check candidate vertices of the seed triangle and its 1-ring neighbors
  if (topology && topology.triangles && topology.triangles[seedTriangleIndex]) {
    const tri = topology.triangles[seedTriangleIndex];
    const candVerts = new Set([tri.a, tri.b, tri.c]);

    // Include 1-ring neighbor triangles to catch corners when clicking slightly off the corner triangle
    if (topology.edgeToTriangles) {
      for (const ek of tri.edges) {
        const nbrs = topology.edgeToTriangles.get(ek);
        if (nbrs) {
          for (const ni of nbrs) {
            if (topology.triangles[ni]) {
              candVerts.add(topology.triangles[ni].a);
              candVerts.add(topology.triangles[ni].b);
              candVerts.add(topology.triangles[ni].c);
            }
          }
        }
      }
    }

    let bestV = null;
    let minDist = Infinity;

    for (const vKey of candVerts) {
      const localPos = topology.vKeyToPos ? topology.vKeyToPos.get(vKey) : null;
      if (!localPos) continue;
      const worldPos = localPos.clone().applyMatrix4(mesh.matrixWorld);
      const d = hitPoint.distanceTo(worldPos);

      // Check if this vertex is a true CAD corner:
      // - Junction of 3 or more crease edges (e.g. cube corner)
      // - Termination of a crease edge (valence 1)
      // - Meeting of 2 crease edges that are NOT collinear (turns an angle)
      const adjCreases = topology.creaseAdjacency ? topology.creaseAdjacency.get(vKey) : null;
      let isCorner = false;
      if (adjCreases && adjCreases.length > 0) {
        if (adjCreases.length >= 3 || adjCreases.length === 1) {
          isCorner = true;
        } else if (adjCreases.length === 2) {
          const nbr1 = topology.vKeyToPos.get(adjCreases[0].nbrKey);
          const nbr2 = topology.vKeyToPos.get(adjCreases[1].nbrKey);
          if (nbr1 && nbr2) {
            const dir1 = nbr1.clone().sub(localPos).normalize();
            const dir2 = nbr2.clone().sub(localPos).normalize();
            if (dir1.dot(dir2) > -0.96) {
              isCorner = true;
            }
          }
        }
      }

      if (isCorner && d <= snapDist && d < minDist) {
        minDist = d;
        bestV = worldPos;
      }
    }

    if (bestV) {
      return {
        point: bestV,
        distance: minDist
      };
    }
  }

  return null;
}

/**
 * Detects whether the clicked/hovered mesh triangle or point is adjacent to a straight CAD edge,
 * tracing collinear connected crease edges and extracting exact start point, end point, length, and direction.
 */
export function detectCADStraightEdge(mesh, seedTriangleIndex, hitPoint, cameraRayDirection = null, snapDist = 20.0) {
  if (!mesh || !mesh.geometry) return null;
  const topology = getMeshTopology(mesh);
  if (!topology) return null;

  const { triangles, edgeToTriangles, creaseEdgeSet, creaseAdjacency, vKeyToPos } = topology;
  if (seedTriangleIndex < 0 || seedTriangleIndex >= triangles.length) return null;

  const seedTri = triangles[seedTriangleIndex];
  const candidateEdges = new Set();

  // 1. Gather candidate crease edges from seed triangle
  for (const ek of seedTri.edges) {
    if (creaseEdgeSet && creaseEdgeSet.has(ek)) {
      candidateEdges.add(ek);
    }
  }

  // 2. Check 1-ring neighbor triangles
  for (const ek of seedTri.edges) {
    const nbrs = edgeToTriangles.get(ek) || [];
    for (const ni of nbrs) {
      if (ni === seedTriangleIndex) continue;
      for (const ek2 of triangles[ni].edges) {
        if (creaseEdgeSet && creaseEdgeSet.has(ek2)) {
          candidateEdges.add(ek2);
        }
      }
    }
  }

  // 3. If no candidate yet, check 2-ring neighbor triangles
  if (candidateEdges.size === 0) {
    for (const ek of seedTri.edges) {
      const nbrs = edgeToTriangles.get(ek) || [];
      for (const ni of nbrs) {
        for (const ek2 of triangles[ni].edges) {
          const nbrs2 = edgeToTriangles.get(ek2) || [];
          for (const ni2 of nbrs2) {
            for (const ek3 of triangles[ni2].edges) {
              if (creaseEdgeSet && creaseEdgeSet.has(ek3)) {
                candidateEdges.add(ek3);
              }
            }
          }
        }
      }
    }
  }

  // 4. Fallback: if clicking on a planar face in lines mode, check perimeter edges of the face
  if (candidateEdges.size === 0) {
    const faceData = extractCADPlanarFace(mesh, seedTriangleIndex, hitPoint, cameraRayDirection);
    if (faceData && faceData.boundarySegments && faceData.boundarySegments.length > 0) {
      let bestBoundaryDist = Infinity;
      let bestP1 = null;
      let bestP2 = null;
      const proj = new THREE.Vector3();
      for (let i = 0; i < faceData.boundarySegments.length; i += 2) {
        const bA = faceData.boundarySegments[i];
        const bB = faceData.boundarySegments[i + 1];
        const d = distancePointToSegment(hitPoint, bA, bB, proj);
        if (d < bestBoundaryDist) {
          bestBoundaryDist = d;
          bestP1 = bA;
          bestP2 = bB;
        }
      }
      if (bestBoundaryDist <= snapDist && bestP1 && bestP2) {
        const segLen = bestP1.distanceTo(bestP2);
        if (segLen > 0.05) {
          return {
            type: 'edge',
            p1: bestP1.clone(),
            p2: bestP2.clone(),
            length: Number(segLen.toFixed(3)),
            direction: new THREE.Vector3().subVectors(bestP2, bestP1).normalize(),
            midpoint: new THREE.Vector3().addVectors(bestP1, bestP2).multiplyScalar(0.5),
            hitPoint: hitPoint.clone(),
            mesh: mesh,
            edgeKeys: []
          };
        }
      }
    }
  }

  if (candidateEdges.size === 0) return null;

  // 5. Evaluate candidate edges and pick the closest to hitPoint
  let bestEk = null;
  let minDistance = Infinity;
  const tempProj = new THREE.Vector3();

  for (const ek of candidateEdges) {
    const [ka, kb] = ek.split('#');
    const pLocalA = vKeyToPos.get(ka);
    const pLocalB = vKeyToPos.get(kb);
    if (!pLocalA || !pLocalB) continue;

    const wA = pLocalA.clone().applyMatrix4(mesh.matrixWorld);
    const wB = pLocalB.clone().applyMatrix4(mesh.matrixWorld);
    const d = distancePointToSegment(hitPoint, wA, wB, tempProj);

    if (d < minDistance) {
      minDistance = d;
      bestEk = ek;
    }
  }

  if (!bestEk || minDistance > snapDist) return null;

  // 6. Trace collinear straight line in both directions
  const [startKa, startKb] = bestEk.split('#');
  const pA = vKeyToPos.get(startKa);
  const pB = vKeyToPos.get(startKb);
  if (!pA || !pB) return null;

  const dirLocal = new THREE.Vector3().subVectors(pB, pA).normalize();
  const edgeKeys = [bestEk];
  const visitedVertices = new Set([startKa, startKb]);

  // Walk forward from startKb
  let curKey = startKb;
  let prevKey = startKa;
  while (true) {
    const nbrs = creaseAdjacency.get(curKey) || [];
    let nextKey = null;
    let nextEdgeKey = null;
    let bestDot = 0.998; // ~3.6° collinear tolerance

    for (const item of nbrs) {
      if (item.nbrKey === prevKey || visitedVertices.has(item.nbrKey)) continue;
      const pNext = vKeyToPos.get(item.nbrKey);
      if (!pNext) continue;
      const pCur = vKeyToPos.get(curKey);
      const stepDir = new THREE.Vector3().subVectors(pNext, pCur).normalize();
      const dot = dirLocal.dot(stepDir);
      if (dot > bestDot) {
        bestDot = dot;
        nextKey = item.nbrKey;
        nextEdgeKey = item.edgeKey;
      }
    }

    if (!nextKey) break;
    visitedVertices.add(nextKey);
    edgeKeys.push(nextEdgeKey);
    prevKey = curKey;
    curKey = nextKey;
  }
  const endVertexKey = curKey;

  // Walk backward from startKa
  curKey = startKa;
  prevKey = startKb;
  while (true) {
    const nbrs = creaseAdjacency.get(curKey) || [];
    let nextKey = null;
    let nextEdgeKey = null;
    let bestDot = 0.998;

    for (const item of nbrs) {
      if (item.nbrKey === prevKey || visitedVertices.has(item.nbrKey)) continue;
      const pNext = vKeyToPos.get(item.nbrKey);
      if (!pNext) continue;
      const pCur = vKeyToPos.get(curKey);
      const stepDir = new THREE.Vector3().subVectors(pCur, pNext).normalize();
      const dot = dirLocal.dot(stepDir);
      if (dot > bestDot) {
        bestDot = dot;
        nextKey = item.nbrKey;
        nextEdgeKey = item.edgeKey;
      }
    }

    if (!nextKey) break;
    visitedVertices.add(nextKey);
    edgeKeys.unshift(nextEdgeKey);
    prevKey = curKey;
    curKey = nextKey;
  }
  const startVertexKey = curKey;

  // 7. Check if this edge is an arc of a curved cylinder rim (reject if curved)
  if (edgeKeys.length === 1) {
    const nbrsStart = creaseAdjacency.get(startVertexKey) || [];
    const nbrsEnd = creaseAdjacency.get(endVertexKey) || [];
    let isPartOfArc = false;
    for (const item of [...nbrsStart, ...nbrsEnd]) {
      const pN = vKeyToPos.get(item.nbrKey);
      if (pN) {
        const segD = new THREE.Vector3().subVectors(pN, pA).normalize();
        const d = Math.abs(dirLocal.dot(segD));
        if (d > 0.85 && d < 0.995) {
          isPartOfArc = true;
          break;
        }
      }
    }
    if (isPartOfArc) return null;
  }

  const pStartLocal = vKeyToPos.get(startVertexKey);
  const pEndLocal = vKeyToPos.get(endVertexKey);
  if (!pStartLocal || !pEndLocal) return null;

  const pStartWorld = pStartLocal.clone().applyMatrix4(mesh.matrixWorld);
  const pEndWorld = pEndLocal.clone().applyMatrix4(mesh.matrixWorld);
  const totalLength = pStartWorld.distanceTo(pEndWorld);

  if (totalLength < 0.05) return null;

  return {
    type: 'edge',
    p1: pStartWorld,
    p2: pEndWorld,
    length: Number(totalLength.toFixed(3)),
    direction: new THREE.Vector3().subVectors(pEndWorld, pStartWorld).normalize(),
    midpoint: new THREE.Vector3().addVectors(pStartWorld, pEndWorld).multiplyScalar(0.5),
    hitPoint: hitPoint.clone(),
    mesh: mesh,
    edgeKeys: edgeKeys
  };
}

/**
 * Detects whether the clicked mesh triangle belongs to a cylindrical surface or circular hole,
 * fitting the true CAD cylinder/circle and extracting axis, center, radius, and depth.
 * Applies strict geometric criteria to avoid false positives on rectangular profiles, boxes, or polygons.
 */
export function detectCADCylinderOrCircle(mesh, seedTriangleIndex, hitPoint, cameraRayDirection = null) {
  if (!mesh || !mesh.geometry) return null;
  const topology = getMeshTopology(mesh);
  if (!topology) return null;

  const { triangles, edgeToTriangles, vKeyToPos, creaseAdjacency, creaseEdgeSet, planarTrianglesSet, pos } = topology;
  if (seedTriangleIndex < 0 || seedTriangleIndex >= triangles.length) return null;

  // STRICT PLANAR EXCLUSION:
  // If the clicked seed triangle belongs to a multi-triangle flat planar face,
  // it is definitively a planar surface (face/shoulder/cap), NOT a cylinder wall!
  // In CAD, clicking a planar face must select the planar face (extractCADPlanarFace),
  // NEVER hijack it into an adjacent cylinder.
  if (planarTrianglesSet && planarTrianglesSet.has(seedTriangleIndex)) {
    return null;
  }

  const seedTri = triangles[seedTriangleIndex];
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const tempV = new THREE.Vector3();

  // Helper: check if a crease edge is the intersection between two multi-triangle planar faces.
  // In 3D geometry, the intersection of two planar faces is ALWAYS a straight line, NEVER a circle!
  const isPlanarIntersectionEdge = (ek) => {
    if (!planarTrianglesSet) return false;
    const tris = edgeToTriangles.get(ek);
    if (!tris || tris.length !== 2) return false;
    return planarTrianglesSet.has(tris[0]) && planarTrianglesSet.has(tris[1]);
  };

  // 1. PRIMARY: Check candidate crease edges (hole rims, cylinder shoulders, circular arcs)
  const candidateCreaseEdges = [];
  const addedCandidateEdges = new Set();
  const addCandidate = (ek) => {
    if (creaseEdgeSet && creaseEdgeSet.has(ek) && !addedCandidateEdges.has(ek)) {
      if (!isPlanarIntersectionEdge(ek)) {
        addedCandidateEdges.add(ek);
        candidateCreaseEdges.push(ek);
      }
    }
  };

  for (const ek of seedTri.edges) addCandidate(ek);
  if (candidateCreaseEdges.length === 0) {
    for (const ek of seedTri.edges) {
      for (const ni of (edgeToTriangles.get(ek) || [])) {
        if (ni === seedTriangleIndex) continue;
        for (const ek2 of triangles[ni].edges) addCandidate(ek2);
      }
    }
  }

  // Sort candidates by proximity to hitPoint
  if (candidateCreaseEdges.length > 1 && hitPoint) {
    candidateCreaseEdges.sort((ekA, ekB) => {
      const [a1, a2] = ekA.split('#');
      const [b1, b2] = ekB.split('#');
      const posA1 = vKeyToPos.get(a1), posA2 = vKeyToPos.get(a2);
      const posB1 = vKeyToPos.get(b1), posB2 = vKeyToPos.get(b2);
      if (!posA1 || !posA2 || !posB1 || !posB2) return 0;
      const midA = new THREE.Vector3().addVectors(posA1, posA2).multiplyScalar(0.5).applyMatrix4(mesh.matrixWorld);
      const midB = new THREE.Vector3().addVectors(posB1, posB2).multiplyScalar(0.5).applyMatrix4(mesh.matrixWorld);
      return midA.distanceToSquared(hitPoint) - midB.distanceToSquared(hitPoint);
    });
  }

  for (const startEk of candidateCreaseEdges) {
    const [startKa, startKb] = startEk.split('#');
    const chain = [startKa, startKb];
    const visited = new Set([startKa, startKb]);
    let isClosed = false;

    const isChainCircular = (keyList) => {
      if (keyList.length < 4) return true;
      const pts = keyList.map(k => vKeyToPos.get(k));
      let sx = 0, sy = 0, sz = 0;
      pts.forEach(p => { sx += p.x; sy += p.y; sz += p.z; });
      const m = new THREE.Vector3(sx / pts.length, sy / pts.length, sz / pts.length);
      let n = new THREE.Vector3();
      for (let i = 0; i < pts.length; i++) {
        n.add(new THREE.Vector3().crossVectors(pts[i].clone().sub(m), pts[(i + 1) % pts.length].clone().sub(m)));
      }
      if (n.lengthSq() < 1e-8) return false;
      n.normalize();
      const { U, V } = getOrthonormalBasis(n);
      const fit = fitCircle2D(pts.map(p => ({ u: p.clone().sub(m).dot(U), v: p.clone().sub(m).dot(V) })));
      return fit && fit.r > 0.5 && fit.relError <= 0.035 && fit.maxResidual <= Math.max(0.4, fit.r * 0.02);
    };

    // Walk forward
    let cur = startKb, prev = startKa;
    while (true) {
      const nbrs = creaseAdjacency.get(cur) || [];
      let next = null;
      if (nbrs.length === 1) {
        if (nbrs[0].nbrKey !== prev && !visited.has(nbrs[0].nbrKey) && !isPlanarIntersectionEdge(nbrs[0].edgeKey)) {
          next = nbrs[0].nbrKey;
        }
      } else {
        let bestScore = -Infinity;
        const pCur = vKeyToPos.get(cur), pPrev = vKeyToPos.get(prev);
        const dirIn = (pCur && pPrev) ? new THREE.Vector3().subVectors(pCur, pPrev).normalize() : null;
        for (const item of nbrs) {
          if (item.nbrKey === prev) continue;
          if (isPlanarIntersectionEdge(item.edgeKey)) continue;
          if (item.nbrKey === startKa) { isClosed = true; next = startKa; break; }
          if (visited.has(item.nbrKey)) continue;
          if (dirIn && vKeyToPos.has(item.nbrKey)) {
            const dirOut = new THREE.Vector3().subVectors(vKeyToPos.get(item.nbrKey), pCur).normalize();
            const score = dirIn.dot(dirOut);
            if (score > 0.60 && score > bestScore) {
              bestScore = score;
              next = item.nbrKey;
            }
          }
        }
      }
      if (next === null || next === startKa) { if (next === startKa) isClosed = true; break; }
      if (visited.has(next)) break;
      if (!isChainCircular([...chain, next])) break;

      visited.add(next);
      chain.push(next);
      prev = cur;
      cur = next;
    }

    // Walk backward if not closed
    if (!isClosed) {
      cur = startKa; prev = startKb;
      while (true) {
        const nbrs = creaseAdjacency.get(cur) || [];
        let next = null;
        if (nbrs.length === 1) {
          if (nbrs[0].nbrKey !== prev && !visited.has(nbrs[0].nbrKey) && !isPlanarIntersectionEdge(nbrs[0].edgeKey)) {
            next = nbrs[0].nbrKey;
          }
        } else {
          let bestScore = -Infinity;
          const pCur = vKeyToPos.get(cur), pPrev = vKeyToPos.get(prev);
          const dirIn = (pCur && pPrev) ? new THREE.Vector3().subVectors(pCur, pPrev).normalize() : null;
          for (const item of nbrs) {
            if (item.nbrKey === prev) continue;
            if (isPlanarIntersectionEdge(item.edgeKey)) continue;
            if (visited.has(item.nbrKey)) continue;
            if (dirIn && vKeyToPos.has(item.nbrKey)) {
              const dirOut = new THREE.Vector3().subVectors(vKeyToPos.get(item.nbrKey), pCur).normalize();
              const score = dirIn.dot(dirOut);
              if (score > 0.60 && score > bestScore) {
                bestScore = score;
                next = item.nbrKey;
              }
            }
          }
        }
        if (next === null || visited.has(next)) break;
        if (!isChainCircular([next, ...chain])) break;

        visited.add(next);
        chain.unshift(next);
        prev = cur;
        cur = next;
      }
    }

    if (isClosed && chain.length < 6) continue;
    if (!isClosed && chain.length < 4) continue;

    const ptsWorld = chain.map(k => vKeyToPos.get(k).clone().applyMatrix4(mesh.matrixWorld));
    const nPts = ptsWorld.length;

    let sx = 0, sy = 0, sz = 0;
    ptsWorld.forEach(p => { sx += p.x; sy += p.y; sz += p.z; });
    const mean = new THREE.Vector3(sx / nPts, sy / nPts, sz / nPts);

    let fittedNorm = new THREE.Vector3();
    for (let i = 0; i < nPts; i++) {
      fittedNorm.add(new THREE.Vector3().crossVectors(ptsWorld[i].clone().sub(mean), ptsWorld[(i + 1) % nPts].clone().sub(mean)));
    }
    if (fittedNorm.lengthSq() < 1e-8) continue;
    fittedNorm.normalize();
    canonicalizeAxis(fittedNorm);

    const { U, V } = getOrthonormalBasis(fittedNorm);
    const pts2D = ptsWorld.map(p => ({ u: p.clone().sub(mean).dot(U), v: p.clone().sub(mean).dot(V) }));
    const fit = fitCircle2D(pts2D);
    if (!fit || fit.r < 0.5 || fit.relError > 0.035 || fit.maxResidual > Math.max(0.4, fit.r * 0.02)) continue;

    const quant2D = Math.max(1e-4, fit.r * 1e-3);
    const unique2DMap = new Map();
    for (const pt of pts2D) {
      const k = `${Math.round(pt.u / quant2D)}_${Math.round(pt.v / quant2D)}`;
      if (!unique2DMap.has(k)) unique2DMap.set(k, { u: pt.u, v: pt.v });
    }
    const uniqueCrossPts = Array.from(unique2DMap.values());
    if (uniqueCrossPts.length < 4) continue;

    const polarAngles = uniqueCrossPts.map(p => Math.atan2(p.v - fit.vc, p.u - fit.uc)).sort((a, b) => a - b);
    const mAngles = polarAngles.length;
    const gaps = [];
    for (let i = 0; i < mAngles - 1; i++) {
      gaps.push({ gap: polarAngles[i + 1] - polarAngles[i], index: i });
    }
    gaps.push({ gap: polarAngles[0] + 2 * Math.PI - polarAngles[mAngles - 1], index: mAngles - 1 });
    gaps.sort((a, b) => b.gap - a.gap);

    const largestGap = gaps[0].gap;
    const maxOtherGapDeg = (gaps.length > 1 ? gaps[1].gap : 0) * (180 / Math.PI);
    const largestGapDeg = largestGap * (180 / Math.PI);

    let arcSpanDeg = 360.0;
    let isArc = false;
    let startAngle = 0;
    let endAngle = Math.PI * 2;

    if (largestGapDeg > 52.0) {
      isArc = true;
      arcSpanDeg = 360.0 - largestGapDeg;
      if (arcSpanDeg < 25.0 || maxOtherGapDeg > 45.0) continue;
      const k = gaps[0].index;
      startAngle = polarAngles[(k + 1) % mAngles];
      endAngle = polarAngles[k];
      if (endAngle < startAngle) endAngle += 2 * Math.PI;
    }

    const rimCenterWorld = mean.clone().addScaledVector(U, fit.uc).addScaledVector(V, fit.vc);
    const radius = fit.r;
    const diameter = radius * 2;
    const centerAxis = rimCenterWorld.clone().sub(fittedNorm.clone().multiplyScalar(rimCenterWorld.dot(fittedNorm)));

    // Flood attached cylinder wall along the rim
    const cylSeeds = [];
    const radTol = Math.max(0.6, radius * 0.08);

    for (let i = 0; i < nPts; i++) {
      const ka = chain[i];
      const kb = chain[(i + 1) % nPts];
      const ek = ka < kb ? `${ka}#${kb}` : `${kb}#${ka}`;
      for (const ti of (edgeToTriangles.get(ek) || [])) {
        const tri = triangles[ti];
        const triNormWorld = tri.normal.clone().applyMatrix3(normalMatrix).normalize();
        if (Math.abs(triNormWorld.dot(fittedNorm)) < 0.35) cylSeeds.push(ti);
      }
    }

    let depth = 0;
    let centerWorld = rimCenterWorld.clone();
    let topCenterWorld = rimCenterWorld.clone();
    let bottomCenterWorld = rimCenterWorld.clone();
    let cylTriangles = [];
    let visitedCyl = new Set();
    let isHole = true;
    let cylGeom = null;

    if (cylSeeds.length > 0) {
      const cylQueue = [...cylSeeds];
      cylSeeds.forEach(ti => visitedCyl.add(ti));
      cylTriangles = cylSeeds.map(ti => triangles[ti]);

      while (cylQueue.length > 0 && cylTriangles.length < 20000) {
        const curIdx = cylQueue.shift();
        const curTri = triangles[curIdx];

        for (const ek of curTri.edges) {
          if (creaseEdgeSet.has(ek)) continue;
          for (const ni of (edgeToTriangles.get(ek) || [])) {
            if (visitedCyl.has(ni)) continue;
            const nbr = triangles[ni];
            const nbrNormWorld = nbr.normal.clone().applyMatrix3(normalMatrix).normalize();
            if (Math.abs(nbrNormWorld.dot(fittedNorm)) > 0.20) continue;

            let vertsOk = true;
            for (let k = 0; k < 3; k++) {
              tempV.fromBufferAttribute(pos, nbr.indices[k]).applyMatrix4(mesh.matrixWorld);
              const proj = centerAxis.clone().addScaledVector(fittedNorm, tempV.dot(fittedNorm));
              if (Math.abs(tempV.distanceTo(proj) - radius) > radTol) {
                vertsOk = false;
                break;
              }
            }
            if (!vertsOk) continue;

            visitedCyl.add(ni);
            cylTriangles.push(nbr);
            cylQueue.push(ni);
          }
        }
      }

      // Check whether seed triangle actually belongs to this cylinder (or touches its circular rim)
      const chainEdges = new Set();
      for (let ci = 0; ci < nPts; ci++) {
        const ka = chain[ci], kb = chain[(ci + 1) % nPts];
        chainEdges.add(ka < kb ? `${ka}#${kb}` : `${kb}#${ka}`);
      }
      const seedTouchesRim = seedTri.edges.some(ek => chainEdges.has(ek));
      if (visitedCyl.size > 0) {
        if (!visitedCyl.has(seedTriangleIndex)) {
          continue;
        }
      } else if (!seedTouchesRim) {
        continue;
      }

      let hMin = Infinity, hMax = -Infinity;
      const cylPositions = new Float32Array(cylTriangles.length * 9);
      let cOffset = 0;
      for (const tri of cylTriangles) {
        for (let k = 0; k < 3; k++) {
          tempV.fromBufferAttribute(pos, tri.indices[k]).applyMatrix4(mesh.matrixWorld);
          cylPositions[cOffset++] = tempV.x;
          cylPositions[cOffset++] = tempV.y;
          cylPositions[cOffset++] = tempV.z;
          const h = tempV.dot(fittedNorm);
          if (h < hMin) hMin = h;
          if (h > hMax) hMax = h;
        }
      }
      depth = Math.max(0, hMax - hMin);
      centerWorld = centerAxis.clone().addScaledVector(fittedNorm, (hMin + hMax) * 0.5);
      topCenterWorld = centerAxis.clone().addScaledVector(fittedNorm, hMax);
      bottomCenterWorld = centerAxis.clone().addScaledVector(fittedNorm, hMin);

      cylGeom = new THREE.BufferGeometry();
      cylGeom.setAttribute('position', new THREE.BufferAttribute(cylPositions, 3));
      cylGeom.computeVertexNormals();

      const sampleV = new THREE.Vector3().fromBufferAttribute(pos, cylTriangles[0].indices[0]).applyMatrix4(mesh.matrixWorld);
      const sampleProj = centerAxis.clone().addScaledVector(fittedNorm, sampleV.dot(fittedNorm));
      const radDir = new THREE.Vector3().subVectors(sampleV, sampleProj).normalize();
      const triNormWorld = cylTriangles[0].normal.clone().applyMatrix3(normalMatrix).normalize();
      isHole = radDir.dot(triNormWorld) < 0;
    }

    const hitH = (hitPoint || centerWorld).dot(fittedNorm);
    const nearRimH = Math.abs(hitH - bottomCenterWorld.dot(fittedNorm)) < Math.abs(hitH - topCenterWorld.dot(fittedNorm)) ? bottomCenterWorld.dot(fittedNorm) : topCenterWorld.dot(fittedNorm);
    const farRimH = nearRimH === bottomCenterWorld.dot(fittedNorm) ? topCenterWorld.dot(fittedNorm) : bottomCenterWorld.dot(fittedNorm);
    const nearestRimCenterWorld = centerAxis.clone().addScaledVector(fittedNorm, nearRimH);
    const otherRimCenterWorld = centerAxis.clone().addScaledVector(fittedNorm, farRimH);

    return {
      type: depth > 0.05 ? 'cylinder' : 'circle',
      isHole,
      isArc,
      spanDeg: arcSpanDeg,
      startAngle,
      endAngle,
      label: depth > 0.05 ? (isHole ? 'Cylindrical Bore' : (isArc ? 'Cylindrical Arc' : 'Cylindrical Shaft')) : (isArc ? 'Circular Arc' : 'Circular Edge'),
      mesh,
      radius,
      diameter,
      depth,
      center: centerWorld,
      rimCenter: nearestRimCenterWorld,
      otherRimCenter: otherRimCenterWorld,
      topCenter: topCenterWorld,
      bottomCenter: bottomCenterWorld,
      axis: fittedNorm,
      U,
      V,
      cylinderGeometry: cylGeom,
      boundaryGeometry: null,
      triangleIndicesSet: visitedCyl.size > 0 ? visitedCyl : new Set([seedTriangleIndex]),
      trianglesCount: cylTriangles.length || chain.length,
      hitPoint: hitPoint ? hitPoint.clone() : centerWorld.clone(),
      method: 'rim'
    };
  }

  // 2. SECONDARY: Direct Cylinder Wall Detection
  let candidateAxis = null;
  const bfsQueue = [seedTriangleIndex];
  const bfsVisited = new Set([seedTriangleIndex]);
  const localCurvedTriangles = [seedTri];

  while (bfsQueue.length > 0 && bfsVisited.size < 40) {
    const curIdx = bfsQueue.shift();
    const curTri = triangles[curIdx];

    for (const ek of curTri.edges) {
      if (creaseEdgeSet.has(ek)) continue;
      for (const ni of (edgeToTriangles.get(ek) || [])) {
        if (bfsVisited.has(ni)) continue;
        bfsVisited.add(ni);
        const nbr = triangles[ni];
        const dot = seedTri.normal.dot(nbr.normal);
        if (dot > 0.70 && dot < 0.9995) {
          localCurvedTriangles.push(nbr);
          bfsQueue.push(ni);
          if (!candidateAxis) {
            const cross = new THREE.Vector3().crossVectors(seedTri.normal, nbr.normal);
            if (cross.lengthSq() > 1e-6) candidateAxis = cross.normalize();
          }
        }
      }
    }
  }

  if (candidateAxis) {
    const worldAxis = candidateAxis.clone().applyMatrix3(normalMatrix).normalize();
    canonicalizeAxis(worldAxis);
    const { U, V } = getOrthonormalBasis(worldAxis);

    const localVerts = new Map();
    for (const tri of localCurvedTriangles) {
      for (const idx of tri.indices) {
        if (!localVerts.has(idx)) {
          tempV.fromBufferAttribute(pos, idx).applyMatrix4(mesh.matrixWorld);
          localVerts.set(idx, tempV.clone());
        }
      }
    }
    const localFit = fitCircle2D(Array.from(localVerts.values()).map(p => ({ u: p.dot(U), v: p.dot(V) })));
    if (localFit && localFit.r >= 0.5 && localFit.relError <= 0.035 && localFit.maxResidual <= Math.max(0.4, localFit.r * 0.02)) {
      const expectedRadius = localFit.r;
      const centerAxis = new THREE.Vector3().addScaledVector(U, localFit.uc).addScaledVector(V, localFit.vc);
      const radTol = Math.max(0.6, expectedRadius * 0.08);

      const queue = [seedTriangleIndex];
      const visited = new Set([seedTriangleIndex]);
      const cylTriangles = [seedTri];

      while (queue.length > 0 && cylTriangles.length < 20000) {
        const curIdx = queue.shift();
        const curTri = triangles[curIdx];

        for (const ek of curTri.edges) {
          if (creaseEdgeSet.has(ek)) continue;
          for (const ni of (edgeToTriangles.get(ek) || [])) {
            if (visited.has(ni)) continue;
            const nbr = triangles[ni];
            if (Math.abs(nbr.normal.dot(candidateAxis)) > 0.18) continue;

            let vertsOk = true;
            for (let k = 0; k < 3; k++) {
              tempV.fromBufferAttribute(pos, nbr.indices[k]).applyMatrix4(mesh.matrixWorld);
              const proj = centerAxis.clone().addScaledVector(worldAxis, tempV.dot(worldAxis));
              if (Math.abs(tempV.distanceTo(proj) - expectedRadius) > radTol) {
                vertsOk = false;
                break;
              }
            }
            if (!vertsOk) continue;

            const triCentroid = new THREE.Vector3();
            for (let k = 0; k < 3; k++) {
              tempV.fromBufferAttribute(pos, nbr.indices[k]).applyMatrix4(mesh.matrixWorld);
              triCentroid.add(tempV);
            }
            triCentroid.multiplyScalar(1 / 3);
            const projCent = centerAxis.clone().addScaledVector(worldAxis, triCentroid.dot(worldAxis));
            const radDir = new THREE.Vector3().subVectors(triCentroid, projCent).normalize();
            const nbrNormWorld = nbr.normal.clone().applyMatrix3(normalMatrix).normalize();
            if (Math.abs(nbrNormWorld.dot(radDir)) < 0.78) continue;

            visited.add(ni);
            cylTriangles.push(nbr);
            queue.push(ni);
          }
        }
      }

      if (cylTriangles.length >= 4) {
        const allVerts = new Map();
        let hMin = Infinity, hMax = -Infinity;
        for (const tri of cylTriangles) {
          for (const idx of tri.indices) {
            if (!allVerts.has(idx)) {
              tempV.fromBufferAttribute(pos, idx).applyMatrix4(mesh.matrixWorld);
              allVerts.set(idx, tempV.clone());
            }
          }
        }

        const allPts2D = [];
        for (const p of allVerts.values()) {
          allPts2D.push({ u: p.dot(U), v: p.dot(V), p });
          const h = p.dot(worldAxis);
          if (h < hMin) hMin = h;
          if (h > hMax) hMax = h;
        }

        const finalFit = fitCircle2D(allPts2D);
        if (finalFit && finalFit.r >= 0.5 && finalFit.relError <= 0.035 && finalFit.maxResidual <= Math.max(0.4, finalFit.r * 0.02)) {
          const quant2D = Math.max(1e-4, finalFit.r * 1e-3);
          const unique2DMap = new Map();
          for (const pt of allPts2D) {
            const k = `${Math.round(pt.u / quant2D)}_${Math.round(pt.v / quant2D)}`;
            if (!unique2DMap.has(k)) unique2DMap.set(k, { u: pt.u, v: pt.v });
          }
          const uniqueCrossPts = Array.from(unique2DMap.values());
          if (uniqueCrossPts.length >= 4) {
            const polarAngles = uniqueCrossPts.map(p => Math.atan2(p.v - finalFit.vc, p.u - finalFit.uc)).sort((a, b) => a - b);
            const mAngles = polarAngles.length;
            const gaps = [];
            for (let i = 0; i < mAngles - 1; i++) {
              gaps.push({ gap: polarAngles[i + 1] - polarAngles[i], index: i });
            }
            gaps.push({ gap: polarAngles[0] + 2 * Math.PI - polarAngles[mAngles - 1], index: mAngles - 1 });
            gaps.sort((a, b) => b.gap - a.gap);

            const largestGap = gaps[0].gap;
            const maxOtherGapDeg = (gaps.length > 1 ? gaps[1].gap : 0) * (180 / Math.PI);
            const largestGapDeg = largestGap * (180 / Math.PI);

            let arcSpanDeg = 360.0;
            let isArc = false;
            let startAngle = 0;
            let endAngle = Math.PI * 2;

            if (largestGapDeg > 52.0) {
              isArc = true;
              arcSpanDeg = 360.0 - largestGapDeg;
              if (arcSpanDeg < 25.0 || maxOtherGapDeg > 45.0) return null;
              const k = gaps[0].index;
              startAngle = polarAngles[(k + 1) % mAngles];
              endAngle = polarAngles[k];
              if (endAngle < startAngle) endAngle += 2 * Math.PI;
            }

            const radius = finalFit.r;
            const diameter = radius * 2;
            const depth = Math.max(0.01, hMax - hMin);
            const refinedCenterAxis = new THREE.Vector3().addScaledVector(U, finalFit.uc).addScaledVector(V, finalFit.vc);
            const centerWorld = refinedCenterAxis.clone().addScaledVector(worldAxis, (hMin + hMax) * 0.5);

            const sampleV = allPts2D[0].p;
            const sampleProj = refinedCenterAxis.clone().addScaledVector(worldAxis, sampleV.dot(worldAxis));
            const radDir = new THREE.Vector3().subVectors(sampleV, sampleProj).normalize();
            const seedNormalWorld = seedTri.normal.clone().applyMatrix3(normalMatrix).normalize();
            const isHole = radDir.dot(seedNormalWorld) < 0;

            const hitH = (hitPoint || centerWorld).dot(worldAxis);
            const nearRimH = Math.abs(hitH - hMin) < Math.abs(hitH - hMax) ? hMin : hMax;
            const farRimH = nearRimH === hMin ? hMax : hMin;
            const rimCenterWorld = refinedCenterAxis.clone().addScaledVector(worldAxis, nearRimH);
            const otherRimCenterWorld = refinedCenterAxis.clone().addScaledVector(worldAxis, farRimH);

            const cylPositions = new Float32Array(cylTriangles.length * 9);
            let cOffset = 0;
            for (const tri of cylTriangles) {
              for (let k = 0; k < 3; k++) {
                tempV.fromBufferAttribute(pos, tri.indices[k]).applyMatrix4(mesh.matrixWorld);
                cylPositions[cOffset++] = tempV.x;
                cylPositions[cOffset++] = tempV.y;
                cylPositions[cOffset++] = tempV.z;
              }
            }
            const cylGeom = new THREE.BufferGeometry();
            cylGeom.setAttribute('position', new THREE.BufferAttribute(cylPositions, 3));
            cylGeom.computeVertexNormals();

            return {
              type: 'cylinder',
              isHole,
              isArc,
              spanDeg: arcSpanDeg,
              startAngle,
              endAngle,
              label: isHole ? 'Cylindrical Bore' : (isArc ? 'Cylindrical Arc' : 'Cylindrical Shaft'),
              mesh,
              radius,
              diameter,
              depth,
              center: centerWorld,
              rimCenter: rimCenterWorld,
              otherRimCenter: otherRimCenterWorld,
              topCenter: refinedCenterAxis.clone().addScaledVector(worldAxis, hMax),
              bottomCenter: refinedCenterAxis.clone().addScaledVector(worldAxis, hMin),
              axis: worldAxis,
              U,
              V,
              cylinderGeometry: cylGeom,
              boundaryGeometry: null,
              triangleIndicesSet: visited,
              trianglesCount: cylTriangles.length,
              hitPoint: hitPoint ? hitPoint.clone() : centerWorld.clone(),
              method: 'wall'
            };
          }
        }
      }
    }
  }

  return null;
}

export class MeasurementTool {
  constructor(viewer) {
    this.viewer = viewer;

    this.isActive = false;
    this.mode = 'smart'; // Default to auto / smart CAD mode

    // Multi-step selections
    this.firstSelection = null;
    this.secondSelection = null;
    this.arcPoints = []; // For 3-point circle / arc measurement

    this.currentMeasurement = null;
    this.badges = [];
    this.statusPrompt = '';

    // CAD Debug logging flag (false = silent production console, true = verbose diagnostic logs)
    this.debug = false;

    // 3D Depth & X-Ray behavior:
    // When false (default): respects realistic 3D occlusion (markers don't blindly shine through solid walls).
    // When true: X-Ray mode (measurements always visible through geometry).
    this.xray = false;

    // Click debouncing
    this.lastClickTime = 0;
    this.raycaster = new THREE.Raycaster();
    this._tempOrigin = new THREE.Vector3();

    // Backup of controls mouse buttons to restore on deactivate
    this._savedMouseButtons = null;

    // 3D Visual Root Group
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'measurementRootGroup';
    if (this.viewer && this.viewer.scene) {
      this.viewer.scene.add(this.rootGroup);
    }

    // Hover Face Highlight Group (subtle glow on hover)
    this.hoverGroup = new THREE.Group();
    this.hoverGroup.name = 'measurementHoverGroup';
    this.rootGroup.add(this.hoverGroup);
    this.currentHoverMesh = null;
    this.currentHoverFaceData = null;

    // Hover Snap Marker (smart subtle CAD cursor dot that tracks model surface)
    const snapGeom = new THREE.SphereGeometry(0.7, 16, 16);
    const snapMat = new THREE.MeshBasicMaterial({
      color: COLOR_ITEM1,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      transparent: true,
      opacity: 0.95
    });
    this.snapMarker = new THREE.Mesh(snapGeom, snapMat);
    this.snapMarker.visible = false;
    this.snapMarker.renderOrder = 3000;
    this.rootGroup.add(this.snapMarker);

    // Hover normal ring indicator (shows plane orientation on hover)
    const ringGeom = new THREE.RingGeometry(1.0, 1.8, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: COLOR_ITEM1,
      side: THREE.DoubleSide,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      transparent: true,
      opacity: 0.75
    });
    this.snapMarkerRing = new THREE.Mesh(ringGeom, ringMat);
    this.snapMarkerRing.visible = false;
    this.snapMarkerRing.renderOrder = 3001;
    this.rootGroup.add(this.snapMarkerRing);

    // Active dimension lines and indicators
    this.visualsGroup = new THREE.Group();
    this.rootGroup.add(this.visualsGroup);

    // Selected features highlights (exact CAD face meshes and boundaries)
    this.selectionGroup = new THREE.Group();
    this.rootGroup.add(this.selectionGroup);

    // Persistent saved measurements group (multi-measurement retention)
    this.savedGroup = new THREE.Group();
    this.savedGroup.name = 'measurementSavedGroup';
    this.rootGroup.add(this.savedGroup);
    this.savedMeasurements = [];
    this.keepMeasurementsOnExit = true;

    // Bound event handlers
    this._pointerDownPos = null;
    this._pointerDownTime = 0;
    this._pointerMoved = false;
    this._moveRaf = null;

    this._onPointerDown = (event) => {
      if (event.button === 0) {
        this._pointerDownPos = { x: event.clientX, y: event.clientY };
        this._pointerDownTime = performance.now();
        this._pointerMoved = false;
      }
    };
    this._onPointerMove = (event) => {
      if (this._pointerDownPos) {
        const dist = Math.hypot(event.clientX - this._pointerDownPos.x, event.clientY - this._pointerDownPos.y);
        if (dist > 5) {
          this._pointerMoved = true;
        }
      }

      // If camera is navigating, rotating, or modifier keys are pressed: SKIP raycasting completely!
      const isNavModifier = event.shiftKey || event.altKey || (this.viewer && (this.viewer.isShiftDown || this.viewer.isAltDown));
      if (event.buttons !== 0 || isNavModifier || (this.viewer && (this.viewer._isNavigating || this.viewer._hasCameraMoved))) {
        if (this.snapMarker) this.snapMarker.visible = false;
        if (this.snapMarkerRing) this.snapMarkerRing.visible = false;
        this.clearHoverFace();
        return;
      }

      if (this._moveRaf) return;
      this._moveRaf = requestAnimationFrame(() => {
        this._moveRaf = null;
        this.onPointerMove(event);
      });
    };
    this._onClick = this.onClick.bind(this);

    this.isDarkTheme = !!(viewer && viewer.isDarkTheme);
    this.onUpdateCallback = null;
  }

  /**
   * Diagnostic CAD debug logger:
   * Silent by default. Activated dynamically via:
   *   window.__CAD_DEBUG__ = true
   *   or localStorage.setItem('cad_debug', 'true')
   *   or window.enableCADDebug(true)
   */
  log(...args) {
    if (
      this.debug ||
      (typeof window !== 'undefined' &&
        (window.__CAD_DEBUG__ || window.localStorage?.getItem('cad_debug') === 'true'))
    ) {
      console.log('[CAD Measure]', ...args);
    }
  }

  warn(...args) {
    if (
      this.debug ||
      (typeof window !== 'undefined' &&
        (window.__CAD_DEBUG__ || window.localStorage?.getItem('cad_debug') === 'true'))
    ) {
      console.warn('[CAD Measure]', ...args);
    }
  }

  getDimensionColor() {
    return this.isDarkTheme ? COLOR_DIMENSION_DARK : COLOR_DIMENSION_LIGHT;
  }

  setDarkTheme(isDark) {
    this.isDarkTheme = !!isDark;
    const colorHex = this.getDimensionColor();
    const updateMeshColor = (root) => {
      if (!root) return;
      root.traverse((child) => {
        if (child.userData && child.userData.isDimensionLine) {
          if (child.material) {
            if (Array.isArray(child.material)) {
              child.material.forEach(m => m && m.color && m.color.setHex(colorHex));
            } else if (child.material.color) {
              child.material.color.setHex(colorHex);
            }
          }
        }
      });
    };
    updateMeshColor(this.visualsGroup);
    updateMeshColor(this.savedGroup);
  }

  hasVisibleBadges() {
    return (this.badges && this.badges.length > 0) || (this.savedMeasurements && this.savedMeasurements.length > 0);
  }

  // Dynamic getters ensure non-stale references
  get scene() {
    return this.viewer?.scene;
  }

  get camera() {
    return this.viewer?.camera;
  }

  get renderer() {
    return this.viewer?.renderer;
  }

  get viewport() {
    return this.viewer?.viewport;
  }

  activate(onUpdateCallback = null) {
    if (this.isActive) return;
    this.isActive = true;
    this.onUpdateCallback = onUpdateCallback;
    this.reset();

    // Ensure rootGroup is in scene
    if (this.scene && !this.scene.children.includes(this.rootGroup)) {
      this.scene.add(this.rootGroup);
    }

    // Configure viewer navigation for CAD measurement mode
    if (this.viewer && typeof this.viewer.applyNavigationStyle === 'function') {
      this.viewer.applyNavigationStyle();
    }

    const dom = this.renderer?.domElement;
    if (dom) {
      dom.addEventListener('pointerdown', this._onPointerDown, false);
      dom.addEventListener('pointermove', this._onPointerMove, false);
      dom.addEventListener('click', this._onClick, false);
      if (this.viewer && typeof this.viewer.updateCursor === 'function') {
        this.viewer.updateCursor();
      } else {
        dom.style.cursor = 'crosshair';
      }
    }

    this.updateDefaultPrompt();
    this.log('Activated in mode:', this.mode, 'Camera ready.');
    this.emitUpdate();
  }

  deactivate() {
    if (!this.isActive) return;

    if (this._moveRaf) {
      cancelAnimationFrame(this._moveRaf);
      this._moveRaf = null;
    }

    // Commit any completed measurement before closing if user wants to keep measurements
    if (this.keepMeasurementsOnExit) {
      if (this.currentMeasurement && this.secondSelection) {
        this.commitCurrentMeasurement();
      } else if (this.currentMeasurement && !this.firstSelection && !this.savedMeasurements.some(m => m.data === this.currentMeasurement)) {
        this.commitCurrentMeasurement();
      } else {
        this.resetCurrent();
        this.clearVisuals();
      }
    } else {
      this.clearAllMeasurements();
    }

    this.isActive = false;
    this.snapMarker.visible = false;
    if (this.snapMarkerRing) this.snapMarkerRing.visible = false;
    this.clearHoverFace();

    // Restore viewer navigation style
    if (this.viewer && typeof this.viewer.applyNavigationStyle === 'function') {
      this.viewer.applyNavigationStyle();
    }

    const dom = this.renderer?.domElement;
    if (dom) {
      dom.removeEventListener('pointerdown', this._onPointerDown, false);
      dom.removeEventListener('pointermove', this._onPointerMove, false);
      dom.removeEventListener('click', this._onClick, false);
      if (this.viewer && typeof this.viewer.updateCursor === 'function') {
        this.viewer.updateCursor();
      } else {
        dom.style.cursor = 'default';
      }
    }
    this._pointerDownPos = null;
    this._pointerMoved = false;

    this.log('Deactivated. Standard navigation restored. Active saved dimensions:', this.savedMeasurements.length);
    this.emitUpdate();
  }

  setMode(mode) {
    this.mode = mode;
    this.reset();
    this.log('Mode switched to:', mode);
  }

  setXray(enabled) {
    this.xray = !!enabled;
    if (this.snapMarker && this.snapMarker.material) {
      this.snapMarker.material.depthTest = !this.xray;
    }
    if (this.snapMarkerRing && this.snapMarkerRing.material) {
      this.snapMarkerRing.material.depthTest = !this.xray;
    }
    this.log('X-Ray mode:', this.xray);
    this.refreshVisuals();
  }

  refreshVisuals() {
    if (!this.firstSelection) return;
    const snap1 = this.firstSelection;
    const snap2 = this.secondSelection;

    this.clearSelectionVisuals();
    this.clearVisualsOnly();

    if (snap1.cylData) {
      this.selectionGroup.add(this.renderCylinderHighlight(snap1.cylData, COLOR_ITEM1, false, '1'));
    } else if (snap1.edgeData) {
      this.selectionGroup.add(this.renderCADEdgeHighlight(snap1.edgeData, COLOR_ITEM1, false, '1'));
    } else if (snap1.faceData) {
      this.selectionGroup.add(this.renderCADFaceHighlight(snap1.faceData, COLOR_ITEM1, false, '1'));
    } else if (snap1.point) {
      this.renderPointMarker(snap1.point, COLOR_ITEM1, '1');
    }

    if (snap2) {
      if (snap2.cylData) {
        this.selectionGroup.add(this.renderCylinderHighlight(snap2.cylData, COLOR_ITEM2, false, '2'));
        if (snap1.cylData) {
          this.computeCylindersMeasurement(snap1.cylData, snap2.cylData);
        } else if (snap1.edgeData) {
          this.computeLineAndCylinderMeasurement(snap1.edgeData, snap2.cylData);
        } else if (snap1.faceData) {
          this.computePlaneAndCylinderMeasurement(snap1.faceData, snap2.cylData);
        } else if (snap1.point) {
          this.computePointAndCylinderMeasurement(snap1.point, snap2.cylData);
        }
      } else if (snap2.edgeData) {
        this.selectionGroup.add(this.renderCADEdgeHighlight(snap2.edgeData, COLOR_ITEM2, false, '2'));
        if (snap1.edgeData) {
          this.computeLinesMeasurement(snap1.edgeData, snap2.edgeData);
        } else if (snap1.faceData) {
          this.computeLineAndPlaneMeasurement(snap2.edgeData, snap1.faceData);
        } else if (snap1.cylData) {
          this.computeLineAndCylinderMeasurement(snap2.edgeData, snap1.cylData);
        } else if (snap1.point) {
          this.computeLineAndPointMeasurement(snap2.edgeData, snap1.point);
        }
      } else if (snap2.faceData) {
        this.selectionGroup.add(this.renderCADFaceHighlight(snap2.faceData, COLOR_ITEM2, false, '2'));
        if (snap1.faceData) {
          this.computePlanesMeasurement(snap1, snap2);
        } else if (snap1.edgeData) {
          this.computeLineAndPlaneMeasurement(snap1.edgeData, snap2.faceData);
        } else if (snap1.cylData) {
          this.computePlaneAndCylinderMeasurement(snap2.faceData, snap1.cylData);
        } else if (snap1.point) {
          this.computePointAndPlaneMeasurement(snap1.point, snap2.faceData);
        }
      } else if (snap2.point) {
        this.renderPointMarker(snap2.point, COLOR_ITEM2, '2');
        if (snap1.edgeData) {
          this.computeLineAndPointMeasurement(snap1.edgeData, snap2.point);
        } else if (snap1.faceData) {
          this.computePointAndPlaneMeasurement(snap2.point, snap1.faceData);
        } else if (snap1.cylData) {
          this.computePointAndCylinderMeasurement(snap2.point, snap1.cylData);
        } else {
          this.computeDistanceMeasurement(snap1, snap2);
        }
      }
    }
  }

  clearVisualsOnly() {
    while (this.visualsGroup.children.length > 0) {
      const child = this.visualsGroup.children[0];
      this.visualsGroup.remove(child);
      if (child.traverse) {
        child.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        });
      }
    }
  }

  updateDefaultPrompt() {
    if (this.mode === 'planes') {
      this.statusPrompt = 'Click on the first planar face...';
    } else if (this.mode === 'lines') {
      this.statusPrompt = 'Click on the first edge or straight line...';
    } else if (this.mode === 'radius') {
      this.statusPrompt = 'Click on a cylindrical bore or curved edge...';
    } else if (this.mode === 'distance') {
      this.statusPrompt = 'Click on the first 3D point on the model...';
    } else {
      this.statusPrompt = 'Click on any face, edge, bore or point to measure...';
    }
  }

  resetCurrent() {
    this.firstSelection = null;
    this.secondSelection = null;
    this.arcPoints = [];
    this.currentMeasurement = null;
    this.updateDefaultPrompt();
    this.clearHoverFace();
    this.clearSelectionVisuals();
  }

  reset() {
    this.resetCurrent();
    this.clearVisuals();
    this.badges = [];
    this.emitUpdate();
  }

  clearSelectionVisuals() {
    this.clearHoverFace();
    while (this.selectionGroup.children.length > 0) {
      const child = this.selectionGroup.children[0];
      this.selectionGroup.remove(child);
      if (child.traverse) {
        child.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        });
      }
    }
  }

  clearVisuals() {
    this.clearSelectionVisuals();
    while (this.visualsGroup.children.length > 0) {
      const child = this.visualsGroup.children[0];
      this.visualsGroup.remove(child);
      if (child.traverse) {
        child.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        });
      }
    }
    this.badges = [];
  }

  getAllBadges() {
    const all = [];
    if (this.savedMeasurements) {
      for (let i = 0; i < this.savedMeasurements.length; i++) {
        const sm = this.savedMeasurements[i];
        if (sm.badges) {
          for (let j = 0; j < sm.badges.length; j++) {
            all.push(sm.badges[j]);
          }
        }
      }
    }
    if (this.badges && this.badges.length > 0) {
      for (let k = 0; k < this.badges.length; k++) {
        all.push(this.badges[k]);
      }
    }
    return all;
  }

  commitCurrentMeasurement() {
    if (!this.currentMeasurement) return null;

    const mId = 'cota_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
    const subGroup = new THREE.Group();
    subGroup.name = `savedGroup_${mId}`;

    // Transfer children from selectionGroup and visualsGroup to subGroup
    while (this.selectionGroup.children.length > 0) {
      const child = this.selectionGroup.children[0];
      this.selectionGroup.remove(child);
      subGroup.add(child);
    }
    while (this.visualsGroup.children.length > 0) {
      const child = this.visualsGroup.children[0];
      this.visualsGroup.remove(child);
      subGroup.add(child);
    }

    this.savedGroup.add(subGroup);

    const targetMeshes = this.currentMeasurement.targetMeshes || [];
    const targetPoints = this.currentMeasurement.targetPoints || [];
    const targetFaces = this.currentMeasurement.targetFaces || [];
    const targetEdges = this.currentMeasurement.targetEdges || [];
    const targetCylinders = this.currentMeasurement.targetCylinders || [];

    const savedBadges = this.badges.map((b, idx) => ({
      ...b,
      id: `${mId}_b${idx}`,
      measureId: mId,
      worldPos: b.worldPos ? b.worldPos.clone() : new THREE.Vector3(),
      isSaved: true,
      offsetX: b.offsetX || 0,
      offsetY: b.offsetY || 0,
      targetMeshes: targetMeshes,
      targetPoints: targetPoints,
      targetFaces: targetFaces,
      targetEdges: targetEdges,
      targetCylinders: targetCylinders
    }));

    const savedEntry = {
      id: mId,
      data: { ...this.currentMeasurement, id: mId },
      group: subGroup,
      badges: savedBadges,
      targetMeshes: targetMeshes,
      targetPoints: targetPoints,
      targetFaces: targetFaces,
      targetEdges: targetEdges,
      targetCylinders: targetCylinders,
      face1: this.currentMeasurement.face1,
      face2: this.currentMeasurement.face2,
      signedDist: this.currentMeasurement.signedDist,
      isParallel: this.currentMeasurement.isParallel,
      perpDist: this.currentMeasurement.perpDist,
      P1: this.currentMeasurement.P1,
      P2: this.currentMeasurement.P2,
      n1: this.currentMeasurement.n1
    };

    this.savedMeasurements.push(savedEntry);

    this.resetCurrent();
    this.badges = [];
    this.emitUpdate();
    return savedEntry;
  }

  deleteMeasurement(measureId) {
    if (!measureId) return;

    // Check if it matches active draft
    if (this.currentMeasurement && (this.currentMeasurement.id === measureId || !this.currentMeasurement.id)) {
      this.reset();
    }

    const idx = this.savedMeasurements.findIndex(m => m.id === measureId || m.badges.some(b => b.id === measureId || b.measureId === measureId));
    if (idx !== -1) {
      const item = this.savedMeasurements[idx];
      if (item.group && item.group.parent) {
        item.group.parent.remove(item.group);
        item.group.traverse(obj => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
            else obj.material.dispose();
          }
        });
      }
      this.savedMeasurements.splice(idx, 1);
      this.emitUpdate();
    }
  }

  clearAllMeasurements() {
    while (this.savedGroup.children.length > 0) {
      const child = this.savedGroup.children[0];
      this.savedGroup.remove(child);
      if (child.traverse) {
        child.traverse(obj => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
            else obj.material.dispose();
          }
        });
      }
    }
    this.savedMeasurements = [];
    this.resetCurrent();
    this.clearVisuals();
    this.badges = [];
    this.emitUpdate();
  }

  setKeepMeasurementsOnExit(enabled) {
    this.keepMeasurementsOnExit = !!enabled;
    this.emitUpdate();
  }

  getModelScale() {
    if (this.viewer && this.viewer.obj) {
      const box = new THREE.Box3().setFromObject(this.viewer.obj);
      const size = new THREE.Vector3();
      box.getSize(size);
      return Math.max(size.x, size.y, size.z, 10);
    }
    return 100;
  }

  /**
   * Calculates world units (millimeters) per screen pixel at a given 3D world point.
   * Handles perspective and orthographic camera projections smoothly.
   */
  getWorldUnitsPerPixel(worldPoint) {
    if (!this.camera || !this.renderer) return 0.05;
    const dom = this.renderer.domElement;
    const canvasHeight = Math.max(100, dom?.clientHeight || window.innerHeight);
    if (this.camera.isOrthographicCamera) {
      const zoom = Math.max(1e-4, this.camera.zoom || 1.0);
      return Math.abs(this.camera.top - this.camera.bottom) / (zoom * canvasHeight);
    }
    const pt = worldPoint || this.viewer?.controls?.target || this._tempOrigin;
    const camDist = Math.max(0.1, this.camera.position.distanceTo(pt));
    const fovRad = ((this.camera.fov || 45) * Math.PI) / 180.0;
    return (2.0 * Math.tan(fovRad / 2.0) * camDist) / canvasHeight;
  }

  /**
   * Dynamically scales a CAD highlight/dimension mesh (rod cylinder or marker sphere)
   * so that it retains an optimal, clean pixel thickness on screen and never
   * overpowers small features or swallows short edges.
   */
  updateAdaptiveMesh(mesh) {
    if (!mesh || !mesh.userData || !mesh.userData.adaptive) return;
    const ad = mesh.userData.adaptive;

    const wpp = this.getWorldUnitsPerPixel(ad.worldPoint);

    // Adaptive Normal vector arrow: adapts to zoom (screen pixels) and caps to face dimensions
    if (ad.type === 'arrow') {
      let targetLen = wpp * (ad.targetPixels || 34.0);

      // Proportionally adapt to face size: arrow never exceeds the face's minimum span
      if (ad.featureLength > 0 && ad.maxRatio > 0) {
        targetLen = Math.min(targetLen, ad.featureLength * ad.maxRatio);
      }

      const minW = ad.minWorld !== undefined ? ad.minWorld : 0.06;
      const maxW = ad.maxWorld !== undefined ? ad.maxWorld : 14.0;
      targetLen = Math.max(minW, Math.min(maxW, targetLen));

      const s = targetLen / (ad.baseLength || 10.0);
      mesh.scale.set(s, s, s);
      return;
    }

    let targetR = wpp * (ad.targetPixels || 2.0);

    // Dynamic capping based on feature size (edge length, hole radius, etc.)
    if (ad.featureLength > 0 && ad.maxRatio > 0) {
      targetR = Math.min(targetR, ad.featureLength * ad.maxRatio);
    }

    const minW = ad.minWorld !== undefined ? ad.minWorld : 0.015;
    const maxW = ad.maxWorld !== undefined ? ad.maxWorld : 2.0;
    targetR = Math.max(minW, Math.min(maxW, targetR));

    const s = targetR / (ad.baseRadius || 1.0);
    if (ad.type === 'rod') {
      mesh.scale.set(s, 1.0, s);
    } else {
      mesh.scale.set(s, s, s);
    }
  }

  /**
   * Traverses all active measurement and hover groups to dynamically adapt
   * line widths and marker handle sizes as the camera zooms or moves.
   */
  updateAdaptiveVisualScales() {
    if (!this.camera || !this.renderer || !this.rootGroup) return;

    this.rootGroup.traverse((obj) => {
      if (obj && obj.userData && obj.userData.adaptive) {
        this.updateAdaptiveMesh(obj);
      }
    });
  }

  getSnapThreshold(worldPoint) {
    const wpp = this.getWorldUnitsPerPixel(worldPoint);
    return Math.max(1.0, Math.min(25.0, wpp * 16.0));
  }

  getPointerNDC(event) {
    const dom = this.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return new THREE.Vector2(0, 0);
    const x = ((event.clientX - rect.left) / rect.width) * 2.0 - 1.0;
    const y = -((event.clientY - rect.top) / rect.height) * 2.0 + 1.0;
    return new THREE.Vector2(x, y);
  }

  onPointerMove(event) {
    if (!this.isActive || !this.viewer || !this.viewer.obj || !this.camera) return;

    try {
      const ndc = this.getPointerNDC(event);
      const snap = this.findSmartSnap(ndc);
      if (snap) {
        this.snapMarker.position.copy(snap.point);
        const markerScale = Math.max(0.5, this.getSnapThreshold(snap.point) * 0.15);
        this.snapMarker.scale.set(markerScale, markerScale, markerScale);

        if (this.mode === 'distance') {
          this.clearHoverFace();
          this.snapMarker.visible = true;
          if (this.snapMarkerRing) this.snapMarkerRing.visible = false;
        } else {
          this.updateHoverFace(snap);
        }
      } else {
        this.snapMarker.visible = false;
        if (this.snapMarkerRing) this.snapMarkerRing.visible = false;
        this.clearHoverFace();
      }
    } catch (err) {
      console.error('[CAD Measure] Error on pointer move:', err);
    }
  }

  /**
   * Single click handler: cleanly handles Step 1 and Step 2 with zero duplicates
   */
  onClick(event) {
    if (!this.isActive || !this.viewer || !this.viewer.obj || !this.camera) return;
    if (event.button !== undefined && event.button !== 0) return; // Only left-click
    if (event.shiftKey || event.altKey) return; // Do not pick CAD features if navigating with Shift or Alt!

    // Reject drag, long-press hold, or camera navigation
    if (this._pointerMoved) return;
    const dt = performance.now() - (this._pointerDownTime || 0);
    if (dt > 350) return;
    if (this.viewer && (this.viewer._isNavigating || this.viewer._hasCameraMoved)) return;

    const now = Date.now();
    if (now - this.lastClickTime < 250) return; // Prevent double-triggering
    this.lastClickTime = now;

    try {
      const ndc = this.getPointerNDC(event);
      const snap = this.findSmartSnap(ndc);
      if (!snap) return;

      this.processSelection(snap);
    } catch (err) {
      console.error('[CAD Measure] Error on click selection:', err);
    }
  }

  /**
   * Fast smart snapping: finds exact point, normal, vertex or edge
   */
  findSmartSnap(ndc) {
    if (!this.viewer.obj || !this.camera) return null;
    this.raycaster.setFromCamera(ndc, this.camera);

    let intersects = this.raycaster.intersectObject(this.viewer.obj, true);
    if (!intersects || intersects.length === 0) return null;
    intersects.sort((a, b) => a.distance - b.distance);

    const validHits = [];
    for (let i = 0; i < intersects.length; i++) {
      const hit = intersects[i];
      if (!hit.object.isMesh) continue;
      // Completely ignore section cut cap, stencil meshes, plane helpers, and measurement overlays
      if (hit.object.userData.isStencilMesh || hit.object.userData.isHelperMesh || hit.object.userData.isCapMesh) continue;
      if (this.viewer.capMesh && hit.object === this.viewer.capMesh) continue;
      if (this.viewer.capGroup && (hit.object === this.viewer.capGroup || hit.object.parent === this.viewer.capGroup)) continue;
      if (this.viewer.customPlaneHelper && hit.object === this.viewer.customPlaneHelper) continue;

      // Ignore hidden parts, isolated-out parts, and invisible meshes
      if (this.viewer.isMeshVisibleInView && !this.viewer.isMeshVisibleInView(hit.object)) {
        continue;
      }

      // When section cut is active, exclude points on geometry clipped away by the cutting plane
      if (this.viewer.sectionActive && this.viewer.sectionPlane) {
        if (this.viewer.sectionPlane.distanceToPoint(hit.point) < -0.005) {
          continue;
        }
      }
      validHits.push(hit);
    }

    // Check for Section Cut Circle Snap (or inside cut circle cap) if section is active and not in 'planes' mode
    if (this.mode !== 'planes' && this.viewer.sectionActive && this.viewer.sectionPlane && typeof this.viewer.getSectionCutCircles === 'function') {
      const cutCircles = this.viewer.getSectionCutCircles();
      if (cutCircles && cutCircles.length > 0) {
        const hitPlanePt = new THREE.Vector3();
        if (this.raycaster.ray.intersectPlane(this.viewer.sectionPlane, hitPlanePt)) {
          const toHit = hitPlanePt.clone().sub(this.raycaster.ray.origin);
          if (toHit.dot(this.raycaster.ray.direction) > 0) {
            const cutDist = toHit.length();
            const firstHitDist = validHits.length > 0 ? validHits[0].distance : Infinity;
            if (firstHitDist >= cutDist - 1.0) {
              const threshold = this.getSnapThreshold(hitPlanePt);
              const isRadiusMode = (this.mode === 'radius');
              const hitMesh = validHits.length > 0 ? validHits[0].object : null;

              let bestCirc = null;
              let bestScore = Infinity;
              let bestIsNearRim = false;
              let bestRimPt = null;

              for (let c = 0; c < cutCircles.length; c++) {
                const circ = cutCircles[c];
                const distToCenter = hitPlanePt.distanceTo(circ.center);
                const distToRim = Math.abs(distToCenter - circ.radius);
                const isNearCircumference = distToRim <= threshold * 1.5;
                const isInside = distToCenter <= (circ.radius + 1e-4);
                const isMeshMatch = (hitMesh && circ.mesh === hitMesh);

                if (isNearCircumference) {
                  // User is aiming at a circular rim / edge
                  // Primary metric: distance to rim (closer rim wins)
                  // If rims are almost identical (e.g. tight clearance), matching the hit mesh gives tie-break bonus
                  const meshBonus = isMeshMatch ? -0.15 * threshold : 0;
                  const score = distToRim + meshBonus;
                  if (bestCirc === null || !bestIsNearRim || score < bestScore) {
                    bestCirc = circ;
                    bestScore = score;
                    bestIsNearRim = true;
                    const radVec = hitPlanePt.clone().sub(circ.center);
                    const radLen = radVec.length();
                    bestRimPt = radLen > 1e-4
                      ? circ.center.clone().addScaledVector(radVec.normalize(), circ.radius)
                      : circ.center.clone().addScaledVector(circ.U, circ.radius);
                  }
                } else if (isRadiusMode && !bestIsNearRim) {
                  // User is hovering inside circular disk in radius mode
                  if (isInside) {
                    // When hovering inside concentric disks (e.g. pin inside hole),
                    // the cursor is over the innermost enclosing disk (the pin!).
                    // Mesh match confirms the exact part under the ray.
                    const score = (isMeshMatch ? 0 : 100000) + circ.radius;
                    if (bestCirc === null || score < bestScore) {
                      bestCirc = circ;
                      bestScore = score;
                      bestIsNearRim = false;
                    }
                  } else if (distToCenter <= circ.radius + threshold * 0.75) {
                    const score = 200000 + distToRim;
                    if (bestCirc === null || score < bestScore) {
                      bestCirc = circ;
                      bestScore = score;
                      bestIsNearRim = false;
                    }
                  }
                }
              }

              if (bestCirc) {
                return {
                  type: 'circle',
                  point: bestIsNearRim && bestRimPt ? bestRimPt : bestCirc.center.clone(),
                  normal: bestCirc.axis.clone(),
                  cutCircle: bestCirc,
                  cylData: bestCirc,
                  edgeData: bestCirc.pathEdges && bestCirc.pathEdges.length > 0 ? bestCirc.pathEdges[0] : null,
                  rawHit: { object: bestCirc.mesh, point: hitPlanePt.clone(), faceIndex: 0 },
                  isCutCircle: true
                };
              }
            }
          }
        }
      }
    }

    // Check for Section Cut Edge Snap if section is active and not in 'planes' mode
    if (this.mode !== 'planes' && this.viewer.sectionActive && this.viewer.sectionPlane && typeof this.viewer.getSectionCutEdges === 'function') {
      const cutEdges = this.viewer.getSectionCutEdges();
      if (cutEdges && cutEdges.length > 0) {
        let bestCutEdge = null;
        let minCutDistSq = Infinity;
        let bestCutPtSeg = null;
        const ptRay = new THREE.Vector3();
        const ptSeg = new THREE.Vector3();

        for (let i = 0; i < cutEdges.length; i++) {
          const edge = cutEdges[i];
          const dSq = this.raycaster.ray.distanceSqToSegment(edge.p1, edge.p2, ptRay, ptSeg);
          if (ptRay.clone().sub(this.raycaster.ray.origin).dot(this.raycaster.ray.direction) > 0) {
            const threshold = this.getSnapThreshold(ptSeg);
            if (dSq <= threshold * threshold && dSq < minCutDistSq) {
              minCutDistSq = dSq;
              bestCutEdge = edge;
              bestCutPtSeg = ptSeg.clone();
            }
          }
        }

        if (bestCutEdge) {
          const cutDist = this.raycaster.ray.origin.distanceTo(bestCutPtSeg);
          const firstHitDist = validHits.length > 0 ? validHits[0].distance : Infinity;
          const isOccluded = firstHitDist < cutDist - 1.0;
          if (!isOccluded) {
            let snapType = 'edge';
            let snappedPoint = bestCutPtSeg.clone();
            const threshold = this.getSnapThreshold(bestCutPtSeg);

            if (bestCutEdge.cutCircle) {
              return {
                type: 'circle',
                point: snappedPoint,
                normal: this.viewer.sectionPlane.normal.clone(),
                cutCircle: bestCutEdge.cutCircle,
                cylData: bestCutEdge.cutCircle,
                edgeData: bestCutEdge,
                rawHit: { object: bestCutEdge.mesh, point: bestCutPtSeg, faceIndex: 0 },
                isCutCircle: true,
                isCutEdge: true
              };
            }

            if (this.mode === 'distance' || this.mode === 'smart') {
              const d1 = bestCutPtSeg.distanceTo(bestCutEdge.p1);
              const d2 = bestCutPtSeg.distanceTo(bestCutEdge.p2);
              if (Math.min(d1, d2) < threshold * 0.7) {
                snapType = 'vertex';
                snappedPoint = d1 < d2 ? bestCutEdge.p1.clone() : bestCutEdge.p2.clone();
              }
            }

            return {
              type: snapType,
              point: snappedPoint,
              normal: this.viewer.sectionPlane.normal.clone(),
              edgeData: bestCutEdge,
              rawHit: { object: bestCutEdge.mesh, point: bestCutPtSeg, faceIndex: 0 },
              isCutEdge: true
            };
          }
        }
      }
    }

    if (validHits.length === 0) return null;
    const validHit = validHits[0];
    const mesh = validHit.object;
    const hitPoint = validHit.point;
    const face = validHit.face;

    // 1. Calculate true geometric world normal of the hit triangle
    let worldNormal = new THREE.Vector3(0, 0, 1);
    if (face && mesh.geometry && mesh.geometry.attributes.position) {
      const pos = mesh.geometry.attributes.position;
      const vA = new THREE.Vector3().fromBufferAttribute(pos, face.a).applyMatrix4(mesh.matrixWorld);
      const vB = new THREE.Vector3().fromBufferAttribute(pos, face.b).applyMatrix4(mesh.matrixWorld);
      const vC = new THREE.Vector3().fromBufferAttribute(pos, face.c).applyMatrix4(mesh.matrixWorld);

      const edge1 = new THREE.Vector3().subVectors(vB, vA);
      const edge2 = new THREE.Vector3().subVectors(vC, vA);
      worldNormal = new THREE.Vector3().crossVectors(edge1, edge2).normalize();

      // Ensure normal points outward toward camera ray direction
      if (this.raycaster.ray.direction.dot(worldNormal) > 0) {
        worldNormal.negate();
      }
    }

    let snapType = 'face';
    let snappedPoint = hitPoint.clone();

    // In 'planes' mode, maintain face selection without snapping to edges/vertices
    if (this.mode !== 'planes' && face && mesh.geometry && mesh.geometry.attributes.position) {
      const pos = mesh.geometry.attributes.position;
      const vA = new THREE.Vector3().fromBufferAttribute(pos, face.a).applyMatrix4(mesh.matrixWorld);
      const vB = new THREE.Vector3().fromBufferAttribute(pos, face.b).applyMatrix4(mesh.matrixWorld);
      const vC = new THREE.Vector3().fromBufferAttribute(pos, face.c).applyMatrix4(mesh.matrixWorld);

      const dA = hitPoint.distanceTo(vA);
      const dB = hitPoint.distanceTo(vB);
      const dC = hitPoint.distanceTo(vC);
      const minVertexD = Math.min(dA, dB, dC);

      const snapThreshold = this.getSnapThreshold(hitPoint);

      if (this.mode === 'smart') {
        const vData = detectCADVertex(mesh, validHit.faceIndex, hitPoint, snapThreshold);
        if (vData) {
          snapType = 'vertex';
          snappedPoint = vData.point.clone();
        }
      } else if (minVertexD < snapThreshold * 0.6) {
        snapType = 'vertex';
        snappedPoint = (dA === minVertexD ? vA : (dB === minVertexD ? vB : vC)).clone();
      } else {
        const pSegAB = new THREE.Vector3();
        const pSegBC = new THREE.Vector3();
        const pSegCA = new THREE.Vector3();
        const dAB = distancePointToSegment(hitPoint, vA, vB, pSegAB);
        const dBC = distancePointToSegment(hitPoint, vB, vC, pSegBC);
        const dCA = distancePointToSegment(hitPoint, vC, vA, pSegCA);
        const minEdgeD = Math.min(dAB, dBC, dCA);

        if (minEdgeD < snapThreshold) {
          snapType = 'edge';
          if (minEdgeD === dAB) {
            snappedPoint = pSegAB.clone();
          } else if (minEdgeD === dBC) {
            snappedPoint = pSegBC.clone();
          } else {
            snappedPoint = pSegCA.clone();
          }
        }
      }
    }

    return {
      type: snapType,
      point: snappedPoint,
      normal: worldNormal,
      mesh,
      rawHit: validHit
    };
  }

  /**
   * Main selection dispatcher
   */
  processSelection(snap) {
    // If a measurement was already complete, automatically commit it to persistent dimensions so it stays visible!
    if (this.secondSelection || (this.mode !== 'radius' && this.currentMeasurement && !this.firstSelection) || (this.mode === 'radius' && this.currentMeasurement && this.secondSelection)) {
      this.commitCurrentMeasurement();
    }

    if (this.mode === 'planes') {
      this.processPlanesSelection(snap);
    } else if (this.mode === 'lines') {
      this.processLinesSelection(snap);
    } else if (this.mode === 'radius') {
      this.processRadiusSelection(snap);
    } else if (this.mode === 'smart') {
      this.processSmartSelection(snap);
    } else {
      this.processDistanceSelection(snap);
    }
  }

  /**
   * Process Straight Line / Edge selection (straight CAD edges)
   */
  processLinesSelection(snap) {
    let edgeData = snap.edgeData || null;
    if (!edgeData && snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined) {
      edgeData = detectCADStraightEdge(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction, 50.0);
    }

    if (!edgeData) {
      this.statusPrompt = 'No straight edge detected near the cursor. Click on a model edge or boundary.';
      this.emitUpdate();
      return;
    }

    snap.edgeData = edgeData;
    snap.type = 'edge';
    snap.point = edgeData.midpoint.clone();

    if (!this.firstSelection) {
      this.firstSelection = snap;
      this.clearHoverFace();
      this.selectionGroup.add(this.renderCADEdgeHighlight(edgeData, COLOR_ITEM1, false, '1'));
      this.computeSingleEdgeMeasurement(edgeData);
    } else {
      const firstEdge = this.firstSelection.edgeData;
      if (
        firstEdge &&
        firstEdge.p1.distanceTo(edgeData.p1) < 0.1 &&
        firstEdge.p2.distanceTo(edgeData.p2) < 0.1
      ) {
        this.log('Clicked on the same edge as Edge 1. Ignored.');
        return;
      }

      this.secondSelection = snap;
      this.clearHoverFace();
      this.selectionGroup.add(this.renderCADEdgeHighlight(edgeData, COLOR_ITEM2, false, '2'));
      this.computeLinesMeasurement(firstEdge, edgeData);
    }
  }

  /**
   * Process Planar Faces selection and perpendicular/angle calculation
   */
  processPlanesSelection(snap) {
    if (!this.firstSelection) {
      // Step 1: Select Face 1
      const faceData = snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined
        ? extractCADPlanarFace(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction)
        : null;

      snap.faceData = faceData;
      if (faceData) {
        snap.normal = faceData.normal;
      }
      this.firstSelection = snap;

      this.clearHoverFace();
      if (faceData) {
        this.selectionGroup.add(this.renderCADFaceHighlight(faceData, COLOR_ITEM1, false, '1'));
      } else {
        this.renderPlaneHighlight(snap.point, snap.normal, COLOR_ITEM1, '1');
      }

      this.statusPrompt = `Face 1 locked at (${snap.point.x.toFixed(1)}, ${snap.point.y.toFixed(1)}, ${snap.point.z.toFixed(1)}). Now click on the second planar face...`;
      this.log('Face 1 locked with exact CAD face geometry:', !!faceData);
      this.emitUpdate();
    } else {
      // Step 2: Select Face 2
      const dist = this.firstSelection.point.distanceTo(snap.point);
      if (dist < 0.1) {
        this.log('Clicked on the same point as Face 1 (< 0.1mm). Ignored.');
        return;
      }

      const faceData = snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined
        ? extractCADPlanarFace(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction)
        : null;

      snap.faceData = faceData;
      if (faceData) {
        snap.normal = faceData.normal;
      }
      this.secondSelection = snap;

      this.clearHoverFace();
      if (faceData) {
        this.selectionGroup.add(this.renderCADFaceHighlight(faceData, COLOR_ITEM2, false, '2'));
      } else {
        this.renderPlaneHighlight(snap.point, snap.normal, COLOR_ITEM2, '2');
      }

      this.log('Face 2 locked with exact CAD face geometry:', !!faceData);
      this.computePlanesMeasurement(this.firstSelection, this.secondSelection);
    }
  }

  /**
   * Process Radius / Cylinder / Hole selection (Bambu Studio / OrcaSlicer style)
   */
  processRadiusSelection(snap) {
    // 1. Try automatic CAD cylinder / hole / cut circle detection
    let cylData = snap.cutCircle || (snap.edgeData && snap.edgeData.cutCircle) || snap.cylData || null;
    if (!cylData && snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined) {
      cylData = detectCADCylinderOrCircle(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction);
    }

    if (cylData) {
      this.arcPoints = [];

      if (!this.firstSelection) {
        // Step 1: Select Cylinder 1
        snap.cylData = cylData;
        this.firstSelection = snap;

        this.clearHoverFace();
        this.selectionGroup.add(this.renderCylinderHighlight(cylData, COLOR_ITEM1, false, '1'));

        // Display immediate single cylinder measurement!
        this.computeSingleCylinderMeasurement(cylData);
      } else {
        // Step 2: Select Cylinder 2
        if (
          this.firstSelection.cylData &&
          (
            this.firstSelection.cylData === cylData ||
            (
              this.firstSelection.cylData.mesh === (snap.rawHit && snap.rawHit.object) &&
              this.firstSelection.cylData.triangleIndicesSet &&
              this.firstSelection.cylData.triangleIndicesSet.has(snap.rawHit && snap.rawHit.faceIndex)
            )
          )
        ) {
          this.log('Clicked on the same cylinder as Cylinder 1. Ignored.');
          return;
        }

        snap.cylData = cylData;
        this.secondSelection = snap;

        this.clearHoverFace();
        this.selectionGroup.add(this.renderCylinderHighlight(cylData, COLOR_ITEM2, false, '2'));

        this.computeCylindersMeasurement(this.firstSelection.cylData, cylData);
      }
    } else {
      // 2. Fallback: 3-Point Arc / Circle measurement
      this.arcPoints.push(snap.point.clone());

      if (this.arcPoints.length === 1) {
        this.renderPointMarker(snap.point, COLOR_ITEM1, 'A');
        this.statusPrompt = 'Point 1/3 set. Click on the 2nd point of the arc or circumference...';
        this.emitUpdate();
      } else if (this.arcPoints.length === 2) {
        this.renderPointMarker(snap.point, COLOR_ITEM1, 'B');
        this.statusPrompt = 'Point 2/3 set. Click on the 3rd point to calculate radius...';
        this.emitUpdate();
      } else if (this.arcPoints.length >= 3) {
        const [A, B, C] = this.arcPoints;
        const circleData = circumcenter3D(A, B, C);

        if (circleData && circleData.radius > 0.05) {
          this.secondSelection = snap;
          this.renderPointMarker(snap.point, COLOR_ITEM2, 'C');
          this.render3PointCircleVisual(circleData, A, B, C);

          this.currentMeasurement = {
            type: 'arc_3point',
            title: '3-Point Circle (Arc)',
            distance: circleData.diameter,
            unit: 'mm',
            primaryValue: `Ø ${circleData.diameter.toFixed(2)} mm`,
            secondaryValue: `Radius: ${circleData.radius.toFixed(2)} mm`,
            targetMeshes: [snap.mesh || (snap.rawHit && snap.rawHit.object)].filter(Boolean),
            targetPoints: [A, B, C].filter(Boolean),
            details: [
              { label: 'Diameter (Ø)', value: `Ø ${circleData.diameter.toFixed(2)} mm` },
              { label: 'Radius (R)', value: `${circleData.radius.toFixed(2)} mm` },
              { label: '3D Center', value: `(${circleData.center.x.toFixed(1)}, ${circleData.center.y.toFixed(1)}, ${circleData.center.z.toFixed(1)})` },
              { label: 'Plane Normal', value: `[${circleData.normal.x.toFixed(2)}, ${circleData.normal.y.toFixed(2)}, ${circleData.normal.z.toFixed(2)}]` },
              { label: 'Point 1', value: `(${A.x.toFixed(1)}, ${A.y.toFixed(1)}, ${A.z.toFixed(1)})` },
              { label: 'Point 2', value: `(${B.x.toFixed(1)}, ${B.y.toFixed(1)}, ${B.z.toFixed(1)})` },
              { label: 'Point 3', value: `(${C.x.toFixed(1)}, ${C.y.toFixed(1)}, ${C.z.toFixed(1)})` }
            ]
          };

          this.statusPrompt = `Circle computed: Ø ${circleData.diameter.toFixed(2)} mm (R: ${circleData.radius.toFixed(2)} mm). Click again for another measurement.`;
          this.emitUpdate();
        } else {
          this.statusPrompt = 'Collinear or invalid points. Please click again.';
          this.arcPoints = [];
          this.emitUpdate();
        }
      }
    }
  }

  /**
   * Computes Center-to-Center Distance, Axial Perpendicular Distance, Wall Clearance,
   * and Axis Angle between two detected cylinders
   */
  computeCylindersMeasurement(cyl1, cyl2) {
    const closest = computeClosestPointsBetweenLines(cyl1.center, cyl1.axis, cyl2.center, cyl2.axis);
    const isParallel = closest.isParallel || closest.angleDeg < 5.0;

    let C1, C2;
    if (isParallel) {
      // For parallel cylinders, pair corresponding reference points (e.g. top opening to top opening)
      if (cyl1.topCenter && cyl2.topCenter) {
        C1 = cyl1.topCenter;
        C2 = cyl2.topCenter;
      } else {
        C1 = cyl1.center;
        C2 = cyl2.center;
      }
    } else {
      C1 = cyl1.center;
      C2 = cyl2.center;
    }

    const directDist = C1.distanceTo(C2);
    const deltaX = Math.abs(C2.x - C1.x);
    const deltaY = Math.abs(C2.y - C1.y);
    const deltaZ = Math.abs(C2.z - C1.z);

    const r1 = cyl1.radius;
    const r2 = cyl2.radius;
    const deltaDia = Math.abs(cyl1.diameter - cyl2.diameter);
    const axisDist = isParallel ? closest.distance : directDist;

    // Check if one cylinder is nested/concentric inside the other (e.g. pin inside hole)
    const isNested = isParallel && (axisDist < Math.max(r1, r2));
    const isConcentric = isParallel && (axisDist < 0.15);
    const radialClearance = Math.abs(r1 - r2) - axisDist;

    // Wall clearance: distance between closest cylinder surfaces
    const wallClearance = isNested ? Math.max(0, radialClearance) : Math.max(0, axisDist - r1 - r2);
    const primaryDist = isNested ? (isConcentric ? Math.max(0, radialClearance) : axisDist) : (isParallel ? closest.distance : directDist);

    const fitType = isNested
      ? (r1 < r2 ? 'Body 1 (Inner Shaft/Pin) in Body 2 (Outer Bore/Hole)' : 'Body 2 (Inner Shaft/Pin) in Body 1 (Outer Bore/Hole)')
      : 'Separate Cylinders (Side by side)';

    const measurement = {
      type: isConcentric ? 'cylinders_concentric' : (isNested ? 'cylinders_nested' : 'cylinders_distance'),
      title: isConcentric ? 'Concentric Cylindrical Fit (Coincident Axes)' : (isNested ? 'Cylindrical Fit with Eccentricity' : 'Distance between Cylinders / Bores'),
      distance: primaryDist,
      unit: 'mm',
      primaryValue: isNested
        ? (isConcentric ? `Radial clearance: ${radialClearance.toFixed(2)} mm (ΔØ ${deltaDia.toFixed(2)} mm)` : `Min clearance: ${Math.max(0, radialClearance).toFixed(2)} mm (Axes: ${axisDist.toFixed(2)} mm)`)
        : `${primaryDist.toFixed(2)} mm (Centers)`,
      secondaryValue: isNested
        ? `Ø1: ${cyl1.diameter.toFixed(2)} mm | Ø2: ${cyl2.diameter.toFixed(2)} mm | ${isConcentric ? 'Concentric axes (0.00 mm)' : `Eccentricity: ${axisDist.toFixed(2)} mm`}`
        : `Min wall: ${wallClearance.toFixed(2)} mm | Axes ${isParallel ? 'Parallel (0.0°)' : `${closest.angleDeg.toFixed(1)}°`}`,
      targetMeshes: [cyl1.mesh, cyl2.mesh].filter(Boolean),
      targetPoints: [C1, C2].filter(Boolean),
      targetCylinders: [cyl1, cyl2],
      cyl1,
      cyl2,
      details: [
        { label: 'Relationship / Fit', value: isConcentric ? 'Concentric (Coincident axes 0.0°)' : (isNested ? 'Fit with Eccentricity' : (isParallel ? 'Parallel' : `Angle: ${closest.angleDeg.toFixed(1)}°`)) },
        { label: 'Radial Clearance / Play', value: isNested ? `${Math.max(0, radialClearance).toFixed(2)} mm (per side)` : `${wallClearance.toFixed(2)} mm (between walls)` },
        { label: 'Diameter Difference (ΔØ)', value: `Ø ${deltaDia.toFixed(2)} mm` },
        { label: 'Axis Distance (Eccentricity)', value: `${axisDist.toFixed(2)} mm` },
        { label: 'Fit Type', value: fitType },
        { label: cyl1.label || 'Cylinder 1', value: `Ø ${cyl1.diameter.toFixed(2)} mm (R: ${cyl1.radius.toFixed(2)} mm)` },
        { label: cyl2.label || 'Cylinder 2', value: `Ø ${cyl2.diameter.toFixed(2)} mm (R: ${cyl2.radius.toFixed(2)} mm)` },
        { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
        { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
        { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
        { label: 'Center 1', value: formatVec3(C1) },
        { label: 'Center 2', value: formatVec3(C2) }
      ]
    };

    this.currentMeasurement = measurement;
    this.statusPrompt = isNested
      ? `Cylindrical fit detected: Radial clearance ${radialClearance.toFixed(2)} mm (ΔØ ${deltaDia.toFixed(2)} mm). Click again for another measurement.`
      : `Center-to-center distance: ${primaryDist.toFixed(2)} mm. Click again for another measurement.`;
    this.renderCylinderDimensionVisual(cyl1, cyl2, closest, C1, C2);
    this.emitUpdate();
  }

  /**
   * Smart mode selection:
   * Seamlessly detects and combines:
   * - Points / Vertices (CAD corners, endpoints, cut vertices)
   * - Cylinders / Holes / Circular Rims
   * - Straight Lines / Edges (CAD crease boundaries, cut edges)
   * - Planar Faces
   * Supports all 10 pairwise combinations with CAD dimensions and full measurement details.
   */
  processSmartSelection(snap) {
    let selectedItem = null;

    // 1. Check if clicked on a CAD Vertex / Corner
    if (snap.type === 'vertex') {
      selectedItem = {
        kind: 'vertex',
        point: snap.point.clone()
      };
    }

    // 1.5 Check Cut Circle (or circle edge)
    const cutCirc = snap.cutCircle || (snap.edgeData && snap.edgeData.cutCircle);
    if (!selectedItem && cutCirc) {
      selectedItem = {
        kind: 'cylinder',
        cylData: cutCirc,
        point: (cutCirc.topCenter || cutCirc.rimCenter || cutCirc.center).clone()
      };
    }

    // 2. Check Cylinder / Hole / Circle
    if (!selectedItem && snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined) {
      const cylData = detectCADCylinderOrCircle(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction);
      if (cylData) {
        selectedItem = {
          kind: 'cylinder',
          cylData,
          point: (cylData.topCenter || cylData.rimCenter || cylData.center).clone()
        };
      }
    }

    // 3. Check Straight CAD Edge (or Section Cut Edge)
    if (!selectedItem) {
      let edgeData = snap.edgeData || null;
      if (!edgeData && snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined) {
        const snapThreshold = this.getSnapThreshold(snap.point);
        edgeData = detectCADStraightEdge(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction, snapThreshold);
      }
      if (edgeData) {
        selectedItem = {
          kind: 'edge',
          edgeData,
          point: edgeData.midpoint.clone()
        };
      }
    }

    // 4. Check Planar Face
    if (!selectedItem && snap.rawHit && snap.rawHit.object && snap.rawHit.faceIndex !== undefined) {
      const faceData = extractCADPlanarFace(snap.rawHit.object, snap.rawHit.faceIndex, snap.point, this.raycaster.ray.direction);
      if (faceData) {
        selectedItem = {
          kind: 'face',
          faceData,
          normal: faceData.normal.clone(),
          point: snap.point.clone()
        };
      }
    }

    // 5. Fallback: Freeform 3D point on surface
    if (!selectedItem) {
      selectedItem = {
        kind: 'vertex',
        point: snap.point.clone()
      };
    }

    // Handling Step 1 (first item selection)
    if (!this.firstSelection) {
      snap.type = selectedItem.kind;
      snap.point = selectedItem.point;
      if (selectedItem.cylData) snap.cylData = selectedItem.cylData;
      if (selectedItem.edgeData) snap.edgeData = selectedItem.edgeData;
      if (selectedItem.faceData) {
        snap.faceData = selectedItem.faceData;
        snap.normal = selectedItem.normal;
      }
      this.firstSelection = snap;
      this.clearHoverFace();

      if (selectedItem.kind === 'vertex') {
        this.renderPointMarker(snap.point, COLOR_ITEM1, '1');
        this.statusPrompt = `Point 1 locked at (${snap.point.x.toFixed(1)}, ${snap.point.y.toFixed(1)}, ${snap.point.z.toFixed(1)}). Now select the second element (point, edge, face, or hole)...`;
      } else if (selectedItem.kind === 'cylinder') {
        this.selectionGroup.add(this.renderCylinderHighlight(selectedItem.cylData, COLOR_ITEM1, false, '1'));
        this.computeSingleCylinderMeasurement(selectedItem.cylData);
      } else if (selectedItem.kind === 'edge') {
        this.selectionGroup.add(this.renderCADEdgeHighlight(selectedItem.edgeData, COLOR_ITEM1, false, '1'));
        this.computeSingleEdgeMeasurement(selectedItem.edgeData);
      } else if (selectedItem.kind === 'face') {
        this.selectionGroup.add(this.renderCADFaceHighlight(selectedItem.faceData, COLOR_ITEM1, false, '1'));
        this.statusPrompt = 'Face 1 locked. Click on the second face, edge, hole, or point...';
      }
      this.emitUpdate();
      return;
    }

    // Handling Step 2 (second item selection and measurement dispatch)
    const dist = this.firstSelection.point.distanceTo(selectedItem.point);
    if (selectedItem.kind === 'edge' && this.firstSelection.edgeData) {
      const e1 = this.firstSelection.edgeData;
      const e2 = selectedItem.edgeData;
      if (e1.p1.distanceTo(e2.p1) < 0.1 && e1.p2.distanceTo(e2.p2) < 0.1) return;
    } else if (selectedItem.kind === 'vertex' && this.firstSelection.type === 'vertex') {
      if (dist < 0.1) return;
    }

    snap.type = selectedItem.kind;
    snap.point = selectedItem.point;
    if (selectedItem.cylData) snap.cylData = selectedItem.cylData;
    if (selectedItem.edgeData) snap.edgeData = selectedItem.edgeData;
    if (selectedItem.faceData) {
      snap.faceData = selectedItem.faceData;
      snap.normal = selectedItem.normal;
    }
    this.secondSelection = snap;
    this.clearHoverFace();

    if (selectedItem.kind === 'vertex') {
      this.renderPointMarker(snap.point, COLOR_ITEM2, '2');
    } else if (selectedItem.kind === 'cylinder') {
      this.selectionGroup.add(this.renderCylinderHighlight(selectedItem.cylData, COLOR_ITEM2, false, '2'));
    } else if (selectedItem.kind === 'edge') {
      this.selectionGroup.add(this.renderCADEdgeHighlight(selectedItem.edgeData, COLOR_ITEM2, false, '2'));
    } else if (selectedItem.kind === 'face') {
      this.selectionGroup.add(this.renderCADFaceHighlight(selectedItem.faceData, COLOR_ITEM2, false, '2'));
    }

    const sel1 = this.firstSelection;
    const sel2 = this.secondSelection;

    // Dispatch all combinations
    if (sel1.cylData && sel2.cylData) {
      this.computeCylindersMeasurement(sel1.cylData, sel2.cylData);
    } else if (sel1.cylData && sel2.edgeData) {
      this.computeLineAndCylinderMeasurement(sel2.edgeData, sel1.cylData);
    } else if (sel1.edgeData && sel2.cylData) {
      this.computeLineAndCylinderMeasurement(sel1.edgeData, sel2.cylData);
    } else if (sel1.cylData && sel2.faceData) {
      this.computePlaneAndCylinderMeasurement(sel2.faceData, sel1.cylData);
    } else if (sel1.faceData && sel2.cylData) {
      this.computePlaneAndCylinderMeasurement(sel1.faceData, sel2.cylData);
    } else if (sel1.cylData && (sel2.type === 'vertex' || sel2.point)) {
      this.computePointAndCylinderMeasurement(sel2.point, sel1.cylData);
    } else if ((sel1.type === 'vertex' || sel1.point) && sel2.cylData) {
      this.computePointAndCylinderMeasurement(sel1.point, sel2.cylData);
    } else if (sel1.edgeData && sel2.edgeData) {
      this.computeLinesMeasurement(sel1.edgeData, sel2.edgeData);
    } else if (sel1.edgeData && sel2.faceData) {
      this.computeLineAndPlaneMeasurement(sel1.edgeData, sel2.faceData);
    } else if (sel1.faceData && sel2.edgeData) {
      this.computeLineAndPlaneMeasurement(sel2.edgeData, sel1.faceData);
    } else if (sel1.edgeData && (sel2.type === 'vertex' || sel2.point)) {
      this.computeLineAndPointMeasurement(sel1.edgeData, sel2.point);
    } else if ((sel1.type === 'vertex' || sel1.point) && sel2.edgeData) {
      this.computeLineAndPointMeasurement(sel2.edgeData, sel1.point);
    } else if (sel1.faceData && sel2.faceData) {
      this.computePlanesMeasurement(sel1, sel2);
    } else if (sel1.faceData && (sel2.type === 'vertex' || sel2.point)) {
      this.computePointAndPlaneMeasurement(sel2.point, sel1.faceData);
    } else if ((sel1.type === 'vertex' || sel1.point) && sel2.faceData) {
      this.computePointAndPlaneMeasurement(sel1.point, sel2.faceData);
    } else {
      this.computeDistanceMeasurement(sel1, sel2);
    }
  }

  /**
   * Process 3D Point to Point distance selection
   */
  processDistanceSelection(snap) {
    if (!this.firstSelection) {
      this.firstSelection = snap;
      this.renderPointMarker(snap.point, COLOR_ITEM1, '1');
      this.statusPrompt = `Point 1 locked at (${snap.point.x.toFixed(1)}, ${snap.point.y.toFixed(1)}, ${snap.point.z.toFixed(1)}). Now click on the second point...`;
      this.log('Point 1 locked at:', snap.point);
      this.emitUpdate();
    } else {
      const dist = this.firstSelection.point.distanceTo(snap.point);
      if (dist < 0.1) {
        this.log('Clicked on the same point as P1 (< 0.1mm). Ignored.');
        return;
      }

      this.secondSelection = snap;
      this.renderPointMarker(snap.point, COLOR_ITEM2, '2');
      this.log('Point 2 locked at:', snap.point, 'Distance:', dist);
      this.computeDistanceMeasurement(this.firstSelection, this.secondSelection);
    }
  }

  /**
   * Computes True Planar Distance (Perpendicular thickness) or Face Angle
   */
  computePlanesMeasurement(sel1, sel2) {
    const P1 = sel1.point;
    const n1 = sel1.normal;
    const P2 = sel2.point;
    const n2 = sel2.normal;

    const directDist = P1.distanceTo(P2);
    const deltaX = Math.abs(P2.x - P1.x);
    const deltaY = Math.abs(P2.y - P1.y);
    const deltaZ = Math.abs(P2.z - P1.z);

    // Collinearity check between face normals (|n1 · n2| ~ 1)
    const dot = Math.max(-1, Math.min(1, n1.dot(n2)));
    const absDot = Math.abs(dot);
    const isParallel = absDot >= 0.985; // Angle <= ~10° tolerance

    // Vector connecting P1 to P2
    const v12 = new THREE.Vector3().subVectors(P2, P1);
    // Exact perpendicular signed distance along Plane 1 normal
    const signedDist = v12.dot(n1);
    const perpDist = Math.abs(signedDist);

    // Angle calculation in degrees
    const acuteAngleDeg = (Math.acos(absDot) * 180) / Math.PI;

    let measurement = null;

    if (isParallel) {
      const isCoplanar = perpDist < 0.05;
      measurement = {
        type: 'planes',
        title: isCoplanar ? 'Coplanar Faces' : 'Distance between Parallel Planes',
        distance: perpDist,
        unit: 'mm',
        primaryValue: isCoplanar ? '0.00 mm (Coplanar)' : `${perpDist.toFixed(2)} mm`,
        secondaryValue: isCoplanar
          ? `In-plane distance: ${directDist.toFixed(2)} mm | Parallel (0.0°)`
          : `Direct 3D distance: ${directDist.toFixed(2)} mm | Parallel (0.0°)`,
        details: [
          { label: 'Thickness / Perpendicular Distance', value: `${perpDist.toFixed(2)} mm` },
          { label: 'Direct 3D Distance', value: `${directDist.toFixed(2)} mm` },
          { label: 'Geometric Relationship', value: isCoplanar ? 'Coplanar' : 'Parallel (0.0°)' },
          { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
          { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
          { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
          { label: 'Face 1 Normal', value: `[${n1.x.toFixed(2)}, ${n1.y.toFixed(2)}, ${n1.z.toFixed(2)}]` },
          { label: 'Face 2 Normal', value: `[${n2.x.toFixed(2)}, ${n2.y.toFixed(2)}, ${n2.z.toFixed(2)}]` },
          { label: 'Face 1 Point', value: formatVec3(P1) },
          { label: 'Face 2 Point', value: formatVec3(P2) }
        ]
      };
      this.statusPrompt = isCoplanar
        ? `Coplanar faces (0.00 mm). In-plane distance: ${directDist.toFixed(2)} mm. Click again for another measurement.`
        : `Perpendicular thickness: ${perpDist.toFixed(2)} mm. Click again for another measurement.`;
    } else {
      measurement = {
        type: 'planes_angle',
        title: 'Angle between Faces',
        distance: directDist,
        unit: '°',
        primaryValue: `${acuteAngleDeg.toFixed(1)}°`,
        secondaryValue: `3D distance between points: ${directDist.toFixed(2)} mm`,
        details: [
          { label: 'Acute Angle', value: `${acuteAngleDeg.toFixed(1)}°` },
          { label: 'Supplementary Angle', value: `${(180 - acuteAngleDeg).toFixed(1)}°` },
          { label: 'Direct 3D Distance', value: `${directDist.toFixed(2)} mm` },
          { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
          { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
          { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
          { label: 'Face 1 Normal', value: `[${n1.x.toFixed(2)}, ${n1.y.toFixed(2)}, ${n1.z.toFixed(2)}]` },
          { label: 'Face 2 Normal', value: `[${n2.x.toFixed(2)}, ${n2.y.toFixed(2)}, ${n2.z.toFixed(2)}]` },
          { label: 'Face 1 Point', value: formatVec3(P1) },
          { label: 'Face 2 Point', value: formatVec3(P2) }
        ]
      };
      this.statusPrompt = `Angle between faces: ${acuteAngleDeg.toFixed(1)}°. Click again for another measurement.`;
    }

    const targetMeshes = [
      sel1.mesh || (sel1.rawHit && sel1.rawHit.object) || (sel1.faceData && sel1.faceData.mesh),
      sel2.mesh || (sel2.rawHit && sel2.rawHit.object) || (sel2.faceData && sel2.faceData.mesh)
    ].filter(Boolean);
    const targetPoints = [P1, P2].filter(Boolean);
    const targetFaces = [sel1.faceData, sel2.faceData].filter(Boolean);
    if (measurement) {
      measurement.targetMeshes = targetMeshes;
      measurement.targetPoints = targetPoints;
      measurement.targetFaces = targetFaces;
      measurement.face1 = sel1.faceData;
      measurement.face2 = sel2.faceData;
      measurement.signedDist = signedDist;
      measurement.isParallel = isParallel;
      measurement.perpDist = perpDist;
      measurement.directDist = directDist;
      measurement.acuteAngleDeg = acuteAngleDeg;
      measurement.P1 = P1.clone();
      measurement.P2 = P2.clone();
      measurement.n1 = n1.clone();
      measurement.n2 = n2.clone();
    }

    this.currentMeasurement = measurement;
    this.renderPlanesDimensionVisual(P1, n1, P2, n2, isParallel, perpDist, directDist, acuteAngleDeg, signedDist, sel1.faceData, sel2.faceData);
    this.emitUpdate();
  }

  /**
   * Single cylinder/hole measurement details
   */
  computeSingleCylinderMeasurement(cylData) {
    const plane = (this.viewer && this.viewer.sectionActive) ? this.viewer.sectionPlane : null;
    const centerPoint = this.findVisibleCylinderAnchor(cylData, plane) || cylData.topCenter || cylData.rimCenter || cylData.center || cylData.hitPoint;
    const isArc = !!cylData.isArc;
    const spanText = (isArc && cylData.spanDeg) ? ` | Arc: ${cylData.spanDeg.toFixed(1)}°` : '';
    const arcBadgeText = `Ø ${cylData.diameter.toFixed(2)} mm (R: ${cylData.radius.toFixed(2)} mm)`;
    this.currentMeasurement = {
      type: 'cylinder_single',
      title: cylData.label || (isArc ? 'Cylindrical Arc' : 'Cylindrical Bore'),
      distance: cylData.diameter,
      unit: 'mm',
      primaryValue: arcBadgeText,
      secondaryValue: `Radius: ${cylData.radius.toFixed(2)} mm${spanText}${cylData.depth > 0.05 ? ` | Depth: ${cylData.depth.toFixed(2)} mm` : ''}`,
      targetMeshes: [cylData.mesh].filter(Boolean),
      targetPoints: centerPoint ? [centerPoint.clone()] : [],
      cylData: cylData,
      targetCylinders: [cylData],
      details: [
        { label: 'Diameter (Ø)', value: `Ø ${cylData.diameter.toFixed(2)} mm` },
        { label: 'Radius (R)', value: `${cylData.radius.toFixed(2)} mm` },
        ...(isArc && cylData.spanDeg ? [{ label: 'Arc Angle', value: `${cylData.spanDeg.toFixed(1)}°` }] : []),
        { label: 'Depth / Length', value: cylData.depth > 0.05 ? `${cylData.depth.toFixed(2)} mm` : '0.00 mm (Flat)' },
        { label: 'Geometric Type', value: cylData.isCutCircle ? 'Section Cut Circle' : (isArc ? 'Cylindrical Arc' : (cylData.isHole ? 'Inner Bore / Hole' : 'Outer Cylinder / Shaft')) },
        { label: '3D Center (Rim)', value: formatVec3(centerPoint) },
        { label: '3D Axis', value: `[${cylData.axis.x.toFixed(2)}, ${cylData.axis.y.toFixed(2)}, ${cylData.axis.z.toFixed(2)}]` },
        { label: 'Interpolated facets', value: `${cylData.trianglesCount} triangles` }
      ]
    };

    this.badges = [{
      id: 'measure-main',
      worldPos: centerPoint.clone(),
      text: arcBadgeText,
      targetCylinders: [cylData],
      screenX: 0,
      screenY: 0,
      visible: false
    }];

    this.statusPrompt = `${cylData.label} 1 locked (${arcBadgeText}). Click on another element to measure relationship...`;
    this.emitUpdate();
  }

  /**
   * Single straight edge / line measurement details
   */
  computeSingleEdgeMeasurement(edgeData) {
    const p1 = edgeData.p1;
    const p2 = edgeData.p2;
    const deltaX = Math.abs(p2.x - p1.x);
    const deltaY = Math.abs(p2.y - p1.y);
    const deltaZ = Math.abs(p2.z - p1.z);
    const dir = edgeData.direction;

    let orientationText = `Vector [${dir.x.toFixed(2)}, ${dir.y.toFixed(2)}, ${dir.z.toFixed(2)}]`;
    if (Math.abs(dir.x) > 0.998) orientationText = 'Parallel to X Axis';
    else if (Math.abs(dir.y) > 0.998) orientationText = 'Parallel to Y Axis';
    else if (Math.abs(dir.z) > 0.998) orientationText = 'Parallel to Z Axis';

    const isCut = !!edgeData.isCutEdge;

    this.currentMeasurement = {
      type: isCut ? 'edge_cut_single' : 'edge_single',
      title: isCut ? 'Section Cut Edge Length' : 'Edge / Line Length',
      distance: edgeData.length,
      unit: 'mm',
      primaryValue: `${edgeData.length.toFixed(2)} mm`,
      secondaryValue: `ΔX: ${deltaX.toFixed(1)} | ΔY: ${deltaY.toFixed(1)} | ΔZ: ${deltaZ.toFixed(1)} mm`,
      targetMeshes: [edgeData.mesh].filter(Boolean),
      targetPoints: [edgeData.p1, edgeData.p2].filter(Boolean),
      targetEdges: [edgeData],
      edgeData: edgeData,
      details: [
        { label: isCut ? 'Section Cut Edge Length' : 'Edge Length', value: `${edgeData.length.toFixed(2)} mm` },
        { label: 'Element Type', value: isCut ? 'Dynamic Cut Edge (Active Section)' : 'CAD Edge' },
        { label: 'Orientation', value: orientationText },
        { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
        { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
        { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
        { label: 'Start Point (P1)', value: formatVec3(p1) },
        { label: 'End Point (P2)', value: formatVec3(p2) },
        { label: 'Midpoint', value: formatVec3(edgeData.midpoint) },
        { label: 'Direction Vector', value: `[${dir.x.toFixed(3)}, ${dir.y.toFixed(3)}, ${dir.z.toFixed(3)}]` }
      ]
    };

    this.badges = [{
      id: 'measure-main',
      worldPos: edgeData.midpoint.clone(),
      text: `${edgeData.length.toFixed(2)} mm`,
      targetEdges: [edgeData],
      screenX: 0,
      screenY: 0,
      visible: false
    }];

    this.statusPrompt = isCut
      ? `Cut edge 1 locked (${edgeData.length.toFixed(2)} mm). Click on another edge to measure thickness or distance...`
      : `Edge 1 locked (${edgeData.length.toFixed(2)} mm). Click on a second edge, face, or point to measure...`;
    this.emitUpdate();
  }

  /**
   * Computes relationship between two CAD straight lines / edges:
   * Parallel distance or Angle & 3D minimum distance
   */
  computeLinesMeasurement(edge1, edge2) {
    const L1 = edge1.length;
    const L2 = edge2.length;
    const u1 = edge1.direction;
    const u2 = edge2.direction;

    const dot = Math.max(-1, Math.min(1, u1.dot(u2)));
    const absDot = Math.abs(dot);
    const isParallel = absDot >= 0.998; // Angle <= ~3.6°

    const deltaX = Math.abs(edge2.midpoint.x - edge1.midpoint.x);
    const deltaY = Math.abs(edge2.midpoint.y - edge1.midpoint.y);
    const deltaZ = Math.abs(edge2.midpoint.z - edge1.midpoint.z);

    if (isParallel) {
      const v = new THREE.Vector3().subVectors(edge1.midpoint, edge2.p1);
      const perpVec = v.clone().sub(u2.clone().multiplyScalar(v.dot(u2)));
      const perpDist = perpVec.length();
      const isCollinear = perpDist < 0.05;
      const bothCut = !!(edge1.isCutEdge && edge2.isCutEdge);
      const hasCut = !!(edge1.isCutEdge || edge2.isCutEdge);

      const segRes = closestPointsBetweenSegments(edge1.p1, edge1.p2, edge2.p1, edge2.p2);

      let title = isCollinear ? 'Collinear Edges' : 'Distance between Parallel Edges';
      if (bothCut) {
        title = isCollinear ? 'Collinear Cut Edges' : 'Thickness / Distance between Cut Edges';
      } else if (hasCut) {
        title = isCollinear ? 'Collinear Edges' : 'Distance between Edge and Section Cut';
      }

      this.currentMeasurement = {
        type: 'lines_parallel',
        title: title,
        distance: perpDist,
        unit: 'mm',
        primaryValue: isCollinear ? '0.00 mm (Collinear)' : `${perpDist.toFixed(2)} mm`,
        secondaryValue: isCollinear
          ? `Edges on the same line | Lengths: ${L1.toFixed(2)} mm and ${L2.toFixed(2)} mm`
          : `${bothCut ? 'Thickness / gap' : 'Perpendicular distance'}: ${perpDist.toFixed(2)} mm | Parallel (0.0°)`,
        targetMeshes: [edge1.mesh, edge2.mesh].filter(Boolean),
        targetPoints: [edge1.midpoint, edge2.midpoint].filter(Boolean),
        targetEdges: [edge1, edge2],
        edge1,
        edge2,
        details: [
          { label: bothCut ? 'Thickness / Perpendicular Distance' : 'Perpendicular Distance', value: `${perpDist.toFixed(2)} mm` },
          { label: 'Min Distance between Segments', value: `${segRes.dist.toFixed(2)} mm` },
          { label: 'Geometric Relationship', value: isCollinear ? 'Collinear (Same line)' : 'Parallel (0.0°)' },
          { label: edge1.isCutEdge ? 'Cut Edge 1 Length' : 'Edge 1 Length', value: `${L1.toFixed(2)} mm` },
          { label: edge2.isCutEdge ? 'Cut Edge 2 Length' : 'Edge 2 Length', value: `${L2.toFixed(2)} mm` },
          { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
          { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
          { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
          { label: 'Edge 1 Midpoint', value: formatVec3(edge1.midpoint) },
          { label: 'Edge 2 Midpoint', value: formatVec3(edge2.midpoint) }
        ]
      };

      this.statusPrompt = isCollinear
        ? 'Collinear edges (0.00 mm). Click again for another measurement.'
        : `${bothCut ? 'Thickness between cuts' : 'Distance between parallel edges'}: ${perpDist.toFixed(2)} mm. Click again for another measurement.`;

      this.renderLinesDimensionVisual(edge1, edge2, true, perpDist, segRes.dist, 0);
    } else {
      const angleRad = Math.acos(absDot);
      const angleDeg = (angleRad * 180.0) / Math.PI;

      const segRes = closestPointsBetweenSegments(edge1.p1, edge1.p2, edge2.p1, edge2.p2);
      const isIntersecting = segRes.dist < 0.1;

      this.currentMeasurement = {
        type: 'lines_angle',
        title: isIntersecting ? 'Angle between Intersecting Edges' : 'Angle and Distance between Edges',
        distance: angleDeg,
        unit: '°',
        primaryValue: `${angleDeg.toFixed(1)}°`,
        secondaryValue: isIntersecting
          ? `Direct 3D intersection | Lengths: ${L1.toFixed(2)} mm and ${L2.toFixed(2)} mm`
          : `Min distance between edges: ${segRes.dist.toFixed(2)} mm`,
        targetMeshes: [edge1.mesh, edge2.mesh].filter(Boolean),
        targetPoints: [edge1.midpoint, edge2.midpoint].filter(Boolean),
        targetEdges: [edge1, edge2],
        edge1,
        edge2,
        details: [
          { label: 'Angle between Edges', value: `${angleDeg.toFixed(1)}°` },
          { label: 'Supplementary Angle', value: `${(180 - angleDeg).toFixed(1)}°` },
          { label: 'Min 3D Distance', value: isIntersecting ? '0.00 mm (Touching)' : `${segRes.dist.toFixed(2)} mm` },
          { label: 'Edge 1 Length', value: `${L1.toFixed(2)} mm` },
          { label: 'Edge 2 Length', value: `${L2.toFixed(2)} mm` },
          { label: 'Closest Point Edge 1', value: formatVec3(segRes.pt1) },
          { label: 'Closest Point Edge 2', value: formatVec3(segRes.pt2) }
        ]
      };

      this.statusPrompt = isIntersecting
        ? `Angle between edges: ${angleDeg.toFixed(1)}°. Click again for another measurement.`
        : `Angle: ${angleDeg.toFixed(1)}° (Min distance: ${segRes.dist.toFixed(2)} mm). Click again for another measurement.`;

      this.renderLinesDimensionVisual(edge1, edge2, false, 0, segRes.dist, angleDeg);
    }

    this.emitUpdate();
  }

  /**
   * Computes relationship between a straight edge and a planar face:
   * Perpendicular distance if parallel, or angle with face plane
   */
  computeLineAndPlaneMeasurement(edgeData, faceData) {
    const P_face = faceData.hitPoint || faceData.point;
    const n = faceData.normal;
    const u = edgeData.direction;
    const dot = Math.abs(u.dot(n));

    const isParallelToFace = dot < 0.02; // angle with face plane < ~1.1 deg
    const deltaX = Math.abs(edgeData.midpoint.x - P_face.x);
    const deltaY = Math.abs(edgeData.midpoint.y - P_face.y);
    const deltaZ = Math.abs(edgeData.midpoint.z - P_face.z);

    if (isParallelToFace) {
      const v = new THREE.Vector3().subVectors(edgeData.midpoint, P_face);
      const perpDist = Math.abs(v.dot(n));
      const isCoplanar = perpDist < 0.05;

      this.currentMeasurement = {
        type: 'line_plane',
        title: isCoplanar ? 'Edge on Face (Coplanar)' : 'Distance between Edge and Parallel Face',
        distance: perpDist,
        unit: 'mm',
        primaryValue: isCoplanar ? '0.00 mm (Coplanar)' : `${perpDist.toFixed(2)} mm`,
        secondaryValue: `Edge length: ${edgeData.length.toFixed(2)} mm | Parallel to face (0.0°)`,
        targetMeshes: [edgeData.mesh, faceData.mesh].filter(Boolean),
        targetPoints: [edgeData.midpoint, P_face].filter(Boolean),
        targetEdges: [edgeData],
        targetFaces: [faceData],
        edgeData,
        faceData,
        details: [
          { label: 'Perpendicular Distance', value: `${perpDist.toFixed(2)} mm` },
          { label: 'Edge Length', value: `${edgeData.length.toFixed(2)} mm` },
          { label: 'Geometric Relationship', value: isCoplanar ? 'Edge contained in plane' : 'Parallel to face' },
          { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
          { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
          { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
          { label: 'Face Normal', value: `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]` },
          { label: 'Edge Midpoint', value: formatVec3(edgeData.midpoint) }
        ]
      };

      this.visualsGroup.clear();
      const group = new THREE.Group();
      const signedDist = v.dot(n);
      const projOnPlane = edgeData.midpoint.clone().sub(n.clone().multiplyScalar(signedDist));
      if (perpDist >= 0.05) {
        group.add(createThickLineMesh(edgeData.midpoint, projOnPlane, 0.5, this.getDimensionColor(), !this.xray, true));
      }
      this.visualsGroup.add(this.applySectionClipping(group));

      this.badges = [{
        id: 'measure-main',
        worldPos: edgeData.midpoint.clone().add(projOnPlane).multiplyScalar(0.5),
        text: `⟂ ${perpDist.toFixed(2)} mm`,
        targetEdges: [edgeData],
        targetFaces: [faceData],
        screenX: 0,
        screenY: 0,
        visible: false
      }];

      this.statusPrompt = `Perpendicular distance between edge and face: ${perpDist.toFixed(2)} mm. Click again for another measurement.`;
    } else {
      const angleRad = Math.asin(Math.min(1.0, dot));
      const angleDeg = (angleRad * 180.0) / Math.PI;

      this.currentMeasurement = {
        type: 'line_plane_angle',
        title: 'Angle between Edge and Face',
        distance: angleDeg,
        unit: '°',
        primaryValue: `${angleDeg.toFixed(1)}°`,
        secondaryValue: `Edge length: ${edgeData.length.toFixed(2)} mm`,
        targetMeshes: [edgeData.mesh, faceData.mesh].filter(Boolean),
        targetPoints: [edgeData.midpoint, P_face].filter(Boolean),
        targetEdges: [edgeData],
        targetFaces: [faceData],
        edgeData,
        faceData,
        details: [
          { label: 'Angle with Surface', value: `${angleDeg.toFixed(1)}°` },
          { label: 'Angle with Normal', value: `${(90 - angleDeg).toFixed(1)}°` },
          { label: 'Edge Length', value: `${edgeData.length.toFixed(2)} mm` },
          { label: 'Face Normal', value: `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]` },
          { label: 'Edge Midpoint', value: formatVec3(edgeData.midpoint) }
        ]
      };

      this.visualsGroup.clear();
      const mid = edgeData.midpoint;
      this.badges = [{
        id: 'measure-main',
        worldPos: mid.clone(),
        text: `∠ ${angleDeg.toFixed(1)}°`,
        targetEdges: [edgeData],
        targetFaces: [faceData],
        screenX: 0,
        screenY: 0,
        visible: false
      }];

      this.statusPrompt = `Angle between edge and face: ${angleDeg.toFixed(1)}°. Click again for another measurement.`;
    }

    this.emitUpdate();
  }

  /**
   * Distance from 3D Point to CAD straight edge
   */
  computeLineAndPointMeasurement(edgeData, point) {
    const proj = new THREE.Vector3();
    const dist = distancePointToSegment(point, edgeData.p1, edgeData.p2, proj);
    const deltaX = Math.abs(point.x - proj.x);
    const deltaY = Math.abs(point.y - proj.y);
    const deltaZ = Math.abs(point.z - proj.z);

    const ptMesh = (this.firstSelection?.mesh || this.secondSelection?.mesh);
    this.currentMeasurement = {
      type: 'line_point',
      title: 'Distance from Point to Edge',
      distance: dist,
      unit: 'mm',
      primaryValue: `${dist.toFixed(2)} mm`,
      secondaryValue: `Edge length: ${edgeData.length.toFixed(2)} mm`,
      targetMeshes: [edgeData.mesh, ptMesh].filter(Boolean),
      targetPoints: [edgeData.midpoint, point].filter(Boolean),
      targetEdges: [edgeData],
      edgeData: edgeData,
      details: [
        { label: 'Perpendicular Distance', value: `${dist.toFixed(2)} mm` },
        { label: 'Edge Length', value: `${edgeData.length.toFixed(2)} mm` },
        { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
        { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
        { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
        { label: 'Projected Point on Edge', value: formatVec3(proj) },
        { label: 'Selected Point', value: formatVec3(point) }
      ]
    };

    this.visualsGroup.clear();
    const group = new THREE.Group();
    if (dist >= 0.05) {
      group.add(createThickLineMesh(point, proj, 0.5, this.getDimensionColor(), !this.xray, true));
    }
    this.visualsGroup.add(this.applySectionClipping(group));

    const mid = new THREE.Vector3().addVectors(point, proj).multiplyScalar(0.5);
    this.badges = [{
      id: 'measure-main',
      worldPos: mid.clone(),
      text: `${dist.toFixed(2)} mm`,
      targetEdges: [edgeData],
      targetPoints: [point],
      screenX: 0,
      screenY: 0,
      visible: false
    }];

    this.statusPrompt = `Distance from point to edge: ${dist.toFixed(2)} mm. Click again for another measurement.`;
    this.emitUpdate();
  }

  /**
   * Relationship between straight edge and cylinder
   */
  computeLineAndCylinderMeasurement(edgeData, cylData) {
    const u = edgeData.direction;
    const a = cylData.axis;
    const dot = Math.abs(u.dot(a));
    const isParallel = dot > 0.998;

    const v = new THREE.Vector3().subVectors(edgeData.midpoint, cylData.center);
    const perpVec = v.clone().sub(a.clone().multiplyScalar(v.dot(a)));
    const axisDist = perpVec.length();
    const surfDist = Math.max(0, axisDist - cylData.radius);

    this.currentMeasurement = {
      type: 'line_cylinder',
      title: isParallel ? 'Distance between Edge and Parallel Cylinder' : 'Distance and Angle between Edge and Cylinder',
      distance: axisDist,
      unit: 'mm',
      primaryValue: `${axisDist.toFixed(2)} mm (to axis)`,
      secondaryValue: `Distance to wall: ${surfDist.toFixed(2)} mm | Ø ${cylData.diameter.toFixed(2)} mm`,
      targetMeshes: [edgeData.mesh, cylData.mesh].filter(Boolean),
      targetPoints: [edgeData.midpoint, cylData.center || cylData.topCenter].filter(Boolean),
      targetEdges: [edgeData],
      targetCylinders: [cylData],
      edgeData: edgeData,
      cylData: cylData,
      details: [
        { label: 'Distance to Cylinder Axis', value: `${axisDist.toFixed(2)} mm` },
        { label: 'Distance to Surface / Wall', value: `${surfDist.toFixed(2)} mm` },
        { label: 'Cylinder Diameter', value: `Ø ${cylData.diameter.toFixed(2)} mm` },
        { label: 'Edge Length', value: `${edgeData.length.toFixed(2)} mm` },
        { label: 'Axis Relationship', value: isParallel ? 'Parallel (0.0°)' : `${((Math.acos(Math.min(1.0, dot)) * 180) / Math.PI).toFixed(1)}°` }
      ]
    };

    this.visualsGroup.clear();
    const group = new THREE.Group();
    const projOnAxis = cylData.center.clone().addScaledVector(a, v.dot(a));
    if (axisDist >= 0.05) {
      group.add(createThickLineMesh(edgeData.midpoint, projOnAxis, 0.5, this.getDimensionColor(), !this.xray, true));
    }
    this.visualsGroup.add(this.applySectionClipping(group));

    const mid = new THREE.Vector3().addVectors(edgeData.midpoint, projOnAxis).multiplyScalar(0.5);
    this.badges = [{
      id: 'measure-main',
      worldPos: mid.clone(),
      text: `${axisDist.toFixed(2)} mm`,
      targetEdges: [edgeData],
      targetCylinders: [cylData],
      screenX: 0,
      screenY: 0,
      visible: false
    }];

    this.statusPrompt = `Distance between edge and cylinder: ${axisDist.toFixed(2)} mm. Click again for another measurement.`;
    this.emitUpdate();
  }

  /**
   * Computes relationship between a 3D Point and a Planar Face:
   * Perpendicular distance to the plane, direct distance to face center, projected point
   */
  computePointAndPlaneMeasurement(point, faceData) {
    const P_face = faceData.hitPoint || faceData.point || faceData.center;
    const n = faceData.normal;
    const v = new THREE.Vector3().subVectors(point, P_face);
    const signedDist = v.dot(n);
    const perpDist = Math.abs(signedDist);
    const projOnPlane = point.clone().sub(n.clone().multiplyScalar(signedDist));
    const directDist = point.distanceTo(P_face);
    const isCoplanar = perpDist < 0.05;

    const deltaX = Math.abs(point.x - projOnPlane.x);
    const deltaY = Math.abs(point.y - projOnPlane.y);
    const deltaZ = Math.abs(point.z - projOnPlane.z);

    const ptMesh = (this.firstSelection?.mesh || this.secondSelection?.mesh);
    this.currentMeasurement = {
      type: 'point_plane',
      title: isCoplanar ? 'Point on Plane (Coplanar)' : 'Distance from Point to Plane',
      distance: perpDist,
      unit: 'mm',
      primaryValue: isCoplanar ? '0.00 mm (Coplanar)' : `${perpDist.toFixed(2)} mm`,
      secondaryValue: isCoplanar ? 'Point is on face' : `Direct to center: ${directDist.toFixed(2)} mm`,
      targetMeshes: [faceData.mesh, ptMesh].filter(Boolean),
      targetPoints: [point, P_face].filter(Boolean),
      targetFaces: [faceData],
      faceData: faceData,
      details: [
        { label: 'Perpendicular Distance', value: `${perpDist.toFixed(2)} mm` },
        { label: 'Direct Distance to Center', value: `${directDist.toFixed(2)} mm` },
        { label: 'Geometric Relationship', value: isCoplanar ? 'Point contained in plane' : 'Point outside plane' },
        { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
        { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
        { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
        { label: 'Selected Point', value: formatVec3(point) },
        { label: 'Projected Point on Plane', value: formatVec3(projOnPlane) },
        { label: 'Face Normal', value: `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]` }
      ]
    };

    this.visualsGroup.clear();
    const group = new THREE.Group();
    if (perpDist >= 0.05) {
      group.add(createThickLineMesh(point, projOnPlane, 0.5, this.getDimensionColor(), !this.xray, true));
      const markerGeom = new THREE.SphereGeometry(0.5, 8, 8);
      const markerMat = new THREE.MeshBasicMaterial({ color: this.getDimensionColor(), depthTest: !this.xray });
      const landing = new THREE.Mesh(markerGeom, markerMat);
      landing.position.copy(projOnPlane);
      group.add(landing);
    }
    this.visualsGroup.add(this.applySectionClipping(group));

    const mid = perpDist >= 0.05
      ? new THREE.Vector3().addVectors(point, projOnPlane).multiplyScalar(0.5)
      : point.clone();

    this.badges = [{
      id: 'measure-main',
      worldPos: mid,
      text: isCoplanar ? '0.00 mm (Coplanar)' : `⟂ ${perpDist.toFixed(2)} mm`,
      targetFaces: [faceData],
      targetPoints: [point],
      screenX: 0,
      screenY: 0,
      visible: false
    }];

    this.statusPrompt = isCoplanar
      ? 'Point is on the plane. Click again for another measurement.'
      : `Perpendicular distance to plane: ${perpDist.toFixed(2)} mm. Click again for another measurement.`;
    this.emitUpdate();
  }

  /**
   * Computes relationship between a 3D Point and a Cylinder / Hole:
   * Perpendicular distance to axis, distance to cylinder wall (gap / clearance)
   */
  computePointAndCylinderMeasurement(point, cylData) {
    const A = cylData.axis;
    const C = cylData.center;
    const v = new THREE.Vector3().subVectors(point, C);
    const t = v.dot(A);
    const projOnAxis = C.clone().addScaledVector(A, t);
    const axisDist = point.distanceTo(projOnAxis);
    const surfDist = Math.max(0, Math.abs(axisDist - cylData.radius));
    const isInside = axisDist < cylData.radius;

    const deltaX = Math.abs(point.x - projOnAxis.x);
    const deltaY = Math.abs(point.y - projOnAxis.y);
    const deltaZ = Math.abs(point.z - projOnAxis.z);

    const ptMesh = (this.firstSelection?.mesh || this.secondSelection?.mesh);
    this.currentMeasurement = {
      type: 'point_cylinder',
      title: 'Distance from Point to Cylinder / Bore',
      distance: axisDist,
      unit: 'mm',
      primaryValue: `${axisDist.toFixed(2)} mm (to axis)`,
      secondaryValue: `To wall: ${surfDist.toFixed(2)} mm (${isInside ? 'Inside' : 'Outside'}) | Ø ${cylData.diameter.toFixed(2)} mm`,
      targetMeshes: [cylData.mesh, ptMesh].filter(Boolean),
      targetPoints: [point, cylData.center || cylData.topCenter].filter(Boolean),
      targetCylinders: [cylData],
      cylData: cylData,
      details: [
        { label: 'Perpendicular Distance to Axis', value: `${axisDist.toFixed(2)} mm` },
        { label: 'Distance to Surface / Wall', value: `${surfDist.toFixed(2)} mm` },
        { label: 'Relative Position', value: isInside ? 'Inside cylinder' : 'Outside cylinder' },
        { label: 'Cylinder Diameter', value: `Ø ${cylData.diameter.toFixed(2)} mm` },
        { label: 'Cylinder Radius', value: `${cylData.radius.toFixed(2)} mm` },
        { label: 'ΔX Component', value: `${deltaX.toFixed(2)} mm` },
        { label: 'ΔY Component', value: `${deltaY.toFixed(2)} mm` },
        { label: 'ΔZ Component', value: `${deltaZ.toFixed(2)} mm` },
        { label: 'Selected Point', value: formatVec3(point) },
        { label: 'Projected Point on Axis', value: formatVec3(projOnAxis) },
        { label: '3D Cylinder Center', value: formatVec3(C) }
      ]
    };

    this.visualsGroup.clear();
    const group = new THREE.Group();
    if (axisDist >= 0.05) {
      group.add(createThickLineMesh(point, projOnAxis, 0.5, this.getDimensionColor(), !this.xray, true));
      const axisMarkerGeom = new THREE.SphereGeometry(0.5, 8, 8);
      const axisMarkerMat = new THREE.MeshBasicMaterial({ color: this.getDimensionColor(), depthTest: !this.xray });
      const landing = new THREE.Mesh(axisMarkerGeom, axisMarkerMat);
      landing.position.copy(projOnAxis);
      group.add(landing);
    }
    this.visualsGroup.add(this.applySectionClipping(group));

    const mid = axisDist >= 0.05
      ? new THREE.Vector3().addVectors(point, projOnAxis).multiplyScalar(0.5)
      : point.clone();

    this.badges = [{
      id: 'measure-main',
      worldPos: mid,
      text: `${axisDist.toFixed(2)} mm`,
      targetCylinders: [cylData],
      targetPoints: [point],
      screenX: 0,
      screenY: 0,
      visible: false
    }];

    this.statusPrompt = `Point to axis distance: ${axisDist.toFixed(2)} mm (wall: ${surfDist.toFixed(2)} mm). Click again for another measurement.`;
    this.emitUpdate();
  }

  /**
   * Computes relationship between a Planar Face and a Cylinder:
   * Perpendicular distance if cylinder axis is parallel to face, or angle between axis and plane
   */
  computePlaneAndCylinderMeasurement(faceData, cylData) {
    const P_face = faceData.hitPoint || faceData.point || faceData.center;
    const n = faceData.normal;
    const a = cylData.axis;
    const dot = Math.abs(a.dot(n));
    const isParallelToFace = dot < 0.03; // Axis is perpendicular to plane normal -> axis is parallel to face

    if (isParallelToFace) {
      const v = new THREE.Vector3().subVectors(cylData.center, P_face);
      const signedDist = v.dot(n);
      const axisDist = Math.abs(signedDist);
      const wallDist = Math.max(0, axisDist - cylData.radius);
      const projOnPlane = cylData.center.clone().sub(n.clone().multiplyScalar(signedDist));

      this.currentMeasurement = {
        type: 'plane_cylinder_distance',
        title: 'Distance between Cylinder Axis and Parallel Face',
        distance: axisDist,
        unit: 'mm',
        primaryValue: `${axisDist.toFixed(2)} mm (to axis)`,
        secondaryValue: `Wall to face: ${wallDist.toFixed(2)} mm | Ø ${cylData.diameter.toFixed(2)} mm | Parallel axis (0.0°)`,
        targetMeshes: [faceData.mesh, cylData.mesh].filter(Boolean),
        targetPoints: [P_face, cylData.center || cylData.topCenter].filter(Boolean),
        targetFaces: [faceData],
        targetCylinders: [cylData],
        faceData: faceData,
        cylData: cylData,
        details: [
          { label: 'Axis to Face Distance', value: `${axisDist.toFixed(2)} mm` },
          { label: 'Min Thickness (Wall to Face)', value: `${wallDist.toFixed(2)} mm` },
          { label: 'Cylinder Diameter', value: `Ø ${cylData.diameter.toFixed(2)} mm` },
          { label: 'Cylinder Radius', value: `${cylData.radius.toFixed(2)} mm` },
          { label: 'Geometric Relationship', value: 'Cylinder axis parallel to face (0.0°)' },
          { label: 'Face Normal', value: `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]` },
          { label: 'Cylinder Axis', value: `[${a.x.toFixed(2)}, ${a.y.toFixed(2)}, ${a.z.toFixed(2)}]` },
          { label: 'Cylinder Center', value: formatVec3(cylData.center) }
        ]
      };

      this.visualsGroup.clear();
      const group = new THREE.Group();
      if (axisDist >= 0.05) {
        group.add(createThickLineMesh(cylData.center, projOnPlane, 0.5, this.getDimensionColor(), !this.xray, true));
      }
      this.visualsGroup.add(this.applySectionClipping(group));

      const mid = new THREE.Vector3().addVectors(cylData.center, projOnPlane).multiplyScalar(0.5);
      this.badges = [{
        id: 'measure-main',
        worldPos: mid,
        text: `⟂ ${axisDist.toFixed(2)} mm`,
        targetFaces: [faceData],
        targetCylinders: [cylData],
        screenX: 0,
        screenY: 0,
        visible: false
      }];

      this.statusPrompt = `Axis-face distance: ${axisDist.toFixed(2)} mm (wall: ${wallDist.toFixed(2)} mm). Click again for another measurement.`;
    } else {
      const elevationRad = Math.asin(Math.min(1.0, dot));
      const angleDeg = (elevationRad * 180.0) / Math.PI;
      const isPerp = Math.abs(angleDeg - 90.0) < 1.5;

      this.currentMeasurement = {
        type: 'plane_cylinder_angle',
        title: isPerp ? 'Cylinder Perpendicular to Face (90°)' : 'Angle between Cylinder and Face',
        distance: angleDeg,
        unit: '°',
        primaryValue: isPerp ? '90.0° (Perpendicular)' : `${angleDeg.toFixed(1)}°`,
        secondaryValue: `Ø ${cylData.diameter.toFixed(2)} mm | Angle with normal: ${(90 - angleDeg).toFixed(1)}°`,
        targetMeshes: [faceData.mesh, cylData.mesh].filter(Boolean),
        targetPoints: [P_face, cylData.center || cylData.topCenter].filter(Boolean),
        targetFaces: [faceData],
        targetCylinders: [cylData],
        faceData: faceData,
        cylData: cylData,
        details: [
          { label: 'Angle with Surface', value: `${angleDeg.toFixed(1)}°` },
          { label: 'Angle with Normal', value: `${(90 - angleDeg).toFixed(1)}°` },
          { label: 'Geometric Relationship', value: isPerp ? 'Axis perpendicular to face (through hole)' : 'Axis inclined relative to face' },
          { label: 'Cylinder Diameter', value: `Ø ${cylData.diameter.toFixed(2)} mm` },
          { label: 'Face Normal', value: `[${n.x.toFixed(2)}, ${n.y.toFixed(2)}, ${n.z.toFixed(2)}]` },
          { label: 'Cylinder Center', value: formatVec3(cylData.center) }
        ]
      };

      this.visualsGroup.clear();
      this.badges = [{
        id: 'measure-main',
        worldPos: cylData.center.clone(),
        text: `∠ ${angleDeg.toFixed(1)}°`,
        targetFaces: [faceData],
        targetCylinders: [cylData],
        screenX: 0,
        screenY: 0,
        visible: false
      }];

      this.statusPrompt = `Cylinder-face angle: ${angleDeg.toFixed(1)}°. Click again for another measurement.`;
    }

    this.emitUpdate();
  }

  /**
   * Visual 3D dimensions connecting two lines/edges
   */
  renderLinesDimensionVisual(edge1, edge2, isParallel, perpDist, minDist, angleDeg) {
    this.visualsGroup.clear();
    const group = new THREE.Group();

    if (isParallel) {
      const res = closestPointsBetweenSegments(edge1.p1, edge1.p2, edge2.p1, edge2.p2);
      let ptA = res.pt1;
      let ptB = res.pt2;

      const u2 = edge2.direction;
      const v = new THREE.Vector3().subVectors(edge1.midpoint, edge2.p1);
      const projOnLine2 = edge2.p1.clone().addScaledVector(u2, v.dot(u2));
      const t = u2.dot(new THREE.Vector3().subVectors(projOnLine2, edge2.p1)) / (edge2.length || 1);
      if (t >= 0 && t <= 1) {
        ptA = edge1.midpoint.clone();
        ptB = projOnLine2;
      }

      if (perpDist >= 0.05) {
        const dist = ptA.distanceTo(ptB);
        const mid = new THREE.Vector3().addVectors(ptA, ptB).multiplyScalar(0.5);
        const dimRod = createThickLineMesh(ptA, ptB, 1.0, this.getDimensionColor(), !this.xray, true);
        dimRod.userData.adaptive = {
          type: 'rod',
          worldPoint: mid,
          featureLength: dist,
          targetPixels: 1.8,
          maxRatio: 0.025,
          minWorld: 0.015,
          maxWorld: 1.2,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(dimRod);
        group.add(dimRod);

        const markerGeom = new THREE.SphereGeometry(1.0, 16, 16);
        const markerMat = new THREE.MeshBasicMaterial({ color: this.getDimensionColor(), depthTest: !this.xray });
        const mA = new THREE.Mesh(markerGeom, markerMat);
        mA.position.copy(ptA);
        mA.userData.isDimensionLine = true;
        mA.userData.adaptive = {
          type: 'sphere',
          worldPoint: ptA.clone(),
          featureLength: dist,
          targetPixels: 3.6,
          maxRatio: 0.075,
          minWorld: 0.03,
          maxWorld: 1.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(mA);
        group.add(mA);

        const mB = new THREE.Mesh(markerGeom, markerMat);
        mB.position.copy(ptB);
        mB.userData.isDimensionLine = true;
        mB.userData.adaptive = {
          type: 'sphere',
          worldPoint: ptB.clone(),
          featureLength: dist,
          targetPixels: 3.6,
          maxRatio: 0.075,
          minWorld: 0.03,
          maxWorld: 1.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(mB);
        group.add(mB);

        this.badges = [{
          id: 'measure-main',
          worldPos: mid.clone(),
          text: `⟂ ${perpDist.toFixed(2)} mm`,
          targetEdges: [edge1, edge2],
          screenX: 0,
          screenY: 0,
          visible: false
        }];
      } else {
        this.badges = [{
          id: 'measure-main',
          worldPos: edge1.midpoint.clone(),
          text: `Collinear (0.00 mm)`,
          targetEdges: [edge1, edge2],
          screenX: 0,
          screenY: 0,
          visible: false
        }];
      }
    } else {
      const res = closestPointsBetweenSegments(edge1.p1, edge1.p2, edge2.p1, edge2.p2);
      if (res.dist > 0.05) {
        const mid = new THREE.Vector3().addVectors(res.pt1, res.pt2).multiplyScalar(0.5);
        const dimRod = createThickLineMesh(res.pt1, res.pt2, 1.0, this.getDimensionColor(), !this.xray, true);
        dimRod.userData.adaptive = {
          type: 'rod',
          worldPoint: mid,
          featureLength: res.dist,
          targetPixels: 1.8,
          maxRatio: 0.025,
          minWorld: 0.015,
          maxWorld: 1.2,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(dimRod);
        group.add(dimRod);

        const markerGeom = new THREE.SphereGeometry(1.0, 16, 16);
        const markerMat = new THREE.MeshBasicMaterial({ color: this.getDimensionColor(), depthTest: !this.xray });
        const mA = new THREE.Mesh(markerGeom, markerMat);
        mA.position.copy(res.pt1);
        mA.userData.isDimensionLine = true;
        mA.userData.adaptive = {
          type: 'sphere',
          worldPoint: res.pt1.clone(),
          featureLength: res.dist,
          targetPixels: 3.6,
          maxRatio: 0.075,
          minWorld: 0.03,
          maxWorld: 1.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(mA);
        group.add(mA);

        const mB = new THREE.Mesh(markerGeom, markerMat);
        mB.position.copy(res.pt2);
        mB.userData.isDimensionLine = true;
        mB.userData.adaptive = {
          type: 'sphere',
          worldPoint: res.pt2.clone(),
          featureLength: res.dist,
          targetPixels: 3.6,
          maxRatio: 0.075,
          minWorld: 0.03,
          maxWorld: 1.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(mB);
        group.add(mB);
      }

      const mid = new THREE.Vector3().addVectors(res.pt1, res.pt2).multiplyScalar(0.5);
      this.badges = [{
        id: 'measure-main',
        worldPos: mid.clone(),
        text: `∠ ${angleDeg.toFixed(1)}°${res.dist > 0.1 ? ` | ${res.dist.toFixed(2)} mm` : ''}`,
        targetEdges: [edge1, edge2],
        screenX: 0,
        screenY: 0,
        visible: false
      }];
    }

    this.visualsGroup.add(this.applySectionClipping(group));
  }

  /**
   * Computes 3D Point-to-Point Distance and delta components
   */
  computeDistanceMeasurement(sel1, sel2) {
    const P1 = sel1.point;
    const P2 = sel2.point;
    const directDistance = P1.distanceTo(P2);
    const deltaX = Math.abs(P2.x - P1.x);
    const deltaY = Math.abs(P2.y - P1.y);
    const deltaZ = Math.abs(P2.z - P1.z);

    const targetMeshes = [
      sel1.mesh || (sel1.rawHit && sel1.rawHit.object),
      sel2.mesh || (sel2.rawHit && sel2.rawHit.object)
    ].filter(Boolean);
    const targetPoints = [P1, P2].filter(Boolean);

    const measurement = {
      type: 'distance',
      title: '3D Distance (Point to Point)',
      distance: directDistance,
      deltaX, deltaY, deltaZ,
      unit: 'mm',
      primaryValue: `${directDistance.toFixed(2)} mm`,
      secondaryValue: `ΔX: ${deltaX.toFixed(1)} | ΔY: ${deltaY.toFixed(1)} | ΔZ: ${deltaZ.toFixed(1)} mm`,
      targetMeshes,
      targetPoints,
      details: [
        { label: 'Total 3D Distance', value: `${directDistance.toFixed(2)} mm` },
        { label: 'ΔX Component (Width)', value: `${deltaX.toFixed(2)} mm` },
        { label: 'ΔY Component (Depth)', value: `${deltaY.toFixed(2)} mm` },
        { label: 'ΔZ Component (Height)', value: `${deltaZ.toFixed(2)} mm` },
        { label: 'Point 1', value: formatVec3(P1) },
        { label: 'Point 2', value: formatVec3(P2) }
      ]
    };

    this.currentMeasurement = measurement;
    this.statusPrompt = `Measurement: ${directDistance.toFixed(2)} mm. Click again for another measurement.`;
    this.renderDimensionLine(P1, P2, `${directDistance.toFixed(2)} mm`);
    this.emitUpdate();
  }

  /**
   * Updates subtle live hover glow over whatever CAD feature (face or cylinder) is under the mouse cursor
   */
  updateHoverFace(snap) {
    if (!this.isActive) return;

    // Cyan if selecting Item 1, Amber if selecting Item 2
    const hoverColor = !this.firstSelection ? COLOR_ITEM1 : COLOR_ITEM2;

    // 0. If snap is a CAD Vertex / Corner
    if (snap.type === 'vertex') {
      this.clearHoverFace();
      this.snapMarker.visible = true;
      if (this.snapMarkerRing) {
        this.snapMarkerRing.visible = true;
        this.snapMarkerRing.position.copy(snap.point);
        if (this.camera) {
          this.snapMarkerRing.quaternion.copy(this.camera.quaternion);
        }
        const scale = Math.max(0.5, this.getSnapThreshold(snap.point) * 0.25);
        this.snapMarkerRing.scale.set(scale, scale, scale);
      }
      return;
    }

    if (this.snapMarkerRing) this.snapMarkerRing.visible = false;

    // 0.5 If snap is a Cut Circle (or contains cutCircle / cylData)
    const targetCutCircle = snap.cutCircle || (snap.edgeData && snap.edgeData.cutCircle);
    if (targetCutCircle) {
      if (
        this.currentHoverFaceData === targetCutCircle &&
        this.currentHoverMesh === targetCutCircle.mesh
      ) {
        return;
      }
      this.clearHoverFace();
      this.currentHoverMesh = targetCutCircle.mesh;
      this.currentHoverFaceData = targetCutCircle;
      this.snapMarker.visible = false;
      const hoverGroup = this.renderCylinderHighlight(targetCutCircle, hoverColor, true);
      this.hoverGroup.add(hoverGroup);
      this.statusPrompt = !this.firstSelection
        ? `Section cut circle detected (Ø ${targetCutCircle.diameter.toFixed(2)} mm). Click to lock as Item 1`
        : `Section cut circle detected (Ø ${targetCutCircle.diameter.toFixed(2)} mm). Click to lock as Item 2`;
      this.emitUpdate();
      return;
    }

    // 1. If snap already contains edgeData (e.g. section cut edge) and not in 'radius' mode
    if (this.mode !== 'radius' && snap.edgeData) {
      const edgeData = snap.edgeData;
      if (
        this.currentHoverEdgeData &&
        this.currentHoverEdgeData.p1.distanceTo(edgeData.p1) < 0.1 &&
        this.currentHoverEdgeData.p2.distanceTo(edgeData.p2) < 0.1
      ) {
        return;
      }
      this.clearHoverFace();
      this.currentHoverMesh = edgeData.mesh || null;
      this.currentHoverEdgeData = edgeData;
      this.snapMarker.visible = false;
      const hoverGroup = this.renderCADEdgeHighlight(edgeData, hoverColor, true);
      this.hoverGroup.add(hoverGroup);
      return;
    }

    const hit = snap.rawHit;
    if (!hit || !hit.object || !hit.object.isMesh || hit.faceIndex === undefined) {
      this.clearHoverFace();
      this.snapMarker.visible = true;
      return;
    }

    // 1. In 'lines' mode: prioritize straight edge detection
    if (this.mode === 'lines') {
      const edgeData = detectCADStraightEdge(hit.object, hit.faceIndex, snap.point, this.raycaster.ray.direction, 50.0);
      if (edgeData) {
        if (
          this.currentHoverMesh === hit.object &&
          this.currentHoverEdgeData &&
          this.currentHoverEdgeData.p1.distanceTo(edgeData.p1) < 0.1 &&
          this.currentHoverEdgeData.p2.distanceTo(edgeData.p2) < 0.1
        ) {
          return;
        }
        this.clearHoverFace();
        this.currentHoverMesh = hit.object;
        this.currentHoverEdgeData = edgeData;
        this.snapMarker.visible = false;
        const hoverGroup = this.renderCADEdgeHighlight(edgeData, hoverColor, true);
        this.hoverGroup.add(hoverGroup);
        return;
      } else {
        this.clearHoverFace();
        this.snapMarker.visible = true;
        return;
      }
    }

    // 2. In 'radius' mode: prioritize cylinder/circle detection
    if (this.mode === 'radius') {
      const cylData = detectCADCylinderOrCircle(hit.object, hit.faceIndex, snap.point, this.raycaster.ray.direction);
      if (cylData) {
        if (
          this.currentHoverMesh === hit.object &&
          this.currentHoverFaceData &&
          this.currentHoverFaceData.triangleIndicesSet &&
          this.currentHoverFaceData.triangleIndicesSet.has(hit.faceIndex)
        ) {
          return;
        }
        this.clearHoverFace();
        this.currentHoverMesh = hit.object;
        this.currentHoverFaceData = cylData;
        this.snapMarker.visible = false;
        const hoverGroup = this.renderCylinderHighlight(cylData, hoverColor, true);
        this.hoverGroup.add(hoverGroup);
        return;
      } else {
        this.clearHoverFace();
        this.snapMarker.visible = true;
        return;
      }
    }

    // 3. In 'smart' mode: check cylinder first, then straight edge within snap threshold, then planar face
    if (this.mode === 'smart') {
      const cylData = detectCADCylinderOrCircle(hit.object, hit.faceIndex, snap.point, this.raycaster.ray.direction);
      if (cylData) {
        if (
          this.currentHoverMesh === hit.object &&
          this.currentHoverFaceData &&
          this.currentHoverFaceData.triangleIndicesSet &&
          this.currentHoverFaceData.triangleIndicesSet.has(hit.faceIndex)
        ) {
          return;
        }
        this.clearHoverFace();
        this.currentHoverMesh = hit.object;
        this.currentHoverFaceData = cylData;
        this.snapMarker.visible = false;
        const hoverGroup = this.renderCylinderHighlight(cylData, hoverColor, true);
        this.hoverGroup.add(hoverGroup);
        return;
      }

      const snapThreshold = this.getSnapThreshold(snap.point);
      const edgeData = detectCADStraightEdge(hit.object, hit.faceIndex, snap.point, this.raycaster.ray.direction, snapThreshold);
      if (edgeData) {
        if (
          this.currentHoverMesh === hit.object &&
          this.currentHoverEdgeData &&
          this.currentHoverEdgeData.p1.distanceTo(edgeData.p1) < 0.1 &&
          this.currentHoverEdgeData.p2.distanceTo(edgeData.p2) < 0.1
        ) {
          return;
        }
        this.clearHoverFace();
        this.currentHoverMesh = hit.object;
        this.currentHoverEdgeData = edgeData;
        this.snapMarker.visible = false;
        const hoverGroup = this.renderCADEdgeHighlight(edgeData, hoverColor, true);
        this.hoverGroup.add(hoverGroup);
        return;
      }
    }

    // If cursor is already over the face that is currently hovered, do nothing
    if (
      this.currentHoverMesh === hit.object &&
      this.currentHoverFaceData &&
      this.currentHoverFaceData.triangleIndicesSet &&
      this.currentHoverFaceData.triangleIndicesSet.has(hit.faceIndex)
    ) {
      return;
    }

    // 4. Planar face detection (for 'planes' or 'smart')
    const faceData = extractCADPlanarFace(hit.object, hit.faceIndex, snap.point, this.raycaster.ray.direction);
    if (!faceData) {
      this.clearHoverFace();
      this.snapMarker.visible = true;
      return;
    }

    this.clearHoverFace();
    this.currentHoverMesh = hit.object;
    this.currentHoverFaceData = faceData;
    this.snapMarker.visible = false;

    const hoverGroup = this.renderCADFaceHighlight(faceData, hoverColor, true);
    this.hoverGroup.add(hoverGroup);
  }

  /**
   * Clears hover face highlight and disposes its resources
   */
  clearHoverFace() {
    this.currentHoverMesh = null;
    this.currentHoverFaceData = null;
    this.currentHoverEdgeData = null;
    while (this.hoverGroup.children.length > 0) {
      const child = this.hoverGroup.children[0];
      this.hoverGroup.remove(child);
      if (child.traverse) {
        child.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose();
          if (obj.material) obj.material.dispose();
        });
      }
    }
  }

  applySectionClipping(group) {
    if (!group) return group;
    const planes = (this.viewer && this.viewer.sectionActive && this.viewer.sectionPlane)
      ? [ this.viewer.sectionPlane ]
      : [];
    group.traverse(child => {
      if (child.material) {
        if (Array.isArray(child.material)) {
          child.material.forEach(m => {
            m.clippingPlanes = planes;
            m.clipShadows = true;
          });
        } else {
          child.material.clippingPlanes = planes;
          child.material.clipShadows = true;
        }
      }
    });
    return group;
  }

  isFaceVisibleUnderPlane(faceData, plane) {
    return isFaceVisibleUnderPlane(faceData, plane);
  }

  isEdgeVisibleUnderPlane(edgeData, plane) {
    return isEdgeVisibleUnderPlane(edgeData, plane);
  }

  isCylinderVisibleUnderPlane(cylData, plane) {
    return isCylinderVisibleUnderPlane(cylData, plane);
  }

  findVisibleCylinderAnchor(cylData, plane) {
    return findVisibleCylinderAnchor(cylData, plane);
  }

  /**
   * Dynamically finds a visible anchor pair (Q2 on Plane 2, Q1 on Plane 1) when section cut is active.
   * If both original points (P2 and projP1) are visible (>= 0.05 mm), preserves them exactly.
   * If one or both are cut away, searches face sample points to anchor the dimension rod and badge
   * inside the visible remaining half-space.
   */
  findVisiblePlanesAnchor(P1, n1, P2, signedDist, face1, face2, plane) {
    const origProj = P2.clone().sub(n1.clone().multiplyScalar(signedDist));
    if (!plane) {
      return { Q2: P2.clone(), Q1: origProj };
    }

    const dP2 = plane.distanceToPoint(P2);
    const dProj = plane.distanceToPoint(origProj);
    // If original points are both comfortably visible, preserve them!
    if (dP2 >= 0.05 && dProj >= 0.05) {
      return { Q2: P2.clone(), Q1: origProj };
    }

    const M0 = new THREE.Vector3().addVectors(P1, P2).multiplyScalar(0.5);
    const pool2 = (face2 && face2.samplePoints && face2.samplePoints.length > 0) ? face2.samplePoints : [P2];
    const pool1 = (face1 && face1.samplePoints && face1.samplePoints.length > 0) ? face1.samplePoints : [P1];

    let bestPair = null;
    let bestScore = -Infinity;
    let fallbackPair = null;
    let fallbackMinDist = -Infinity;

    // Pool 2: Points on Face 2 projected along normal onto Plane 1
    for (let i = 0; i < pool2.length; i++) {
      const q2 = pool2[i];
      const d2 = plane.distanceToPoint(q2);
      const q1 = q2.clone().sub(n1.clone().multiplyScalar(signedDist));
      const d1 = plane.distanceToPoint(q1);

      const minD = Math.min(d1, d2);
      if (minD > fallbackMinDist) {
        fallbackMinDist = minD;
        fallbackPair = { Q2: q2.clone(), Q1: q1 };
      }

      if (d2 >= -0.005 && d1 >= -0.005) {
        const mid = new THREE.Vector3().addVectors(q1, q2).multiplyScalar(0.5);
        const distM0 = mid.distanceTo(M0);
        const score = Math.min(minD, 20.0) * 3.0 - distM0;
        if (score > bestScore) {
          bestScore = score;
          bestPair = { Q2: q2.clone(), Q1: q1 };
        }
      }
    }

    // Pool 1: Points on Face 1 projected along normal onto Plane 2
    for (let i = 0; i < pool1.length; i++) {
      const q1 = pool1[i];
      const d1 = plane.distanceToPoint(q1);
      const q2 = q1.clone().add(n1.clone().multiplyScalar(signedDist));
      const d2 = plane.distanceToPoint(q2);

      const minD = Math.min(d1, d2);
      if (minD > fallbackMinDist) {
        fallbackMinDist = minD;
        fallbackPair = { Q2: q2, Q1: q1.clone() };
      }

      if (d1 >= -0.005 && d2 >= -0.005) {
        const mid = new THREE.Vector3().addVectors(q1, q2).multiplyScalar(0.5);
        const distM0 = mid.distanceTo(M0);
        const score = Math.min(minD, 20.0) * 3.0 - distM0;
        if (score > bestScore) {
          bestScore = score;
          bestPair = { Q2: q2, Q1: q1.clone() };
        }
      }
    }

    if (bestPair) return bestPair;
    if (fallbackPair) return fallbackPair;
    return { Q2: P2.clone(), Q1: origProj };
  }

  updatePlanesDynamicAnchors() {
    const plane = (this.viewer && this.viewer.sectionActive) ? this.viewer.sectionPlane : null;

    // 1. Active draft measurement
    if (this.currentMeasurement && this.currentMeasurement.type === 'planes' && this.currentMeasurement.face1 && this.currentMeasurement.face2) {
      const cm = this.currentMeasurement;
      const { Q2, Q1 } = this.findVisiblePlanesAnchor(cm.P1, cm.n1, cm.P2, cm.signedDist, cm.face1, cm.face2, plane);
      const mid = new THREE.Vector3().addVectors(Q2, Q1).multiplyScalar(0.5);
      const dir = new THREE.Vector3().subVectors(Q1, Q2);

      const rod = this.visualsGroup.getObjectByName('dimRod');
      if (rod) {
        rod.position.copy(mid);
        rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      }
      const mQ2 = this.visualsGroup.getObjectByName('markerQ2');
      if (mQ2) mQ2.position.copy(Q2);
      const mQ1 = this.visualsGroup.getObjectByName('markerQ1');
      if (mQ1) mQ1.position.copy(Q1);

      const extLine = this.visualsGroup.getObjectByName('extLine');
      if (extLine) {
        extLine.visible = (!plane || plane.distanceToPoint(cm.P1) >= -0.005);
      }

      if (this.badges && this.badges.length > 0) {
        for (let i = 0; i < this.badges.length; i++) {
          if (this.badges[i].id === 'measure-main') {
            this.badges[i].worldPos.copy(mid);
          }
        }
      }
    }

    // 1b. Active single cylinder measurement
    if (this.currentMeasurement && this.currentMeasurement.type === 'cylinder_single' && this.currentMeasurement.cylData) {
      const anchor = this.findVisibleCylinderAnchor(this.currentMeasurement.cylData, plane);
      if (anchor && this.badges && this.badges.length > 0) {
        for (let i = 0; i < this.badges.length; i++) {
          if (this.badges[i].id === 'measure-main') {
            this.badges[i].worldPos.copy(anchor);
          }
        }
      }
    }

    // 2. Saved measurements
    if (this.savedMeasurements && this.savedMeasurements.length > 0) {
      for (let i = 0; i < this.savedMeasurements.length; i++) {
        const sm = this.savedMeasurements[i];
        if (sm.data && sm.data.type === 'planes' && sm.face1 && sm.face2 && sm.group) {
          const { Q2, Q1 } = this.findVisiblePlanesAnchor(sm.P1, sm.n1, sm.P2, sm.signedDist, sm.face1, sm.face2, plane);
          const mid = new THREE.Vector3().addVectors(Q2, Q1).multiplyScalar(0.5);
          const dir = new THREE.Vector3().subVectors(Q1, Q2);

          const rod = sm.group.getObjectByName('dimRod');
          if (rod) {
            rod.position.copy(mid);
            rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
          }
          const mQ2 = sm.group.getObjectByName('markerQ2');
          if (mQ2) mQ2.position.copy(Q2);
          const mQ1 = sm.group.getObjectByName('markerQ1');
          if (mQ1) mQ1.position.copy(Q1);

          const extLine = sm.group.getObjectByName('extLine');
          if (extLine) {
            extLine.visible = (!plane || plane.distanceToPoint(sm.P1) >= -0.005);
          }

          if (sm.badges && sm.badges.length > 0) {
            for (let j = 0; j < sm.badges.length; j++) {
              sm.badges[j].worldPos.copy(mid);
            }
          }
        } else if (sm.data && sm.data.type === 'cylinder_single' && sm.data.cylData) {
          const anchor = this.findVisibleCylinderAnchor(sm.data.cylData, plane);
          if (anchor && sm.badges && sm.badges.length > 0) {
            for (let j = 0; j < sm.badges.length; j++) {
              sm.badges[j].worldPos.copy(anchor);
            }
          }
        }
      }
    }
  }

  updateSectionClipping() {
    this.applySectionClipping(this.selectionGroup);
    this.applySectionClipping(this.hoverGroup);
    this.applySectionClipping(this.visualsGroup);
    if (this.savedGroup) {
      this.applySectionClipping(this.savedGroup);
    }
    this.updatePlanesDynamicAnchors();
    this.update();
  }

  /**
   * Prominent visual CAD cylinder highlight:
   * Contours exactly to the cylindrical surface, adds 64-segment smooth rings at the rims,
   * center crosshairs, and cylinder central axis.
   */
  renderCylinderHighlight(cylData, colorHex, isHover = false, stepNumber = '1') {
    const group = new THREE.Group();
    group.name = isHover ? 'hoverCylinderHighlight' : `cylinderHighlight_${stepNumber}`;
    const scale = this.getModelScale();

    // 1. Semi-transparent cylindrical mesh overlay
    if (cylData.cylinderGeometry) {
      const cylMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: isHover ? 0.25 : 0.40,
        side: THREE.DoubleSide,
        depthTest: !this.xray,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4
      });
      const cylMesh = new THREE.Mesh(cylData.cylinderGeometry, cylMat);
      cylMesh.renderOrder = isHover ? 3008 : 3010;
      group.add(cylMesh);
    }

    // 2. Discrete 3D circular ribbon ring at rims (proportional to cylinder size)
    const createRing = (centerPt, isPrimary = true) => {
      let halfW = getAdaptiveRingHalfWidth(cylData.radius, isHover);
      if (!isPrimary) halfW *= 0.75;
      const order = isHover ? 3012 : (isPrimary ? 3018 : 3014);
      const startAngle = (cylData.isArc && cylData.startAngle !== undefined) ? cylData.startAngle : 0;
      const endAngle = (cylData.isArc && cylData.endAngle !== undefined) ? cylData.endAngle : Math.PI * 2;
      return createThickRingMesh(centerPt, cylData.U, cylData.V, cylData.radius, halfW, colorHex, isHover, order, !this.xray, startAngle, endAngle);
    };

    const plane = (this.viewer && this.viewer.sectionActive) ? this.viewer.sectionPlane : null;
    const topCenter = cylData.topCenter || cylData.rimCenter || cylData.center;
    const bottomCenter = cylData.bottomCenter || cylData.otherRimCenter;

    if (topCenter) {
      group.add(createRing(topCenter, true));
    }

    // Second circular ring at opposite rim if cylinder has depth
    if (bottomCenter && cylData.depth > 0.5) {
      group.add(createRing(bottomCenter, false));
    }

    // Transverse section cut ring (only if section plane cuts strictly perpendicular to cylinder axis)
    if (plane && cylData.axis && (cylData.topCenter || cylData.center) && cylData.depth > 0.5) {
      const denom = plane.normal.dot(cylData.axis);
      if (Math.abs(denom) >= 0.98) {
        const P0 = cylData.center || cylData.topCenter;
        const t = -(plane.normal.dot(P0) + plane.constant) / denom;
        const Pcut = P0.clone().addScaledVector(cylData.axis, t);
        const h0 = P0.dot(cylData.axis);
        const hCut = Pcut.dot(cylData.axis);
        const halfDepth = cylData.depth * 0.5;
        if (Math.abs(hCut - h0) <= halfDepth + 0.05) {
          group.add(createRing(Pcut, false));
        }
      }
    }

    // 3. Central click pin, crosshairs, and axis line (only for locked selections, not hover)
    if (!isHover) {
      const chRodR = Math.max(0.3, Math.min(0.6, cylData.radius * 0.02));
      // Pin and crosshairs MUST be centered on the cylinder axis, NEVER on the wall!
      let center = topCenter;
      if (plane && center && plane.distanceToPoint(center) < -0.005) {
        if (bottomCenter && plane.distanceToPoint(bottomCenter) >= -0.005) {
          center = bottomCenter;
        } else if (cylData.center && plane.distanceToPoint(cylData.center) >= -0.005) {
          center = cylData.center;
        } else if (cylData.axis && (cylData.topCenter || cylData.center) && cylData.hitPoint) {
          const P0 = cylData.center || cylData.topCenter;
          const projAxis = P0.clone().addScaledVector(cylData.axis, cylData.hitPoint.clone().sub(P0).dot(cylData.axis));
          if (plane.distanceToPoint(projAxis) >= -0.005) {
            center = projAxis;
          }
        }
      }
      if (!center) center = cylData.topCenter || cylData.center || cylData.bottomCenter;

      if (center) {
        // Center marker
        const pinGeom = new THREE.SphereGeometry(1.0, 16, 16);
        const pinMat = new THREE.MeshBasicMaterial({
          color: colorHex,
          depthTest: !this.xray,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -4,
          polygonOffsetUnits: -4
        });
        const pin = new THREE.Mesh(pinGeom, pinMat);
        pin.position.copy(center);
        pin.renderOrder = 3020;
        pin.userData.adaptive = {
          type: 'sphere',
          worldPoint: center.clone(),
          featureLength: cylData.radius * 2,
          targetPixels: 3.5,
          maxRatio: 0.06,
          minWorld: 0.03,
          maxWorld: 1.5,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(pin);
        group.add(pin);

        // Center crosshairs along U and V (subtle visible rods scaled with radius)
        const chLen = cylData.radius * 0.85;
        const u1 = center.clone().addScaledVector(cylData.U, -chLen);
        const u2 = center.clone().addScaledVector(cylData.U, chLen);
        const v1 = center.clone().addScaledVector(cylData.V, -chLen);
        const v2 = center.clone().addScaledVector(cylData.V, chLen);
        group.add(createThickLineMesh(u1, u2, chRodR, colorHex, !this.xray));
        group.add(createThickLineMesh(v1, v2, chRodR, colorHex, !this.xray));
      }

      // Central Axis line (extending through the hole)
      if (cylData.bottomCenter && cylData.topCenter && !cylData.isCutCircle && cylData.depth > 0.5) {
        const ext = Math.max(cylData.radius * 0.15, 1.0);
        const axisP1 = cylData.bottomCenter.clone().addScaledVector(cylData.axis, -ext);
        const axisP2 = cylData.topCenter.clone().addScaledVector(cylData.axis, ext);
        const axisRod = createThickLineMesh(axisP1, axisP2, Math.max(0.35, chRodR * 0.8), COLOR_ACCENT, !this.xray, true);
        axisRod.renderOrder = 3019;
        group.add(axisRod);
      }
    }

    return this.applySectionClipping(group);
  }

  /**
   * Visual dimensioning between two Cylinders / Holes:
   * - Center-to-center connecting line
   * - Markers at centers
   * - Floating 3D Badge at midpoint
   */
  renderCylinderDimensionVisual(cyl1, cyl2, closest, C1_in = null, C2_in = null) {
    this.visualsGroup.clear();
    const group = new THREE.Group();

    const C1 = C1_in || (cyl1.topCenter || cyl1.center);
    const C2 = C2_in || (cyl2.topCenter || cyl2.center);
    const minR = Math.min(cyl1.radius, cyl2.radius);
    const maxR = Math.max(cyl1.radius, cyl2.radius);

    const isParallel = closest && (closest.isParallel || closest.angleDeg < 5.0);
    const axisDist = isParallel ? closest.distance : C1.distanceTo(C2);
    const isNested = isParallel && (axisDist < maxR);
    const isConcentric = isParallel && (axisDist < 0.15);
    const deltaDia = Math.abs(cyl1.diameter - cyl2.diameter);
    const radialClearance = Math.abs(cyl1.radius - cyl2.radius) - axisDist;

    // 1. Solid dimension rod connecting centers or concentric rims
    const markerGeom = new THREE.SphereGeometry(1.0, 16, 16);
    const markerMat = new THREE.MeshBasicMaterial({
      color: this.getDimensionColor(),
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });

    const m1 = new THREE.Mesh(markerGeom, markerMat);
    m1.userData.isDimensionLine = true;
    m1.renderOrder = 3021;

    const m2 = new THREE.Mesh(markerGeom, markerMat);
    m2.userData.isDimensionLine = true;
    m2.renderOrder = 3021;

    let badgePos = new THREE.Vector3().addVectors(C1, C2).multiplyScalar(0.5);
    let badgeText = `Centros: ${axisDist.toFixed(2)} mm`;

    if (isConcentric) {
      // Connect inner cylinder rim to outer cylinder rim along radial basis vector U
      const uDir = (cyl1.U || cyl2.U || new THREE.Vector3(1, 0, 0)).clone().normalize();
      const ptInner = C1.clone().addScaledVector(uDir, minR);
      const ptOuter = C1.clone().addScaledVector(uDir, maxR);
      const dist = ptInner.distanceTo(ptOuter);
      const mid = new THREE.Vector3().addVectors(ptInner, ptOuter).multiplyScalar(0.5);

      const dimLine = createThickLineMesh(ptInner, ptOuter, 1.0, this.getDimensionColor(), !this.xray, true);
      dimLine.userData.adaptive = {
        type: 'rod',
        worldPoint: mid,
        featureLength: dist,
        targetPixels: 1.8,
        maxRatio: 0.035,
        minWorld: 0.015,
        maxWorld: 1.2,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(dimLine);
      group.add(dimLine);

      m1.position.copy(ptInner);
      m1.userData.adaptive = {
        type: 'sphere',
        worldPoint: ptInner.clone(),
        featureLength: dist,
        targetPixels: 3.6,
        maxRatio: 0.075,
        minWorld: 0.03,
        maxWorld: 1.8,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(m1);

      m2.position.copy(ptOuter);
      m2.userData.adaptive = {
        type: 'sphere',
        worldPoint: ptOuter.clone(),
        featureLength: dist,
        targetPixels: 3.6,
        maxRatio: 0.075,
        minWorld: 0.03,
        maxWorld: 1.8,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(m2);

      badgePos = mid;
      badgeText = `Clearance: ${radialClearance.toFixed(2)} mm (ΔØ ${deltaDia.toFixed(2)} mm)`;
    } else {
      const dist = C1.distanceTo(C2);
      const mid = new THREE.Vector3().addVectors(C1, C2).multiplyScalar(0.5);

      const dimLine = createThickLineMesh(C1, C2, 1.0, this.getDimensionColor(), !this.xray, true);
      dimLine.userData.adaptive = {
        type: 'rod',
        worldPoint: mid,
        featureLength: dist,
        targetPixels: 1.8,
        maxRatio: 0.025,
        minWorld: 0.015,
        maxWorld: 1.2,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(dimLine);
      group.add(dimLine);

      m1.position.copy(C1);
      m1.userData.adaptive = {
        type: 'sphere',
        worldPoint: C1.clone(),
        featureLength: dist,
        targetPixels: 3.6,
        maxRatio: 0.075,
        minWorld: 0.03,
        maxWorld: 1.8,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(m1);

      m2.position.copy(C2);
      m2.userData.adaptive = {
        type: 'sphere',
        worldPoint: C2.clone(),
        featureLength: dist,
        targetPixels: 3.6,
        maxRatio: 0.075,
        minWorld: 0.03,
        maxWorld: 1.8,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(m2);

      if (isNested) {
        badgeText = `Clearance: ${Math.max(0, radialClearance).toFixed(2)} mm | Axes: ${axisDist.toFixed(2)} mm`;
      }
    }

    group.add(m1);
    group.add(m2);
    this.visualsGroup.add(group);

    // 3. Floating 3D Badge
    this.badges = [{
      id: 'measure-main',
      worldPos: badgePos.clone(),
      text: badgeText,
      targetCylinders: [cyl1, cyl2],
      screenX: 0,
      screenY: 0,
      visible: false
    }];
  }

  /**
   * Prominent visual for 3-point circle / arc:
   * Displays 3-point markers, fitted circular ring, crosshair, and radius line.
   */
  render3PointCircleVisual(circleData, A, B, C) {
    this.visualsGroup.clear();
    const group = new THREE.Group();

    // 1. Point markers at A, B, C (crisp CAD markers, proportional)
    const markerR = Math.max(0.7, Math.min(1.3, circleData.radius * 0.045));
    const markerGeom = new THREE.SphereGeometry(markerR, 16, 16);
    const markerMat = new THREE.MeshBasicMaterial({
      color: COLOR_ITEM1,
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });

    [A, B, C].forEach((pt) => {
      const m = new THREE.Mesh(markerGeom, markerMat);
      m.position.copy(pt);
      m.renderOrder = 3021;
      group.add(m);
    });

    // 2. Adaptive circular ribbon ring
    const halfW = getAdaptiveRingHalfWidth(circleData.radius, false);
    const ringMesh = createThickRingMesh(circleData.center, circleData.U, circleData.V, circleData.radius, halfW, COLOR_ITEM1, false, 3020, !this.xray);
    group.add(ringMesh);

    // 3. Center crosshairs and pin
    const centerPin = new THREE.Mesh(markerGeom, new THREE.MeshBasicMaterial({ color: COLOR_ACCENT, depthTest: !this.xray }));
    centerPin.position.copy(circleData.center);
    centerPin.renderOrder = 3022;
    group.add(centerPin);

    // 4. Radius line from center to A (proportional)
    const radLineR = Math.max(0.04, Math.min(0.25, circleData.radius * 0.012));
    const radLine = createThickLineMesh(circleData.center, A, radLineR, COLOR_ACCENT, !this.xray);
    group.add(radLine);

    this.visualsGroup.add(group);

    // 5. Floating 3D Badge at center
    this.badges = [{
      id: 'measure-main',
      worldPos: circleData.center.clone(),
      text: `Ø ${circleData.diameter.toFixed(2)} mm (R: ${circleData.radius.toFixed(2)} mm)`,
      screenX: 0,
      screenY: 0,
      visible: false
    }];
  }

  /**
   * Prominent visual CAD face highlight:
   * Contours exactly to the face geometry on the part itself and outlines its perimeter
   */
  renderCADFaceHighlight(faceData, colorHex, isHover = false, stepNumber = '1') {
    const group = new THREE.Group();
    group.name = isHover ? 'hoverFaceHighlight' : `faceHighlight_${stepNumber}`;
    const scale = this.getModelScale();

    const { span: faceSpan, minSpan: faceMinSpan } = getFaceDimensions(faceData);

    // 1. Glowing Face Mesh overlay (exact CAD face triangles)
    if (faceData.faceGeometry) {
      const faceMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity: isHover ? 0.25 : 0.42,
        side: THREE.DoubleSide,
        depthTest: !this.xray,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4
      });

      const faceMesh = new THREE.Mesh(faceData.faceGeometry, faceMat);
      faceMesh.renderOrder = isHover ? 3008 : 3010;
      group.add(faceMesh);
    }

    // 2. Boundary contour lines (outer perimeter and inner holes)
    // Adapts dynamically to zoom (target pixels) and strictly caps to face size so borders never look gigantic
    if (faceData.boundarySegments && faceData.boundarySegments.length > 0 && faceData.boundarySegments.length <= 600) {
      const borderGroup = new THREE.Group();
      borderGroup.name = 'faceBorderGroup';
      for (let i = 0; i < faceData.boundarySegments.length; i += 2) {
        const p1 = faceData.boundarySegments[i];
        const p2 = faceData.boundarySegments[i + 1];
        const segLen = p1.distanceTo(p2);
        if (segLen < 1e-4) continue;
        const mid = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);
        const rod = createThickLineMesh(p1, p2, 1.0, colorHex, !this.xray, true);
        rod.renderOrder = isHover ? 3009 : 3012;
        rod.userData.adaptive = {
          type: 'rod',
          worldPoint: mid,
          featureLength: Math.min(segLen, faceMinSpan),
          targetPixels: isHover ? 1.2 : 1.6,
          maxRatio: 0.025, // At most 2.5% of min feature radius (5% diameter)
          minWorld: 0.008,
          maxWorld: 0.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(rod);
        borderGroup.add(rod);
      }
      group.add(borderGroup);
    } else if (faceData.boundaryGeometry) {
      const borderMat = new THREE.LineBasicMaterial({
        color: colorHex,
        linewidth: 1.5,
        depthTest: !this.xray,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4
      });
      const borderLine = new THREE.LineSegments(faceData.boundaryGeometry, borderMat);
      borderLine.renderOrder = isHover ? 3009 : 3012;
      group.add(borderLine);
    }

    // 3. Central click pin and normal arrow (only for locked selections, not hover)
    if (!isHover && faceData.hitPoint && faceData.normal) {
      const point = faceData.hitPoint;
      const normal = faceData.normal;

      const pinGeom = new THREE.SphereGeometry(1.0, 16, 16);
      const pinMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        depthTest: !this.xray,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -5,
        polygonOffsetUnits: -5
      });
      const pin = new THREE.Mesh(pinGeom, pinMat);
      pin.position.copy(point);
      pin.renderOrder = 3015;
      pin.userData.adaptive = {
        type: 'sphere',
        worldPoint: point.clone(),
        featureLength: faceMinSpan,
        targetPixels: 3.0,
        maxRatio: 0.08, // At most 8% of faceMinSpan radius (16% diameter)
        minWorld: 0.015,
        maxWorld: 1.2,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(pin);
      group.add(pin);

      // Adaptive Normal vector arrow: adapts to camera zoom and strictly capped by face size
      const arrowGroup = createAdaptiveArrowGroup(point, normal, colorHex, faceSpan, faceMinSpan, !this.xray, 3017);
      this.updateAdaptiveMesh(arrowGroup);
      group.add(arrowGroup);
    }

    return this.applySectionClipping(group);
  }

  /**
   * Prominent visual CAD straight edge / line highlight:
   * Volumetric cylindrical 3D rod along the edge with spherical end caps.
   * Dynamically adapts to camera distance (zoom) and object size (edge length).
   */
  renderCADEdgeHighlight(edgeData, colorHex, isHover = false, stepNumber = '1') {
    const group = new THREE.Group();
    group.name = isHover ? 'hoverEdgeHighlight' : `edgeHighlight_${stepNumber}`;

    const edgeLength = edgeData.length || (edgeData.p1 && edgeData.p2 ? edgeData.p1.distanceTo(edgeData.p2) : 10.0);
    const mid = edgeData.midpoint ? edgeData.midpoint.clone() : edgeData.p1.clone();

    // 1. Solid cylindrical rod along the straight CAD edge
    const rod = createThickLineMesh(edgeData.p1, edgeData.p2, 1.0, colorHex, !this.xray, true);
    rod.renderOrder = isHover ? 3010 : 3014;
    rod.userData.adaptive = {
      type: 'rod',
      worldPoint: mid,
      featureLength: edgeLength,
      targetPixels: isHover ? 1.4 : 1.8,
      maxRatio: 0.025, // At most 2.5% of edge length radius (5% diameter)
      minWorld: 0.015,
      maxWorld: 1.2,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(rod);
    group.add(rod);

    // 2. Spherical end markers
    const sphereGeom = new THREE.SphereGeometry(1.0, 16, 16);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });

    const m1 = new THREE.Mesh(sphereGeom, sphereMat);
    m1.position.copy(edgeData.p1);
    m1.renderOrder = isHover ? 3011 : 3015;
    m1.userData.adaptive = {
      type: 'sphere',
      worldPoint: edgeData.p1.clone(),
      featureLength: edgeLength,
      targetPixels: isHover ? 2.8 : 3.6,
      maxRatio: 0.075, // At most 7.5% of edge length radius (15% diameter)
      minWorld: 0.03,
      maxWorld: 1.8,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(m1);
    group.add(m1);

    const m2 = new THREE.Mesh(sphereGeom, sphereMat);
    m2.position.copy(edgeData.p2);
    m2.renderOrder = isHover ? 3011 : 3015;
    m2.userData.adaptive = {
      type: 'sphere',
      worldPoint: edgeData.p2.clone(),
      featureLength: edgeLength,
      targetPixels: isHover ? 2.8 : 3.6,
      maxRatio: 0.075,
      minWorld: 0.03,
      maxWorld: 1.8,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(m2);
    group.add(m2);

    // 3. Central selection pin (only rendered if edge is long enough >= 25mm to avoid overlap/clutter)
    if (!isHover && edgeData.midpoint && edgeLength >= 25.0) {
      const pin = new THREE.Mesh(sphereGeom, sphereMat);
      pin.position.copy(edgeData.midpoint);
      pin.renderOrder = 3016;
      pin.userData.adaptive = {
        type: 'sphere',
        worldPoint: edgeData.midpoint.clone(),
        featureLength: edgeLength,
        targetPixels: 2.4,
        maxRatio: 0.035,
        minWorld: 0.02,
        maxWorld: 1.0,
        baseRadius: 1.0
      };
      this.updateAdaptiveMesh(pin);
      group.add(pin);
    }

    // Cut edges lie directly on the cutting plane: do not clip them so they stay 100% sharp and visible!
    if (edgeData.isCutEdge) {
      return group;
    }

    return this.applySectionClipping(group);
  }

  /**
   * Prominent visual planar quad highlight with borders and normal vector arrow
   */
  renderPlaneHighlight(point, normal, colorHex, stepLabel = '1') {
    const group = new THREE.Group();
    const scale = this.getModelScale();
    const planeSize = Math.min(60, Math.max(16, scale * 0.015));

    // 1. Planar quad
    const quadGeom = new THREE.PlaneGeometry(planeSize, planeSize);
    const quadMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4
    });
    const quadMesh = new THREE.Mesh(quadGeom, quadMat);

    // Align quad orientation with normal
    const defaultNormal = new THREE.Vector3(0, 0, 1);
    const quat = new THREE.Quaternion().setFromUnitVectors(defaultNormal, normal);
    quadMesh.quaternion.copy(quat);

    // Position slightly offset along normal to avoid z-fighting
    const offsetPos = point.clone().addScaledVector(normal, 0.2);
    quadMesh.position.copy(offsetPos);
    quadMesh.renderOrder = 3010;
    group.add(quadMesh);

    // 2. Border outline around the planar quad
    const edgesGeom = new THREE.EdgesGeometry(quadGeom);
    const edgesMat = new THREE.LineBasicMaterial({
      color: colorHex,
      linewidth: 2.0,
      depthTest: !this.xray,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });
    const edgesLine = new THREE.LineSegments(edgesGeom, edgesMat);
    edgesLine.renderOrder = 3011;
    quadMesh.add(edgesLine);

    // 3. Central click pin
    const pinGeom = new THREE.SphereGeometry(1.0, 16, 16);
    const pinMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });
    const pin = new THREE.Mesh(pinGeom, pinMat);
    pin.position.copy(point);
    pin.renderOrder = 3012;
    pin.userData.adaptive = {
      type: 'sphere',
      worldPoint: point.clone(),
      featureLength: planeSize,
      targetPixels: 3.2,
      maxRatio: 0.08,
      minWorld: 0.02,
      maxWorld: 1.2,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(pin);
    group.add(pin);

    // 4. Adaptive Normal vector arrow indicating plane orientation
    const arrowGroup = createAdaptiveArrowGroup(point, normal, colorHex, planeSize, planeSize, !this.xray, 3014);
    this.updateAdaptiveMesh(arrowGroup);
    group.add(arrowGroup);

    this.selectionGroup.add(this.applySectionClipping(group));
  }

  /**
   * Visual dimensioning between Planar Faces:
   * - Perpendicular dimension line between P2 and projP1
   * - Dashed projection extension line between P1 and projP1
   * - Floating 3D Badge with true perpendicular thickness
   */
  renderPlanesDimensionVisual(P1, n1, P2, n2, isParallel, perpDist, directDist, angleDeg, signedDist, face1 = null, face2 = null) {
    this.visualsGroup.clear();
    const group = new THREE.Group();
    const scale = this.getModelScale();
    const plane = (this.viewer && this.viewer.sectionActive) ? this.viewer.sectionPlane : null;

    if (isParallel) {
      // Dynamically find visible anchor pair (Q2 on Plane 2, Q1 on Plane 1)
      const { Q2, Q1 } = this.findVisiblePlanesAnchor(P1, n1, P2, signedDist, face1, face2, plane);

      if (perpDist >= 0.05) {
        const mid = new THREE.Vector3().addVectors(Q2, Q1).multiplyScalar(0.5);
        // 1. Solid perpendicular dimension rod
        const perpLine = createThickLineMesh(Q2, Q1, 1.0, this.getDimensionColor(), !this.xray, true);
        perpLine.name = 'dimRod';
        perpLine.userData.adaptive = {
          type: 'rod',
          worldPoint: mid,
          featureLength: perpDist,
          targetPixels: 1.8,
          maxRatio: 0.025,
          minWorld: 0.015,
          maxWorld: 1.2,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(perpLine);
        group.add(perpLine);

        // 2. Dimension end markers at Q2 and Q1
        const markerGeom = new THREE.SphereGeometry(1.0, 16, 16);
        const markerMat = new THREE.MeshBasicMaterial({
          color: this.getDimensionColor(),
          depthTest: !this.xray,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -5,
          polygonOffsetUnits: -5
        });

        const mP2 = new THREE.Mesh(markerGeom, markerMat);
        mP2.position.copy(Q2);
        mP2.name = 'markerQ2';
        mP2.userData.isDimensionLine = true;
        mP2.renderOrder = 3021;
        mP2.userData.adaptive = {
          type: 'sphere',
          worldPoint: Q2.clone(),
          featureLength: perpDist,
          targetPixels: 3.6,
          maxRatio: 0.075,
          minWorld: 0.03,
          maxWorld: 1.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(mP2);
        group.add(mP2);

        const mProj = new THREE.Mesh(markerGeom, markerMat);
        mProj.position.copy(Q1);
        mProj.name = 'markerQ1';
        mProj.userData.isDimensionLine = true;
        mProj.renderOrder = 3021;
        mProj.userData.adaptive = {
          type: 'sphere',
          worldPoint: Q1.clone(),
          featureLength: perpDist,
          targetPixels: 3.6,
          maxRatio: 0.075,
          minWorld: 0.03,
          maxWorld: 1.8,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(mProj);
        group.add(mProj);

        // 3. Extension projection reference line on Plane 1 (if P1 is visible and displaced from Q1)
        if (!plane || plane.distanceToPoint(P1) >= -0.005) {
          const extDist = P1.distanceTo(Q1);
          if (extDist > 0.5) {
            const extLine = createThickLineMesh(P1, Q1, 1.0, COLOR_ACCENT, !this.xray, true);
            extLine.name = 'extLine';
            extLine.renderOrder = 3019;
            extLine.userData.adaptive = {
              type: 'rod',
              worldPoint: new THREE.Vector3().addVectors(P1, Q1).multiplyScalar(0.5),
              featureLength: extDist,
              targetPixels: 1.4,
              maxRatio: 0.025,
              minWorld: 0.015,
              maxWorld: 1.0,
              baseRadius: 1.0
            };
            this.updateAdaptiveMesh(extLine);
            group.add(extLine);
          }
        }

        // 4. Floating 3D Badge at perpendicular midpoint
        const perpMid = new THREE.Vector3().addVectors(Q2, Q1).multiplyScalar(0.5);
        this.badges = [{
          id: 'measure-main',
          worldPos: perpMid.clone(),
          text: `⟂ ${perpDist.toFixed(2)} mm`,
          targetFaces: [face1, face2].filter(Boolean),
          screenX: 0,
          screenY: 0,
          visible: false
        }];
      } else {
        // Coplanar faces: connecting rod between P1 and P2
        const coplanarLine = createThickLineMesh(P1, P2, 1.0, this.getDimensionColor(), !this.xray, true);
        coplanarLine.name = 'dimRod';
        coplanarLine.userData.adaptive = {
          type: 'rod',
          worldPoint: new THREE.Vector3().addVectors(P1, P2).multiplyScalar(0.5),
          featureLength: directDist,
          targetPixels: 1.8,
          maxRatio: 0.025,
          minWorld: 0.015,
          maxWorld: 1.2,
          baseRadius: 1.0
        };
        this.updateAdaptiveMesh(coplanarLine);
        group.add(coplanarLine);

        const mid = new THREE.Vector3().addVectors(P1, P2).multiplyScalar(0.5);
        this.badges = [{
          id: 'measure-main',
          worldPos: mid.clone(),
          text: `0.00 mm (Coplanar)`,
          targetFaces: [face1, face2].filter(Boolean),
          screenX: 0,
          screenY: 0,
          visible: false
        }];
      }
    } else {
      // Angled faces: connecting rod between P1 and P2
      const line = createThickLineMesh(P1, P2, 0.85, this.getDimensionColor(), !this.xray, true);
      line.name = 'dimRod';
      group.add(line);

      const mid = new THREE.Vector3().addVectors(P1, P2).multiplyScalar(0.5);
      this.badges = [{
        id: 'measure-main',
        worldPos: mid.clone(),
        text: `∠ ${angleDeg.toFixed(1)}°`,
        targetFaces: [face1, face2].filter(Boolean),
        screenX: 0,
        screenY: 0,
        visible: false
      }];
    }

    this.visualsGroup.add(this.applySectionClipping(group));
  }

  /**
   * Prominent visual marker pin for P1 or P2
   */
  renderPointMarker(point, colorHex, labelNumber) {
    const geom = new THREE.SphereGeometry(1.0, 16, 16);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });
    const sphere = new THREE.Mesh(geom, mat);
    sphere.position.copy(point);
    sphere.renderOrder = 3010;
    sphere.userData.adaptive = {
      type: 'sphere',
      worldPoint: point.clone(),
      targetPixels: 4.0,
      minWorld: 0.03,
      maxWorld: 2.0,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(sphere);
    this.selectionGroup.add(sphere);

    // Subtle billboarded outer ring
    const ringGeom = new THREE.RingGeometry(1.3, 1.8, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      side: THREE.DoubleSide,
      depthTest: !this.xray,
      depthWrite: false,
      transparent: true,
      opacity: 0.85,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });
    const ring = new THREE.Mesh(ringGeom, ringMat);
    if (this.camera) {
      ring.quaternion.copy(this.camera.quaternion);
    }
    ring.renderOrder = 3011;
    sphere.add(ring);
  }

  /**
   * Render linear 3D dimension line, end markers, and badge anchor
   */
  renderDimensionLine(p1, p2, labelText) {
    this.visualsGroup.clear();
    const group = new THREE.Group();
    const dist = p1.distanceTo(p2);
    const midpoint = new THREE.Vector3().addVectors(p1, p2).multiplyScalar(0.5);

    // 1. Solid dimension rod
    const line = createThickLineMesh(p1, p2, 1.0, this.getDimensionColor(), !this.xray, true);
    line.userData.adaptive = {
      type: 'rod',
      worldPoint: midpoint.clone(),
      featureLength: dist,
      targetPixels: 1.8,
      maxRatio: 0.025,
      minWorld: 0.015,
      maxWorld: 1.2,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(line);
    group.add(line);

    // 2. End markers (crisp CAD terminal dots)
    const markerGeom = new THREE.SphereGeometry(1.0, 16, 16);
    const markerMat = new THREE.MeshBasicMaterial({
      color: this.getDimensionColor(),
      depthTest: !this.xray,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5
    });

    const m1 = new THREE.Mesh(markerGeom, markerMat);
    m1.position.copy(p1);
    m1.userData.isDimensionLine = true;
    m1.renderOrder = 3026;
    m1.userData.adaptive = {
      type: 'sphere',
      worldPoint: p1.clone(),
      featureLength: dist,
      targetPixels: 3.6,
      maxRatio: 0.075,
      minWorld: 0.03,
      maxWorld: 1.8,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(m1);
    group.add(m1);

    const m2 = new THREE.Mesh(markerGeom, markerMat);
    m2.position.copy(p2);
    m2.userData.isDimensionLine = true;
    m2.renderOrder = 3026;
    m2.userData.adaptive = {
      type: 'sphere',
      worldPoint: p2.clone(),
      featureLength: dist,
      targetPixels: 3.6,
      maxRatio: 0.075,
      minWorld: 0.03,
      maxWorld: 1.8,
      baseRadius: 1.0
    };
    this.updateAdaptiveMesh(m2);
    group.add(m2);

    this.visualsGroup.add(group);

    // 3. Floating 3D Badge at line midpoint
    this.badges = [{
      id: 'measure-main',
      worldPos: midpoint.clone(),
      text: labelText,
      screenX: 0,
      screenY: 0,
      visible: false
    }];
  }

  /**
   * Evaluates whether a measurement should be visible on screen based on:
   * 1. Visibility of measured objects in the scene/tree (if a part is hidden or isolated-out, hide the dimension)
   * 2. Section cut clipping plane (if points are in the cut-away/removed part, hide the dimension)
   */
  isMeasurementVisible(entry) {
    if (!entry) return true;

    // 1. Check if any associated mesh is hidden / invisible / isolated-out
    const meshes = entry.targetMeshes;
    if (meshes && meshes.length > 0 && this.viewer && typeof this.viewer.isMeshVisibleInView === 'function') {
      for (let i = 0; i < meshes.length; i++) {
        const m = meshes[i];
        if (!this.viewer.isMeshVisibleInView(m)) {
          return false; // If one of the objects is hidden, the measurement between them must not show!
        }
      }
    }

    // 2. Check if the measurement is on a cut-away / removed section
    if (this.viewer && this.viewer.sectionActive && this.viewer.sectionPlane) {
      const plane = this.viewer.sectionPlane;

      // CAD Faces: If ANY measured face is COMPLETELY cut away, hide measurement.
      // But as long as every measured face has at least one visible part, it remains visible!
      const faces = entry.targetFaces || (entry.faceData ? [entry.faceData] : (entry.face1 || entry.face2 ? [entry.face1, entry.face2].filter(Boolean) : null));
      if (faces && faces.length > 0) {
        for (let i = 0; i < faces.length; i++) {
          const face = faces[i];
          if (!this.isFaceVisibleUnderPlane(face, plane)) {
            return false;
          }
        }
      }

      // CAD Edges: If ANY measured edge is COMPLETELY cut away, hide measurement.
      const edges = entry.targetEdges || (entry.edgeData ? [entry.edgeData] : (entry.edge1 || entry.edge2 ? [entry.edge1, entry.edge2].filter(Boolean) : null));
      if (edges && edges.length > 0) {
        for (let i = 0; i < edges.length; i++) {
          const edge = edges[i];
          if (!this.isEdgeVisibleUnderPlane(edge, plane)) {
            return false;
          }
        }
      }

      // CAD Cylinders: If ANY measured cylinder is COMPLETELY cut away, hide measurement.
      const cylinders = entry.targetCylinders || (entry.cylData ? [entry.cylData] : (entry.cyl1 || entry.cyl2 ? [entry.cyl1, entry.cyl2].filter(Boolean) : null));
      if (cylinders && cylinders.length > 0) {
        for (let i = 0; i < cylinders.length; i++) {
          const cyl = cylinders[i];
          if (!this.isCylinderVisibleUnderPlane(cyl, plane)) {
            return false;
          }
        }
      }

      // Pure entity measurements (face-face, edge-edge, cyl-cyl, edge-face, etc.) do NOT
      // check discrete targetPoints because the dimension dynamically anchors to the visible slice.
      const isEntityToEntity = (entry.type === 'planes' || entry.type === 'planes_angle' ||
                                entry.type === 'lines_parallel' || entry.type === 'lines_angle' ||
                                entry.type === 'cylinders_distance' || entry.type === 'cylinder_single' ||
                                entry.type === 'edge_single' || entry.type === 'edge_cut_single' ||
                                entry.type === 'line_plane' || entry.type === 'line_plane_angle' ||
                                entry.type === 'line_cylinder' ||
                                entry.type === 'plane_cylinder_distance' || entry.type === 'plane_cylinder_angle');

      if (!isEntityToEntity) {
        const points = entry.targetPoints;
        if (points && points.length > 0) {
          for (let i = 0; i < points.length; i++) {
            const pt = points[i];
            if (pt && plane.distanceToPoint(pt) < -0.005) {
              return false;
            }
          }
        }
        if (entry.worldPos && plane.distanceToPoint(entry.worldPos) < -0.005) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Update 2D screen projections of floating 3D dimension badges
   * Called every frame from requestAnimationFrame in viewer.js
   */
  update() {
    // 0. Continuously update scales of 3D adaptive visual elements (rods, spheres, handles)
    this.updateAdaptiveVisualScales();

    // 1. Synchronize visibility of saved measurements and their 3D groups
    if (this.savedMeasurements && this.savedMeasurements.length > 0) {
      for (let i = 0; i < this.savedMeasurements.length; i++) {
        const sm = this.savedMeasurements[i];
        const isVisible = this.isMeasurementVisible(sm);
        if (sm.group) {
          sm.group.visible = isVisible;
        }
        if (sm.badges) {
          for (let j = 0; j < sm.badges.length; j++) {
            sm.badges[j].measureVisible = isVisible;
          }
        }
      }
    }

    // 2. Synchronize active draft measurement and visuals visibility
    if (this.currentMeasurement) {
      const activeVisible = this.isMeasurementVisible(this.currentMeasurement);
      if (this.visualsGroup) this.visualsGroup.visible = activeVisible;
      if (this.selectionGroup) this.selectionGroup.visible = activeVisible;
      if (this.badges) {
        for (let k = 0; k < this.badges.length; k++) {
          this.badges[k].measureVisible = activeVisible;
        }
      }
    } else if (this.firstSelection) {
      const firstMesh = this.firstSelection.mesh || this.firstSelection.rawHit?.object;
      const firstPt = this.firstSelection.point;
      let firstVisible = true;
      if (firstMesh && this.viewer && typeof this.viewer.isMeshVisibleInView === 'function' && !this.viewer.isMeshVisibleInView(firstMesh)) {
        firstVisible = false;
      }
      if (this.viewer && this.viewer.sectionActive && this.viewer.sectionPlane) {
        if (this.firstSelection.faceData) {
          if (!this.isFaceVisibleUnderPlane(this.firstSelection.faceData, this.viewer.sectionPlane)) {
            firstVisible = false;
          }
        } else if (this.firstSelection.edgeData) {
          if (!this.isEdgeVisibleUnderPlane(this.firstSelection.edgeData, this.viewer.sectionPlane)) {
            firstVisible = false;
          }
        } else if (this.firstSelection.cylData) {
          if (!this.isCylinderVisibleUnderPlane(this.firstSelection.cylData, this.viewer.sectionPlane)) {
            firstVisible = false;
          }
        } else if (firstPt) {
          if (this.viewer.sectionPlane.distanceToPoint(firstPt) < -0.005) {
            firstVisible = false;
          }
        }
      }
      if (this.selectionGroup) this.selectionGroup.visible = firstVisible;
      if (this.badges) {
        for (let k = 0; k < this.badges.length; k++) {
          this.badges[k].measureVisible = firstVisible;
        }
      }
    }

    const allBadges = this.getAllBadges();
    if (allBadges.length === 0 || !this.camera || !this.renderer) return;

    const dom = this.renderer.domElement;
    const rect = dom.getBoundingClientRect();
    const tempV = new THREE.Vector3();
    const camDir = new THREE.Vector3();
    const toPt = new THREE.Vector3();
    if (this.camera && this.camera.getWorldDirection) {
      this.camera.getWorldDirection(camDir);
    }

    for (let i = 0; i < allBadges.length; i++) {
      const badge = allBadges[i];
      if (!badge.worldPos) continue;

      let canShow = badge.measureVisible !== false;

      // Check if badge anchor or its target CAD entities are clipped away by cutting plane
      if (canShow && this.viewer && this.viewer.sectionActive && this.viewer.sectionPlane) {
        const plane = this.viewer.sectionPlane;

        // 1. If badge is attached to cylinders, verify all cylinders are at least partially visible
        if (badge.targetCylinders && badge.targetCylinders.length > 0) {
          for (let c = 0; c < badge.targetCylinders.length; c++) {
            if (!this.isCylinderVisibleUnderPlane(badge.targetCylinders[c], plane)) {
              canShow = false;
              break;
            }
          }
        }

        // 2. If badge is attached to faces, verify all faces are at least partially visible
        if (canShow && badge.targetFaces && badge.targetFaces.length > 0) {
          for (let f = 0; f < badge.targetFaces.length; f++) {
            if (!this.isFaceVisibleUnderPlane(badge.targetFaces[f], plane)) {
              canShow = false;
              break;
            }
          }
        }

        // 3. If badge is attached to edges, verify all edges are at least partially visible
        if (canShow && badge.targetEdges && badge.targetEdges.length > 0) {
          for (let e = 0; e < badge.targetEdges.length; e++) {
            if (!this.isEdgeVisibleUnderPlane(badge.targetEdges[e], plane)) {
              canShow = false;
              break;
            }
          }
        }

        // 4. If badge has discrete target points, verify they are in front of plane
        if (canShow && badge.targetPoints && badge.targetPoints.length > 0) {
          for (let p = 0; p < badge.targetPoints.length; p++) {
            if (badge.targetPoints[p] && plane.distanceToPoint(badge.targetPoints[p]) < -0.005) {
              canShow = false;
              break;
            }
          }
        }

        // 5. Fallback for badges without CAD entities (pure points or custom positions)
        const hasEntities = (badge.targetFaces && badge.targetFaces.length > 0) ||
                            (badge.targetEdges && badge.targetEdges.length > 0) ||
                            (badge.targetCylinders && badge.targetCylinders.length > 0);
        if (canShow && !hasEntities) {
          if (plane.distanceToPoint(badge.worldPos) < -0.005) {
            canShow = false;
          }
        }
      }

      toPt.subVectors(badge.worldPos, this.camera.position);
      const isInFront = camDir.dot(toPt) > 0;

      tempV.copy(badge.worldPos);
      tempV.project(this.camera);

      // In front of camera check (z in [-1, 1] and positive dot along camera forward)
      if (canShow && isInFront && tempV.z >= -1.0 && tempV.z <= 1.0) {
        badge.screenX = (tempV.x * 0.5 + 0.5) * rect.width;
        badge.screenY = (-(tempV.y * 0.5) + 0.5) * rect.height;
        badge.visible = true;
      } else {
        badge.visible = false;
      }

      const ox = badge.offsetX || 0;
      const oy = badge.offsetY || 0;
      const hasOffset = Math.abs(ox) > 4 || Math.abs(oy) > 4;

      // Synchronize DOM elements directly for 60fps zero-latency rendering
      const el = document.getElementById('badge-' + badge.id);
      if (el) {
        el.style.display = badge.visible ? 'block' : 'none';
        if (badge.visible) {
          el.style.left = (badge.screenX + ox) + 'px';
          el.style.top = (badge.screenY + oy) + 'px';
        }
      }

      // Synchronize SVG leader line and anchor point dot
      const svgLine = document.getElementById('badge-line-' + badge.id);
      if (svgLine) {
        if (badge.visible && hasOffset) {
          svgLine.style.display = 'block';
          svgLine.setAttribute('x1', badge.screenX);
          svgLine.setAttribute('y1', badge.screenY);
          svgLine.setAttribute('x2', badge.screenX + ox);
          svgLine.setAttribute('y2', badge.screenY + oy);
        } else {
          svgLine.style.display = 'none';
        }
      }

      const svgDot = document.getElementById('badge-dot-' + badge.id);
      if (svgDot) {
        if (badge.visible && hasOffset) {
          svgDot.style.display = 'block';
          svgDot.setAttribute('cx', badge.screenX);
          svgDot.setAttribute('cy', badge.screenY);
        } else {
          svgDot.style.display = 'none';
        }
      }
    }
  }

  emitUpdate(extra = {}) {
    if (this.onUpdateCallback) {
      this.onUpdateCallback({
        isActive: this.isActive,
        mode: this.mode,
        firstSelection: this.firstSelection,
        secondSelection: this.secondSelection,
        measurement: this.currentMeasurement,
        badges: this.getAllBadges(),
        savedMeasurements: this.savedMeasurements.map(m => m.data),
        prompt: this.statusPrompt,
        radiusPointsCount: this.arcPoints ? this.arcPoints.length : 0,
        keepMeasurementsOnExit: this.keepMeasurementsOnExit,
        ...extra
      });
    }
  }
}

// Global debug helper for browser console
if (typeof window !== 'undefined') {
  window.enableCADDebug = (enabled = true) => {
    window.__CAD_DEBUG__ = enabled;
    try {
      localStorage.setItem('cad_debug', enabled ? 'true' : 'false');
    } catch (_) {}
    console.log(`[CAD Measure] Debug logging ${enabled ? 'ENABLED' : 'DISABLED'}`);
    return enabled;
  };
}
