importScripts ('occt-import-js.js');

let occtPromise = null;
function getOcct () {
	if (!occtPromise) {
		let modulOverrides = {
			locateFile: function (path) {
				return path;
			}
		};
		occtPromise = occtimportjs (modulOverrides);
	}
	return occtPromise;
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
function cullDegenerateFaces(mesh) {
	if (!mesh || !mesh.attributes || !mesh.attributes.position || !mesh.index || !mesh.brep_faces) return false;
	let pos = mesh.attributes.position.array;
	let idx = mesh.index.array;
	if (!pos || !idx || idx.length === 0 || mesh.brep_faces.length === 0) return false;
	if (idx.length > 150000) {
		mesh.isCulled = true;
		return false;
	}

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

onmessage = async function (ev)
{
	try {
		let occt = await getOcct ();
		let result = null;
		if (ev.data.format === 'brep' && typeof occt.ReadBrepFile === 'function') {
			result = occt.ReadBrepFile (ev.data.buffer, ev.data.params);
			if (!result || !result.meshes || result.meshes.length === 0) {
				result = occt.ReadBrepFile (ev.data.buffer, null);
			} else if (ev.data.fallbackParams) {
				const hasMissingFaces = result.meshes.some (m =>
					m.brep_faces && m.brep_faces.some (f => f.last < f.first)
				);
				if (hasMissingFaces) {
					const fallbackResult = occt.ReadBrepFile (ev.data.buffer, ev.data.fallbackParams);
					if (fallbackResult && fallbackResult.meshes && fallbackResult.meshes.length > 0) {
						result = fallbackResult;
					}
				}
			}
		} else if (ev.data.format === 'step' && typeof occt.ReadStepFile === 'function') {
			result = occt.ReadStepFile (ev.data.buffer, ev.data.params);
			if (!result || !result.meshes || result.meshes.length === 0) {
				result = occt.ReadStepFile (ev.data.buffer, null);
			}
		} else if (typeof occt.ReadFile === 'function') {
			result = occt.ReadFile (ev.data.format, ev.data.buffer, ev.data.params);
			if (!result || !result.meshes || result.meshes.length === 0) {
				result = occt.ReadFile (ev.data.format, ev.data.buffer, null);
			} else if (ev.data.fallbackParams) {
				const hasMissingFaces = result.meshes.some (m =>
					m.brep_faces && m.brep_faces.some (f => f.last < f.first)
				);
				if (hasMissingFaces) {
					const fallbackResult = occt.ReadFile (ev.data.format, ev.data.buffer, ev.data.fallbackParams);
					if (fallbackResult && fallbackResult.meshes && fallbackResult.meshes.length > 0) {
						result = fallbackResult;
					}
				}
			}
		}

		const transferSet = new Set();
		const skipCull = !!ev.data.skipCull;
		if (result && result.meshes) {
			for (const mesh of result.meshes) {
				if (mesh.attributes && mesh.attributes.position && mesh.index) {
					let posArray = mesh.attributes.position.array;
					let idxArray = mesh.index.array;
					let normArray = mesh.attributes.normal ? mesh.attributes.normal.array : null;

					if (!(posArray instanceof Float32Array)) posArray = new Float32Array(posArray);
					if (!(idxArray instanceof Uint32Array)) idxArray = new Uint32Array(idxArray);
					if (normArray && !(normArray instanceof Float32Array)) normArray = new Float32Array(normArray);

					mesh.attributes.position.array = posArray;
					mesh.index.array = idxArray;
					if (normArray) {
						mesh.attributes.normal.array = normArray;
					}

					if (skipCull) {
						mesh.isCulled = true;
					} else {
						cullDegenerateFaces(mesh);
					}
				}

				if (mesh.attributes && mesh.attributes.position && mesh.attributes.position.array && (mesh.attributes.position.array.buffer instanceof ArrayBuffer)) {
					transferSet.add(mesh.attributes.position.array.buffer);
				}
				if (mesh.attributes && mesh.attributes.normal && mesh.attributes.normal.array && (mesh.attributes.normal.array.buffer instanceof ArrayBuffer)) {
					transferSet.add(mesh.attributes.normal.array.buffer);
				}
				if (mesh.index && mesh.index.array && (mesh.index.array.buffer instanceof ArrayBuffer)) {
					transferSet.add(mesh.index.array.buffer);
				}
			}
		}

		const transfers = Array.from(transferSet);
		if (transfers.length > 0) {
			postMessage ({ id: ev.data.id, result: result }, transfers);
		} else {
			postMessage ({ id: ev.data.id, result: result });
		}
	} catch (err) {
		postMessage ({ id: ev.data.id, result: null, error: err ? err.message : String(err) });
	}
};
