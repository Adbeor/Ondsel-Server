// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';
import occtimportjs from 'occt-import-js';
import { OBJ_COLOR } from '@/threejs/libs/constants';
import { cullDegenerateFaces } from './utils.js';
import { Model } from '@/threejs/libs/model/model';
import {ModelObject3D, ModelObjectType} from '@/threejs/libs/model/object';

export class ImporterStep {

  constructor() {
    this.model = new Model ();
    this.file = null;
    this.worker = null;
    this.objects = [];
  }

  CanImportExtension(extension) {
    return extension.toUpperCase() === 'STEP' || extension.toUpperCase() === 'STP';
  }

  Reset() {
    this.model = new Model ();
    this.file = null;
    if (this.worker !== null) {
      this.worker.terminate();
    }
    this.worker = null;
    this.objects = [];
  }

  LoadFile(fileUrl, callback) {
    this.Reset();
    this.file = fileUrl;
    fetch(fileUrl).then(async response => {
      let buffer = await response.arrayBuffer ();
      let fileBuffer = new Uint8Array (buffer);
      this.ImportContent(fileBuffer, callback);
    });
  }

  ImportContent (fileContent, onFinish) {

    occtimportjs().then (occt => {
      let data = occt.ReadStepFile(fileContent, {
        linearDeflectionType: 'absolute_value',
        linearDeflection: 0.1,
        angularDeflection: 0.35
      });
      if (!data || !data.meshes || data.meshes.length === 0) {
        data = occt.ReadStepFile(fileContent, null);
      }
      for (let resultMesh of data.meshes) {

        let object3d = new ModelObject3D ();
        if (resultMesh.name) {
          object3d.SetName(resultMesh.name);
          object3d.SetRealName(resultMesh.name);
        }
        if (resultMesh.color) {
          object3d.SetColor(new THREE.Color(resultMesh.color[0], resultMesh.color[1], resultMesh.color[2]));
        } else {
          object3d.SetColor(new THREE.Color(OBJ_COLOR));
        }

        let mainObject = new THREE.Object3D();
        let geometry = new THREE.BufferGeometry();

        let posArray = resultMesh.attributes.position.array;
        let idxArray = resultMesh.index.array;
        let normArray = resultMesh.attributes.normal ? resultMesh.attributes.normal.array : null;

        if (!(posArray instanceof Float32Array)) posArray = Float32Array.from(posArray);
        if (!(idxArray instanceof Uint32Array)) idxArray = Uint32Array.from(idxArray);
        if (normArray && !(normArray instanceof Float32Array)) normArray = Float32Array.from(normArray);

        if (!resultMesh.isCulled) {
          cullDegenerateFaces(resultMesh);
          posArray = resultMesh.attributes.position.array;
          idxArray = resultMesh.index.array;
        }

        geometry.setAttribute('position', new THREE.Float32BufferAttribute(posArray, 3));
        if (normArray) {
          geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normArray, 3));
        }
        geometry.setIndex(new THREE.BufferAttribute(idxArray, 1));
        let material = new THREE.MeshPhongMaterial({color: object3d.GetColor()})
        const mesh = new THREE.Mesh (geometry, material);
        mainObject.add(mesh);
        object3d.AddMesh(mesh);
        object3d.SetObject3d(mainObject);
        object3d.SetType(ModelObjectType.Shape);
        this.model.AddObject(object3d);
      }

      // Create Tree Structure
      if (data.root && data.root.children && data.root.children.length > 0) {
        const meshObjects = this.model.GetObjects().slice(0, data.meshes.length);

        const processNode = (node) => {
          const group = new THREE.Group();
          const nodeObj = new ModelObject3D();
          nodeObj.SetType(ModelObjectType.Group);
          nodeObj.SetName(node.name || 'Group');
          nodeObj.SetRealName(node.name || 'Group');
          nodeObj.SetObject3d(group);
          this.model.AddObject(nodeObj);

          if (node.meshes) {
            for (let meshIndex of node.meshes) {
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
                const clonedThree = meshObj.GetObject3d().clone(true);
                clonedThree.traverse(ch => {
                  if (ch.isMesh && ch.material) {
                    ch.material = ch.material.clone();
                    cloneObj.AddMesh(ch);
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
            for (let childNode of node.children) {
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

        for (let root of data.root.children) {
          processNode(root);
        }
      }
      onFinish(this.model);
    });

  }
}
