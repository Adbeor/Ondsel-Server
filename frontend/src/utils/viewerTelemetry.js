// SPDX-FileCopyrightText: 2026 3D TEC <contacto@3dtec.pe>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

const TELEMETRY_URL = `${import.meta.env.VITE_APP_API_URL || '/'}viewer-telemetry`;

function getDeviceSnapshot() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const perfMem = (typeof performance !== 'undefined' && performance.memory)
    ? {
        usedHeapMB: Math.round(performance.memory.usedJSHeapSize / 1048576),
        heapLimitMB: Math.round(performance.memory.jsHeapSizeLimit / 1048576),
      }
    : null;
  return {
    cores: nav.hardwareConcurrency || null,
    deviceMemoryGB: nav.deviceMemory || null,
    ua: (nav.userAgent || '').slice(0, 180),
    heap: perfMem,
  };
}

function sendBeaconPayload(payload) {
  try {
    const body = JSON.stringify(payload);
    fetch(TELEMETRY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
    }).catch(() => {});
  } catch (e) {
    // Experimental telemetry must never interfere with model loading
  }
}

export function createLoadTelemetry({ fileUrl = '', format = '' } = {}, onProgress = null) {
  const startTime = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const sessionId = Math.random().toString(36).slice(2, 10);
  let fileName = '';
  try {
    fileName = new URL(fileUrl, window.location.origin).pathname.split('/').pop() || '';
  } catch (e) {
    fileName = String(fileUrl || '').slice(-64);
  }

  const state = {
    sessionId,
    fileName,
    format,
    phase: 'init',
    byteLength: 0,
    fetchMs: 0,
    unzipMs: 0,
    poolSize: 0,
    totalObjects: 0,
    completedObjects: 0,
    failedObjects: 0,
    timedOutObjects: 0,
    activeObjects: new Map(),
    slowObjects: [],
    errors: [],
    finished: false,
    sentMidLoadHeartbeat: false,
  };

  const elapsedMs = () => Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startTime);

  const emitProgress = (phase, detail, percent = null) => {
    state.phase = phase;
    if (typeof onProgress === 'function') {
      try {
        onProgress({ phase, detail, percent, elapsedMs: elapsedMs() });
      } catch (e) {
        // ignore UI callback error
      }
    }
  };

  const buildReport = (eventType, extra = {}) => ({
    event: eventType,
    sessionId: state.sessionId,
    fileName: state.fileName,
    format: state.format,
    phase: state.phase,
    elapsedMs: elapsedMs(),
    sizeMB: Number((state.byteLength / 1048576).toFixed(2)),
    fetchMs: state.fetchMs,
    unzipMs: state.unzipMs,
    poolSize: state.poolSize,
    totalObjects: state.totalObjects,
    completedObjects: state.completedObjects,
    failedObjects: state.failedObjects,
    timedOutObjects: state.timedOutObjects,
    activeObjects: Array.from(state.activeObjects.values()).slice(0, 6),
    slowestObjects: state.slowObjects
      .slice()
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 6),
    errors: state.errors.slice(0, 8),
    device: getDeviceSnapshot(),
    ...extra,
  });

  // If loading takes > 15s, send a mid-load heartbeat so we can diagnose hangs
  // even if the user closes the tab on another computer.
  const slowTimer = setTimeout(() => {
    if (!state.finished && !state.sentMidLoadHeartbeat) {
      state.sentMidLoadHeartbeat = true;
      sendBeaconPayload(buildReport('slow_load_15s'));
    }
  }, 15000);

  const verySlowTimer = setTimeout(() => {
    if (!state.finished) {
      sendBeaconPayload(buildReport('slow_load_45s'));
    }
  }, 45000);

  const clearTimers = () => {
    clearTimeout(slowTimer);
    clearTimeout(verySlowTimer);
  };

  return {
    markFetchStart() {
      emitProgress('fetch', 'Downloading model file...', 5);
    },
    markFetchDone(byteLength) {
      state.byteLength = byteLength || 0;
      state.fetchMs = elapsedMs();
      const mb = (state.byteLength / 1048576).toFixed(1);
      emitProgress('parse', `Downloaded (${mb} MB). Parsing CAD data...`, 15);
    },
    markUnzipDone(totalObjects) {
      state.unzipMs = Math.max(0, elapsedMs() - state.fetchMs);
      state.totalObjects = totalObjects || 0;
      emitProgress('tessellate', `Parsed ${state.totalObjects} parts. Starting geometry engine...`, 20);
    },
    markPoolStarted(poolSize, totalObjects) {
      state.poolSize = poolSize;
      state.totalObjects = totalObjects;
    },
    markObjectStart(id, name, byteLength) {
      state.activeObjects.set(id, {
        name,
        sizeMB: Number(((byteLength || 0) / 1048576).toFixed(2)),
        startedAtMs: elapsedMs(),
      });
    },
    markObjectDone(id, name, durationMs, status = 'ok', errorMsg = null) {
      const info = state.activeObjects.get(id);
      state.activeObjects.delete(id);
      state.completedObjects++;

      if (status === 'error') {
        state.failedObjects++;
        state.errors.push(`${name}: ${errorMsg || 'worker error'}`);
      } else if (status === 'timeout') {
        state.timedOutObjects++;
        state.errors.push(`${name}: timeout after ${durationMs}ms`);
      }

      if (durationMs >= 1500 || (info && info.sizeMB >= 2)) {
        state.slowObjects.push({
          name,
          sizeMB: info ? info.sizeMB : 0,
          ms: Math.round(durationMs),
          status,
        });
      }

      const pct = state.totalObjects > 0
        ? Math.min(95, Math.round(20 + (state.completedObjects / state.totalObjects) * 75))
        : 50;
      const activeNames = Array.from(state.activeObjects.values())
        .map(a => a.sizeMB >= 2 ? `${a.name} (${a.sizeMB} MB)` : a.name)
        .slice(0, 2)
        .join(', ');
      const detail = activeNames
        ? `Tessellating parts: ${state.completedObjects}/${state.totalObjects} — ${activeNames}`
        : `Tessellating parts: ${state.completedObjects}/${state.totalObjects}`;
      emitProgress('tessellate', detail, pct);
    },
    markError(phase, err) {
      const msg = err ? (err.message || String(err)) : 'Unknown error';
      state.errors.push(`${phase}: ${msg}`);
      emitProgress('error', `Load error (${phase}): ${msg}`, 100);
      if (!state.finished) {
        state.finished = true;
        clearTimers();
        sendBeaconPayload(buildReport('load_error'));
      }
    },
    markComplete(extra = {}) {
      if (state.finished) return;
      state.finished = true;
      clearTimers();
      emitProgress('done', 'Model ready', 100);
      const totalMs = elapsedMs();
      // Always report when slow (> 3s), large (> 3MB), or had any errors/timeouts
      if (totalMs >= 3000 || state.byteLength >= 3 * 1048576 || state.errors.length > 0 || state.sentMidLoadHeartbeat) {
        sendBeaconPayload(buildReport('load_complete', extra));
      }
    },
    cancel() {
      state.finished = true;
      clearTimers();
    },
  };
}
