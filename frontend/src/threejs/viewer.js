// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
// SPDX-FileCopyrightText: 2026 Amritpal Singh <amrit3701@gmail.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import * as THREE from 'three';

if (typeof window !== 'undefined') {
  window.__THREE__ = THREE;
}

// Eliminate coplanar Z-fighting / stippling noise in section cuts.
// When a section clipping plane cuts coplanar with geometry faces (e.g. pocket floors, step faces),
// perspective interpolation jitter in IEEE 754 float32 causes fragments to oscillate around 0,
// creating static salt-and-pepper noise and breaking manifold parity in stencil capping.
// Introducing an epsilon tolerance (clipBias) ensures all coplanar fragments evaluate cleanly.
if (THREE.ShaderChunk && THREE.ShaderChunk.clipping_planes_fragment) {
  THREE.ShaderChunk.clipping_planes_fragment = THREE.ShaderChunk.clipping_planes_fragment
    .replaceAll(
      'dot( vClipPosition, plane.xyz ) > plane.w',
      'dot( vClipPosition, plane.xyz ) > ( plane.w + max( 0.001, abs( plane.w ) * 0.0001 ) )'
    )
    .replaceAll(
      'dot( - vViewPosition, plane.xyz ) > plane.w',
      'dot( - vViewPosition, plane.xyz ) > ( plane.w + max( 0.001, abs( plane.w ) * 0.0001 ) )'
    );
}
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TrackballControls } from 'three/addons/controls/TrackballControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import { fitCameraToSelection, getSelectedObject } from '@/threejs/cameraUtils'
import { Importer } from '@/threejs/libs/import/importer';
import { computeCreasedNormals } from '@/threejs/libs/import/importerglb';
import { OBJ_COLOR, OBJ_HIGHLIGHTED_COLOR, EDGE_COLOR } from '@/threejs/libs/constants';
import { getMeshesFromScene } from '@/threejs/libs/utils/sceneutils';
import { ModelObjectType } from '@/threejs/libs/model/object';
import { MeasurementTool, fitCircle2D, getOrthonormalBasis } from '@/threejs/measurementTool';


const ViewerConfig = {
  showEdges: false,
  showAxisHelper: true,
}

// --- Procedural Vector CAD Hatching & Multi-Object Capping System ---
// Soft, architectural pastel palette (clean, washed, elegant CAD drafting look)
const SECTION_PALETTES_PASTEL = [
  // 1. Soft Sky Blue (45 deg)
  { bg: '#bfdbfe', line: '#1e40af', angle: Math.PI / 4 },
  // 2. Soft Warm Amber Peach (135 deg)
  { bg: '#fde68a', line: '#854d0e', angle: (3 * Math.PI) / 4 },
  // 3. Soft Mint Seafoam (45 deg)
  { bg: '#a7f3d0', line: '#065f46', angle: Math.PI / 4 },
  // 4. Soft Lavender Amethyst (135 deg)
  { bg: '#e9d5ff', line: '#581c87', angle: (3 * Math.PI) / 4 },
  // 5. Soft Coral Rose (45 deg)
  { bg: '#fecdd3', line: '#9f1239', angle: Math.PI / 4 },
  // 6. Soft Aqua Cyan (135 deg)
  { bg: '#a5f3fc', line: '#155e75', angle: (3 * Math.PI) / 4 },
  // 7. Soft Sun Gold (45 deg)
  { bg: '#fef08a', line: '#713f12', angle: Math.PI / 4 },
  // 8. Soft Titanium Slate (135 deg)
  { bg: '#cbd5e1', line: '#1e293b', angle: (3 * Math.PI) / 4 },
  // 9. Soft Orchid Pink (45 deg)
  { bg: '#f5d0fe', line: '#86198f', angle: Math.PI / 4 },
  // 10. Soft Lime Pear (135 deg)
  { bg: '#d9f99d', line: '#3f6212', angle: (3 * Math.PI) / 4 },
  // 11. Soft Periwinkle (45 deg)
  { bg: '#c7d2fe', line: '#3730a3', angle: Math.PI / 4 },
  // 12. Soft Apricot Tangerine (135 deg)
  { bg: '#fed7aa', line: '#9a3412', angle: (3 * Math.PI) / 4 }
];

// High-contrast vivid palette
const SECTION_PALETTES_VIVID = [
  // 1. Vivid Cobalt Blue (45 deg)
  { bg: '#60a5fa', line: '#1e3a8a', angle: Math.PI / 4 },
  // 2. Vivid Warm Amber Orange (135 deg)
  { bg: '#f59e0b', line: '#78350f', angle: (3 * Math.PI) / 4 },
  // 3. Vivid Emerald Mint Green (45 deg)
  { bg: '#10b981', line: '#064e3b', angle: Math.PI / 4 },
  // 4. Vivid Royal Purple / Amethyst (135 deg)
  { bg: '#a855f7', line: '#4c1d95', angle: (3 * Math.PI) / 4 },
  // 5. Vivid Coral Rose Crimson (45 deg)
  { bg: '#f43f5e', line: '#881337', angle: Math.PI / 4 },
  // 6. Vivid Oceanic Cyan Teal (135 deg)
  { bg: '#06b6d4', line: '#164e63', angle: (3 * Math.PI) / 4 },
  // 7. Vivid Sun Gold Yellow (45 deg)
  { bg: '#eab308', line: '#713f12', angle: Math.PI / 4 },
  // 8. Cool Titanium Slate (135 deg)
  { bg: '#94a3b8', line: '#0f172a', angle: (3 * Math.PI) / 4 },
  // 9. Vivid Orchid Fuchsia (45 deg)
  { bg: '#d946ef', line: '#701a75', angle: Math.PI / 4 },
  // 10. Vivid Lime Green (135 deg)
  { bg: '#84cc16', line: '#365314', angle: (3 * Math.PI) / 4 },
  // 11. Vivid Indigo Periwinkle (45 deg)
  { bg: '#6366f1', line: '#312e81', angle: Math.PI / 4 },
  // 12. Vivid Burnt Tangerine (135 deg)
  { bg: '#f97316', line: '#7c2d12', angle: (3 * Math.PI) / 4 }
];

const HATCH_VERTEX_SHADER = `
varying vec2 vPos;

void main() {
  vPos = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const HATCH_FRAGMENT_SHADER = `
#ifdef GL_OES_standard_derivatives
#extension GL_OES_standard_derivatives : enable
#endif

precision highp float;

uniform vec3 uBgColor;
uniform vec3 uLineColor;
uniform float uAngle;
uniform float uSpacing;
uniform float uLineWidth;
uniform float uStyle; // 0.0: diagonal, 1.0: cross, 2.0: solid

varying vec2 vPos;

void main() {
  if (uStyle > 1.5) {
    gl_FragColor = vec4(uBgColor, 1.0);
    return;
  }

  float cosA = cos(uAngle);
  float sinA = sin(uAngle);
  vec2 rot = vec2(vPos.x * cosA - vPos.y * sinA, vPos.x * sinA + vPos.y * cosA);

  // Primary parallel lines (rot.x)
  float u1 = rot.x / uSpacing;
  float dist1 = abs(fract(u1 + 0.5) - 0.5) * uSpacing;
  float px1 = fwidth(rot.x);
  float hw1 = max(uLineWidth * 0.5, px1 * 0.75);
  float aa1 = max(px1, 0.001);
  float line1 = 1.0 - smoothstep(hw1 - aa1 * 0.5, hw1 + aa1 * 0.5, dist1);

  float finalLine = line1;

  if (uStyle > 0.5) {
    // Cross-hatch perpendicular lines (rot.y)
    float u2 = rot.y / uSpacing;
    float dist2 = abs(fract(u2 + 0.5) - 0.5) * uSpacing;
    float px2 = fwidth(rot.y);
    float hw2 = max(uLineWidth * 0.5, px2 * 0.75);
    float aa2 = max(px2, 0.001);
    float line2 = 1.0 - smoothstep(hw2 - aa2 * 0.5, hw2 + aa2 * 0.5, dist2);

    finalLine = max(line1, line2);
  }

  vec3 col = mix(uBgColor, uLineColor, clamp(finalLine, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

export class Viewer {

  constructor(url, width, height, viewport, window, onLoadCallback, onModelClickCallback=null, onLoadProgressCallback=null) {
    this.url = url;
    this.width = width;
    this.height = height;
    this.viewport = viewport;
    this.window = window;
    if (typeof window !== 'undefined') {
      window.__ondsel_viewer = this;
    }
    this.obj = null;
    this.lineSegments = null;
    this.axisHelper = null
    this.scene = null;
    this.renderer = null;
    this.controls = null;
    this.camera = null;
    this.objLoader = new OBJLoader();
    this.pointer = new THREE.Vector2();
    this.raycaster = new THREE.Raycaster();
    this.selectedObjs = [];
    this.isolatedObject = null;
    this.isolatedObjects = null;
    this.onContextMenuCallback = null;
    this.pointerDownPos = { x: 0, y: 0 };
    this.pointerDownTime = 0;
    this.rightPointerDownPos = { x: 0, y: 0 };
    this.rightPointerDownTime = 0;
    this.onLoadCallback = onLoadCallback;
    this.onModelClickCallback = onModelClickCallback;
    this.onLoadProgressCallback = onLoadProgressCallback;
    this.importer = new Importer();
    this.model = null;

    let savedNavStyle = 'orbit';
    try {
      const stored = localStorage.getItem('ondsel_nav_style');
      if (stored) {
        if (stored === 'trackball' && !localStorage.getItem('ondsel_nav_style_explicit_trackball')) {
          savedNavStyle = 'orbit';
          localStorage.setItem('ondsel_nav_style', 'orbit');
        } else if (['orbit', 'touchpad', 'cad', 'blender', 'trackball'].includes(stored)) {
          savedNavStyle = stored;
        }
      }
    } catch (_) {}
    this.navigationStyle = savedNavStyle;

    let savedInvertY = false;
    try {
      const stored = localStorage.getItem('ondsel_invert_y_v2');
      if (stored !== null) {
        savedInvertY = (stored === 'true');
      }
    } catch (_) {}
    this.invertY = savedInvertY;

    this.isShiftDown = false;
    this.isAltDown = false;
    this.isPointerDown = false;
    let savedShowPivotAlways = false;
    try {
      savedShowPivotAlways = (localStorage.getItem('ondsel_show_pivot_always') === 'true');
    } catch (_) {}
    this.showPivotAlways = savedShowPivotAlways;
    this.pivotIndicator = null;
    this._pivotFlashActive = false;
    this._pivotFlashTimer = null;
    this._lastCameraMoveTime = 0;
    this.onNavigationStyleChangedCallback = null;
    this.onNavigationChange = null;
    this.onModifierChange = null;

    this.initViewer();
  }

  initViewer() {
    const VIEW_ANGLE = 45;
    const ASPECT = this.width / this.height;
    const NEAR = 0.1;
    const FAR = 20000;

    this.scene = new THREE.Scene();

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      stencil: true
    });
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(0xFFFF00, 0); // the default
    this.renderer.setPixelRatio(window.devicePixelRatio * 1.5);
    this.renderer.setSize(this.width, this.height);

    this.initSectionAnalysis();

    this.camera = new THREE.PerspectiveCamera(
      VIEW_ANGLE, // Field of view
      ASPECT, // Aspect ratio
      NEAR, // Near plane
      FAR, // Far plane
    );

    // Position the camera along the negative Y-axis
    this.camera.position.set(1, -1, 1);
    // Set the camera's "up" vector to the Z-axis
    this.camera.up.set(0, 0, 1);

    this.scene.add(this.camera);

    this.createLights();

    this.initControls();
    this.initPivotIndicator();
    this.measurementTool = new MeasurementTool(this);

    this.loadOBJ();

    this.onPointerDownHandler = this.onPointerDown.bind(this);
    this.onPointerMoveHandler = this.onPointerMove.bind(this);
    this.onPointerUpHandler = this.onPointerUp.bind(this);
    this.onContextMenuHandler = this.onContextMenu.bind(this);
    this.onDblClickHandler = this.onDblClick.bind(this);

    this.viewport.addEventListener('pointerdown', this.onPointerDownHandler);
    this.viewport.addEventListener('pointermove', this.onPointerMoveHandler);
    this.viewport.addEventListener('pointerup', this.onPointerUpHandler);
    this.viewport.addEventListener('contextmenu', this.onContextMenuHandler);
    this.viewport.addEventListener('dblclick', this.onDblClickHandler);

    this.isPointerOver = false;
    this.onPointerEnterHandler = (e) => {
      this.isPointerOver = true;
      if (e) {
        this.isShiftDown = !!e.shiftKey;
        this.isAltDown = !!e.altKey;
        if (typeof this.onModifierChange === 'function') {
          this.onModifierChange(this.isShiftDown || this.isAltDown);
        }
        this.updateCursor();
      }
    };
    this.onPointerLeaveHandler = () => {
      this.isPointerOver = false;
      this.isPointerDown = false;
      this.lastPointerPos = null;
      this.isShiftDown = false;
      this.isAltDown = false;
      if (typeof this.onModifierChange === 'function') {
        this.onModifierChange(false);
      }
      this.updateCursor();
    };
    this.viewport.addEventListener('pointerenter', this.onPointerEnterHandler);
    this.viewport.addEventListener('pointerleave', this.onPointerLeaveHandler);
    if (this.renderer && this.renderer.domElement) {
      this.renderer.domElement.addEventListener('pointerenter', this.onPointerEnterHandler);
      this.renderer.domElement.addEventListener('pointerleave', this.onPointerLeaveHandler);
    }
    this.onWindowPointerUpHandler = () => {
      this.isPointerDown = false;
      if (this.sectionTransformControl && this.sectionActive && this.sectionShowGizmo) {
        this.sectionTransformControl.enabled = true;
      }
      if (this._isDraggingSectionPlane) {
        this._isDraggingSectionPlane = false;
        if (this.controls) {
          this.controls.enabled = true;
          if (this.controls.state !== undefined) this.controls.state = -1;
          if (this.controls._state !== undefined) this.controls._state = 0;
        }
      }
    };
    window.addEventListener('pointerup', this.onWindowPointerUpHandler);

    this.onWindowResizeHandler = () => {
      if (!this.viewport || !this.renderer || !this.camera) return;
      const w = this.viewport.clientWidth || this.width || window.innerWidth;
      const h = this.viewport.clientHeight || this.height || window.innerHeight;
      this.width = w;
      this.height = h;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      if (this.controls && typeof this.controls.handleResize === 'function') {
        this.controls.handleResize();
      }
    };
    window.addEventListener('resize', this.onWindowResizeHandler);

    this._isDestroyed = false;
    this._animFrameId = null;
    this._boundAnimate = this.animate.bind(this);
    this.displayMode = 'flatlines';
    try {
      const savedDisp = localStorage.getItem('ondsel_display_mode');
      if (savedDisp === 'flatlines' || savedDisp === 'shaded' || savedDisp === 'wireframe') {
        this.displayMode = savedDisp;
      }
    } catch (_) {}
    this.showAxes = true;
    try {
      const savedAxes = localStorage.getItem('ondsel_show_axes');
      if (savedAxes !== null) {
        this.showAxes = (savedAxes === 'true');
      }
    } catch (_) {}
    this._isDarkTheme = false;
    this._edgeGeomCache = new Map();
    this._edgeBuildGen = 0;
    this._edgeBuildRafId = null;
    this._edgeLineMaterial = new THREE.LineBasicMaterial({
      color: 0x1b2230,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });
    this.animate();
  }

  animate() {
    if (this._isDestroyed) return;
    this._animFrameId = requestAnimationFrame(this._boundAnimate);

    if (this.controls) {
      this.controls.update();
    }

    if (this.measurementTool && (this.measurementTool.isActive || (this.measurementTool.hasVisibleBadges && this.measurementTool.hasVisibleBadges()))) {
      this.measurementTool.update();
    }

    this.updatePivotIndicator();

    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _disposeObject3dResources(root) {
    if (!root) return;
    const disposedGeoms = new Set();
    const disposedMats = new Set();
    root.traverse((node) => {
      if (node.geometry && !disposedGeoms.has(node.geometry)) {
        disposedGeoms.add(node.geometry);
        try { node.geometry.dispose(); } catch (_) {}
      }
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            try { m.dispose(); } catch (_) {}
          }
        }
      }
    });
  }

  createLights() {
    const ambientLight = new THREE.AmbientLight(0xcccccc, 0.2 * Math.PI);
    this.scene.add(ambientLight);
    const pointLight = new THREE.PointLight(0xffffff, 0.8 * Math.PI, 0, 0);
    this.camera.add(pointLight);
  }

  loadOBJ() {
    this.objLoader = new OBJLoader();

    // Cancel any in-flight workers from a previous load before starting a new one
    if (this.importer && this.importer.activeImporter) {
      try {
        if (typeof this.importer.activeImporter.ClearContent === 'function') {
          this.importer.activeImporter.ClearContent();
        } else if (typeof this.importer.activeImporter.Reset === 'function') {
          this.importer.activeImporter.Reset();
        }
      } catch (_) {}
    }

    if (this.obj) {
      this._cancelEdgeBuild();
      this.scene.remove(this.obj);
      this._disposeObject3dResources(this.obj);
      this._clearEdgeGeomCache();
      this.obj = null;
    }
    if (this.lineSegments) {
      this.scene.remove(this.lineSegments);
      this._disposeObject3dResources(this.lineSegments);
      this.lineSegments = null;
    }
    if (this.customPlaneHelper) {
      this.scene.remove(this.customPlaneHelper);
      this.customPlaneHelper = null;
    }
    this.clearSectionCapsAndStencils();
    this.importer.LoadFile(this.url, this.onFileConverted.bind(this), this.onLoadProgressCallback);
  }

  onFileConverted(model) {
    this.model = model;
    this.obj = model.GetCompoundObject();
    this.initPartIndexMap();
    this.scene.add(this.obj)
    this.lineSegments = new THREE.Group();
    if (ViewerConfig.showEdges) {
      for (let obj of this.obj.children) {
        for (let child of obj.children) {
          if (child instanceof THREE.Mesh && child.geometry !== undefined) {
            const edges = new THREE.EdgesGeometry(child.geometry);
            const line = new THREE.LineSegments(
              edges,
              new THREE.LineBasicMaterial({ color: EDGE_COLOR, linewidth: 1}),
            );
            this.lineSegments.add(line);
          }
        }
      }
      this.scene.add(this.lineSegments);
    }
    if (!this.axisHelper) {
      this.addAxesHelper();
      fitCameraToSelection(this.camera, this.controls, this.obj);
    }

    if (this.sectionActive) {
      this.clearSectionCapsAndStencils();
      this.setSectionAnalysis({});
    }

    this.applyDisplayMode();

    this.onLoadCallback();
  }

  initControls() {
    this._isNavigating = false;
    this._hasCameraMoved = false;

    this.setupControls(this.navigationStyle);

    // Dynamic capture phase on pointerdown to configure controls per navigation style & modifiers
    this.onPointerDownCaptureHandler = this.onPointerDownCapture.bind(this);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDownCaptureHandler, { capture: true });

    // Keyboard modifier tracking for visual cursor updates and smooth pan/rotate
    this.onKeyDownHandler = this.onKeyDown.bind(this);
    this.onKeyUpHandler = this.onKeyUp.bind(this);
    this.onBlurHandler = () => this.resetModifiers();
    this.onFocusHandler = () => this.resetModifiers();
    this.onVisibilityChangeHandler = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.resetModifiers();
      }
    };
    window.addEventListener('keydown', this.onKeyDownHandler);
    window.addEventListener('keyup', this.onKeyUpHandler);
    window.addEventListener('blur', this.onBlurHandler);
    window.addEventListener('focus', this.onFocusHandler);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChangeHandler);
    }

    this.applyNavigationStyle();
  }

  createOrbitDomProxy(domElement) {
    let lastRealY = 0;
    let virtualY = 0;
    let isRotating = false;

    const onPointerDown = (e) => {
      if (this.isSectionGizmoHovered(e)) {
        isRotating = false;
        return;
      }
      // Check if this pointerdown initiates rotation in OrbitControls:
      // orbit & touchpad: Left button without modifiers
      // cad: Middle button with shift/left
      // blender: Middle button without shift
      isRotating = (e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && (this.navigationStyle === 'orbit' || this.navigationStyle === 'touchpad')) ||
                   (e.button === 1 && (e.shiftKey || (e.buttons & 1)) && this.navigationStyle === 'cad') ||
                   (e.button === 1 && !e.shiftKey && this.navigationStyle === 'blender');
      lastRealY = e.clientY;
      virtualY = e.clientY;
    };

    const onPointerUp = () => {
      isRotating = false;
    };

    domElement.addEventListener('pointerdown', onPointerDown, { capture: true });
    window.addEventListener('pointerup', onPointerUp, { capture: true });

    this._orbitDomCleanup = () => {
      domElement.removeEventListener('pointerdown', onPointerDown, { capture: true });
      window.removeEventListener('pointerup', onPointerUp, { capture: true });
      if (this._orbitMoveWrappers) {
        this._orbitMoveWrappers.clear();
      }
    };

    if (!this._orbitMoveWrappers) {
      this._orbitMoveWrappers = new Map();
    }

    return new Proxy(domElement, {
      get: (target, prop) => {
        if (prop === 'addEventListener') {
          return (type, listener, options) => {
            if (type === 'pointermove') {
              const wrappedListener = (e) => {
                if (this.invertY && isRotating) {
                  const dy = e.clientY - lastRealY;
                  lastRealY = e.clientY;
                  virtualY -= dy;
                  const proxiedEvent = new Proxy(e, {
                    get(t, p) {
                      if (p === 'clientY') return virtualY;
                      const val = t[p];
                      return typeof val === 'function' ? val.bind(t) : val;
                    }
                  });
                  return listener(proxiedEvent);
                } else {
                  lastRealY = e.clientY;
                  virtualY = e.clientY;
                  return listener(e);
                }
              };
              this._orbitMoveWrappers.set(listener, wrappedListener);
              return target.addEventListener(type, wrappedListener, options);
            }
            return target.addEventListener(type, listener, options);
          };
        }
        if (prop === 'removeEventListener') {
          return (type, listener, options) => {
            if (type === 'pointermove' && this._orbitMoveWrappers.has(listener)) {
              const wrapped = this._orbitMoveWrappers.get(listener);
              this._orbitMoveWrappers.delete(listener);
              return target.removeEventListener(type, wrapped, options);
            }
            return target.removeEventListener(type, listener, options);
          };
        }
        const val = target[prop];
        return typeof val === 'function' ? val.bind(target) : val;
      }
    });
  }

  setupControls(style) {
    const prevTarget = this.controls ? this.controls.target.clone() : new THREE.Vector3(0, 0, 0);
    if (this._orbitDomCleanup) {
      try {
        this._orbitDomCleanup();
      } catch (_) {}
      this._orbitDomCleanup = null;
    }
    if (this.controls) {
      try {
        this.controls.dispose();
      } catch (_) {}
      this.controls = null;
    }

    const isTrackballType = (style === 'trackball' || style === 'touchpad');
    if (isTrackballType) {
      this.controls = new TrackballControls(this.camera, this.renderer.domElement);
      this.controls.rotateSpeed = 2.5;
      this.controls.zoomSpeed = 1.2;
      this.controls.panSpeed = 0.8;
      this.controls.staticMoving = false;
      this.controls.dynamicDampingFactor = 0.2;
      this.controls.keys = []; // Disable keyboard override (A, S, D)
      this.controls.target.copy(prevTarget);

      // Invert vertical rotation (pitch) if method exists on controls
      if (this.invertY && typeof this.controls._getMouseOnCircle === 'function') {
        const origGetMouseOnCircle = this.controls._getMouseOnCircle.bind(this.controls);
        this.controls._getMouseOnCircle = (pageX, pageY) => {
          const v = origGetMouseOnCircle(pageX, pageY);
          v.y = -v.y;
          return v;
        };
      }

      if (typeof this.controls.handleResize === 'function') {
        this.controls.handleResize();
      }
    } else {
      // Re-align camera.up strictly to world Z-axis (0, 0, 1) and level horizon
      this.camera.up.set(0, 0, 1);
      this.camera.lookAt(prevTarget);

      const domProxy = this.createOrbitDomProxy(this.renderer.domElement);
      this.controls = new OrbitControls(this.camera, domProxy);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.08;
      this.controls.screenSpacePanning = true;
      this.controls.zoomToCursor = true;
      this.controls.target.copy(prevTarget);
      this.controls.update();
    }

    this.attachControlsEvents(this.controls);
  }

  attachControlsEvents(controls) {
    if (!controls) return;
    controls.addEventListener('start', () => {
      this._isNavigating = true;
      this._lastCameraMoveTime = performance.now();
      if (typeof this.onNavigationChange === 'function') {
        this.onNavigationChange(true);
      }
    });
    controls.addEventListener('change', () => {
      this._hasCameraMoved = true;
      this._lastCameraMoveTime = performance.now();
    });
    controls.addEventListener('end', () => {
      setTimeout(() => {
        this._isNavigating = false;
        this._hasCameraMoved = false;
        if (typeof this.onNavigationChange === 'function') {
          this.onNavigationChange(false);
        }
      }, 60);
    });
  }

  setNavigationStyle(style) {
    if (!['orbit', 'touchpad', 'cad', 'blender', 'trackball'].includes(style)) {
      style = 'orbit';
    }
    const isTrackballNow = (style === 'trackball' || style === 'touchpad');
    const wasTrackball = (this.controls instanceof TrackballControls);

    this.navigationStyle = style;
    try {
      localStorage.setItem('ondsel_nav_style', style);
      if (style === 'trackball') {
        localStorage.setItem('ondsel_nav_style_explicit_trackball', 'true');
      } else {
        localStorage.removeItem('ondsel_nav_style_explicit_trackball');
      }
    } catch (_) {}

    if (isTrackballNow !== wasTrackball || !this.controls) {
      this.setupControls(style);
    } else if (!isTrackballNow) {
      // When staying in OrbitControls, re-ensure level horizon with Z-up
      this.camera.up.set(0, 0, 1);
      this.camera.lookAt(this.controls.target);
      this.controls.update();
    }

    this.applyNavigationStyle();
    this.updateCursor();
    if (this.onNavigationStyleChangedCallback) {
      this.onNavigationStyleChangedCallback(style);
    }
  }

  setInvertY(invertY) {
    this.invertY = !!invertY;
    try {
      localStorage.setItem('ondsel_invert_y_v2', this.invertY ? 'true' : 'false');
    } catch (_) {}
    if (this.controls instanceof TrackballControls) {
      this.setupControls(this.navigationStyle);
      this.applyNavigationStyle();
    }
  }

  getControlsAction(desiredAction, isShift) {
    if (!this.controls) return null;
    const isOrbit = !(this.controls instanceof TrackballControls);

    if (desiredAction === 'PAN') {
      // In OrbitControls, MOUSE.ROTATE + shiftKey automatically switches to PAN internally,
      // and MOUSE.PAN + shiftKey switches to ROTATE.
      // In TrackballControls, MOUSE.PAN directly maps to PAN without Shift inversion.
      if (isOrbit) {
        return isShift ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
      } else {
        return THREE.MOUSE.PAN;
      }
    }
    if (desiredAction === 'ROTATE') {
      // In OrbitControls, MOUSE.PAN + shiftKey automatically switches to ROTATE internally.
      // In TrackballControls, MOUSE.ROTATE always rotates regardless of shiftKey.
      if (isOrbit) {
        return isShift ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
      } else {
        return THREE.MOUSE.ROTATE;
      }
    }
    if (desiredAction === 'DOLLY') {
      return THREE.MOUSE.DOLLY;
    }
    return null;
  }

  applyNavigationStyle() {
    if (!this.controls) return;
    const style = this.navigationStyle || 'orbit';
    const isMeasuring = this.measurementTool && this.measurementTool.isActive;

    if (this.controls instanceof TrackballControls) {
      this.controls.noRotate = false;
      this.controls.noPan = false;
      this.controls.noZoom = false;
    } else {
      this.controls.enableRotate = true;
      this.controls.enablePan = true;
      this.controls.enableZoom = true;
    }

    if (style === 'trackball') {
      if (isMeasuring) {
        this.controls.mouseButtons = {
          LEFT: -1,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: THREE.MOUSE.PAN
        };
      } else {
        this.controls.mouseButtons = {
          LEFT: THREE.MOUSE.ROTATE,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: THREE.MOUSE.PAN
        };
      }
    } else if (style === 'touchpad') {
      if (this.controls instanceof TrackballControls) {
        this.controls.noRotate = true;
        this.controls.noPan = true;
        this.controls.noZoom = false;
        this.controls.mouseButtons = {
          LEFT: -1,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: -1
        };
      } else {
        this.controls.enableRotate = false;
        this.controls.enablePan = false;
        this.controls.enableZoom = true;
        this.controls.mouseButtons = {
          LEFT: null,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: null
        };
      }
    } else if (style === 'orbit') {
      if (isMeasuring) {
        this.controls.mouseButtons = {
          LEFT: null,
          MIDDLE: THREE.MOUSE.DOLLY,
          RIGHT: THREE.MOUSE.ROTATE
        };
      } else {
        this.controls.mouseButtons = {
          LEFT: THREE.MOUSE.ROTATE,
          MIDDLE: THREE.MOUSE.PAN,
          RIGHT: THREE.MOUSE.PAN
        };
      }
    } else if (style === 'cad') {
      this.controls.mouseButtons = {
        LEFT: null,
        MIDDLE: THREE.MOUSE.PAN,
        RIGHT: THREE.MOUSE.ROTATE
      };
    } else if (style === 'blender') {
      this.controls.mouseButtons = {
        LEFT: null,
        MIDDLE: THREE.MOUSE.ROTATE,
        RIGHT: THREE.MOUSE.PAN
      };
    }
  }

  isSectionGizmoHovered(event = null) {
    if (!this.sectionActive || !this.sectionShowGizmo || !this.sectionTransformControl) {
      return false;
    }
    if (this._isDraggingSectionPlane || this.sectionTransformControl.dragging) {
      return true;
    }
    // Only left-clicks (button 0 or undefined) can drag the section gizmo.
    // Right-clicks (button 2) and middle-clicks (button 1) are always for camera navigation or context menu.
    if (event && event.button !== undefined && event.button !== 0) {
      return false;
    }
    if (this.sectionTransformControl.axis !== null) {
      return true;
    }
    if (event && this.renderer && this.renderer.domElement && typeof this.sectionTransformControl.pointerHover === 'function') {
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const pointer = {
          x: ((event.clientX - rect.left) / rect.width) * 2 - 1,
          y: -((event.clientY - rect.top) / rect.height) * 2 + 1,
          button: event.button !== undefined ? event.button : 0
        };
        this.sectionTransformControl.pointerHover(pointer);
        if (this.sectionTransformControl.axis !== null) {
          return true;
        }
      }
    }
    return false;
  }

  onPointerDownCapture(event) {
    if (!this.controls) return;

    // Check if the user is clicking directly on the Section Cutting Gizmo
    const isGizmoClick = this.isSectionGizmoHovered(event);
    if (isGizmoClick) {
      this.isPointerDown = true;
      this._isDraggingSectionPlane = true;
      // Disable camera controls completely for this pointerdown so Orbit/Trackball cannot rotate or pan!
      this.controls.enabled = false;
      if (this.controls.enableRotate !== undefined) this.controls.enableRotate = false;
      if (this.controls.enablePan !== undefined) this.controls.enablePan = false;
      if (this.controls.mouseButtons) {
        this.controls.mouseButtons.LEFT = -1;
      }
      if (this.sectionTransformControl) {
        this.sectionTransformControl.enabled = true;
      }
      return;
    }

    // The user clicked outside the section gizmo (camera navigation or model interaction).
    // Temporarily disable TransformControls so it does not capture the pointer or fight camera navigation.
    if (this.sectionTransformControl && !this._isDraggingSectionPlane) {
      this.sectionTransformControl.enabled = false;
    }

    const style = this.navigationStyle || 'orbit';
    const isMeasuring = this.measurementTool && this.measurementTool.isActive;
    const isShift = !!event.shiftKey;
    const isAlt = !!event.altKey;

    this.isShiftDown = isShift;
    this.isAltDown = isAlt;
    this.isPointerDown = true;

    if (this.controls instanceof TrackballControls) {
      if (style === 'touchpad') {
        this.controls.noRotate = true;
        this.controls.noPan = true;
        this.controls.noZoom = false;
      } else {
        this.controls.noRotate = false;
        this.controls.noPan = false;
        this.controls.noZoom = false;
      }
    } else if (style === 'touchpad') {
      this.controls.enableRotate = false;
      this.controls.enablePan = false;
      this.controls.enableZoom = true;
    } else {
      this.controls.enableRotate = true;
      this.controls.enablePan = true;
      this.controls.enableZoom = true;
    }

    if (style === 'trackball') {
      if (isMeasuring) {
        this.controls.mouseButtons.LEFT = -1;
      } else {
        if (event.button === 0) {
          // Left Drag: Rotate (without Shift) / Pan (with Shift)
          this.controls.mouseButtons.LEFT = this.getControlsAction(isShift ? 'PAN' : 'ROTATE', isShift);
        } else if (event.button === 2) {
          // Right Drag: Always Pan regardless of Shift state
          this.controls.mouseButtons.RIGHT = this.getControlsAction('PAN', isShift);
        } else if (event.button === 1) {
          this.controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
        }
      }
    } else if (style === 'touchpad') {
      // In touchpad mode, rotation & panning are handled with infinite 360° rotation in onPointerMove
      if (this.controls instanceof TrackballControls) {
        this.controls.noRotate = true;
        this.controls.noPan = true;
        this.controls.noZoom = false;
        this.controls.mouseButtons.LEFT = -1;
        this.controls.mouseButtons.RIGHT = -1;
      } else {
        this.controls.mouseButtons.LEFT = null;
        this.controls.mouseButtons.RIGHT = null;
      }
      if (event.button === 0 && (isAlt || isShift)) {
        event.preventDefault();
      } else if (event.button === 2) {
        event.preventDefault();
      }
    } else if (style === 'orbit') {
      if (isMeasuring) {
        if (event.button === 0) {
          if (isShift) {
            this.controls.mouseButtons.LEFT = this.getControlsAction('PAN', isShift);
          } else if (isAlt) {
            this.controls.mouseButtons.LEFT = this.getControlsAction('ROTATE', isShift);
          } else {
            this.controls.mouseButtons.LEFT = null;
          }
        } else if (event.button === 2) {
          this.controls.mouseButtons.RIGHT = this.getControlsAction('ROTATE', isShift);
        }
      } else {
        this.controls.mouseButtons.LEFT = this.getControlsAction(isShift ? 'PAN' : 'ROTATE', isShift);
        this.controls.mouseButtons.RIGHT = this.getControlsAction('PAN', isShift);
        this.controls.mouseButtons.MIDDLE = this.getControlsAction(isShift ? 'ROTATE' : 'PAN', isShift);
      }
    } else if (style === 'cad') {
      if (event.button === 0) {
        if (event.buttons & 4) {
          this.controls.mouseButtons.MIDDLE = this.getControlsAction('ROTATE', isShift);
        } else {
          this.controls.mouseButtons.LEFT = null;
        }
      } else if (event.button === 1) {
        const wantsRotate = isShift || event.ctrlKey || (event.buttons & 1);
        this.controls.mouseButtons.MIDDLE = this.getControlsAction(wantsRotate ? 'ROTATE' : 'PAN', isShift);
      }
    } else if (style === 'blender') {
      if (event.button === 0) {
        this.controls.mouseButtons.LEFT = null;
      } else if (event.button === 1) {
        this.controls.mouseButtons.MIDDLE = this.getControlsAction(isShift ? 'PAN' : 'ROTATE', isShift);
      }
    }
  }

  resetModifiers() {
    this.isShiftDown = false;
    this.isAltDown = false;
    this.isPointerDown = false;
    this.lastPointerPos = null;
    if (typeof this.onModifierChange === 'function') {
      this.onModifierChange(false);
    }
    this.updateCursor();
  }

  onKeyDown(event) {
    if (event.key === 'Shift') {
      this.isShiftDown = true;
      this.lastPointerPos = null;
      this.updateCursor();
      if (typeof this.onModifierChange === 'function') {
        this.onModifierChange(true);
      }
    } else if (event.key === 'Alt') {
      this.isAltDown = true;
      this.lastPointerPos = null;
      this.updateCursor();
      if (typeof this.onModifierChange === 'function') {
        this.onModifierChange(true);
      }
      if (this.isPointerOver) {
        event.preventDefault(); // Stop browser / window manager Alt menu when over canvas
      }
    } else if (event.key === 'Escape') {
      this.resetModifiers();
    }
  }

  onKeyUp(event) {
    if (event.key === 'Shift') {
      this.isShiftDown = false;
      this.lastPointerPos = null;
      this.updateCursor();
      if (typeof this.onModifierChange === 'function') {
        this.onModifierChange(this.isShiftDown || this.isAltDown);
      }
    } else if (event.key === 'Alt') {
      this.isAltDown = false;
      this.lastPointerPos = null;
      this.updateCursor();
      if (typeof this.onModifierChange === 'function') {
        this.onModifierChange(this.isShiftDown || this.isAltDown);
      }
    }
    this.clearNavigationTimeout();
  }

  clearNavigationTimeout() {
    if (this._navTimeout) clearTimeout(this._navTimeout);
    this._navTimeout = setTimeout(() => {
      this._isNavigating = false;
      this._hasCameraMoved = false;
      if (typeof this.onNavigationChange === 'function') {
        this.onNavigationChange(false);
      }
    }, 100);
  }

  panCamera(dx, dy) {
    if (!this.camera || !this.controls || (dx === 0 && dy === 0)) return;
    if (this._blockPan) {
      this._blockPan = false;
      return;
    }
    const cam = this.camera;
    const target = this.controls.target;
    const eye = cam.position.clone().sub(target);
    const targetDistance = eye.length();

    let factorX, factorY;
    if (cam.isOrthographicCamera) {
      factorX = (cam.right - cam.left) / (cam.zoom * (this.width || window.innerWidth));
      factorY = (cam.top - cam.bottom) / (cam.zoom * (this.height || window.innerHeight));
    } else {
      const halfHeight = Math.tan(THREE.MathUtils.degToRad(cam.fov * 0.5)) * targetDistance;
      const halfWidth = halfHeight * cam.aspect;
      factorX = (2 * halfWidth) / (this.width || window.innerWidth);
      factorY = (2 * halfHeight) / (this.height || window.innerHeight);
    }

    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrix, 0).normalize();
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrix, 1).normalize();

    const panOffset = new THREE.Vector3()
      .addScaledVector(right, -dx * factorX)
      .addScaledVector(up, dy * factorY);

    cam.position.add(panOffset);
    target.add(panOffset);
    if (this.controls instanceof TrackballControls && this.controls._eye) {
      this.controls._eye.subVectors(cam.position, target);
    }
    this.controls.update();
  }

  rotateCamera(dx, dy, curX, curY) {
    if (!this.camera || (dx === 0 && dy === 0)) return;
    const cam = this.camera;
    const target = this.controls ? this.controls.target : new THREE.Vector3(0, 0, 0);

    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    const rect = this.renderer?.domElement?.getBoundingClientRect() || { left: 0, top: 0, width: w, height: h };

    const cX = (curX !== undefined && curX !== null) ? curX : (rect.left + w / 2);
    const cY = (curY !== undefined && curY !== null) ? curY : (rect.top + h / 2);

    // FreeCAD normalized screen coordinates in [-1, 1], where center is (0, 0)
    const x2 = ((cX - rect.left) / w) * 2 - 1;
    const y2 = -(((cY - rect.top) / h) * 2 - 1);

    const x1 = (((cX - dx) - rect.left) / w) * 2 - 1;
    const y1 = -((((cY - dy) - rect.top) / h) * 2 - 1);

    // FreeCAD FCSphereSheetProjector (radius = 0.8)
    const R = 0.8;
    const meetDist = R * Math.SQRT1_2; // 0.8 * cos(45 deg) = 0.5656854
    const hyperbVal = (R * R) * 0.5; // 0.32

    const projectSphereSheet = (px, py) => {
      const d = Math.hypot(px, py);
      let z = 0;
      if (d < meetDist) {
        z = Math.sqrt(Math.max(0, R * R - d * d));
      } else {
        z = hyperbVal / (d > 1e-4 ? d : 1e-4);
      }
      return new THREE.Vector3(px, py, z);
    };

    const p1 = projectSphereSheet(x1, y1);
    const p2 = projectSphereSheet(x2, y2);

    // Rotation from p1 to p2 in view coordinates (FreeCAD SbRotation(p1, p2))
    const cross = new THREE.Vector3().crossVectors(p1, p2);
    const len = cross.length();
    const dot = p1.dot(p2);
    const lenProduct = p1.length() * p2.length();

    if (len < 1e-7 || lenProduct < 1e-7) return;

    const axisView = cross.divideScalar(len);
    const cosAngle = Math.max(-1, Math.min(1, dot / lenProduct));
    const sensitivity = 2.0; // FreeCAD default sensitivity
    let angle = Math.acos(cosAngle) * sensitivity;

    // FreeCAD NavigationStyle::spinInternal: r.invert()
    angle = -angle;

    // Invert vertical pitch if invertY setting is active
    if (this.invertY) {
      axisView.x = -axisView.x;
    }

    // Convert view-space rotation axis to world space using camera orientation
    const axisWorld = axisView.applyQuaternion(cam.quaternion).normalize();
    const qWorld = new THREE.Quaternion().setFromAxisAngle(axisWorld, angle);

    // FreeCAD: camera->orientation = rotation * camera->orientation
    cam.quaternion.premultiply(qWorld);

    // FreeCAD: reposition camera so rotationCenter stays in place
    const offset = cam.position.clone().sub(target);
    offset.applyQuaternion(qWorld);
    cam.position.copy(target).add(offset);

    // Update cam.up to preserve orthogonal coordinate system
    cam.up.set(0, 1, 0).applyQuaternion(cam.quaternion).normalize();

    cam.updateMatrix();
    cam.updateMatrixWorld();

    if (this.controls instanceof TrackballControls && this.controls._eye) {
      this.controls._eye.subVectors(cam.position, target);
    }
    if (this.controls && typeof this.controls.update === 'function') {
      this.controls.update();
    }
  }

  updateCursor() {
    const dom = this.renderer?.domElement;
    if (!dom) return;
    const isMeasuring = this.measurementTool && this.measurementTool.isActive;
    const style = this.navigationStyle || 'touchpad';

    if (style === 'touchpad') {
      if (this.isShiftDown) {
        dom.style.cursor = 'move';
      } else if (this.isAltDown) {
        dom.style.cursor = 'grab';
      } else if (isMeasuring) {
        dom.style.cursor = 'crosshair';
      } else {
        dom.style.cursor = 'default';
      }
    } else {
      if (isMeasuring) {
        dom.style.cursor = (this.isShiftDown || this.isAltDown) ? 'grab' : 'crosshair';
      } else {
        dom.style.cursor = 'default';
      }
    }
  }

  addAxesHelper() {
    const box = new THREE.Box3();
    box.setFromObject(this.obj);
    const size = new THREE.Vector3();
    box.getSize(size)
    const maxSize = Math.max(size.x * 2, size.y * 2, size.z * 2);

    this.axisHelper = new THREE.AxesHelper( maxSize );
    this.axisHelper.visible = this.showAxes !== false;
    if (ViewerConfig.showAxisHelper) {
      this.scene.add(this.axisHelper);
    }
  }

  setShowAxes(visible) {
    this.showAxes = !!visible;
    try {
      localStorage.setItem('ondsel_show_axes', this.showAxes ? 'true' : 'false');
    } catch (_) {}
    if (this.axisHelper) {
      this.axisHelper.visible = this.showAxes;
    }
  }

  initPivotIndicator() {
    if (this.pivotIndicator) {
      this.scene.remove(this.pivotIndicator);
      this.pivotIndicator = null;
    }

    const group = new THREE.Group();
    group.name = 'PivotIndicator';
    group.userData.isHelper = true;

    // 1. Semi-transparent CAD red sphere
    const sphereGeo = new THREE.SphereGeometry(1, 32, 24);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: 0xff2a2a,
      transparent: true,
      opacity: 0.82,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const sphereMesh = new THREE.Mesh(sphereGeo, sphereMat);
    sphereMesh.renderOrder = 99998;
    sphereMesh.userData.isHelper = true;
    group.add(sphereMesh);

    // 2. High-contrast white center dot for exact optical center
    const coreGeo = new THREE.SphereGeometry(0.24, 16, 12);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.renderOrder = 99999;
    coreMesh.userData.isHelper = true;
    group.add(coreMesh);

    group.visible = false;
    this.pivotIndicator = group;
    this.scene.add(this.pivotIndicator);
  }

  isPivotIndicatorVisible() {
    // 1. Permanent display if user toggled "Show pivot always"
    if (this.showPivotAlways) return true;

    // 2. Active flash (after double-click or context menu "Set pivot here")
    if (this._pivotFlashActive) return true;

    // 3. Movement or Rotation modifiers active (Shift = Pan/Move mode, Alt = Rotate/Giro mode)
    // Always visible as long as the mode is active, even if cursor/camera is completely stationary!
    if (this.isShiftDown || this.isAltDown) return true;

    // 4. Mouse button held down on viewport (drag/gesture in progress, even if paused)
    if (this.isPointerDown) return true;

    // 5. Controls actively navigating or camera in motion (including inertia/damping)
    if (this._isNavigating) return true;
    if (this._lastCameraMoveTime && (performance.now() - this._lastCameraMoveTime < 140)) {
      return true;
    }

    return false;
  }

  setShowPivotAlways(show) {
    this.showPivotAlways = !!show;
    try {
      localStorage.setItem('ondsel_show_pivot_always', this.showPivotAlways ? 'true' : 'false');
    } catch (_) {}
    if (this.pivotIndicator) {
      this.pivotIndicator.visible = this.isPivotIndicatorVisible();
    }
  }

  flashPivotIndicator(duration = 900) {
    this._pivotFlashActive = true;
    if (this._pivotFlashTimer) clearTimeout(this._pivotFlashTimer);
    this._pivotFlashTimer = setTimeout(() => {
      this._pivotFlashActive = false;
      this._pivotFlashTimer = null;
    }, duration);
  }

  setPivotPoint(point, flashIndicator = true) {
    if (!this.controls || !this.camera || !point) return;

    this.controls.target.copy(point);

    if (this.controls instanceof TrackballControls) {
      if (this.controls._eye) {
        this.controls._eye.subVectors(this.camera.position, this.controls.target);
      }
    }

    if (typeof this.controls.update === 'function') {
      this.controls.update();
    }

    if (flashIndicator) {
      this.flashPivotIndicator(900);
    }
  }

  updatePivotIndicator() {
    if (!this.pivotIndicator || !this.controls || !this.camera) return;

    const shouldShow = this.isPivotIndicatorVisible();
    this.pivotIndicator.visible = shouldShow;

    if (!shouldShow) return;

    const target = this.controls.target;
    this.pivotIndicator.position.copy(target);

    // Constant screen size regardless of zoom/camera distance (~22-26px diameter)
    let worldRadius;
    if (this.camera.isOrthographicCamera) {
      const orthoHeight = (this.camera.top - this.camera.bottom) / this.camera.zoom;
      worldRadius = orthoHeight * 0.014;
    } else {
      const dist = this.camera.position.distanceTo(target);
      const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
      const viewHeightAtTarget = 2.0 * Math.tan(fovRad * 0.5) * dist;
      worldRadius = viewHeightAtTarget * 0.014;
    }

    const safeRadius = Math.max(worldRadius, 0.0001);
    this.pivotIndicator.scale.set(safeRadius, safeRadius, safeRadius);
  }

  onDblClick(event) {
    if (!this.renderer || !this.renderer.domElement || !this.camera || !this.controls) return;
    if (event.button !== 0) return;
    if (this._isDraggingSectionPlane) return;
    if (this.measurementTool && this.measurementTool.isActive) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1
    );

    this.raycaster.setFromCamera(pointer, this.camera);
    let hitPoint = null;

    if (this.obj) {
      const intersects = this.raycaster.intersectObject(this.obj, true);
      for (const hit of intersects) {
        if (hit.object && this.isMeshVisibleInView(hit.object)) {
          if (this.sectionActive && this.sectionPlane) {
            if (this.sectionPlane.distanceToPoint(hit.point) < -0.005) {
              continue;
            }
          }
          hitPoint = hit.point;
          break;
        }
      }
    }

    if (hitPoint) {
      this.setPivotPoint(hitPoint, true);
    } else {
      const bounds = this.getModelBounds();
      if (bounds && bounds.center) {
        this.setPivotPoint(bounds.center, true);
      }
    }
  }

  fitCameraToObjects() {
    if (this.selectedObjs.length > 0) {
      const validObjects = this.selectedObjs.map(o => o.object3d).filter(Boolean);
      if (validObjects.length > 0) {
        fitCameraToSelection(this.camera, this.controls, validObjects);
        this.flashPivotIndicator(900);
        return;
      }
    }
    if (this.obj) {
      fitCameraToSelection(this.camera, this.controls, this.obj);
      this.flashPivotIndicator(900);
    }
  }

  onPointerDown(event) {
    this.isPointerDown = true;
    this.pointerDownPos = { x: event.clientX, y: event.clientY };
    this.pointerDownTime = performance.now();
    this.pointerDownButton = event.button;
    this.pointerMoved = false;

    if (event.button === 2) {
      this.rightPointerDownPos = { x: event.clientX, y: event.clientY };
      this.rightPointerDownTime = performance.now();
      if (this.camera) {
        this.cameraPosAtRightDown = this.camera.position.clone();
        this.cameraQuatAtRightDown = this.camera.quaternion.clone();
      }
      this.rightPointerMoved = false;
    }
  }

  onPointerMove(event) {
    if (this.sectionTransformControl && this.sectionActive && this.sectionShowGizmo && !this.sectionTransformControl.enabled) {
      if (event.buttons === 0) {
        this.sectionTransformControl.enabled = true;
      }
    }

    if (this._isDraggingSectionPlane || (this.sectionTransformControl && this.sectionTransformControl.dragging)) {
      return;
    }

    const curX = event.clientX;
    const curY = event.clientY;

    const dom = this.renderer?.domElement || this.viewport;
    if (dom && this.pointer) {
      const rect = dom.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.pointer.x = ((curX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((curY - rect.top) / rect.height) * 2 + 1;
      }
    }

    if (!this.lastPointerPos) {
      this.lastPointerPos = { x: curX, y: curY };
    }

    const dx = curX - this.lastPointerPos.x;
    const dy = curY - this.lastPointerPos.y;
    this.lastPointerPos = { x: curX, y: curY };

    if (this.pointerDownPos) {
      const dist = Math.hypot(curX - this.pointerDownPos.x, curY - this.pointerDownPos.y);
      if (dist > 5) {
        this.pointerMoved = true;
      }
    }

    if (this.rightPointerDownPos) {
      const rightDist = Math.hypot(curX - this.rightPointerDownPos.x, curY - this.rightPointerDownPos.y);
      if (rightDist > 6) {
        this.rightPointerMoved = true;
      }
    }

    // Authoritative hardware modifier detection directly from active pointer event
    const currentShift = typeof event.getModifierState === 'function' ? event.getModifierState('Shift') : !!event.shiftKey;
    const currentAlt = typeof event.getModifierState === 'function' ? event.getModifierState('Alt') : !!event.altKey;
    if (!this.isShiftDown && currentShift) {
      this._blockPan = true;
    }
    if (this.isShiftDown !== currentShift || this.isAltDown !== currentAlt) {
      this.isShiftDown = currentShift;
      this.isAltDown = currentAlt;
      if (typeof this.onModifierChange === 'function') {
        this.onModifierChange(this.isShiftDown || this.isAltDown);
      }
      this.updateCursor();
    }

    // Touchpad Mode: Move pointer freely to Pan (Shift) or Rotate (Alt) without having to click!
    // Also supports clicking and dragging (Alt + Left Drag, or Right Drag / Two-finger Drag)
    if (this.navigationStyle === 'touchpad') {
      if (this.isSectionGizmoHovered(event)) {
        return;
      }
      const isShift = currentShift || (this.isPointerDown && this.isShiftDown);
      const isAlt = currentAlt || (this.isPointerDown && this.isAltDown);
      const isRightDrag = (event.buttons & 2) !== 0 || (this.isPointerDown && this.rightPointerMoved);

      if (isShift && !isAlt && !isRightDrag) {
        // Shift => PAN
        this.panCamera(dx, dy);
        if (!this._isNavigating) {
          this._isNavigating = true;
          if (typeof this.onNavigationChange === 'function') {
            this.onNavigationChange(true);
          }
        }
        this._hasCameraMoved = true;
        this.clearNavigationTimeout();
        return;
      } else if ((isAlt && !isShift) || isRightDrag) {
        // Alt (move or drag) OR Right-drag => ROTATE with FreeCAD FCSphereSheetProjector
        this.rotateCamera(dx, dy, curX, curY);
        if (!this._isNavigating) {
          this._isNavigating = true;
          if (typeof this.onNavigationChange === 'function') {
            this.onNavigationChange(true);
          }
        }
        this._hasCameraMoved = true;
        this.clearNavigationTimeout();
        return;
      }
    }
  }

  onPointerUp(event) {
    this.isPointerDown = false;
    if (this.sectionTransformControl && this.sectionActive && this.sectionShowGizmo) {
      this.sectionTransformControl.enabled = true;
    }
    if (this._isDraggingSectionPlane || (this.sectionTransformControl && this.sectionTransformControl.dragging)) {
      this._isDraggingSectionPlane = false;
      if (this.controls) {
        this.controls.enabled = true;
        if (this.controls.state !== undefined) this.controls.state = -1;
        if (this.controls._state !== undefined) this.controls._state = 0;
      }
      return;
    }
    if (this.measurementTool && this.measurementTool.isActive) {
      return;
    }
    if (event.button !== 0) return; // Only process left click

    const dt = performance.now() - (this.pointerDownTime || 0);
    const pos = this.pointerDownPos || { x: event.clientX, y: event.clientY };
    const dist = Math.hypot(event.clientX - pos.x, event.clientY - pos.y);

    // Ignore if camera orbit/pan drag or prolonged click (mantener)
    if (dist > 5 || dt > 350 || this.pointerMoved || this._hasCameraMoved) {
      this.pointerDownPos = null;
      return;
    }
    this.pointerDownPos = null;

    // Never select if Alt was held
    if (this.isAltDown || event.altKey) {
      return;
    }

    this.handleCanvasClick(event);
  }

  handleCanvasClick(event) {
    if (!this.renderer || !this.renderer.domElement || !this.camera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    const selectedMesh = this.raycastMesh(this.pointer);
    if (selectedMesh) {
      const modelObject3d = this.findModelObjectForThreeObject(selectedMesh);
      if (modelObject3d) {
        if (!event.shiftKey && !event.ctrlKey) {
          // If neither Shift nor Ctrl is held, single click clears previous selection if different
          if (this.selectedObjs.length !== 1 || this.selectedObjs[0].uuid !== modelObject3d.uuid) {
            this.clearSelection(false);
          }
        }
        this.selectGivenObject(modelObject3d, true);
      }
    } else {
      // Empty background click: clear selection if not holding Ctrl or Shift
      if (!event.shiftKey && !event.ctrlKey && this.selectedObjs.length > 0) {
        this.clearSelection(true);
      }
    }
  }

  onContextMenu(event) {
    event.preventDefault();
    if (this.isShiftDown || this.isAltDown || event.shiftKey || event.altKey) {
      return;
    }
    if (this._isDraggingSectionPlane || (this.sectionTransformControl && this.sectionTransformControl.dragging)) {
      return;
    }

    // Only allow intentional right click (button 2)
    if (this.pointerDownButton !== undefined && this.pointerDownButton !== 2 && event.button !== 2) {
      return;
    }

    // Check pointer travel distance: if dragged > 6px, user was rotating/panning
    const pos = this.rightPointerDownPos || this.pointerDownPos;
    if (pos) {
      const dist = Math.hypot(event.clientX - pos.x, event.clientY - pos.y);
      if (dist > 6) return;
    }
    if (this.rightPointerMoved) {
      return;
    }

    // Check if camera actually moved or rotated during the right button gesture
    if (this.camera && this.cameraPosAtRightDown && this.cameraQuatAtRightDown) {
      const posDelta = this.camera.position.distanceTo(this.cameraPosAtRightDown);
      const rotDelta = this.camera.quaternion.angleTo(this.cameraQuatAtRightDown);
      if (posDelta > 0.002 || rotDelta > 0.008) {
        return; // Camera moved, user was rotating/panning!
      }
    }

    // Ignore long holds (> 600ms)
    const dt = performance.now() - (this.rightPointerDownTime || this.pointerDownTime || 0);
    if (dt > 600) return;

    if (!this.renderer || !this.renderer.domElement || !this.camera) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    const selectedMesh = this.raycastMesh(this.pointer);
    const modelObject = selectedMesh ? this.findModelObjectForThreeObject(selectedMesh) : null;

    let hitPoint = null;
    if (this.obj) {
      this.raycaster.setFromCamera(this.pointer, this.camera);
      const intersects = this.raycaster.intersectObject(this.obj, true);
      for (const hit of intersects) {
        if (hit.object && this.isMeshVisibleInView(hit.object)) {
          if (this.sectionActive && this.sectionPlane) {
            if (this.sectionPlane.distanceToPoint(hit.point) < -0.005) continue;
          }
          hitPoint = hit.point;
          break;
        }
      }
    }

    if (this.onContextMenuCallback) {
      this.onContextMenuCallback({
        event,
        clientX: event.clientX,
        clientY: event.clientY,
        modelObject,
        selectedMesh,
        hitPoint
      });
    }
  }

  isMeshVisibleInView(mesh) {
    if (!mesh || !mesh.isMesh) return false;
    if (mesh.userData && (mesh.userData.isHelper || mesh.userData.isStencilMesh || mesh.userData.isHelperMesh || mesh.userData.isCapMesh)) return false;

    // 1. Check Three.js scene graph visibility
    let p = mesh;
    while (p && p !== this.scene) {
      if (p.visible === false) return false;
      p = p.parent;
    }

    // 2. Check ModelObject3D visibility and hierarchy
    if (this.model && this.model.objects) {
      const mo = this.findModelObjectForThreeObject(mesh);
      if (mo) {
        if (mo.object3d && mo.object3d.visible === false) return false;
        if (mo.GetVisibility && !mo.GetVisibility()) return false;

        // 3. If isolation is active, only the isolated object(s) and their descendants are visible
        if (this.isolatedObjects && this.isolatedObjects.size > 0) {
          if (!this.isolatedObjects.has(mo.uuid)) return false;
        } else if (this.isolatedObject) {
          const isTargetOrDescendant = (mo.uuid === this.isolatedObject.uuid) ||
            (this.isolatedObject.GetAllChildren && this.isolatedObject.GetAllChildren().some(c => c.uuid === mo.uuid));
          if (!isTargetOrDescendant) return false;
        }
      }
    }

    return true;
  }

  raycastMesh(pointer) {
    if (!this.obj || !this.camera) return null;
    this.raycaster.setFromCamera(pointer, this.camera);

    const intersects = this.raycaster.intersectObject(this.obj, true);
    for (const hit of intersects) {
      if (hit.object && this.isMeshVisibleInView(hit.object)) {
        if (this.sectionActive && this.sectionPlane) {
          if (this.sectionPlane.distanceToPoint(hit.point) < -0.005) {
            continue;
          }
        }
        return hit.object;
      }
    }
    return null;
  }

  findModelObjectForThreeObject(threeObj) {
    if (!threeObj || !this.model || !this.model.objects) return null;
    let curr = threeObj;
    while (curr && curr !== this.scene) {
      if (curr.userData && curr.userData.modelObject) {
        return curr.userData.modelObject;
      }
      if (this.model.findObjectByMeshUuid) {
        const byUuid = this.model.findObjectByMeshUuid(curr.uuid);
        if (byUuid) return byUuid;
      }
      for (const mo of this.model.objects) {
        if (mo.object3d === curr || (mo.object3d && mo.object3d.uuid === curr.uuid)) {
          return mo;
        }
      }
      curr = curr.parent;
    }
    return null;
  }

  applyHighlightToModelObject(modelObject3d, isHighlighted) {
    if (!modelObject3d || !modelObject3d.object3d) return;
    const highlightColor = new THREE.Color(OBJ_HIGHLIGHTED_COLOR);
    const normalColor = modelObject3d.GetColor ? modelObject3d.GetColor() : new THREE.Color(OBJ_COLOR);

    modelObject3d.object3d.traverse(child => {
      if (child.isMesh && child.material) {
        const processMat = (mat) => {
          if (!mat) return;
          if (!mat.userData) mat.userData = {};
          if (!mat.userData.origColor && mat.color) {
            mat.userData.origColor = mat.color.clone();
          }
          if (mat.color) {
            if (isHighlighted) {
              mat.color.copy(highlightColor);
              if (mat.emissive) {
                if (!mat.userData.origEmissive) mat.userData.origEmissive = mat.emissive.clone();
                mat.emissive.setHex(0x1a401a);
              }
            } else {
              mat.color.copy(mat.userData.origColor || normalColor);
              if (mat.emissive && mat.userData.origEmissive) {
                mat.emissive.copy(mat.userData.origEmissive);
              }
            }
          }
        };

        if (Array.isArray(child.material)) {
          child.material.forEach(processMat);
        } else {
          processMat(child.material);
        }
      }
    });
  }

  selectGivenObject(modelObject3d, triggerObjectClickEvent = false) {
    if (!modelObject3d) return;
    const isCurrentlySelected = this.selectedObjs.some(o => o.uuid === modelObject3d.uuid);
    if (!isCurrentlySelected) {
      this.applyHighlightToModelObject(modelObject3d, true);
      this.selectedObjs.push(modelObject3d);
      this.lastSelectedObject = modelObject3d;
    } else {
      this.applyHighlightToModelObject(modelObject3d, false);
      const index = this.selectedObjs.findIndex(o => o.uuid === modelObject3d.uuid);
      if (index > -1) {
        this.selectedObjs.splice(index, 1);
      }
    }
    if (triggerObjectClickEvent && this.onModelClickCallback) {
      this.onModelClickCallback(modelObject3d);
    }
    this.notifySelectionChange();
  }

  clearSelection(triggerCallback = true) {
    for (const obj of [...this.selectedObjs]) {
      this.applyHighlightToModelObject(obj, false);
      if (triggerCallback && this.onModelClickCallback) {
        this.onModelClickCallback(obj);
      }
    }
    this.selectedObjs = [];
    this.lastSelectedObject = null;
    this.notifySelectionChange();
  }

  notifySelectionChange() {
    if (this._selectionCallbacks) {
      const snapshot = [...this.selectedObjs];
      this._selectionCallbacks.forEach(cb => {
        try {
          cb(snapshot);
        } catch (e) {
          console.error('[Viewer] Selection callback error:', e);
        }
      });
    }
  }

  onSelectionChange(callback) {
    if (!this._selectionCallbacks) {
      this._selectionCallbacks = [];
    }
    this._selectionCallbacks.push(callback);
    return () => {
      this._selectionCallbacks = this._selectionCallbacks.filter(cb => cb !== callback);
    };
  }

  getSelectedObjects() {
    return this.selectedObjs ? [...this.selectedObjs] : [];
  }

  getSelectedMeshes() {
    const meshes = [];
    const processed = new Set();
    const collect = (obj) => {
      if (!obj || processed.has(obj)) return;
      processed.add(obj);
      if (obj.meshes && obj.meshes.length > 0) {
        for (const m of obj.meshes) {
          if (m && m.isMesh) meshes.push(m);
        }
      }
      if (obj.object3d) {
        obj.object3d.traverse(node => {
          if (node && node.isMesh && !meshes.includes(node)) {
            meshes.push(node);
          }
        });
      }
      if (obj.children && obj.children.length > 0) {
        for (const child of obj.children) {
          collect(child);
        }
      }
    };
    if (this.selectedObjs) {
      for (const obj of this.selectedObjs) {
        collect(obj);
      }
    }
    return [...new Set(meshes)];
  }

  notifyVisibilityChange(modelObject = null) {
    if (this.sectionActive) {
      this.rebuildSectionCaps();
    }
    if (this._visibilityCallbacks) {
      this._visibilityCallbacks.forEach(cb => {
        try {
          cb(modelObject);
        } catch (e) {
          console.error('[Viewer] Visibility callback error:', e);
        }
      });
    }
  }

  onVisibilityChange(callback) {
    if (!this._visibilityCallbacks) {
      this._visibilityCallbacks = [];
    }
    this._visibilityCallbacks.push(callback);
    return () => {
      this._visibilityCallbacks = this._visibilityCallbacks.filter(cb => cb !== callback);
    };
  }

  hideObject(modelObject) {
    if (!modelObject) return;
    modelObject.ToggleVisibility(false);
    if (modelObject.object3d) modelObject.object3d.visible = false;
    if (modelObject.GetAllChildren) {
      modelObject.GetAllChildren().forEach(c => {
        if (c.object3d) c.object3d.visible = false;
      });
    }
    this.notifyVisibilityChange(modelObject);
  }

  showObject(modelObject) {
    if (!modelObject) return;
    if (this.isolatedObject && this.isolatedObject.uuid !== modelObject.uuid) {
      this.isolatedObject = null;
      this.isolatedObjects = null;
    } else if (this.isolatedObjects && !this.isolatedObjects.has(modelObject.uuid)) {
      this.isolatedObject = null;
      this.isolatedObjects = null;
    }
    modelObject.ToggleVisibility(true);
    if (modelObject.object3d) modelObject.object3d.visible = true;
    if (modelObject.GetAllChildren) {
      modelObject.GetAllChildren().forEach(c => {
        const cVis = c.GetVisibility ? c.GetVisibility() : true;
        if (c.object3d) c.object3d.visible = cVis;
      });
    }
    this.notifyVisibilityChange(modelObject);
  }

  toggleObjectVisibility(modelObject) {
    if (!modelObject) return false;
    const current = modelObject.GetVisibility ? modelObject.GetVisibility() : true;
    if (current) {
      this.hideObject(modelObject);
    } else {
      this.showObject(modelObject);
    }
    return !current;
  }

  toggleSelectedVisibility() {
    if (!this.selectedObjs || this.selectedObjs.length === 0) return null;
    const objs = [...this.selectedObjs];
    // FreeCAD Std_ToggleVisibility: Inverts visibility for each selected object
    for (const obj of objs) {
      this.toggleObjectVisibility(obj);
    }
    const anyVisible = objs.some(o => (o.GetVisibility ? o.GetVisibility() : true));
    return { targetVis: anyVisible, count: objs.length, firstObj: objs[0], objs };
  }

  isolateObject(targetModelObject) {
    if (!this.model || !this.model.objects || !targetModelObject) return;
    if (this.selectedObjs && this.selectedObjs.length > 1 && this.selectedObjs.some(o => o.uuid === targetModelObject.uuid)) {
      this.isolateObjects(this.selectedObjs);
      return;
    }
    this.isolateObjects([targetModelObject]);
  }

  isolateObjects(targets) {
    if (!this.model || !this.model.objects || !targets) return;
    const targetList = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
    if (targetList.length === 0) return;

    this.isolatedObject = targetList.length === 1 ? targetList[0] : null;

    const allowedUuids = new Set();
    const ancestorUuids = new Set();

    for (const target of targetList) {
      allowedUuids.add(target.uuid);
      if (target.GetAllChildren) {
        for (const child of target.GetAllChildren()) {
          allowedUuids.add(child.uuid);
        }
      }
      let curr = target.parent;
      while (curr) {
        ancestorUuids.add(curr.uuid);
        curr = curr.parent;
      }
    }

    this.isolatedObjects = allowedUuids;

    for (const obj of this.model.objects) {
      if (!obj.userData) obj.userData = {};
      if (obj.userData.preIsolateVisibility === undefined) {
        obj.userData.preIsolateVisibility = obj.GetVisibility();
      }

      if (allowedUuids.has(obj.uuid)) {
        obj.ToggleVisibility(true);
        if (obj.object3d) obj.object3d.visible = true;
      } else if (ancestorUuids.has(obj.uuid)) {
        // Ancestor group/assembly must remain visible in Three.js so the child isn't clipped
        if (obj.object3d) obj.object3d.visible = true;
      } else {
        obj.ToggleVisibility(false);
        if (obj.object3d) obj.object3d.visible = false;
      }
    }
    this.notifyVisibilityChange(targetList[0]);
  }

  restoreIsolation() {
    if (!this.model || !this.model.objects) return;
    for (const obj of this.model.objects) {
      if (obj.userData && obj.userData.preIsolateVisibility !== undefined) {
        obj.ToggleVisibility(obj.userData.preIsolateVisibility);
        if (obj.object3d) obj.object3d.visible = obj.userData.preIsolateVisibility;
        delete obj.userData.preIsolateVisibility;
      } else {
        obj.ToggleVisibility(true);
        if (obj.object3d) obj.object3d.visible = true;
      }
    }
    this.isolatedObject = null;
    this.isolatedObjects = null;
    this.notifyVisibilityChange(null);
  }

  showAllObjects() {
    if (!this.model || !this.model.objects) return;
    for (const obj of this.model.objects) {
      obj.ToggleVisibility(true);
      if (obj.object3d) obj.object3d.visible = true;
      if (obj.userData) delete obj.userData.preIsolateVisibility;
    }
    this.isolatedObject = null;
    this.isolatedObjects = null;
    this.notifyVisibilityChange(null);
  }

  setObjectOpacity(modelObject, opacity) {
    if (!modelObject || !modelObject.object3d) return;
    modelObject.opacityLevel = opacity;

    modelObject.object3d.traverse(child => {
      if (child.isMesh && child.material) {
        const applyToMat = (mat) => {
          if (!mat) return;
          if (mat.userData.origTransparent === undefined) {
            mat.userData.origTransparent = mat.transparent;
            mat.userData.origOpacity = mat.opacity !== undefined ? mat.opacity : 1.0;
            mat.userData.origDepthWrite = mat.depthWrite !== undefined ? mat.depthWrite : true;
          }
          if (opacity < 0.999) {
            mat.transparent = true;
            mat.opacity = opacity;
            mat.depthWrite = false;
          } else {
            mat.transparent = mat.userData.origTransparent || false;
            mat.opacity = mat.userData.origOpacity !== undefined ? mat.userData.origOpacity : 1.0;
            mat.depthWrite = mat.userData.origDepthWrite !== undefined ? mat.userData.origDepthWrite : true;
          }
          mat.needsUpdate = true;
        };

        if (Array.isArray(child.material)) {
          child.material.forEach(applyToMat);
        } else {
          applyToMat(child.material);
        }
      }
    });
  }

  resetAllOpacities() {
    if (!this.model || !this.model.objects) return;
    for (const obj of this.model.objects) {
      this.setObjectOpacity(obj, 1.0);
    }
  }

  fitCameraToObject(modelObject) {
    if (!modelObject || !modelObject.object3d) return;
    fitCameraToSelection(this.camera, this.controls, [modelObject.object3d]);
    this.flashPivotIndicator(900);
  }

  getObjectProperties(modelObject) {
    if (!modelObject || !modelObject.object3d) return null;
    const box = new THREE.Box3().setFromObject(modelObject.object3d);
    const size = new THREE.Vector3();
    box.getSize(size);
    const center = new THREE.Vector3();
    box.getCenter(center);

    let vertexCount = 0;
    let triangleCount = 0;
    let meshCount = 0;

    modelObject.object3d.traverse(child => {
      if (child.isMesh && child.geometry) {
        meshCount++;
        const geom = child.geometry;
        if (geom.index) {
          triangleCount += Math.floor(geom.index.count / 3);
        } else if (geom.attributes.position) {
          triangleCount += Math.floor(geom.attributes.position.count / 3);
        }
        if (geom.attributes.position) {
          vertexCount += geom.attributes.position.count;
        }
      }
    });

    const fcProperties = [];
    if (Array.isArray(modelObject.propertyGroups)) {
      for (const pg of modelObject.propertyGroups) {
        for (const p of (pg?.properties || [])) {
          if (p && p.name) {
            fcProperties.push({ name: p.name, value: String(p.value) });
          }
        }
      }
    }

    const color = modelObject.GetColor ? modelObject.GetColor() : null;
    const colorHex = color ? '#' + color.getHexString() : '#cccccc';

    return {
      name: modelObject.name || 'CAD Part',
      realName: modelObject.realName || '',
      uuid: modelObject.uuid,
      type: modelObject.GetType ? modelObject.GetType() : (modelObject.type || 'Shape'),
      sizeX: size.x,
      sizeY: size.y,
      sizeZ: size.z,
      centerX: center.x,
      centerY: center.y,
      centerZ: center.z,
      vertexCount,
      triangleCount,
      meshCount,
      visible: modelObject.GetVisibility ? modelObject.GetVisibility() : true,
      opacity: modelObject.opacityLevel !== undefined ? modelObject.opacityLevel : 1.0,
      colorHex,
      fcProperties
    };
  }

  destroy() {
    this._isDestroyed = true;
    this._cancelEdgeBuild();
    if (this._animFrameId !== null) {
      cancelAnimationFrame(this._animFrameId);
      this._animFrameId = null;
    }
    if (this.importer && this.importer.activeImporter) {
      try {
        if (typeof this.importer.activeImporter.ClearContent === 'function') {
          this.importer.activeImporter.ClearContent();
        } else if (typeof this.importer.activeImporter.Reset === 'function') {
          this.importer.activeImporter.Reset();
        }
      } catch (_) {}
    }
    this.clearSectionCapsAndStencils();
    this.disposeCustomPlaneHelper();
    if (this.sectionTransformControl) {
      this.sectionTransformControl.detach();
      this.sectionTransformControl.dispose();
      this.sectionTransformControl = null;
    }
    if (this.sectionPlaneHandle && this.sectionPlaneHandle.parent) {
      this.sectionPlaneHandle.parent.remove(this.sectionPlaneHandle);
      this.sectionPlaneHandle = null;
    }
    if (this.viewport) {
      this.viewport.removeEventListener('pointerdown', this.onPointerDownHandler);
      this.viewport.removeEventListener('pointermove', this.onPointerMoveHandler);
      this.viewport.removeEventListener('pointerup', this.onPointerUpHandler);
      this.viewport.removeEventListener('contextmenu', this.onContextMenuHandler);
      if (this.onPointerEnterHandler) {
        this.viewport.removeEventListener('pointerenter', this.onPointerEnterHandler);
      }
      if (this.onPointerLeaveHandler) {
        this.viewport.removeEventListener('pointerleave', this.onPointerLeaveHandler);
      }
      if (this.onDblClickHandler) {
        this.viewport.removeEventListener('dblclick', this.onDblClickHandler);
      }
    }
    if (this.renderer && this.renderer.domElement) {
      if (this.onPointerDownCaptureHandler) {
        this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDownCaptureHandler, { capture: true });
      }
      if (this.onPointerEnterHandler) {
        this.renderer.domElement.removeEventListener('pointerenter', this.onPointerEnterHandler);
      }
      if (this.onPointerLeaveHandler) {
        this.renderer.domElement.removeEventListener('pointerleave', this.onPointerLeaveHandler);
      }
    }
    if (this.onKeyDownHandler) {
      window.removeEventListener('keydown', this.onKeyDownHandler);
    }
    if (this.onKeyUpHandler) {
      window.removeEventListener('keyup', this.onKeyUpHandler);
    }
    if (this.onBlurHandler) {
      window.removeEventListener('blur', this.onBlurHandler);
    }
    if (this.onFocusHandler) {
      window.removeEventListener('focus', this.onFocusHandler);
    }
    if (this.onVisibilityChangeHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChangeHandler);
    }
    if (this.onWindowPointerUpHandler) {
      window.removeEventListener('pointerup', this.onWindowPointerUpHandler);
    }
    if (this.onWindowResizeHandler) {
      window.removeEventListener('resize', this.onWindowResizeHandler);
    }
    if (this._pivotFlashTimer) {
      clearTimeout(this._pivotFlashTimer);
      this._pivotFlashTimer = null;
    }
    if (this.pivotIndicator) {
      this.scene.remove(this.pivotIndicator);
      this.pivotIndicator = null;
    }
    if (this._orbitDomCleanup) {
      try {
        this._orbitDomCleanup();
      } catch (_) {}
      this._orbitDomCleanup = null;
    }
    if (this.controls) {
      try {
        this.controls.dispose();
      } catch (_) {}
      this.controls = null;
    }
    if (this.obj) {
      this._cancelEdgeBuild();
      this.scene.remove(this.obj);
      this._disposeObject3dResources(this.obj);
      this._clearEdgeGeomCache();
      this.obj = null;
    }
    if (this.lineSegments) {
      this.scene.remove(this.lineSegments);
      this._disposeObject3dResources(this.lineSegments);
      this.lineSegments = null;
    }
    if (this._edgeLineMaterial) {
      try { this._edgeLineMaterial.dispose(); } catch (_) {}
      this._edgeLineMaterial = null;
    }
    if (this.renderer) {
      try {
        this.renderer.dispose();
      } catch (_) {}
      this.renderer = null;
    }
  }

  activateMeasurement(callback) {
    if (this.measurementTool) {
      this.measurementTool.activate(callback);
    }
  }

  deactivateMeasurement() {
    if (this.measurementTool) {
      this.measurementTool.deactivate();
    }
  }

  setMeasurementMode(mode) {
    if (this.measurementTool) {
      this.measurementTool.setMode(mode);
    }
  }

  resetMeasurement() {
    if (this.measurementTool) {
      this.measurementTool.reset();
    }
  }

  commitMeasurement() {
    if (this.measurementTool) {
      return this.measurementTool.commitCurrentMeasurement();
    }
    return null;
  }

  deleteMeasurement(id) {
    if (this.measurementTool) {
      this.measurementTool.deleteMeasurement(id);
    }
  }

  clearAllMeasurements() {
    if (this.measurementTool) {
      this.measurementTool.clearAllMeasurements();
    }
  }

  setKeepMeasurementsOnExit(enabled) {
    if (this.measurementTool) {
      this.measurementTool.setKeepMeasurementsOnExit(enabled);
    }
  }

  setDarkTheme(isDark) {
    this.isDarkTheme = !!isDark;
    this._isDarkTheme = this.isDarkTheme;
    this._updateEdgeMaterialStyle();
    if (this.measurementTool && typeof this.measurementTool.setDarkTheme === 'function') {
      this.measurementTool.setDarkTheme(isDark);
    }
    if (this.sectionActive && this.sectionPaletteMode === 'unified') {
      this.rebuildSectionCaps();
    }
  }

  _cancelEdgeBuild() {
    this._edgeBuildGen++;
    if (this._edgeBuildRafId !== null) {
      cancelAnimationFrame(this._edgeBuildRafId);
      this._edgeBuildRafId = null;
    }
  }

  _clearEdgeGeomCache() {
    if (!this._edgeGeomCache) return;
    for (const edgeGeom of this._edgeGeomCache.values()) {
      if (edgeGeom) {
        try { edgeGeom.dispose(); } catch (_) {}
      }
    }
    this._edgeGeomCache.clear();
  }

  _updateEdgeMaterialStyle() {
    if (!this._edgeLineMaterial) return;
    const isDark = Boolean(this.isDarkTheme || this._isDarkTheme);
    if (this.displayMode === 'wireframe') {
      this._edgeLineMaterial.color.setHex(isDark ? 0xcbd5e1 : 0x1e293b);
      this._edgeLineMaterial.opacity = 0.88;
    } else {
      // Crisp subtle CAD charcoal edges that read clearly on both dark and light backgrounds
      this._edgeLineMaterial.color.setHex(isDark ? 0x11161f : 0x1b2230);
      this._edgeLineMaterial.opacity = isDark ? 0.68 : 0.58;
    }
    this._edgeLineMaterial.needsUpdate = true;
  }

  _getMeshTriangleCount(geom) {
    if (!geom || !geom.attributes || !geom.attributes.position) return 0;
    if (geom.index) return Math.floor(geom.index.count / 3);
    return Math.floor(geom.attributes.position.count / 3);
  }

  _attachEdgeOverlayToMesh(mesh, thresholdAngle = 28) {
    if (!mesh || !mesh.isMesh || !mesh.geometry) return null;
    // Skip ultra-dense raw STL-in-BRep meshes (>45k tris) to avoid spiderweb lines & slowdowns
    const triCount = this._getMeshTriangleCount(mesh.geometry);
    if (triCount === 0 || triCount > 45000) return null;

    const existing = mesh.children.find(c => c.userData && c.userData.isCadEdgeOverlay);
    if (existing) {
      existing.visible = (this.displayMode === 'flatlines' || this.displayMode === 'wireframe');
      return existing;
    }

    const key = mesh.geometry.uuid;
    let edgeGeom = this._edgeGeomCache.get(key);
    if (edgeGeom === undefined) {
      try {
        edgeGeom = new THREE.EdgesGeometry(mesh.geometry, thresholdAngle);
        if (!edgeGeom.attributes.position || edgeGeom.attributes.position.count === 0) {
          edgeGeom.dispose();
          edgeGeom = null;
        }
      } catch (_) {
        edgeGeom = null;
      }
      this._edgeGeomCache.set(key, edgeGeom);
    }
    if (!edgeGeom) return null;

    const lineSeg = new THREE.LineSegments(edgeGeom, this._edgeLineMaterial);
    lineSeg.userData.isCadEdgeOverlay = true;
    lineSeg.userData.isHelperMesh = true;
    // Never intercept mouse picking or measurement raycasts
    lineSeg.raycast = () => {};
    lineSeg.renderOrder = this.sectionActive ? 4 : 1;
    lineSeg.visible = (this.displayMode === 'flatlines' || this.displayMode === 'wireframe');
    mesh.add(lineSeg);
    return lineSeg;
  }

  setDisplayMode(mode) {
    if (mode !== 'flatlines' && mode !== 'shaded' && mode !== 'wireframe') return;
    this.displayMode = mode;
    try {
      localStorage.setItem('ondsel_display_mode', mode);
    } catch (_) {}
    this.applyDisplayMode();
  }

  applyDisplayMode() {
    this._cancelEdgeBuild();
    this._updateEdgeMaterialStyle();
    if (!this.obj) return;

    const wantEdges = (this.displayMode === 'flatlines' || this.displayMode === 'wireframe');
    const isWireframe = (this.displayMode === 'wireframe');
    const isFlatLines = (this.displayMode === 'flatlines');

    if (this._edgeLineMaterial) {
      this._edgeLineMaterial.clippingPlanes = this.sectionActive ? [this.sectionPlane] : [];
      this._edgeLineMaterial.needsUpdate = true;
    }

    const meshesNeedingEdges = [];

    this.obj.traverse((child) => {
      if (child.userData && child.userData.isCadEdgeOverlay) {
        if (this._edgeLineMaterial && child.material !== this._edgeLineMaterial) {
          try { child.material?.dispose?.(); } catch (_) {}
          child.material = this._edgeLineMaterial;
        }
        child.visible = wantEdges;
        child.renderOrder = this.sectionActive ? 4 : 1;
        return;
      }
      if (
        child.isMesh &&
        !child.userData.isStencilMesh &&
        !child.userData.isHelperMesh &&
        !child.userData.isCapMesh
      ) {
        const updateMat = (mat) => {
          if (!mat) return;
          if (isWireframe) {
            mat.colorWrite = false;
            mat.depthWrite = false;
            mat.polygonOffset = false;
          } else {
            mat.colorWrite = true;
            mat.depthWrite = !mat.transparent;
            mat.polygonOffset = isFlatLines;
            if (isFlatLines) {
              mat.polygonOffsetFactor = 1;
              mat.polygonOffsetUnits = 1;
            }
          }
          mat.needsUpdate = true;
        };
        if (Array.isArray(child.material)) {
          child.material.forEach(updateMat);
        } else if (child.material) {
          updateMat(child.material);
        }

        if (wantEdges) {
          const hasMeshOverlay = child.children.some(c => c.userData && c.userData.isCadEdgeOverlay);
          const hasParentNativeEdges = Boolean(
            child.parent && child.parent.children &&
            child.parent.children.some(c => c.userData && c.userData.isNativeBrepEdges)
          );
          if (!hasMeshOverlay && !hasParentNativeEdges) {
            meshesNeedingEdges.push(child);
          }
        }
      }
    });

    if (!wantEdges || meshesNeedingEdges.length === 0) return;

    // Progressive non-blocking chunked fallback for legacy/non-native meshes (~10ms/frame budget)
    const gen = this._edgeBuildGen;
    let cursor = 0;
    const step = () => {
      if (this._isDestroyed || gen !== this._edgeBuildGen) {
        this._edgeBuildRafId = null;
        return;
      }
      const start = performance.now();
      while (cursor < meshesNeedingEdges.length) {
        this._attachEdgeOverlayToMesh(meshesNeedingEdges[cursor++], 22);
        if (performance.now() - start >= 10) {
          break;
        }
      }
      if (cursor < meshesNeedingEdges.length) {
        this._edgeBuildRafId = requestAnimationFrame(step);
      } else {
        this._edgeBuildRafId = null;
      }
    };
    this._edgeBuildRafId = requestAnimationFrame(step);
  }

  initSectionAnalysis() {
    this.sectionActive = false;
    this.sectionAxis = 'z';
    this.sectionInvert = false;
    this.sectionOffset = 0;
    this.sectionShowPlane = true;
    this.sectionShowGizmo = true;
    this.sectionShowHatch = true;
    this.sectionHatchStyle = 'diagonal'; // 'diagonal', 'cross', 'solid'
    this.sectionHatchDensity = 1.0;
    this.sectionPaletteMode = 'unified'; // 'unified' (CAD standard, 60fps), 'pastel' or 'vivid'
    this.sectionPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
    this.customPlaneHelper = null;
    this.stencilGroup = null;
    this.capGroup = null;
    this.capMesh = null; // backward compatibility
    this.sharedCapGeometry = null;
    this.sectionCapMaterials = [];
    this._partIndexMap = new Map();
    this.sectionPlaneHandle = null;
    this.sectionTransformControl = null;
    this.onSectionChangeCallback = null;
    this._isDraggingSectionPlane = false;
    this._sectionCutEdges = null;
    this._sectionCutCircles = null;
    this._isSectionClippingApplied = false;
    this._activeIntersectingKeys = new Set();
    this._tempBox3 = new THREE.Box3();
  }

  initPartIndexMap() {
    this._partIndexMap = new Map();
    if (!this.obj) return;
    this.obj.traverse((child) => {
      if (
        child instanceof THREE.Mesh &&
        !child.userData.isStencilMesh &&
        !child.userData.isHelperMesh &&
        !child.userData.isCapMesh
      ) {
        const mo = this.findModelObjectForThreeObject(child);
        const key = mo ? mo.uuid : child.uuid;
        if (!this._partIndexMap.has(key)) {
          this._partIndexMap.set(key, this._partIndexMap.size);
        }
      }
    });
  }

  getModelBounds() {
    if (!this.obj) {
      return {
        min: { x: -50, y: -50, z: -50 },
        max: { x: 50, y: 50, z: 50 },
        center: { x: 0, y: 0, z: 0 },
        size: { x: 100, y: 100, z: 100 }
      };
    }
    const box = new THREE.Box3();
    const expandByVisible = (node) => {
      if (!node || node.visible === false) return;
      if (node.isMesh && node.geometry) {
        if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
        if (node.geometry.boundingBox) {
          box.union(node.geometry.boundingBox.clone().applyMatrix4(node.matrixWorld));
        }
      }
      if (node.children) {
        for (const child of node.children) expandByVisible(child);
      }
    };
    if (this.obj.updateWorldMatrix) this.obj.updateWorldMatrix(true, true);
    expandByVisible(this.obj);
    if (box.isEmpty()) {
      box.setFromObject(this.obj);
    }
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);
    return {
      min: { x: box.min.x, y: box.min.y, z: box.min.z },
      max: { x: box.max.x, y: box.max.y, z: box.max.z },
      center: { x: center.x, y: center.y, z: center.z },
      size: { x: size.x, y: size.y, z: size.z }
    };
  }

  getSectionPartColorInfo(partMo, partIndex, targetMesh = null) {
    if (this.sectionPaletteMode === 'unified') {
      const isDark = !!this.isDarkTheme;
      return {
        bgColor: new THREE.Color(isDark ? 0x242d38 : 0xd8dee9),
        lineColor: new THREE.Color(isDark ? 0x889bb0 : 0x4c566a),
        angle: Math.PI / 4
      };
    }

    const isPastel = (this.sectionPaletteMode !== 'vivid');
    const palettes = isPastel ? SECTION_PALETTES_PASTEL : SECTION_PALETTES_VIVID;
    const palette = palettes[partIndex % palettes.length];

    let customColor = null;

    // 1. Check if modelObject has an explicitly assigned color
    if (partMo && partMo.GetColor) {
      const c = partMo.GetColor();
      if (c && c.isColor) {
        const hsl = {};
        c.getHSL(hsl);
        // Only accept as custom CAD color if it has true chromatic saturation (> 0.18).
        // Neutral CAD grays/whites/silvers have saturation <= 0.15.
        if (hsl.s > 0.18 && hsl.l > 0.05 && hsl.l < 0.95) {
          customColor = c;
        }
      }
    }

    // 2. Fallback check mesh material color if modelObject had no custom color
    if (!customColor && targetMesh && targetMesh.material && targetMesh.material.color) {
      const c = targetMesh.material.color;
      if (c && c.isColor) {
        const hsl = {};
        c.getHSL(hsl);
        if (hsl.s > 0.18 && hsl.l > 0.05 && hsl.l < 0.95) {
          customColor = c;
        }
      }
    }

    if (customColor) {
      const hsl = {};
      customColor.getHSL(hsl);
      const angle = (partIndex % 2 === 0) ? Math.PI / 4 : (3 * Math.PI) / 4;
      if (isPastel) {
        // Washed pastel background: Lightness ~0.82, gentle saturation
        const bgCol = new THREE.Color().setHSL(hsl.h, Math.min(hsl.s, 0.55), 0.82);
        // Deep technical drafting ink line with matching hue: Lightness ~0.22, high contrast
        const lineCol = new THREE.Color().setHSL(hsl.h, Math.max(hsl.s, 0.80), 0.22);
        return {
          bgColor: bgCol,
          lineColor: lineCol,
          angle: angle
        };
      } else {
        const bgCol = new THREE.Color().setHSL(hsl.h, Math.max(hsl.s, 0.70), 0.65);
        const lineCol = new THREE.Color().setHSL(hsl.h, Math.max(hsl.s, 0.85), 0.18);
        return {
          bgColor: bgCol,
          lineColor: lineCol,
          angle: angle
        };
      }
    }

    return {
      bgColor: new THREE.Color(palette.bg),
      lineColor: new THREE.Color(palette.line),
      angle: palette.angle
    };
  }

  clearSectionCapsAndStencils() {
    this._activeIntersectingKeys = new Set();

    if (this.stencilGroup) {
      this.scene.remove(this.stencilGroup);
      this.stencilGroup = null;
    }
    if (this._stencilMaterials) {
      for (const mat of this._stencilMaterials) {
        mat.dispose();
      }
      this._stencilMaterials = null;
    }

    if (this.capGroup) {
      this.scene.remove(this.capGroup);
      if (this.sectionCapMaterials) {
        for (const mat of this.sectionCapMaterials) {
          mat.dispose();
        }
        this.sectionCapMaterials = [];
      }
      if (this.sharedCapGeometry) {
        this.sharedCapGeometry.dispose();
        this.sharedCapGeometry = null;
      }
      this.capGroup = null;
      this.capMesh = null;
    }

    if (this.renderer) {
      this.renderer.clearStencil();
    }
  }

  getIntersectingMeshUuids() {
    if (!this.obj || !this.sectionPlane) return new Set();
    const intersecting = new Set();
    if (!this._tempBox3) this._tempBox3 = new THREE.Box3();
    const plane = this.sectionPlane;

    this.obj.traverse((child) => {
      if (
        child instanceof THREE.Mesh &&
        !child.userData.isStencilMesh &&
        !child.userData.isHelperMesh &&
        !child.userData.isCapMesh
      ) {
        if (this.isMeshVisibleInView(child)) {
          if (!child.geometry) return;
          if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
          if (child.geometry.boundingBox) {
            this._tempBox3.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld);
            if (plane.intersectsBox(this._tempBox3)) {
              intersecting.add(child.uuid);
            }
          }
        }
      }
    });
    return intersecting;
  }

  areSetsEqual(a, b) {
    if (!a || !b) return false;
    if (a.size !== b.size) return false;
    for (const val of a) {
      if (!b.has(val)) return false;
    }
    return true;
  }

  buildSectionCapsAndStencils() {
    this.clearSectionCapsAndStencils();
    if (!this.obj || !this.sectionActive || !this.sectionPlane) return;

    this.obj.updateMatrixWorld(true);

    const isUnified = (this.sectionPaletteMode === 'unified');
    if (!this._tempBox3) this._tempBox3 = new THREE.Box3();
    const tempBox = this._tempBox3;
    const plane = this.sectionPlane;

    // Group ONLY currently visible meshes that INTERSECT the cutting plane
    const partMap = new Map();
    const intersectingMeshUuids = new Set();

    this.obj.traverse((child) => {
      if (
        child instanceof THREE.Mesh &&
        !child.userData.isStencilMesh &&
        !child.userData.isHelperMesh &&
        !child.userData.isCapMesh
      ) {
        if (this.isMeshVisibleInView(child)) {
          if (!child.geometry) return;
          if (!child.geometry.boundingBox) child.geometry.computeBoundingBox();
          if (child.geometry.boundingBox) {
            tempBox.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld);
            // Spatial culling: skip any mesh whose world bounding box does not intersect the plane
            if (!plane.intersectsBox(tempBox)) {
              return;
            }
          }

          intersectingMeshUuids.add(child.uuid);

          const mo = this.findModelObjectForThreeObject(child);
          const key = mo ? mo.uuid : child.uuid;
          if (!partMap.has(key)) {
            partMap.set(key, { modelObject: mo, meshes: [] });
          }
          partMap.get(key).meshes.push(child);
        }
      }
    });

    this._activeIntersectingKeys = intersectingMeshUuids;

    if (partMap.size === 0) return;

    const bounds = this.getModelBounds();
    const maxDim = Math.max(bounds.size.x, bounds.size.y, bounds.size.z) * 3 || 300;

    const baseSpacing = Math.max(3.0, Math.min(25.0, maxDim / 25.0));
    const uSpacing = Math.max(0.2, baseSpacing * (Number(this.sectionHatchDensity) || 1.0));
    const uLineWidth = Math.max(0.08, Math.min(1.6, uSpacing * 0.08));

    let styleFloat = 0.0;
    if (this.sectionHatchStyle === 'cross') styleFloat = 1.0;
    else if (this.sectionHatchStyle === 'solid') styleFloat = 2.0;

    this.stencilGroup = new THREE.Group();
    this.stencilGroup.name = 'sectionStencilGroup';

    this.capGroup = new THREE.Group();
    this.capGroup.name = 'sectionCapGroup';
    this.capMesh = this.capGroup; // backward compatibility

    this.sharedCapGeometry = new THREE.PlaneGeometry(maxDim, maxDim);
    this.sectionCapMaterials = [];

    // Shared stencil materials
    const baseMat = new THREE.MeshBasicMaterial();
    baseMat.depthWrite = false;
    baseMat.depthTest = false;
    baseMat.colorWrite = false;
    baseMat.stencilWrite = true;
    baseMat.stencilFunc = THREE.AlwaysStencilFunc;

    const stencilBackMat = baseMat.clone();
    stencilBackMat.side = THREE.BackSide;
    stencilBackMat.clippingPlanes = [ this.sectionPlane ];
    stencilBackMat.stencilFail = THREE.IncrementWrapStencilOp;
    stencilBackMat.stencilZFail = THREE.IncrementWrapStencilOp;
    stencilBackMat.stencilZPass = THREE.IncrementWrapStencilOp;

    const stencilFrontMat = baseMat.clone();
    stencilFrontMat.side = THREE.FrontSide;
    stencilFrontMat.clippingPlanes = [ this.sectionPlane ];
    stencilFrontMat.stencilFail = THREE.DecrementWrapStencilOp;
    stencilFrontMat.stencilZFail = THREE.DecrementWrapStencilOp;
    stencilFrontMat.stencilZPass = THREE.DecrementWrapStencilOp;

    baseMat.dispose();
    this._stencilMaterials = [stencilBackMat, stencilFrontMat];

    if (!this._partIndexMap || this._partIndexMap.size === 0) {
      this.initPartIndexMap();
    }

    let unifiedCapMat = null;
    if (isUnified) {
      const colorInfo = this.getSectionPartColorInfo(null, 0, null);
      unifiedCapMat = new THREE.ShaderMaterial({
        vertexShader: HATCH_VERTEX_SHADER,
        fragmentShader: HATCH_FRAGMENT_SHADER,
        extensions: {
          derivatives: true
        },
        uniforms: {
          uBgColor: { value: colorInfo.bgColor },
          uLineColor: { value: colorInfo.lineColor },
          uAngle: { value: colorInfo.angle },
          uSpacing: { value: uSpacing },
          uLineWidth: { value: uLineWidth },
          uStyle: { value: styleFloat }
        },
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
        depthWrite: true,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -1.5,
        polygonOffsetUnits: -3.0
      });
      this.sectionCapMaterials.push(unifiedCapMat);
    }

    // Per-part stencil isolation: Each intersecting part gets its dedicated stencil pass
    // and cap quad, followed by renderer.clearStencil(). This prevents any non-manifold
    // boundary edges in outer parts (e.g. tanks or shells) from leaking into inner parts (e.g. stator rings).
    let activePartIdx = 0;
    for (const [key, partData] of partMap.entries()) {
      const { modelObject, meshes } = partData;
      const stencilRenderOrder = 10 + activePartIdx * 2;
      const capRenderOrder = 11 + activePartIdx * 2;

      for (const mesh of meshes) {
        const mBack = new THREE.Mesh(mesh.geometry, stencilBackMat);
        mBack.matrix.copy(mesh.matrixWorld);
        mBack.matrixWorld.copy(mesh.matrixWorld);
        mBack.matrixAutoUpdate = false;
        mBack.matrixWorldNeedsUpdate = false;
        mBack.frustumCulled = false;
        mBack.renderOrder = stencilRenderOrder;
        mBack.userData.isStencilMesh = true;
        this.stencilGroup.add(mBack);

        const mFront = new THREE.Mesh(mesh.geometry, stencilFrontMat);
        mFront.matrix.copy(mesh.matrixWorld);
        mFront.matrixWorld.copy(mesh.matrixWorld);
        mFront.matrixAutoUpdate = false;
        mFront.matrixWorldNeedsUpdate = false;
        mFront.frustumCulled = false;
        mFront.renderOrder = stencilRenderOrder;
        mFront.userData.isStencilMesh = true;
        this.stencilGroup.add(mFront);
      }

      let capMat;
      if (isUnified) {
        capMat = unifiedCapMat;
      } else {
        const stableIndex = this._partIndexMap.has(key) ? this._partIndexMap.get(key) : activePartIdx;
        const colorInfo = this.getSectionPartColorInfo(modelObject, stableIndex, meshes[0]);
        capMat = new THREE.ShaderMaterial({
          vertexShader: HATCH_VERTEX_SHADER,
          fragmentShader: HATCH_FRAGMENT_SHADER,
          extensions: {
            derivatives: true
          },
          uniforms: {
            uBgColor: { value: colorInfo.bgColor },
            uLineColor: { value: colorInfo.lineColor },
            uAngle: { value: colorInfo.angle },
            uSpacing: { value: uSpacing },
            uLineWidth: { value: uLineWidth },
            uStyle: { value: styleFloat }
          },
          side: THREE.DoubleSide,
          stencilWrite: true,
          stencilRef: 0,
          stencilFunc: THREE.NotEqualStencilFunc,
          stencilFail: THREE.ReplaceStencilOp,
          stencilZFail: THREE.ReplaceStencilOp,
          stencilZPass: THREE.ReplaceStencilOp,
          depthWrite: true,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -1.5,
          polygonOffsetUnits: -3.0
        });
        this.sectionCapMaterials.push(capMat);
      }

      const capMesh = new THREE.Mesh(this.sharedCapGeometry, capMat);
      capMesh.renderOrder = capRenderOrder;
      capMesh.frustumCulled = false;
      capMesh.userData.isCapMesh = true;
      capMesh.userData.modelObject = modelObject;
      capMesh.userData.targetMesh = meshes[0];
      capMesh.onAfterRender = (renderer) => {
        renderer.clearStencil();
      };

      this.capGroup.add(capMesh);
      activePartIdx++;
    }

    this.scene.add(this.stencilGroup);
    this.scene.add(this.capGroup);
    this.updateCapMeshTransform();

    if (this.capGroup) {
      this.capGroup.visible = !!this.sectionShowHatch;
    }
    if (this.stencilGroup) {
      this.stencilGroup.visible = !!this.sectionShowHatch;
    }
  }

  rebuildSectionCaps() {
    if (!this.sectionActive) return;
    this.buildSectionCapsAndStencils();
  }

  updateSectionHatchUniforms(maxDim) {
    if (!this.sectionCapMaterials || this.sectionCapMaterials.length === 0) return;
    const baseSpacing = Math.max(3.0, Math.min(25.0, (maxDim || 300) / 25.0));
    const uSpacing = Math.max(0.2, baseSpacing * (Number(this.sectionHatchDensity) || 1.0));
    const uLineWidth = Math.max(0.08, Math.min(1.6, uSpacing * 0.08));

    let styleFloat = 0.0;
    if (this.sectionHatchStyle === 'cross') styleFloat = 1.0;
    else if (this.sectionHatchStyle === 'solid') styleFloat = 2.0;

    for (const mat of this.sectionCapMaterials) {
      if (mat.uniforms) {
        if (mat.uniforms.uSpacing) mat.uniforms.uSpacing.value = uSpacing;
        if (mat.uniforms.uLineWidth) mat.uniforms.uLineWidth.value = uLineWidth;
        if (mat.uniforms.uStyle) mat.uniforms.uStyle.value = styleFloat;
      }
    }
  }

  _alignGroupToSectionPlane(group) {
    if (!group || !this.sectionPlane) return;
    const bounds = this.getModelBounds();
    if (this.sectionAxis === 'x') {
      group.position.set(this.sectionOffset, bounds.center.y, bounds.center.z);
    } else if (this.sectionAxis === 'y') {
      group.position.set(bounds.center.x, this.sectionOffset, bounds.center.z);
    } else {
      group.position.set(bounds.center.x, bounds.center.y, this.sectionOffset);
    }
    const target = group.position.clone().sub(this.sectionPlane.normal);
    group.up.set(0, Math.abs(this.sectionPlane.normal.y) > 0.9 ? 0 : 1, Math.abs(this.sectionPlane.normal.y) > 0.9 ? 1 : 0);
    group.lookAt(target);
  }

  updateCapMeshTransform() {
    this._alignGroupToSectionPlane(this.capGroup);
  }

  disposeCustomPlaneHelper() {
    if (!this.customPlaneHelper) return;
    this.scene.remove(this.customPlaneHelper);
    this.customPlaneHelper.traverse(node => {
      if (node.geometry) node.geometry.dispose();
      if (node.material) node.material.dispose();
    });
    this.customPlaneHelper = null;
  }

  buildCustomPlaneHelper(maxDim) {
    this.disposeCustomPlaneHelper();

    const group = new THREE.Group();
    group.name = 'customSectionPlaneHelper';

    // 1. Translucent Plane Quad (no clipping, depthWrite: false -> ZERO flickering!)
    const planeGeom = new THREE.PlaneGeometry(maxDim, maxDim);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x00bcd4,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1
    });
    const planeMesh = new THREE.Mesh(planeGeom, planeMat);
    planeMesh.renderOrder = 998;
    planeMesh.userData.isHelperMesh = true;
    group.add(planeMesh);

    // 2. High-visibility crisp border frame and center cross
    const hw = maxDim / 2;
    const hh = maxDim / 2;
    const ch = maxDim * 0.08;
    const borderVerts = new Float32Array([
      // Outer rectangle frame
      -hw, -hh, 0,   hw, -hh, 0,
       hw, -hh, 0,   hw,  hh, 0,
       hw,  hh, 0,  -hw,  hh, 0,
      -hw,  hh, 0,  -hw, -hh, 0,
      // Center crosshair
      -ch, 0, 0,   ch, 0, 0,
      0, -ch, 0,   0,  ch, 0
    ]);
    const borderGeom = new THREE.BufferGeometry();
    borderGeom.setAttribute('position', new THREE.BufferAttribute(borderVerts, 3));
    const borderMat = new THREE.LineBasicMaterial({
      color: 0x00e5ff,
      linewidth: 2,
      transparent: true,
      opacity: 0.85,
      depthWrite: false
    });
    const borderLines = new THREE.LineSegments(borderGeom, borderMat);
    borderLines.renderOrder = 999;
    borderLines.userData.isHelperMesh = true;
    group.add(borderLines);

    this.customPlaneHelper = group;
  }

  updateCustomPlaneHelperTransform() {
    this._alignGroupToSectionPlane(this.customPlaneHelper);
  }

  customizeSectionGizmoToUnidirectional() {
    if (!this.sectionTransformControl) return;

    const g = this.sectionTransformControl._gizmo || this.sectionTransformControl;
    const gizmoTranslate = (g.gizmo && g.gizmo.translate) || (this.sectionTransformControl.gizmo && this.sectionTransformControl.gizmo.translate);
    const pickerTranslate = (g.picker && g.picker.translate) || (this.sectionTransformControl.picker && this.sectionTransformControl.picker.translate);
    const helperTranslate = (g.helper && g.helper.translate) || (this.sectionTransformControl.helper && this.sectionTransformControl.helper.translate);

    // 1. Remove opposing/negative arrow cones and multi-axis plane handles
    if (gizmoTranslate && gizmoTranslate.children) {
      const toRemove = [];
      for (const ch of gizmoTranslate.children) {
        if (ch.name === 'XYZ' || ch.name === 'XY' || ch.name === 'YZ' || ch.name === 'XZ' || ch.name === 'E') {
          toRemove.push(ch);
          continue;
        }
        if (ch.geometry) {
          ch.geometry.computeBoundingBox();
          const bb = ch.geometry.boundingBox;
          if (bb) {
            if (
              (ch.name === 'X' && bb.max.x < 0) ||
              (ch.name === 'Y' && bb.max.y < 0) ||
              (ch.name === 'Z' && bb.max.z < 0)
            ) {
              toRemove.push(ch);
            }
          }
        }
      }
      for (const ch of toRemove) {
        gizmoTranslate.remove(ch);
      }
    }

    // 2. Remove negative and multi-axis pickers so only the single axial cone is grabbable
    if (pickerTranslate && pickerTranslate.children) {
      const toRemovePicker = [];
      for (const ch of pickerTranslate.children) {
        if (ch.name === 'XYZ' || ch.name === 'XY' || ch.name === 'YZ' || ch.name === 'XZ' || ch.name === 'E') {
          toRemovePicker.push(ch);
          continue;
        }
        if (ch.geometry) {
          ch.geometry.computeBoundingBox();
          const bb = ch.geometry.boundingBox;
          if (bb) {
            if (
              (ch.name === 'X' && bb.max.x <= 0) ||
              (ch.name === 'Y' && bb.max.y <= 0) ||
              (ch.name === 'Z' && bb.max.z <= 0)
            ) {
              toRemovePicker.push(ch);
            }
          }
        }
      }
      for (const ch of toRemovePicker) {
        pickerTranslate.remove(ch);
      }
    }

    // 3. Clear infinite helper axis lines that span through the entire viewport
    if (helperTranslate && typeof helperTranslate.clear === 'function') {
      helperTranslate.clear();
    } else if (helperTranslate && helperTranslate.children) {
      while (helperTranslate.children.length > 0) {
        helperTranslate.remove(helperTranslate.children[0]);
      }
    }
  }

  initSectionGizmo() {
    if (this.sectionTransformControl) return;

    this.sectionPlaneHandle = new THREE.Object3D();
    this.sectionPlaneHandle.name = 'sectionPlaneHandle';
    this.scene.add(this.sectionPlaneHandle);

    this.sectionTransformControl = new TransformControls(this.camera, this.renderer.domElement);
    this.sectionTransformControl.size = 0.85;
    this.sectionTransformControl.setMode('translate');
    this.sectionTransformControl.setSpace('local');

    this.customizeSectionGizmoToUnidirectional();

    this.sectionTransformControl.attach(this.sectionPlaneHandle);

    this.sectionTransformControl.addEventListener('dragging-changed', (event) => {
      this._isDraggingSectionPlane = !!event.value;
      if (this.controls) {
        this.controls.enabled = !event.value;
        if (!event.value) {
          if (this.controls.state !== undefined) this.controls.state = -1;
          if (this.controls._state !== undefined) this.controls._state = 0;
        }
      }
      if (!event.value) {
        this.buildSectionCapsAndStencils();
        this.updateCapMeshTransform();
        setTimeout(() => {
          this._isDraggingSectionPlane = false;
          if (this.controls) {
            this.controls.enabled = true;
            if (this.controls.state !== undefined) this.controls.state = -1;
            if (this.controls._state !== undefined) this.controls._state = 0;
          }
          if (this.sectionTransformControl && this.sectionActive && this.sectionShowGizmo) {
            this.sectionTransformControl.enabled = true;
          }
        }, 80);
      }
    });

    this.sectionTransformControl.addEventListener('change', () => {
      if (!this._isDraggingSectionPlane || !this.sectionActive) return;

      const bounds = this.getModelBounds();
      let newOffset = 0;

      if (this.sectionAxis === 'x') {
        const minX = bounds.min.x;
        const maxX = bounds.max.x;
        const padX = ((maxX - minX) || 100) * 0.1;
        newOffset = Math.max(minX - padX, Math.min(maxX + padX, this.sectionPlaneHandle.position.x));
        this.sectionPlaneHandle.position.set(newOffset, bounds.center.y, bounds.center.z);
      } else if (this.sectionAxis === 'y') {
        const minY = bounds.min.y;
        const maxY = bounds.max.y;
        const padY = ((maxY - minY) || 100) * 0.1;
        newOffset = Math.max(minY - padY, Math.min(maxY + padY, this.sectionPlaneHandle.position.y));
        this.sectionPlaneHandle.position.set(bounds.center.x, newOffset, bounds.center.z);
      } else {
        const minZ = bounds.min.z;
        const maxZ = bounds.max.z;
        const padZ = ((maxZ - minZ) || 100) * 0.1;
        newOffset = Math.max(minZ - padZ, Math.min(maxZ + padZ, this.sectionPlaneHandle.position.z));
        this.sectionPlaneHandle.position.set(bounds.center.x, bounds.center.y, newOffset);
      }

      this.sectionOffset = newOffset;

      const normal = new THREE.Vector3();
      if (this.sectionAxis === 'x') normal.set(this.sectionInvert ? 1 : -1, 0, 0);
      else if (this.sectionAxis === 'y') normal.set(0, this.sectionInvert ? 1 : -1, 0);
      else normal.set(0, 0, this.sectionInvert ? 1 : -1);

      const constant = this.sectionInvert ? -this.sectionOffset : this.sectionOffset;
      this.sectionPlane.set(normal, constant);
      this._sectionCutEdges = null;
      this._sectionCutCircles = null;

      const newIntersecting = this.getIntersectingMeshUuids();
      if (!this.areSetsEqual(newIntersecting, this._activeIntersectingKeys)) {
        this.buildSectionCapsAndStencils();
      } else {
        this.updateCapMeshTransform();
      }
      this.updateCustomPlaneHelperTransform();

      if (this.measurementTool && typeof this.measurementTool.updateSectionClipping === 'function') {
        this.measurementTool.updateSectionClipping();
      }

      if (this.onSectionChangeCallback) {
        this.onSectionChangeCallback({
          axis: this.sectionAxis,
          offset: this.sectionOffset,
          invert: this.sectionInvert
        });
      }
    });

    const gizmoObj = this.sectionTransformControl.isObject3D
      ? this.sectionTransformControl
      : (this.sectionTransformControl.getHelper ? this.sectionTransformControl.getHelper() : this.sectionTransformControl);
    gizmoObj.name = 'sectionTransformGizmo';
    this.scene.add(gizmoObj);
  }

  updateSectionGizmoTransform() {
    if (!this.sectionPlaneHandle || !this.sectionTransformControl) return;

    const bounds = this.getModelBounds();
    const cx = bounds.center.x;
    const cy = bounds.center.y;
    const cz = bounds.center.z;

    if (this.sectionAxis === 'x') {
      this.sectionPlaneHandle.position.set(this.sectionOffset, cy, cz);
      this.sectionTransformControl.showX = true;
      this.sectionTransformControl.showY = false;
      this.sectionTransformControl.showZ = false;
    } else if (this.sectionAxis === 'y') {
      this.sectionPlaneHandle.position.set(cx, this.sectionOffset, cz);
      this.sectionTransformControl.showX = false;
      this.sectionTransformControl.showY = true;
      this.sectionTransformControl.showZ = false;
    } else {
      this.sectionPlaneHandle.position.set(cx, cy, this.sectionOffset);
      this.sectionTransformControl.showX = false;
      this.sectionTransformControl.showY = false;
      this.sectionTransformControl.showZ = true;
    }

    if (this.sectionInvert) {
      if (this.sectionAxis === 'x') {
        this.sectionPlaneHandle.rotation.set(0, Math.PI, 0);
      } else if (this.sectionAxis === 'y') {
        this.sectionPlaneHandle.rotation.set(0, 0, Math.PI);
      } else {
        this.sectionPlaneHandle.rotation.set(Math.PI, 0, 0);
      }
    } else {
      this.sectionPlaneHandle.rotation.set(0, 0, 0);
    }
    this.sectionPlaneHandle.updateMatrixWorld(true);

    const gizmoObj = this.sectionTransformControl.isObject3D
      ? this.sectionTransformControl
      : (this.sectionTransformControl.getHelper ? this.sectionTransformControl.getHelper() : this.sectionTransformControl);

    const shouldShow = !!(this.sectionActive && this.sectionShowGizmo);
    gizmoObj.visible = shouldShow;
    this.sectionTransformControl.enabled = shouldShow;
  }

  setSectionAnalysis({
    active,
    axis,
    offset,
    invert,
    showPlane,
    showGizmo,
    showHatch,
    hatchStyle,
    hatchDensity,
    paletteMode
  }) {
    if (active !== undefined) this.sectionActive = active;
    if (axis !== undefined) this.sectionAxis = axis;
    if (offset !== undefined) this.sectionOffset = offset;
    if (invert !== undefined) this.sectionInvert = invert;
    if (showPlane !== undefined) this.sectionShowPlane = showPlane;
    if (showGizmo !== undefined) this.sectionShowGizmo = showGizmo;
    if (showHatch !== undefined) this.sectionShowHatch = showHatch;

    let rebuildCaps = false;
    if (paletteMode !== undefined && this.sectionPaletteMode !== paletteMode) {
      this.sectionPaletteMode = paletteMode;
      rebuildCaps = true;
    }

    let hatchChanged = false;
    if (hatchStyle !== undefined && this.sectionHatchStyle !== hatchStyle) {
      this.sectionHatchStyle = hatchStyle;
      hatchChanged = true;
    }
    if (hatchDensity !== undefined && this.sectionHatchDensity !== hatchDensity) {
      this.sectionHatchDensity = hatchDensity;
      hatchChanged = true;
    }

    if (!this.sectionPlane) {
      this.initSectionAnalysis();
    }

    const normal = new THREE.Vector3();
    if (this.sectionAxis === 'x') normal.set(this.sectionInvert ? 1 : -1, 0, 0);
    else if (this.sectionAxis === 'y') normal.set(0, this.sectionInvert ? 1 : -1, 0);
    else normal.set(0, 0, this.sectionInvert ? 1 : -1);

    const constant = this.sectionInvert ? -this.sectionOffset : this.sectionOffset;
    this.sectionPlane.set(normal, constant);
    this._sectionCutEdges = null;
    this._sectionCutCircles = null;

    if (this.sectionActive) {
      // Local clipping on model meshes: renderer.clippingPlanes stays empty to prevent helper flickering!
      this.renderer.clippingPlanes = [];

      const isActivating = !this._isSectionClippingApplied;
      if (isActivating) {
        if (this.obj) {
          this.obj.traverse((child) => {
            if (
              child instanceof THREE.Mesh &&
              !child.userData.isStencilMesh &&
              !child.userData.isHelperMesh &&
              !child.userData.isCapMesh
            ) {
              const applyClip = (mat) => {
                if (!mat) return;
                mat.clippingPlanes = [ this.sectionPlane ];
                mat.side = THREE.DoubleSide;
                mat.clipShadows = true;
                mat.needsUpdate = true;
              };
              if (Array.isArray(child.material)) {
                child.material.forEach(applyClip);
              } else if (child.material) {
                applyClip(child.material);
              }
              child.renderOrder = 3;
            }
          });
        }

        if (this.lineSegments) {
          this.lineSegments.traverse((child) => {
            if (child instanceof THREE.LineSegments && child.material) {
              child.material.clippingPlanes = [ this.sectionPlane ];
              child.renderOrder = 4;
              child.material.needsUpdate = true;
            }
          });
        }
        if (this._edgeLineMaterial) {
          this._edgeLineMaterial.clippingPlanes = [ this.sectionPlane ];
          this._edgeLineMaterial.needsUpdate = true;
        }
        if (this.obj) {
          this.obj.traverse((child) => {
            if (child.userData && child.userData.isCadEdgeOverlay) {
              child.renderOrder = 4;
            }
          });
        }
        this._isSectionClippingApplied = true;
      }

      const bounds = this.getModelBounds();
      const maxDim = Math.max(bounds.size.x, bounds.size.y, bounds.size.z) * 3 || 300;

      // 1. Stencils and Caps
      if (!this.capGroup || !this.stencilGroup || rebuildCaps) {
        this.buildSectionCapsAndStencils();
      } else {
        const newIntersecting = this.getIntersectingMeshUuids();
        if (!this.areSetsEqual(newIntersecting, this._activeIntersectingKeys)) {
          this.buildSectionCapsAndStencils();
        } else if (hatchChanged) {
          this.updateSectionHatchUniforms(maxDim);
        }
      }
      this.updateCapMeshTransform();

      if (this.capGroup) {
        this.capGroup.visible = !!this.sectionShowHatch;
      }
      if (this.stencilGroup) {
        this.stencilGroup.visible = !!this.sectionShowHatch;
      }

      // 2. Flicker-free 3D guide plane helper
      if (!this.customPlaneHelper) {
        this.buildCustomPlaneHelper(maxDim * 0.7);
      }
      this.updateCustomPlaneHelperTransform();

      if (this.sectionShowPlane) {
        if (!this.scene.children.includes(this.customPlaneHelper)) {
          this.scene.add(this.customPlaneHelper);
        }
      } else if (this.customPlaneHelper) {
        this.scene.remove(this.customPlaneHelper);
      }

      // 3. Interactive 3D section plane Gizmo
      if (!this.sectionTransformControl) {
        this.initSectionGizmo();
      }
      if (!this._isDraggingSectionPlane) {
        this.updateSectionGizmoTransform();
      }

    } else {
      // Deactivate section analysis
      this.renderer.clippingPlanes = [];

      if (this._isSectionClippingApplied) {
        if (this.obj) {
          this.obj.traverse((child) => {
            if (
              child instanceof THREE.Mesh &&
              !child.userData.isStencilMesh &&
              !child.userData.isHelperMesh &&
              !child.userData.isCapMesh
            ) {
              const clearClip = (mat) => {
                if (!mat) return;
                mat.clippingPlanes = [];
                mat.needsUpdate = true;
              };
              if (Array.isArray(child.material)) {
                child.material.forEach(clearClip);
              } else if (child.material) {
                clearClip(child.material);
              }
              child.renderOrder = 0;
            }
          });
        }

        if (this.lineSegments) {
          this.lineSegments.traverse((child) => {
            if (child instanceof THREE.LineSegments && child.material) {
              child.material.clippingPlanes = [];
              child.renderOrder = 0;
              child.material.needsUpdate = true;
            }
          });
        }
        if (this._edgeLineMaterial) {
          this._edgeLineMaterial.clippingPlanes = [];
          this._edgeLineMaterial.needsUpdate = true;
        }
        if (this.obj) {
          this.obj.traverse((child) => {
            if (child.userData && child.userData.isCadEdgeOverlay) {
              child.renderOrder = 1;
            }
          });
        }
        this._isSectionClippingApplied = false;
      }

      this.clearSectionCapsAndStencils();
      this.disposeCustomPlaneHelper();

      if (this.sectionTransformControl) {
        this.updateSectionGizmoTransform();
      }

      if (this.renderer) {
        this.renderer.clearStencil();
      }
      this._sectionCutEdges = null;
      this._sectionCutCircles = null;
    }

    if (this.measurementTool && typeof this.measurementTool.updateSectionClipping === 'function') {
      this.measurementTool.updateSectionClipping();
    }
  }

  /**
   * Calculates and returns all 3D cut perimeter edges (section cut edges)
   * produced dynamically where the cutting plane intersects the visible 3D meshes.
   * Results are cached until the section plane offset, axis, or inversion changes.
   */
  getSectionCutEdges() {
    if (!this.sectionActive || !this.sectionPlane || !this.obj) return [];
    if (this._sectionCutEdges !== null) {
      return this._sectionCutEdges;
    }

    const plane = this.sectionPlane;
    const normal = plane.normal;
    const constant = plane.constant;
    const eps = 1e-4;

    const visibleMeshes = [];
    this.obj.traverse((child) => {
      if (
        child instanceof THREE.Mesh &&
        !child.userData.isStencilMesh &&
        !child.userData.isHelperMesh &&
        !child.userData.isCapMesh
      ) {
        if (!this.isMeshVisibleInView || this.isMeshVisibleInView(child)) {
          visibleMeshes.push(child);
        }
      }
    });

    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    const factor = 1000;
    const keyOf = (p) => `${Math.round(p.x * factor)}_${Math.round(p.y * factor)}_${Math.round(p.z * factor)}`;

    const allCutEdges = [];
    const allCutCircles = [];

    for (let m = 0; m < visibleMeshes.length; m++) {
      const mesh = visibleMeshes[m];
      const geom = mesh.geometry;
      if (!geom || !geom.attributes || !geom.attributes.position) continue;

      mesh.updateMatrixWorld(true);
      if (!geom.boundingBox) geom.computeBoundingBox();
      if (geom.boundingBox) {
        const worldBox = geom.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
        if (!plane.intersectsBox(worldBox)) {
          continue;
        }
      }

      const pos = geom.attributes.position;
      const index = geom.index;
      const triCount = index ? index.count / 3 : pos.count / 3;
      const matrixWorld = mesh.matrixWorld;

      const rawSegments = [];
      const seenEdges = new Set();

      for (let i = 0; i < triCount; i++) {
        const ia = index ? index.getX(i * 3) : i * 3;
        const ib = index ? index.getX(i * 3 + 1) : i * 3 + 1;
        const ic = index ? index.getX(i * 3 + 2) : i * 3 + 2;

        vA.fromBufferAttribute(pos, ia).applyMatrix4(matrixWorld);
        vB.fromBufferAttribute(pos, ib).applyMatrix4(matrixWorld);
        vC.fromBufferAttribute(pos, ic).applyMatrix4(matrixWorld);

        const dA = normal.dot(vA) + constant;
        const dB = normal.dot(vB) + constant;
        const dC = normal.dot(vC) + constant;

        const signA = Math.abs(dA) <= eps ? 0 : (dA > 0 ? 1 : -1);
        const signB = Math.abs(dB) <= eps ? 0 : (dB > 0 ? 1 : -1);
        const signC = Math.abs(dC) <= eps ? 0 : (dC > 0 ? 1 : -1);

        if ((signA > 0 && signB > 0 && signC > 0) || (signA < 0 && signB < 0 && signC < 0)) continue;
        if (signA === 0 && signB === 0 && signC === 0) continue;

        let res = null;
        if (signA === 0 && signB === 0) res = [vA.clone(), vB.clone()];
        else if (signB === 0 && signC === 0) res = [vB.clone(), vC.clone()];
        else if (signC === 0 && signA === 0) res = [vC.clone(), vA.clone()];
        else if ((signA === 0 && signB === signC) || (signB === 0 && signA === signC) || (signC === 0 && signA === signB)) {
          continue;
        } else {
          const pts = [];
          const checkEdge = (p1, p2, d1, d2) => {
            if ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) {
              const t = -d1 / (d2 - d1);
              pts.push(new THREE.Vector3().lerpVectors(p1, p2, t));
            } else if (Math.abs(d1) <= eps) {
              pts.push(p1.clone());
            }
          };
          checkEdge(vA, vB, dA, dB);
          checkEdge(vB, vC, dB, dC);
          checkEdge(vC, vA, dC, dA);

          const unique = [];
          for (let k = 0; k < pts.length; k++) {
            const p = pts[k];
            if (!unique.some(u => u.distanceToSquared(p) < 1e-6)) {
              unique.push(p);
            }
          }
          if (unique.length === 2) res = unique;
        }

        if (res && res.length === 2) {
          const k1 = keyOf(res[0]);
          const k2 = keyOf(res[1]);
          if (k1 === k2) continue;
          const ek = k1 < k2 ? `${k1}__${k2}` : `${k2}__${k1}`;
          if (!seenEdges.has(ek)) {
            seenEdges.add(ek);
            rawSegments.push({ p1: res[0], p2: res[1], mesh: mesh });
          }
        }
      }

      if (rawSegments.length > 0) {
        const { edges: mergedForMesh, circles: circlesForMesh } = this._mergeCollinearCutSegments(rawSegments, mesh);
        allCutEdges.push(...mergedForMesh);
        if (circlesForMesh && circlesForMesh.length > 0) {
          allCutCircles.push(...circlesForMesh);
        }
      }
    }

    this._sectionCutEdges = allCutEdges;
    this._sectionCutCircles = allCutCircles;
    return allCutEdges;
  }

  getSectionCutCircles() {
    if (this._sectionCutCircles !== null) {
      return this._sectionCutCircles;
    }
    this.getSectionCutEdges();
    return this._sectionCutCircles || [];
  }

  _mergeCollinearCutSegments(segs, mesh) {
    if (!segs || segs.length === 0) return { edges: [], circles: [] };

    const factor = 1000;
    const keyOf = (p) => `${Math.round(p.x * factor)}_${Math.round(p.y * factor)}_${Math.round(p.z * factor)}`;

    const nodeMap = new Map();
    const nodes = [];

    function getOrCreateNode(p) {
      const k = keyOf(p);
      if (nodeMap.has(k)) return nodeMap.get(k).id;
      const id = nodes.length;
      nodes.push(p);
      nodeMap.set(k, { id, pt: p });
      return id;
    }

    const adj = new Map();
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const id1 = getOrCreateNode(s.p1);
      const id2 = getOrCreateNode(s.p2);
      if (id1 === id2) continue;
      if (!adj.has(id1)) adj.set(id1, new Set());
      if (!adj.has(id2)) adj.set(id2, new Set());
      adj.get(id1).add(id2);
      adj.get(id2).add(id1);
    }

    const visitedEdges = new Set();
    const edgeKey = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);

    function getEdgePath(startNode, nextNode) {
      const path = [startNode, nextNode];
      visitedEdges.add(edgeKey(startNode, nextNode));
      let prev = startNode;
      let curr = nextNode;
      while (true) {
        const neighbors = Array.from(adj.get(curr) || []).filter(n => n !== prev && !visitedEdges.has(edgeKey(curr, n)));
        if (neighbors.length === 1 && adj.get(curr).size === 2) {
          const next = neighbors[0];
          visitedEdges.add(edgeKey(curr, next));
          path.push(next);
          prev = curr;
          curr = next;
          if (curr === startNode) break;
        } else {
          break;
        }
      }
      return path;
    }

    const paths = [];
    for (const [node, neighbors] of adj.entries()) {
      if (neighbors.size !== 2) {
        for (const n of neighbors) {
          if (!visitedEdges.has(edgeKey(node, n))) {
            paths.push(getEdgePath(node, n));
          }
        }
      }
    }
    for (const [node, neighbors] of adj.entries()) {
      for (const n of neighbors) {
        if (!visitedEdges.has(edgeKey(node, n))) {
          paths.push(getEdgePath(node, n));
        }
      }
    }

    const resultEdges = [];
    const resultCircles = [];

    // Plane basis for 2D circle projection
    let planeNorm = null;
    let U = null, V = null;
    if (this.sectionPlane) {
      planeNorm = this.sectionPlane.normal.clone().normalize();
      const basis = getOrthonormalBasis(planeNorm);
      U = basis.U;
      V = basis.V;
    }

    for (let p = 0; p < paths.length; p++) {
      const path = paths[p];
      if (path.length < 2) continue;
      const isClosed = (path[0] === path[path.length - 1]) && path.length > 2;

      // 1. Check if path represents a 2D circle or circular arc on the section plane
      let detectedCutCircle = null;
      const nCheckPts = isClosed ? path.length - 1 : path.length;
      if (U && V && nCheckPts >= 6) {
        const pathPts = [];
        for (let i = 0; i < nCheckPts; i++) {
          pathPts.push(nodes[path[i]]);
        }
        const pts2D = pathPts.map(pt => ({ u: pt.dot(U), v: pt.dot(V) }));
        const fit = fitCircle2D(pts2D);

        if (fit && fit.r >= 0.1 && fit.relError <= 0.035 && fit.maxResidual <= Math.max(0.35, fit.r * 0.02)) {
          const polarAngles = pts2D.map(pt => Math.atan2(pt.v - fit.vc, pt.u - fit.uc)).sort((a, b) => a - b);
          let maxGap = 0;
          for (let i = 0; i < polarAngles.length; i++) {
            const gap = (i === polarAngles.length - 1)
              ? (polarAngles[0] + 2 * Math.PI - polarAngles[i])
              : (polarAngles[i + 1] - polarAngles[i]);
            if (gap > maxGap) maxGap = gap;
          }
          const maxGapDeg = maxGap * (180 / Math.PI);

          let isValidCircle = false;
          if (isClosed && maxGapDeg <= 50.0 && fit.relError <= 0.025) {
            isValidCircle = true;
          } else if (!isClosed && fit.relError <= 0.015 && fit.maxResidual <= Math.max(0.15, fit.r * 0.01)) {
            let maxInnerGap = 0;
            for (let i = 0; i < polarAngles.length - 1; i++) {
              const g = polarAngles[i + 1] - polarAngles[i];
              if (g > maxInnerGap) maxInnerGap = g;
            }
            const totalSpanDeg = (polarAngles[polarAngles.length - 1] - polarAngles[0]) * (180 / Math.PI);
            if (maxInnerGap * (180 / Math.PI) <= 30.0 && totalSpanDeg >= 90.0) {
              isValidCircle = true;
            }
          }

          if (isValidCircle) {
            const planeConstant = this.sectionPlane.constant;
            const centerWorld = new THREE.Vector3()
              .addScaledVector(U, fit.uc)
              .addScaledVector(V, fit.vc)
              .addScaledVector(planeNorm, -planeConstant);

            detectedCutCircle = {
              type: 'circle',
              isCutCircle: true,
              isHole: false,
              label: isClosed ? 'Section Cut Circle' : 'Section Cut Arc',
              mesh: mesh,
              radius: fit.r,
              diameter: fit.r * 2,
              depth: 0,
              center: centerWorld,
              topCenter: centerWorld,
              bottomCenter: centerWorld,
              rimCenter: centerWorld,
              otherRimCenter: null,
              axis: planeNorm.clone(),
              U: U.clone(),
              V: V.clone(),
              isClosed,
              hitPoint: centerWorld.clone(),
              trianglesCount: nCheckPts,
              pathEdges: []
            };
            resultCircles.push(detectedCutCircle);
          }
        }
      }

      let pStart = nodes[path[0]];
      let pPrev = nodes[path[1]];
      let dir = new THREE.Vector3().subVectors(pPrev, pStart).normalize();

      const pathEdges = [];

      for (let i = 2; i < path.length; i++) {
        const pCurr = nodes[path[i]];
        const curDir = new THREE.Vector3().subVectors(pCurr, pPrev).normalize();
        if (dir.dot(curDir) > 0.999) {
          pPrev = pCurr;
        } else {
          const len = pStart.distanceTo(pPrev);
          if (len > 0.05) {
            const edgeDir = new THREE.Vector3().subVectors(pPrev, pStart).normalize();
            pathEdges.push({
              p1: pStart.clone(),
              p2: pPrev.clone(),
              length: len,
              direction: edgeDir,
              midpoint: new THREE.Vector3().addVectors(pStart, pPrev).multiplyScalar(0.5),
              mesh: mesh,
              isCutEdge: true,
              cutCircle: detectedCutCircle
            });
          }
          pStart = pPrev;
          pPrev = pCurr;
          dir = curDir;
        }
      }

      const len = pStart.distanceTo(pPrev);
      if (len > 0.05) {
        const edgeDir = new THREE.Vector3().subVectors(pPrev, pStart).normalize();
        pathEdges.push({
          p1: pStart.clone(),
          p2: pPrev.clone(),
          length: len,
          direction: edgeDir,
          midpoint: new THREE.Vector3().addVectors(pStart, pPrev).multiplyScalar(0.5),
          mesh: mesh,
          isCutEdge: true,
          cutCircle: detectedCutCircle
        });
      }

      if (isClosed && pathEdges.length > 1) {
        const first = pathEdges[0];
        const last = pathEdges[pathEdges.length - 1];
        if (Math.abs(first.direction.dot(last.direction)) > 0.999) {
          last.p2 = first.p2.clone();
          last.length = last.p1.distanceTo(last.p2);
          last.midpoint = new THREE.Vector3().addVectors(last.p1, last.p2).multiplyScalar(0.5);
          pathEdges.shift();
        }
      }

      if (detectedCutCircle) {
        detectedCutCircle.pathEdges = pathEdges;
      }

      resultEdges.push(...pathEdges);
    }

    // Fallback for unvisited single segments
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const id1 = getOrCreateNode(s.p1);
      const id2 = getOrCreateNode(s.p2);
      if (id1 !== id2 && !visitedEdges.has(edgeKey(id1, id2))) {
        const len = s.p1.distanceTo(s.p2);
        if (len > 0.05) {
          resultEdges.push({
            p1: s.p1.clone(),
            p2: s.p2.clone(),
            length: len,
            direction: new THREE.Vector3().subVectors(s.p2, s.p1).normalize(),
            midpoint: new THREE.Vector3().addVectors(s.p1, s.p2).multiplyScalar(0.5),
            mesh: mesh,
            isCutEdge: true
          });
        }
      }
    }

    return { edges: resultEdges, circles: resultCircles };
  }

  /**
   * Hot-swap geometry on a ModelObject3D (and any instanced App::Link sharing its original BufferGeometry)
   * with a higher-precision HD mesh without reloading the scene or losing camera/selection/clipping state.
   */
  _hotSwapModelObjectGeometries(matchNames, hdPrimitives, hdSource = 'server', hdLineGeoms = []) {
    if (!this.model || !hdPrimitives || hdPrimitives.length === 0) return 0;
    const nameSet = new Set(matchNames.filter(Boolean));
    const allObjs = this.model.GetObjects ? this.model.GetObjects() : [];

    // 1. Find directly matched objects & record their original BufferGeometry UUIDs
    const matchedObjs = new Set();
    const sharedGeomUuids = new Set();
    for (const obj of allObjs) {
      const rn = obj.GetRealName ? obj.GetRealName() : (obj.realName || '');
      const nm = obj.GetName ? obj.GetName() : (obj.name || '');
      if (nameSet.has(rn) || nameSet.has(nm)) {
        matchedObjs.add(obj);
        for (const m of (obj.GetMeshes ? obj.GetMeshes() : (obj.meshes || []))) {
          if (m && m.geometry && m.geometry.uuid) {
            sharedGeomUuids.add(m.geometry.uuid);
          }
        }
      }
    }

    // 2. Also include any instanced App::Link objects sharing the exact same original geometry
    if (sharedGeomUuids.size > 0) {
      for (const obj of allObjs) {
        if (matchedObjs.has(obj)) continue;
        const meshes = obj.GetMeshes ? obj.GetMeshes() : (obj.meshes || []);
        if (meshes.some(m => m && m.geometry && sharedGeomUuids.has(m.geometry.uuid))) {
          matchedObjs.add(obj);
        }
      }
    }

    let upgradedCount = 0;
    for (const obj of matchedObjs) {
      const wrapper = obj.GetObject3d ? obj.GetObject3d() : obj.object3d;
      const existingMeshes = obj.GetMeshes ? obj.GetMeshes() : (obj.meshes || []);
      if (!wrapper || existingMeshes.length === 0) continue;

      if (hdPrimitives.length === 1 && existingMeshes.length === 1) {
        const m = existingMeshes[0];
        for (const ch of [...m.children]) {
          if (ch.userData && ch.userData.isCadEdgeOverlay) {
            m.remove(ch);
          }
        }
        m.geometry = hdPrimitives[0].geometry;
        if (!hdLineGeoms.length && (this.displayMode === 'flatlines' || this.displayMode === 'wireframe')) {
          this._attachEdgeOverlayToMesh(m, 22);
        }
      } else {
        // Multi-primitive (e.g. per-face colored part): preserve clipping planes, opacity, and selection state
        const templateMat = Array.isArray(existingMeshes[0].material)
          ? existingMeshes[0].material[0]
          : existingMeshes[0].material;
        const activeClips = templateMat && templateMat.clippingPlanes ? templateMat.clippingPlanes : null;
        const currentOpacity = obj.opacityLevel !== undefined ? obj.opacityLevel : 1.0;

        for (const oldMesh of existingMeshes) {
          if (oldMesh.parent) oldMesh.parent.remove(oldMesh);
        }
        obj.meshes = [];

        for (const prim of hdPrimitives) {
          let mat;
          if (prim.color) {
            const tr = prim.transparency || 0;
            const effOpacity = currentOpacity < 0.995 ? currentOpacity : (1.0 - tr);
            const isTrans = effOpacity < 0.995;
            mat = new THREE.MeshPhongMaterial({
              color: prim.color.clone(),
              transparent: isTrans,
              opacity: Math.max(0.05, effOpacity),
              side: isTrans ? THREE.DoubleSide : THREE.FrontSide,
            });
          } else if (templateMat) {
            mat = templateMat.clone();
          } else {
            mat = new THREE.MeshPhongMaterial({ color: obj.GetColor ? obj.GetColor() : new THREE.Color(OBJ_COLOR) });
          }
          if (activeClips) {
            mat.clippingPlanes = activeClips;
            mat.clipShadows = true;
          }
          const newMesh = new THREE.Mesh(prim.geometry, mat);
          newMesh.name = obj.name || 'HD_Part';
          wrapper.add(newMesh);
          obj.AddMesh(newMesh);
          if (!hdLineGeoms.length && (this.displayMode === 'flatlines' || this.displayMode === 'wireframe')) {
            this._attachEdgeOverlayToMesh(newMesh, 22);
          }
        }
      }

      // Replace any native B-Rep edge overlay on wrapper with the HD B-Rep edges
      if (hdLineGeoms && hdLineGeoms.length > 0) {
        for (const ch of [...wrapper.children]) {
          if (ch.userData && ch.userData.isCadEdgeOverlay) {
            wrapper.remove(ch);
          }
        }
        const showEdges = (this.displayMode === 'flatlines' || this.displayMode === 'wireframe');
        for (const lg of hdLineGeoms) {
          const lineObj = new THREE.LineSegments(lg, this._edgeLineMaterial);
          lineObj.userData.isCadEdgeOverlay = true;
          lineObj.userData.isNativeBrepEdges = true;
          lineObj.userData.isHelperMesh = true;
          lineObj.raycast = () => {};
          lineObj.renderOrder = this.sectionActive ? 4 : 1;
          lineObj.visible = showEdges;
          wrapper.add(lineObj);
        }
      }

      obj.isHdRefined = true;
      obj.hdSource = hdSource;
      upgradedCount++;
    }

    if (upgradedCount > 0) {
      if (this.sectionActive) {
        this.clearSectionCapsAndStencils();
        this.setSectionAnalysis({});
      }
      if (this.notifyVisibilityChange) {
        this.notifyVisibilityChange(null);
      }
    }
    return upgradedCount;
  }

  /**
   * Fetch and hot-swap an on-demand or cached HD part mini-GLB from server.
   */
  async applyHdPartFromGlbUrl(glbUrl, requestedRealName = '', hdSource = 'server') {
    if (!glbUrl || !this.model) return 0;
    const resp = await fetch(glbUrl);
    if (!resp.ok) {
      throw new Error(`Failed to fetch HD GLB: HTTP ${resp.status}`);
    }
    const buffer = await resp.arrayBuffer();
    const loader = new GLTFLoader();
    const gltf = await new Promise((resolve, reject) => {
      loader.parse(buffer, '', resolve, reject);
    });
    if (!gltf || !gltf.scene) return 0;

    let totalUpgraded = 0;
    for (const rootNode of (gltf.scene.children || [])) {
      const extras = rootNode.userData || {};
      const matchNames = [];
      if (extras.realName) matchNames.push(extras.realName);
      if (Array.isArray(extras.aliases)) matchNames.push(...extras.aliases);
      if (requestedRealName && (gltf.scene.children.length === 1 || matchNames.length === 0)) {
        matchNames.push(requestedRealName);
      }

      const hdPrimitives = [];
      const hdLineGeoms = [];
      const collect = (node) => {
        if (node.isMesh && node.geometry) {
          const creasedGeom = computeCreasedNormals(node.geometry, 35);
          const srcMat = Array.isArray(node.material) ? node.material[0] : node.material;
          hdPrimitives.push({
            geometry: creasedGeom,
            color: srcMat && srcMat.color ? srcMat.color.clone() : null,
            transparency: srcMat && typeof srcMat.opacity === 'number' && srcMat.opacity < 0.995 ? (1.0 - srcMat.opacity) : 0,
          });
        } else if (node.isLineSegments && node.geometry) {
          hdLineGeoms.push(node.geometry);
        }
        for (const ch of (node.children || [])) {
          collect(ch);
        }
      };
      collect(rootNode);

      if (hdPrimitives.length > 0) {
        totalUpgraded += this._hotSwapModelObjectGeometries(matchNames, hdPrimitives, hdSource, hdLineGeoms);
      }
    }
    return totalUpgraded;
  }

  /**
   * Local browser WASM HD fallback: when the server worker is busy/saturated, tessellate
   * ONLY the requested single part's .brp locally in a dedicated Web Worker at HD precision.
   */
  async applyHdPartFromBrepBuffer(brepArrayBuffer, resolvedTargetName, requestedRealName = '') {
    if (!brepArrayBuffer || !this.model) return 0;
    const brepBytes = new Uint8Array(brepArrayBuffer);

    const occtResult = await new Promise((resolve, reject) => {
      const worker = new Worker('/occt-import-js/dist/occt-import-js-worker.js');
      const timer = setTimeout(() => {
        try { worker.terminate(); } catch (_) {}
        reject(new Error('Local WASM HD refinement timed out'));
      }, 45000);

      worker.onmessage = (ev) => {
        clearTimeout(timer);
        try { worker.terminate(); } catch (_) {}
        const { result, error } = ev.data || {};
        if (error) reject(new Error(error));
        else resolve(result);
      };
      worker.onerror = (err) => {
        clearTimeout(timer);
        try { worker.terminate(); } catch (_) {}
        reject(new Error(err?.message || 'WASM worker crashed'));
      };

      worker.postMessage(
        {
          format: 'brep',
          brepData: brepBytes,
          params: {
            linearUnit: 'millimeter',
            linearDeflectionType: 'absolute_value',
            linearDeflection: 0.03,
            angularDeflection: 0.06,
          },
          skipCull: true,
        },
        [brepBytes.buffer]
      );
    });

    if (!occtResult || !Array.isArray(occtResult.meshes) || occtResult.meshes.length === 0) {
      throw new Error('WASM produced no geometry for part');
    }

    // Raw .brp has the base shape's Placement baked in, whereas our GLB node wrapper ALSO holds
    // that Placement; invert baseObj's local matrix so the HD geometry sits in exact local frame.
    const allObjs = this.model.GetObjects ? this.model.GetObjects() : [];
    const baseObj = allObjs.find(o => {
      const rn = o.GetRealName ? o.GetRealName() : (o.realName || '');
      return rn === resolvedTargetName;
    });
    let invLocalMat = null;
    if (baseObj && baseObj.GetObject3d && baseObj.GetObject3d()) {
      const w = baseObj.GetObject3d();
      w.updateMatrix();
      const det = w.matrix.determinant();
      if (Math.abs(det) > 1e-9) {
        const isIdentity = w.position.lengthSq() < 1e-10
          && Math.abs(w.quaternion.w - 1) < 1e-7
          && Math.abs(w.scale.x - 1) < 1e-7
          && Math.abs(w.scale.y - 1) < 1e-7
          && Math.abs(w.scale.z - 1) < 1e-7;
        if (!isIdentity) {
          invLocalMat = w.matrix.clone().invert();
        }
      }
    }

    const hdPrimitives = [];
    for (const rm of occtResult.meshes) {
      if (!rm?.attributes?.position || !rm?.index) continue;
      let pos = rm.attributes.position.array;
      let idx = rm.index.array;
      let norm = rm.attributes.normal ? rm.attributes.normal.array : null;
      if (!(pos instanceof Float32Array)) pos = Float32Array.from(pos);
      if (!(idx instanceof Uint32Array)) idx = Uint32Array.from(idx);
      if (norm && !(norm instanceof Float32Array)) norm = Float32Array.from(norm);

      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geom.setIndex(new THREE.BufferAttribute(idx, 1));
      let finalGeom = geom;
      if (norm) {
        geom.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
      } else {
        finalGeom = computeCreasedNormals(geom, 35);
      }
      if (invLocalMat) {
        finalGeom.applyMatrix4(invLocalMat);
      }
      finalGeom.computeBoundingBox();
      finalGeom.computeBoundingSphere();
      hdPrimitives.push({ geometry: finalGeom, color: null, transparency: 0 });
    }

    const matchNames = [resolvedTargetName, requestedRealName].filter(Boolean);
    return this._hotSwapModelObjectGeometries(matchNames, hdPrimitives, 'local-wasm');
  }
}

