// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';

export function fitCameraToSelection(camera, controls, selection, fitOffset = 1.2) {
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  const box = new THREE.Box3();

  const expandByVisible = (node) => {
    if (!node || node.visible === false) return;
    if (node.isMesh && node.geometry) {
      if (!node.geometry.boundingBox) {
        node.geometry.computeBoundingBox();
      }
      if (node.geometry.boundingBox) {
        const meshBox = node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld);
        box.union(meshBox);
      }
    }
    if (node.children) {
      for (const child of node.children) {
        expandByVisible(child);
      }
    }
  };

  if (selection) {
    if (selection.updateWorldMatrix) {
      selection.updateWorldMatrix(true, true);
    }
    if (Array.isArray(selection)) {
      for (const object of selection) {
        expandByVisible(object);
      }
    } else {
      expandByVisible(selection);
    }
  }

  if (box.isEmpty()) {
    if (Array.isArray(selection)) {
      for (const object of selection) {
        box.expandByObject(object);
      }
    } else {
      box.setFromObject(selection);
    }
  }

  box.getSize(size);
  box.getCenter(center);

  const maxSize = Math.max(size.x, size.y, size.z);
  const fitHeightDistance = maxSize / (2 * Math.atan(Math.PI * camera.fov / 360));
  const fitWidthDistance = fitHeightDistance / camera.aspect;
  const distance = fitOffset * Math.max(fitHeightDistance, fitWidthDistance);

  // Keep camera.up strictly locked to world Z-axis (0, 0, 1) and level horizon
  camera.up.set(0, 0, 1);

  const direction = controls.target.clone()
    .sub(camera.position)
    .normalize()
    .multiplyScalar(distance);

  // If camera is collinear with target, use standard isometric CAD direction
  if (direction.lengthSq() < 0.001 || (Math.abs(direction.x) < 0.001 && Math.abs(direction.y) < 0.001)) {
    direction.set(-1, 1, -1).normalize().multiplyScalar(distance);
  }

  controls.maxDistance = distance * 10;
  controls.target.copy(center);

  camera.near = distance / 100;
  camera.far = distance * 100;
  camera.updateProjectionMatrix();

  camera.position.copy(controls.target).sub(direction);
  camera.lookAt(controls.target);

  if (controls._eye) {
    controls._eye.subVectors(camera.position, controls.target);
  }

  controls.update();
}


export function getSelectedObject(raycaster, camera, pointer, main_object) {
  raycaster.setFromCamera(pointer, camera);
  const intersects = raycaster.intersectObject(main_object, true );
  if (intersects.length > 0) {
    for ( let i = 0; i < intersects.length; i ++ ) {
      const intersectedObj = intersects[i];
      if (intersectedObj.object.isMesh) {
        return intersectedObj.object;
      }
    }
  }
}
