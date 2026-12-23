// SPDX-FileCopyrightText: 2026 3D TEC <contacto@3dtec.pe>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJ_COLOR } from '@/threejs/libs/constants';
import { Model } from '@/threejs/libs/model/model';
import { ModelObject3D, ModelObjectType } from '@/threejs/libs/model/object';
import { Property, PropertyGroup, PropertyType } from '@/threejs/libs/model/property';
import { createLoadTelemetry } from '@/utils/viewerTelemetry';

const NODE_KIND_TO_TYPE = {
  Shape: ModelObjectType.Shape,
  Link: ModelObjectType.Link,
  Assembly: ModelObjectType.Assembly,
  Group: ModelObjectType.Group,
  Image: ModelObjectType.Image,
};

/**
 * Compute area-weighted, crease-angle-split vertex normals from an indexed BufferGeometry.
 * Keeps flat CAD faces, 90-degree edges, and chamfers razor-sharp while keeping curved
 * fillets/cylinders/organic surfaces smoothly shaded — eliminating the "inflated pillow"
 * artifact caused by averaging normals across sharp shared CAD vertices.
 */
export function computeCreasedNormals(geometry, creaseAngleDeg = 35) {
  if (!geometry || !geometry.attributes || !geometry.attributes.position) {
    return geometry;
  }
  if (geometry.attributes.normal) {
    return geometry;
  }
  if (!geometry.index) {
    geometry.computeVertexNormals();
    return geometry;
  }

  const posAttr = geometry.attributes.position;
  const pos = posAttr.array;
  const vertCount = posAttr.count;
  const idx = geometry.index.array;
  const triCount = Math.floor(idx.length / 3);
  if (triCount === 0 || vertCount === 0) {
    geometry.computeVertexNormals();
    return geometry;
  }

  const rawN = new Float32Array(triCount * 3);
  const unitN = new Float32Array(triCount * 3);
  const counts = new Uint32Array(vertCount);

  for (let t = 0; t < triCount; t++) {
    const t3 = t * 3;
    const i0 = idx[t3];
    const i1 = idx[t3 + 1];
    const i2 = idx[t3 + 2];
    counts[i0]++;
    counts[i1]++;
    counts[i2]++;

    const p0 = i0 * 3;
    const p1 = i1 * 3;
    const p2 = i2 * 3;

    const e1x = pos[p1] - pos[p0];
    const e1y = pos[p1 + 1] - pos[p0 + 1];
    const e1z = pos[p1 + 2] - pos[p0 + 2];

    const e2x = pos[p2] - pos[p0];
    const e2y = pos[p2 + 1] - pos[p0 + 1];
    const e2z = pos[p2 + 2] - pos[p0 + 2];

    // Cross product magnitude = 2 * triangle area (natural area weighting)
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;

    rawN[t3] = nx;
    rawN[t3 + 1] = ny;
    rawN[t3 + 2] = nz;

    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      const inv = 1.0 / len;
      unitN[t3] = nx * inv;
      unitN[t3 + 1] = ny * inv;
      unitN[t3 + 2] = nz * inv;
    }
  }

  // Build compact CSR adjacency table: vertex -> incident triangles
  const offsets = new Uint32Array(vertCount + 1);
  for (let v = 0; v < vertCount; v++) {
    offsets[v + 1] = offsets[v] + counts[v];
  }
  const cursor = new Uint32Array(offsets);
  const vertTris = new Uint32Array(triCount * 3);
  for (let t = 0; t < triCount; t++) {
    const t3 = t * 3;
    vertTris[cursor[idx[t3]]++] = t;
    vertTris[cursor[idx[t3 + 1]]++] = t;
    vertTris[cursor[idx[t3 + 2]]++] = t;
  }

  const cosThresh = Math.cos((creaseAngleDeg * Math.PI) / 180);
  const outPos = new Float32Array(triCount * 9);
  const outNorm = new Float32Array(triCount * 9);

  for (let t = 0; t < triCount; t++) {
    const t3 = t * 3;
    const t9 = t * 9;
    const unx = unitN[t3];
    const uny = unitN[t3 + 1];
    const unz = unitN[t3 + 2];
    const rnx = rawN[t3];
    const rny = rawN[t3 + 1];
    const rnz = rawN[t3 + 2];

    for (let c = 0; c < 3; c++) {
      const v = idx[t3 + c];
      const vp = v * 3;
      const outOff = t9 + c * 3;

      outPos[outOff] = pos[vp];
      outPos[outOff + 1] = pos[vp + 1];
      outPos[outOff + 2] = pos[vp + 2];

      let sx = rnx;
      let sy = rny;
      let sz = rnz;

      const start = offsets[v];
      const end = offsets[v + 1];
      for (let k = start; k < end; k++) {
        const t2 = vertTris[k];
        if (t2 === t) continue;
        const t23 = t2 * 3;
        const dot = unx * unitN[t23] + uny * unitN[t23 + 1] + unz * unitN[t23 + 2];
        if (dot >= cosThresh) {
          sx += rawN[t23];
          sy += rawN[t23 + 1];
          sz += rawN[t23 + 2];
        }
      }

      const slen = Math.hypot(sx, sy, sz);
      if (slen > 1e-12) {
        const inv = 1.0 / slen;
        outNorm[outOff] = sx * inv;
        outNorm[outOff + 1] = sy * inv;
        outNorm[outOff + 2] = sz * inv;
      } else {
        outNorm[outOff] = unx;
        outNorm[outOff + 1] = uny;
        outNorm[outOff + 2] = unz;
      }
    }
  }

  const creasedGeom = new THREE.BufferGeometry();
  creasedGeom.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  creasedGeom.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  creasedGeom.computeBoundingBox();
  creasedGeom.computeBoundingSphere();
  return creasedGeom;
}

export class ImporterGlb {
  constructor() {
    this.model = new Model();
    this.file = null;
    this.document = null;
    this.linkedFilesMap = {};
    this.telemetry = null;
  }

  CanImportExtension(extension) {
    const ext = (extension || '').toUpperCase();
    return ext === 'GLB' || ext === 'GLTF';
  }

  Reset() {
    this.model = new Model();
    this.file = null;
    this.linkedFilesMap = {};
    this.document = {
      LinkedFiles: () => this.linkedFilesMap,
    };
    if (this.telemetry) {
      this.telemetry.cancel();
      this.telemetry = null;
    }
  }

  LoadFile(fileUrl, callback, onProgress = null) {
    this.Reset();
    this.file = fileUrl;
    const telemetry = createLoadTelemetry({ fileUrl, format: 'GLB' }, onProgress);
    this.telemetry = telemetry;
    telemetry.markFetchStart();

    fetch(fileUrl)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Failed to fetch GLB file: HTTP ${response.status}`);
        }
        const buffer = await response.arrayBuffer();
        telemetry.markFetchDone(buffer.byteLength);
        this.ParseBuffer(buffer, callback, telemetry);
      })
      .catch((err) => {
        console.error('[ImporterGlb] LoadFile error:', err);
        telemetry.markError('fetch', err);
        callback(this.model);
      });
  }

  ParseBuffer(arrayBuffer, onFinish, telemetry = null) {
    const loader = new GLTFLoader();
    if (telemetry) {
      telemetry.markPoolStarted(1, 1);
      telemetry.markObjectStart(0, 'GLB_Scene', arrayBuffer.byteLength);
    }
    const startTs = performance.now();

    loader.parse(
      arrayBuffer,
      '',
      (gltf) => {
        try {
          const meshCount = this.BuildModelFromGltf(gltf);
          if (telemetry) {
            telemetry.markObjectDone(0, 'GLB_Scene', performance.now() - startTs, 'ok');
            telemetry.markComplete({ meshesBuilt: meshCount });
          }
        } catch (err) {
          console.error('[ImporterGlb] Error building model from GLB:', err);
          if (telemetry) {
            telemetry.markObjectDone(0, 'GLB_Scene', performance.now() - startTs, 'error', err?.message || String(err));
            telemetry.markError('build', err);
          }
        }
        onFinish(this.model);
      },
      (err) => {
        console.error('[ImporterGlb] GLTFLoader parse error:', err);
        if (telemetry) {
          telemetry.markObjectDone(0, 'GLB_Scene', performance.now() - startTs, 'error', err?.message || String(err));
          telemetry.markError('parse', err);
        }
        onFinish(this.model);
      }
    );
  }

  _convertToPhongMaterial(srcMat, overrideColorHex = '', fallbackColorHex = '', fallbackTransparency = 0) {
    let color = null;
    let transparency = Number.isFinite(fallbackTransparency) ? fallbackTransparency : 0;

    if (overrideColorHex) {
      color = new THREE.Color(overrideColorHex);
    } else if (srcMat && srcMat.color) {
      color = srcMat.color.clone();
    } else if (fallbackColorHex) {
      color = new THREE.Color(fallbackColorHex);
    } else {
      color = new THREE.Color(OBJ_COLOR);
    }

    if (srcMat && typeof srcMat.opacity === 'number' && srcMat.opacity < 0.995) {
      transparency = Math.max(transparency, 1.0 - srcMat.opacity);
    }

    const isTransparent = transparency > 0.005;
    const mat = new THREE.MeshPhongMaterial({
      color,
      transparent: isTransparent,
      opacity: isTransparent ? Math.max(0.05, 1.0 - transparency) : 1.0,
      side: isTransparent ? THREE.DoubleSide : THREE.FrontSide,
    });
    return mat;
  }

  BuildModelFromGltf(gltf) {
    const rootScene = gltf && gltf.scene ? gltf.scene : null;
    if (!rootScene) {
      return 0;
    }

    const processedGeomMap = new Map();
    let totalMeshes = 0;

    const prepareGeometry = (geom) => {
      if (!geom) return geom;
      if (processedGeomMap.has(geom.uuid)) {
        return processedGeomMap.get(geom.uuid);
      }
      const prepared = computeCreasedNormals(geom, 35);
      processedGeomMap.set(geom.uuid, prepared);
      return prepared;
    };

    const convertNode = (threeNode, parentModelObj, parentHidden) => {
      const extras = threeNode.userData || {};
      const hasCadMeta = Boolean(extras.realName || extras.nodeKind || extras.fcType);

      // Direct primitive meshes & native B-Rep edge LineSegments created by GLTFLoader have no CAD extras
      const directPrimitiveMeshes = [];
      const directPrimitiveLines = [];
      const childCadNodes = [];

      if (threeNode.isMesh) {
        directPrimitiveMeshes.push(threeNode);
      } else if (threeNode.isLineSegments) {
        directPrimitiveLines.push(threeNode);
      }
      for (const ch of (threeNode.children || [])) {
        const chExtras = ch.userData || {};
        const chHasMeta = Boolean(chExtras.realName || chExtras.nodeKind || chExtras.fcType);
        if (ch.isMesh && !chHasMeta && (!ch.children || ch.children.length === 0)) {
          directPrimitiveMeshes.push(ch);
        } else if (ch.isLineSegments && !chHasMeta && (!ch.children || ch.children.length === 0)) {
          directPrimitiveLines.push(ch);
        } else {
          childCadNodes.push(ch);
        }
      }

      const realName = extras.realName || threeNode.name || '';
      const label = extras.label || threeNode.name || realName || 'Part';
      const selfVisible = extras.visible !== false;
      const effectiveHidden = parentHidden || !selfVisible;
      const isContainer = (
        extras.nodeKind === 'Assembly' ||
        extras.nodeKind === 'Group' ||
        (directPrimitiveMeshes.length === 0 && childCadNodes.length > 0)
      );

      let objType = NODE_KIND_TO_TYPE[extras.nodeKind];
      if (!objType) {
        objType = isContainer ? ModelObjectType.Group : ModelObjectType.Shape;
      }

      const modelObj = new ModelObject3D();
      modelObj.SetName(label);
      modelObj.SetRealName(realName || label);
      modelObj.SetType(objType);

      if (extras.overrideColorHex) {
        modelObj.SetColor(new THREE.Color(extras.overrideColorHex));
      } else if (extras.colorHex) {
        modelObj.SetColor(new THREE.Color(extras.colorHex));
      } else if (directPrimitiveMeshes.length > 0 && directPrimitiveMeshes[0].material?.color) {
        modelObj.SetColor(directPrimitiveMeshes[0].material.color.clone());
      } else {
        modelObj.SetColor(new THREE.Color(OBJ_COLOR));
      }

      if (extras.linkedFile && realName) {
        this.linkedFilesMap[realName] = extras.linkedFile;
      }

      if (Array.isArray(extras.fcProperties) && extras.fcProperties.length > 0) {
        const pg = new PropertyGroup('CAD Properties');
        for (const prop of extras.fcProperties) {
          if (prop && prop.name !== undefined && prop.value !== undefined) {
            pg.AddProperty(new Property(PropertyType.Text, String(prop.name), String(prop.value)));
          }
        }
        if (pg.PropertyCount() > 0) {
          modelObj.AddPropertyGroup(pg);
        }
      }

      const wrapper = isContainer ? new THREE.Group() : new THREE.Object3D();
      wrapper.name = label;
      wrapper.position.copy(threeNode.position);
      wrapper.quaternion.copy(threeNode.quaternion);
      wrapper.scale.copy(threeNode.scale);

      const overrideHex = extras.overrideColorHex || '';
      const fallbackHex = extras.colorHex || '';
      const fallbackTrans = typeof extras.transparency === 'number' ? extras.transparency : 0;

      for (const srcMesh of directPrimitiveMeshes) {
        if (!srcMesh.geometry) continue;
        const geom = prepareGeometry(srcMesh.geometry);
        let newMat;
        if (Array.isArray(srcMesh.material)) {
          newMat = srcMesh.material.map((m) =>
            this._convertToPhongMaterial(m, overrideHex, fallbackHex, fallbackTrans)
          );
        } else {
          newMat = this._convertToPhongMaterial(srcMesh.material, overrideHex, fallbackHex, fallbackTrans);
        }
        const mesh = new THREE.Mesh(geom, newMat);
        mesh.name = srcMesh.name || label;
        if (srcMesh !== threeNode) {
          mesh.position.copy(srcMesh.position);
          mesh.quaternion.copy(srcMesh.quaternion);
          mesh.scale.copy(srcMesh.scale);
        }
        wrapper.add(mesh);
        modelObj.AddMesh(mesh);
        totalMeshes++;
      }

      // Attach exact native B-Rep topological edges (mode=1 LINES primitives from FreeCAD C++)
      for (const srcLine of directPrimitiveLines) {
        if (!srcLine.geometry) continue;
        const lineMat = new THREE.LineBasicMaterial({
          color: 0x1b2230,
          transparent: true,
          opacity: 0.62,
          depthWrite: false,
        });
        const lineObj = new THREE.LineSegments(srcLine.geometry, lineMat);
        lineObj.name = `${label}_edges`;
        lineObj.userData.isCadEdgeOverlay = true;
        lineObj.userData.isNativeBrepEdges = true;
        lineObj.userData.isHelperMesh = true;
        lineObj.raycast = () => {};
        if (srcLine !== threeNode) {
          lineObj.position.copy(srcLine.position);
          lineObj.quaternion.copy(srcLine.quaternion);
          lineObj.scale.copy(srcLine.scale);
        }
        wrapper.add(lineObj);
      }

      if (modelObj.IsShapeType()) {
        wrapper.visible = !effectiveHidden;
      } else {
        // Keep THREE.Group visible=true so toggling any individual child shape works in ModelObject3D
        wrapper.visible = true;
        modelObj.visibility = !effectiveHidden;
      }

      modelObj.SetObject3d(wrapper);
      this.model.AddObject(modelObj);

      if (parentModelObj) {
        parentModelObj.GetObject3d().add(wrapper);
        parentModelObj.AddChildren(modelObj);
        modelObj.SetParent(parentModelObj);
      }

      for (const childNode of childCadNodes) {
        convertNode(childNode, modelObj, effectiveHidden);
      }

      // If this was a pure wrapper with no CAD metadata and no meshes/children, skip wouldn't occur here
      // since rootScene children are real nodes; empty non-meta nodes still don't hurt.
      void hasCadMeta;
    };

    for (const rootChild of (rootScene.children || [])) {
      convertNode(rootChild, null, false);
    }

    return totalMeshes;
  }
}
