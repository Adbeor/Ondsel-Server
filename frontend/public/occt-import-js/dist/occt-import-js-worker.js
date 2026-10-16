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
		postMessage ({ id: ev.data.id, result: result });
	} catch (err) {
		postMessage ({ id: ev.data.id, result: null, error: err ? err.message : String(err) });
	}
};
