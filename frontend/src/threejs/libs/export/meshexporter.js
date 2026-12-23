// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 3D TEC / Ondsel Lens

import * as THREE from 'three';

/**
 * Export an array of THREE.Mesh objects into a binary STL file and trigger download.
 * @param {THREE.Mesh[]} meshes 
 * @param {string} filename 
 */
export function exportMeshesToBinarySTL(meshes, filename = 'selection.stl') {
  if (!meshes || meshes.length === 0) {
    throw new Error('No meshes to export');
  }

  let totalTriangles = 0;
  const validMeshes = [];

  for (const mesh of meshes) {
    if (!mesh || !mesh.geometry) continue;
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) continue;

    const count = geo.index ? geo.index.count : pos.count;
    totalTriangles += Math.floor(count / 3);
    validMeshes.push(mesh);
  }

  if (totalTriangles === 0) {
    throw new Error('Selected objects have no 3D triangles to export');
  }

  // Binary STL format:
  // 80 bytes: Header
  // 4 bytes: uint32 number of facets
  // Each facet (50 bytes):
  //   3x float32 normal (12 bytes)
  //   3x float32 vertex 1 (12 bytes)
  //   3x float32 vertex 2 (12 bytes)
  //   3x float32 vertex 3 (12 bytes)
  //   1x uint16 attribute byte count (2 bytes)
  const bufferSize = 84 + totalTriangles * 50;
  const buffer = new ArrayBuffer(bufferSize);
  const view = new DataView(buffer);

  // Write header: 80 bytes
  const headerStr = 'Exported from Ondsel Lens 3D Viewer';
  for (let i = 0; i < 80; i++) {
    view.setUint8(i, i < headerStr.length ? headerStr.charCodeAt(i) : 0);
  }

  // Write triangle count
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const edge1 = new THREE.Vector3();
  const edge2 = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (const mesh of validMeshes) {
    mesh.updateMatrixWorld(true);
    const matrix = mesh.matrixWorld;
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    const index = geo.index;
    const count = index ? index.count : pos.count;

    for (let i = 0; i < count; i += 3) {
      const idxA = index ? index.getX(i) : i;
      const idxB = index ? index.getX(i + 1) : i + 1;
      const idxC = index ? index.getX(i + 2) : i + 2;

      vA.fromBufferAttribute(pos, idxA).applyMatrix4(matrix);
      vB.fromBufferAttribute(pos, idxB).applyMatrix4(matrix);
      vC.fromBufferAttribute(pos, idxC).applyMatrix4(matrix);

      // Compute normal (CCW order): (vB - vA) x (vC - vA)
      edge1.subVectors(vB, vA);
      edge2.subVectors(vC, vA);
      normal.crossVectors(edge1, edge2).normalize();

      // Normal
      view.setFloat32(offset, isNaN(normal.x) ? 0 : normal.x, true);
      view.setFloat32(offset + 4, isNaN(normal.y) ? 0 : normal.y, true);
      view.setFloat32(offset + 8, isNaN(normal.z) ? 0 : normal.z, true);
      offset += 12;

      // Vertex A
      view.setFloat32(offset, vA.x, true);
      view.setFloat32(offset + 4, vA.y, true);
      view.setFloat32(offset + 8, vA.z, true);
      offset += 12;

      // Vertex B
      view.setFloat32(offset, vB.x, true);
      view.setFloat32(offset + 4, vB.y, true);
      view.setFloat32(offset + 8, vB.z, true);
      offset += 12;

      // Vertex C
      view.setFloat32(offset, vC.x, true);
      view.setFloat32(offset + 4, vC.y, true);
      view.setFloat32(offset + 8, vC.z, true);
      offset += 12;

      // Attribute byte count (0)
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }

  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  triggerBrowserDownload(blob, filename.endsWith('.stl') ? filename : `${filename}.stl`);
}

/**
 * Export an array of THREE.Mesh objects into an OBJ file and trigger download.
 * @param {THREE.Mesh[]} meshes 
 * @param {string} filename 
 */
export function exportMeshesToOBJ(meshes, filename = 'selection.obj') {
  if (!meshes || meshes.length === 0) {
    throw new Error('No meshes to export');
  }

  let output = '# Exported from Ondsel Lens 3D Viewer\n';
  let vertexOffset = 1;
  const v = new THREE.Vector3();

  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m];
    if (!mesh || !mesh.geometry) continue;
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) continue;

    mesh.updateMatrixWorld(true);
    const matrix = mesh.matrixWorld;
    const name = mesh.name || `Object_${m + 1}`;
    output += `o ${name}\n`;

    // Vertices
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(matrix);
      output += `v ${v.x.toFixed(6)} ${v.y.toFixed(6)} ${v.z.toFixed(6)}\n`;
    }

    // Faces
    const index = geo.index;
    const count = index ? index.count : pos.count;
    for (let i = 0; i < count; i += 3) {
      const idxA = (index ? index.getX(i) : i) + vertexOffset;
      const idxB = (index ? index.getX(i + 1) : i + 1) + vertexOffset;
      const idxC = (index ? index.getX(i + 2) : i + 2) + vertexOffset;
      output += `f ${idxA} ${idxB} ${idxC}\n`;
    }

    vertexOffset += pos.count;
  }

  const blob = new Blob([output], { type: 'text/plain' });
  triggerBrowserDownload(blob, filename.endsWith('.obj') ? filename : `${filename}.obj`);
}

function triggerBrowserDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
