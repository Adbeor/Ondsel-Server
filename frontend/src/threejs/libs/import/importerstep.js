// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
// SPDX-FileCopyrightText: 2026 3D TEC <contacto@3dtec.pe>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';
import occtimportjs from 'occt-import-js';
import { OBJ_COLOR } from '@/threejs/libs/constants';
import { cullDegenerateFaces, buildMesh, linearRgbToColor } from './utils.js';
import { Model } from '@/threejs/libs/model/model';
import { ModelObject3D, ModelObjectType } from '@/threejs/libs/model/object';
import { createLoadTelemetry } from '@/utils/viewerTelemetry';

export class ImporterStep {

  constructor() {
    this.model = new Model();
    this.file = null;
    this.worker = null;
    this.objects = [];
    this.telemetry = null;
  }

  CanImportExtension(extension) {
    return extension.toUpperCase() === 'STEP' || extension.toUpperCase() === 'STP';
  }

  Reset() {
    this.model = new Model();
    this.file = null;
    if (this.worker !== null) {
      this.worker.terminate();
    }
    this.worker = null;
    this.objects = [];
    if (this.telemetry) {
      this.telemetry.cancel();
      this.telemetry = null;
    }
  }

  LoadFile(fileUrl, callback, onProgress = null) {
    this.Reset();
    this.file = fileUrl;
    const telemetry = createLoadTelemetry({ fileUrl, format: 'STEP' }, onProgress);
    this.telemetry = telemetry;
    telemetry.markFetchStart();
    fetch(fileUrl)
      .then(async response => {
        if (!response.ok) {
          throw new Error(`Failed to fetch STEP file: HTTP ${response.status}`);
        }
        const buffer = await response.arrayBuffer();
        telemetry.markFetchDone(buffer.byteLength);
        const fileBuffer = new Uint8Array(buffer);
        this.ImportContent(fileBuffer, callback, telemetry);
      })
      .catch(err => {
        console.error('[ImporterStep] LoadFile error:', err);
        telemetry.markError('fetch', err);
        callback(this.model);
      });
  }

  GetTessellationParams(byteLength) {
    const sizeMB = byteLength / (1024 * 1024);
    if (sizeMB >= 8) {
      return {
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflection: 0.0035,
        angularDeflection: 0.55,
      };
    }
    if (sizeMB >= 2) {
      return {
        linearDeflectionType: 'bounding_box_ratio',
        linearDeflection: 0.002,
        angularDeflection: 0.45,
      };
    }
    return {
      linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: 0.001,
      angularDeflection: 0.35,
    };
  }

  BuildModelFromOcctResult(data, onFinish) {
    if (!data || !Array.isArray(data.meshes) || data.meshes.length === 0) {
      console.warn('[ImporterStep] No meshes produced from STEP file.');
      onFinish(this.model);
      return;
    }

    const meshObjects = new Array(data.meshes.length);
    for (let i = 0; i < data.meshes.length; i++) {
      const resultMesh = data.meshes[i];
      if (!resultMesh || !resultMesh.attributes || !resultMesh.attributes.position || !resultMesh.index) {
        continue;
      }

      const object3d = new ModelObject3D();
      if (resultMesh.name) {
        object3d.SetName(resultMesh.name);
        object3d.SetRealName(resultMesh.name);
      }
      // occt-import-js returns linear RGB; linearRgbToColor handles Three.js color space
      if (resultMesh.color) {
        object3d.SetColor(linearRgbToColor(resultMesh.color));
      } else {
        object3d.SetColor(new THREE.Color(OBJ_COLOR));
      }

      let faceColors = null;
      const brepFaces = resultMesh.brep_faces || [];
      if (brepFaces.length > 0 && brepFaces.every(face => face.color)) {
        faceColors = brepFaces.map(face => ({ color: linearRgbToColor(face.color), transparency: 0 }));
        if (!resultMesh.color) {
          object3d.SetColor(faceColors[0].color);
        }
      }

      const mainObject = new THREE.Object3D();
      const geometry = new THREE.BufferGeometry();

      let posArray = resultMesh.attributes.position.array;
      let idxArray = resultMesh.index.array;
      let normArray = resultMesh.attributes.normal ? resultMesh.attributes.normal.array : null;

      if (!(posArray instanceof Float32Array)) posArray = Float32Array.from(posArray);
      if (!(idxArray instanceof Uint32Array)) idxArray = Uint32Array.from(idxArray);
      if (normArray && !(normArray instanceof Float32Array)) normArray = Float32Array.from(normArray);

      if (!resultMesh.isCulled && idxArray.length <= 150000) {
        cullDegenerateFaces(resultMesh);
        posArray = resultMesh.attributes.position.array;
        idxArray = resultMesh.index.array;
      }

      geometry.setAttribute('position', new THREE.Float32BufferAttribute(posArray, 3));
      if (normArray) {
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normArray, 3));
      } else {
        geometry.computeVertexNormals();
      }
      geometry.setIndex(new THREE.BufferAttribute(idxArray, 1));

      const mesh = buildMesh(geometry, brepFaces, faceColors, object3d.GetColor());
      mainObject.add(mesh);
      object3d.AddMesh(mesh);
      object3d.SetObject3d(mainObject);
      object3d.SetType(ModelObjectType.Shape);
      this.model.AddObject(object3d);
      meshObjects[i] = object3d;
    }

    // Create Tree Structure
    if (data.root && data.root.children && data.root.children.length > 0) {

      const processNode = (node) => {
        const group = new THREE.Group();
        const nodeObj = new ModelObject3D();
        nodeObj.SetType(ModelObjectType.Group);
        nodeObj.SetName(node.name || 'Group');
        nodeObj.SetRealName(node.name || 'Group');
        nodeObj.SetObject3d(group);
        this.model.AddObject(nodeObj);

        if (node.meshes) {
          for (const meshIndex of node.meshes) {
            const meshObj = meshObjects[meshIndex];
            if (!meshObj) continue;
            if (meshObj.parent === null) {
              group.add(meshObj.GetObject3d());
              nodeObj.AddChildren(meshObj);
              meshObj.SetParent(nodeObj);
            } else {
              const cloneObj = new ModelObject3D();
              cloneObj.SetName(meshObj.GetName());
              cloneObj.SetRealName(meshObj.GetRealName());
              cloneObj.SetColor(meshObj.GetColor().clone());
              cloneObj.SetType(ModelObjectType.Shape);
              const clonedThree = new THREE.Object3D();
              const origThree = meshObj.GetObject3d();
              clonedThree.name = origThree.name;
              clonedThree.position.copy(origThree.position);
              clonedThree.quaternion.copy(origThree.quaternion);
              clonedThree.scale.copy(origThree.scale);
              origThree.traverse(ch => {
                if (ch.isMesh) {
                  const mat = ch.material
                    ? (Array.isArray(ch.material) ? ch.material.map(m => m.clone()) : ch.material.clone())
                    : undefined;
                  const clonedMesh = new THREE.Mesh(ch.geometry, mat);
                  clonedMesh.name = ch.name;
                  clonedMesh.position.copy(ch.position);
                  clonedMesh.quaternion.copy(ch.quaternion);
                  clonedMesh.scale.copy(ch.scale);
                  clonedThree.add(clonedMesh);
                  cloneObj.AddMesh(clonedMesh);
                }
              });
              cloneObj.SetObject3d(clonedThree);
              this.model.AddObject(cloneObj);
              group.add(clonedThree);
              nodeObj.AddChildren(cloneObj);
              cloneObj.SetParent(nodeObj);
            }
          }
        }

        if (node.children) {
          for (const childNode of node.children) {
            const childObj = processNode(childNode);
            if (childObj && childObj.parent === null) {
              group.add(childObj.GetObject3d());
              nodeObj.AddChildren(childObj);
              childObj.SetParent(nodeObj);
            }
          }
        }

        return nodeObj;
      };

      for (const root of data.root.children) {
        processNode(root);
      }
    }

    onFinish(this.model);
  }

  ImportContent(fileContent, onFinish, telemetry = null) {
    const params = this.GetTessellationParams(fileContent.byteLength);
    const skipCull = fileContent.byteLength >= 4 * 1024 * 1024;
    if (telemetry) {
      telemetry.markPoolStarted(1, 1);
      telemetry.markObjectStart(0, 'STEP_Document', fileContent.byteLength);
    }
    const startTs = performance.now();

    if (typeof Worker !== 'undefined') {
      try {
        const worker = new Worker('/occt-import-js/dist/occt-import-js-worker.js');
        this.worker = worker;
        let settled = false;

        const cleanupWorker = () => {
          if (this.worker === worker) {
            this.worker = null;
          }
          try {
            worker.terminate();
          } catch (e) {
            // ignore
          }
        };

        const timeoutTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          console.error('[ImporterStep] STEP Web Worker timed out after 120s');
          cleanupWorker();
          if (telemetry) {
            telemetry.markObjectDone(0, 'STEP_Document', performance.now() - startTs, 'timeout', 'timeout 120s');
            telemetry.markError('tessellate', new Error('STEP worker timed out after 120s'));
          }
          onFinish(this.model);
        }, 120000);

        worker.addEventListener('message', (ev) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          const { result, error } = ev.data || {};
          cleanupWorker();
          if (error) {
            console.error('[ImporterStep] Worker reported error:', error);
            if (telemetry) {
              telemetry.markObjectDone(0, 'STEP_Document', performance.now() - startTs, 'error', error);
              telemetry.markError('tessellate', new Error(error));
            }
          } else if (telemetry) {
            telemetry.markObjectDone(0, 'STEP_Document', performance.now() - startTs, 'ok');
          }
          this.BuildModelFromOcctResult(result, (m) => {
            if (telemetry) telemetry.markComplete({ meshesBuilt: result?.meshes?.length || 0 });
            onFinish(m);
          });
        });

        worker.addEventListener('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          console.error('[ImporterStep] Worker crashed:', err);
          cleanupWorker();
          if (telemetry) {
            telemetry.markObjectDone(0, 'STEP_Document', performance.now() - startTs, 'error', err.message || 'worker crash');
            telemetry.markError('worker', err);
          }
          onFinish(this.model);
        });

        const transferList = (fileContent && fileContent.buffer instanceof ArrayBuffer)
          ? [fileContent.buffer]
          : [];

        worker.postMessage(
          {
            id: 0,
            format: 'step',
            buffer: fileContent,
            params,
            skipCull,
          },
          transferList
        );
        return;
      } catch (e) {
        console.warn('[ImporterStep] Failed to start Web Worker, falling back to main thread:', e);
      }
    }

    // Fallback: main thread (only if Web Workers unavailable)
    occtimportjs()
      .then(occt => {
        let data = occt.ReadStepFile(fileContent, params);
        if (!data || !data.meshes || data.meshes.length === 0) {
          data = occt.ReadStepFile(fileContent, null);
        }
        this.BuildModelFromOcctResult(data, (m) => {
          if (telemetry) telemetry.markComplete({ meshesBuilt: data?.meshes?.length || 0 });
          onFinish(m);
        });
      })
      .catch(err => {
        console.error('[ImporterStep] Main-thread STEP import error:', err);
        if (telemetry) telemetry.markError('main_thread', err);
        onFinish(this.model);
      });
  }

  AddNode(parentObj, node) {
    // A leaf node with one mesh is that mesh object; anything else becomes a group
    let nodeObj;
    if (node.children.length === 0 && node.meshes.length === 1) {
      nodeObj = this.model.GetObjects()[node.meshes[0]];
    } else {
      nodeObj = new ModelObject3D();
      nodeObj.SetType(ModelObjectType.Group);
      nodeObj.SetName(node.name);
      nodeObj.SetRealName(node.name);
      nodeObj.SetObject3d(new THREE.Group());
      this.model.AddObject(nodeObj);
      for (let meshIndex of node.meshes) {
        this.AttachNode(nodeObj, this.model.GetObjects()[meshIndex]);
      }
      for (let child of node.children) {
        this.AddNode(nodeObj, child);
      }
    }
    if (parentObj) {
      this.AttachNode(parentObj, nodeObj);
    }
  }

  AttachNode(parentObj, childObj) {
    parentObj.AddChildren(childObj);
    parentObj.GetObject3d().add(childObj.GetObject3d());
    childObj.SetParent(parentObj);
  }
}
