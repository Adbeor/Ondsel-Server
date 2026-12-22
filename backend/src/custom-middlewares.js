// SPDX-FileCopyrightText: 2024 Ondsel <development@ondsel.com>
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import axios from 'axios';
import crypto from 'crypto';
import zlib from 'zlib';
import { logger } from './logger.js';
import _ from 'lodash';
import { readFile } from 'fs/promises';
import fs from 'fs';
import path from 'path';
import { authenticate } from '@feathersjs/express'
import {
  createUserEngagementEntryForPublisherDownload,
  createUserEngagementEntryForStatusEndpoint,
} from "./services/hooks/userEngagements.js";
import { isPublicUploadFile, resolveInsideDirectory } from './services/upload/upload.class.js';

function rot13rot5(str) {
  // ========== from chatGPT:
  return str.replace(/[A-Za-z0-9]/g, function(c) {
    if (/[A-Za-z]/.test(c)) {
      return String.fromCharCode(c.charCodeAt(0) + (c.toUpperCase() <= 'M' ? 13 : -13));
    } else if (/[0-9]/.test(c)) {
      return String.fromCharCode((c.charCodeAt(0) - 48 + 5) % 10 + 48);
    }
  });
}

function handleDownloadSharedModelFile(app) {
  app.use(
    '/shared-models/:id/download',
    async (req, res, next) => {
      try {
        const { id } = req.params;
        const sharedModel = await app.service('shared-models').get(id);
        if (sharedModel.canDownloadDefaultModel) {
          const { url } = await app.service('upload').get(sharedModel.model.uniqueFileName);
          // Set appropriate headers for file download
          res.setHeader('Content-Disposition', `attachment; filename="${sharedModel.model.file.custFileName}"`);
          res.setHeader('Content-Type', 'application/octet-stream');
          // Stream the file directly to the client
          const response = await axios.get(url, { responseType: 'stream' });
          response.data.pipe(res);
        } else {
          res.status(500).json({ error: 'Not allowed to download a file' });
        }
      } catch (e) {
        logger.error(e);
        next(e);
      }
    }
  )
}


function handleDownloadFile(app) {
  app.use(
    '/file/:id/download',
    async (req, res, next) => {
      try {
        const { id } = req.params;
        const file = await app.service('file').get(id);
        const isOpen = _.get(file, 'workspace.open', false);
        if (isOpen) {
          const { url } = await app.service('upload').get(file.currentVersion.uniqueFileName);
          // Set appropriate headers for file download
          res.setHeader('Content-Disposition', `attachment; filename="${file.custFileName}"`);
          res.setHeader('Content-Type', 'application/octet-stream');
          // Stream the file directly to the client
          const response = await axios.get(url, { responseType: 'stream' });
          response.data.pipe(res);
        } else {
          res.status(500).json({ error: 'Not allowed to download a file' });
        }
      } catch (e) {
        logger.error(e);
        next(e);
      }
    }
  )
}

function handlePublishedFileDownload(app) {
  const thisPath = '/publisher/:id/download/:filename';
  app.post(
    thisPath,
    // authenticate('jwt'),
    async (req, res, next) => {
      const { id } = req.params;
      let publishedDetails;
      try {
        publishedDetails = await app.service('publisher').get(id);
      } catch (e) {
        return res.status(404).json({msg: 'not found'});
      }
      try {
        if (!publishedDetails) {
          return res.status(404).json({msg: 'not found'})
        }
        if (!req.body.hasOwnProperty('downloadCounter')) {
          return res.status(401).json({ msg: 'authorization denied' });
        }
        const enc = req.body['downloadCounter'];
        const uid = rot13rot5(enc);
        await createUserEngagementEntryForPublisherDownload(publishedDetails, uid, app);
        const { url } = await app.service('upload').get(publishedDetails.uploadedUniqueFilename);

        // Set appropriate headers for file download
        res.setHeader('Content-Disposition', `attachment; filename="${publishedDetails.filename}"`);
        res.setHeader('Content-Type', 'application/octet-stream');
        // Stream the file directly to the client
        const response = await axios.get(url, { responseType: 'stream' });
        response.data.pipe(res);
      } catch (e) {
        logger.error(e);
        next(e);
      }
    },
  )
}

function handleLocalFileDownload(app) {
  app.use(
    '/upload/download/:fileName',
    // tryToAuthentication,
    async (req, res, next) => {
      try {
        const { fileName } = req.params;

        if (!isPublicUploadFile(fileName) && !app.service('upload').verifyLocalSignedUrl(fileName, req)) {
          return res.status(403).json({ error: 'URL is invalid or expired!' });
        }

        const filePath = resolveInsideDirectory('uploads', fileName);
        if (filePath && fs.existsSync(filePath)) {
          // Set appropriate headers for file download
          res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.sendFile(fileName, { root: path.resolve('uploads') });
        } else {
          res.status(500).json({ error: 'File not found!' });
        }
      } catch (e) {
        logger.error(e);
        next(e);
      }
    }
  )
}

function handlePublicBrandingFileDownload(app) {
  app.use(
    '/public/branding/:fileName',
    async (req, res, next) => {
      try {
        const { fileName } = req.params;

        const folderPath = path.join('uploads', 'public', 'branding');
        const filePath = resolveInsideDirectory(folderPath, fileName);
        if (filePath && fs.existsSync(filePath)) {
          res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
          res.sendFile(fileName, { root: folderPath });
        } else {
          res.status(500).json({ error: 'File not found!' });
        }
      } catch (e) {
        logger.error(e);
        next(e);
      }
    }
  )
}

const tryToAuthentication = async (req, res, next) => {

  await authenticate('jwt')(req, res, async (authError) => {
    if (authError) {
      // If authentication fails, we proceed without the user object
    }
  });

  next();
}

function handleStatusEndpoint(app) {
  app.use(
    '/status',
    tryToAuthentication,
    async (req, res, next) => {
      const user = _.get(req, 'feathers.user', null);
      const provider = _.get(req, 'feathers.provider', 'rest');
      const additionalDataStringify = _.get(req, 'headers.x-lens-additional-data');
      let additionalData = null;
      if (additionalDataStringify) {
        try {
          additionalData = JSON.parse(additionalDataStringify);
        } catch (e) {
          additionalData = null;
        }
      }
      if (additionalData && _.get(additionalData, 'specialEvent', false) === true) {
        await createUserEngagementEntryForStatusEndpoint(user, provider, req.headers, app);
      }
      const packageJsonPath = path.resolve('package.json');
      const data = await readFile(packageJsonPath, 'utf8');
      const packageJson = JSON.parse(data);
      const [majorVersion, minorVersion, patchVersion] = packageJson.version.split('.');
      res.json({
        version: {
          majorVersion: majorVersion,
          minorVersion: minorVersion,
          patchVersion: patchVersion,
        }
      })
    }
  )
}

function handleViewerTelemetry(app) {
  app.post(
    '/viewer-telemetry',
    (req, res) => {
      try {
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const ip = req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
        const summary = {
          ip: String(ip).split(',')[0].trim(),
          event: String(body.event || 'unknown').slice(0, 40),
          sessionId: String(body.sessionId || '').slice(0, 24),
          fileName: String(body.fileName || '').slice(0, 120),
          format: String(body.format || '').slice(0, 16),
          phase: String(body.phase || '').slice(0, 32),
          elapsedMs: Number(body.elapsedMs) || 0,
          sizeMB: Number(body.sizeMB) || 0,
          fetchMs: Number(body.fetchMs) || 0,
          unzipMs: Number(body.unzipMs) || 0,
          poolSize: Number(body.poolSize) || 0,
          totalObjects: Number(body.totalObjects) || 0,
          completedObjects: Number(body.completedObjects) || 0,
          failedObjects: Number(body.failedObjects) || 0,
          timedOutObjects: Number(body.timedOutObjects) || 0,
          activeObjects: Array.isArray(body.activeObjects) ? body.activeObjects.slice(0, 6) : [],
          slowestObjects: Array.isArray(body.slowestObjects) ? body.slowestObjects.slice(0, 6) : [],
          errors: Array.isArray(body.errors) ? body.errors.slice(0, 8) : [],
          device: body.device && typeof body.device === 'object' ? body.device : null,
        };
        logger.info(`[VIEWER-TELEMETRY] ${JSON.stringify(summary)}`);
      } catch (e) {
        logger.warn(`[VIEWER-TELEMETRY] failed to log payload: ${e.message}`);
      }
      res.status(204).end();
    }
  );
}

/**
 * Minimal zero-dependency ZIP central-directory entry reader for extracting
 * Document.xml or a single *.brp shape file from a local .FCStd archive in ~5ms
 * without touching FreeCAD or Celery.
 */
function readZipEntryFromFile(zipPath, targetEntryName) {
  const buf = fs.readFileSync(zipPath);
  const len = buf.length;
  // Locate End of Central Directory record (0x06054b50) within last 64KB
  const minPos = Math.max(0, len - 65557);
  let eocdPos = -1;
  for (let i = len - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    return null;
  }

  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  const cdEntries = buf.readUInt16LE(eocdPos + 10);
  let pos = cdOffset;

  for (let i = 0; i < cdEntries && pos + 46 <= len; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const compression = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const entryName = buf.toString('utf8', pos + 46, pos + 46 + nameLen);

    if (entryName === targetEntryName) {
      if (localHeaderOffset + 30 > len || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        return null;
      }
      const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const compData = buf.subarray(dataStart, dataStart + compSize);
      if (compression === 0) {
        return Buffer.from(compData);
      }
      if (compression === 8) {
        return zlib.inflateRawSync(compData);
      }
      return null;
    }

    pos += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractFcstdPartBrep(zipPath, requestedRealName) {
  const docXmlBuf = readZipEntryFromFile(zipPath, 'Document.xml');
  if (!docXmlBuf) return null;
  const xml = docXmlBuf.toString('utf8');

  const getObjectBlock = (objName) => {
    const re = new RegExp(`<Object\\s+name="${escapeRegex(objName)}"[^>]*>([\\s\\S]*?)<\\/Object>`);
    const m = xml.match(re);
    return m ? m[1] : null;
  };

  let targetName = requestedRealName;
  for (let depth = 0; depth < 6; depth++) {
    const block = getObjectBlock(targetName);
    if (!block) break;
    // Check if it has a direct Shape .brp file
    const shapeMatch = block.match(/<Property\s+name="Shape"[^>]*>[\s\S]*?<Part\s+file="([^"]+)"/);
    if (shapeMatch && shapeMatch[1]) {
      const brepBuf = readZipEntryFromFile(zipPath, shapeMatch[1]);
      if (brepBuf) {
        return { brepBuffer: brepBuf, resolvedTarget: targetName, brepFile: shapeMatch[1] };
      }
    }
    // Otherwise follow App::Link LinkedObject (<XLink ... name="Target"/> or <Link value="Target"/>)
    const linkPropMatch = block.match(/<Property\s+name="LinkedObject"[^>]*>([\s\S]*?)<\/Property>/);
    if (linkPropMatch && linkPropMatch[1]) {
      const inner = linkPropMatch[1];
      const xlinkName = inner.match(/<XLink[^>]*\sname="([^"]+)"/) || inner.match(/<Link[^>]*\svalue="([^"]+)"/);
      if (xlinkName && xlinkName[1] && xlinkName[1] !== targetName) {
        targetName = xlinkName[1];
        continue;
      }
    }
    break;
  }
  return null;
}

function getFcWorkerBaseUrl(app) {
  const raw = app.get('fcWorkerUrl') || 'http://localhost:8080/2015-03-31/functions/function/invocations';
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.host}`;
  } catch (e) {
    return 'http://localhost:8080';
  }
}

function handleModelPartBrep(app) {
  app.get(
    '/models/:id/part-brep',
    tryToAuthentication,
    async (req, res) => {
      try {
        const { id } = req.params;
        const realName = String(req.query?.realName || '').trim();
        if (!realName || realName.length > 200) {
          return res.status(400).json({ error: 'Missing or invalid realName' });
        }

        const model = await app.service('models').get(id, {
          provider: 'rest',
          user: req.feathers?.user,
          authentication: req.feathers?.authentication,
          query: req.query || {},
        });
        if (!model || !model.uniqueFileName) {
          return res.status(404).json({ error: 'Model source file not found' });
        }
        if (!model.uniqueFileName.toUpperCase().endsWith('.FCSTD')) {
          return res.status(400).json({ error: 'Direct BRP extraction is only available for FCStd models' });
        }

        const zipPath = resolveInsideDirectory('uploads', model.uniqueFileName);
        if (!zipPath || !fs.existsSync(zipPath)) {
          return res.status(404).json({ error: 'Source file not available on local storage' });
        }

        const extracted = extractFcstdPartBrep(zipPath, realName);
        if (!extracted) {
          return res.status(404).json({ error: `Shape BRep not found for part ${realName}` });
        }

        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Resolved-Target', extracted.resolvedTarget);
        res.setHeader('Access-Control-Expose-Headers', 'X-Resolved-Target');
        return res.send(extracted.brepBuffer);
      } catch (e) {
        logger.warn(`[PART-BREP] ${e.message}`);
        return res.status(e.code || 500).json({ error: e.message || 'Failed to extract part BRP' });
      }
    }
  );
}

function handleModelRefinePart(app) {
  app.post(
    '/models/:id/refine-part',
    tryToAuthentication,
    async (req, res) => {
      try {
        const { id } = req.params;
        const body = req.body && typeof req.body === 'object' ? req.body : {};
        const realName = String(body.realName || '').trim();
        const targetNames = Array.isArray(body.targetNames)
          ? body.targetNames.map(x => String(x || '').trim()).filter(Boolean).slice(0, 24)
          : [];
        const forceRecompute = Boolean(body.force);

        if (!realName || realName.length > 200) {
          return res.status(400).json({ error: 'Missing or invalid realName' });
        }

        const model = await app.service('models').get(id, {
          provider: 'rest',
          user: req.feathers?.user,
          authentication: req.feathers?.authentication,
          query: req.query || {},
        });
        if (!model || !model.uniqueFileName) {
          return res.status(404).json({ error: 'Model not found' });
        }

        const uploadService = app.service('upload');
        const ext = model.uniqueFileName.toUpperCase().split('.').pop();
        const isFcstd = ext === 'FCSTD';
        const isStep = ext === 'STEP' || ext === 'STP';

        // 1. Persistent HD cache hit check (0% server CPU!)
        const existingMeta = model.hdParts && model.hdParts[realName];
        if (!forceRecompute && existingMeta && existingMeta.fileName) {
          const cachedObj = await uploadService.get(existingMeta.fileName);
          if (cachedObj && cachedObj.url) {
            return res.json({
              status: 'cached',
              source: 'cache',
              realName,
              url: cachedObj.url,
              fileName: existingMeta.fileName,
              resolvedTargets: existingMeta.resolvedTargets || [realName],
            });
          }
        }

        if (!isFcstd && !isStep) {
          return res.status(400).json({ error: `HD refinement not supported for .${ext}` });
        }

        const authHeader = req.headers.authorization || '';
        const accessToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

        // Anonymous public viewer without JWT cannot upload to server cache — offer instant local WASM fallback
        if (!accessToken) {
          return res.json({
            status: 'server_busy',
            reason: 'unauthenticated_fallback',
            fallbackMode: isFcstd ? 'brep' : 'none',
            brepUrl: isFcstd ? `/models/${id}/part-brep?realName=${encodeURIComponent(realName)}` : null,
          });
        }

        const hash16 = crypto.createHash('sha256').update(realName).digest('hex').slice(0, 16);
        const hdFileName = `${id}_hd_${hash16}.GLB`;
        const workerBase = getFcWorkerBaseUrl(app);

        // 2. Ask FC-Worker C++ synchronously (returns 503 in <5ms if Celery is busy!)
        let workerData = null;
        try {
          const workerRes = await axios.post(
            `${workerBase}/refine-part-sync`,
            {
              id,
              fileName: model.uniqueFileName,
              realName,
              targetNames: targetNames.length > 0 ? targetNames : [realName],
              hdFileName,
              accessToken,
            },
            { timeout: 28000 }
          );
          workerData = workerRes.data;
        } catch (workerErr) {
          const status = workerErr.response?.status;
          const reason = workerErr.response?.data?.detail?.reason || workerErr.message || 'worker_busy';
          logger.info(`[REFINE-PART] Worker unavailable/busy (${status || 'err'}: ${reason}) for ${id}/${realName} — signaling client local fallback`);
          return res.json({
            status: 'server_busy',
            reason,
            fallbackMode: isFcstd ? 'brep' : 'none',
            brepUrl: isFcstd ? `/models/${id}/part-brep?realName=${encodeURIComponent(realName)}` : null,
          });
        }

        // 3. Persist in model.hdParts so EVERY future open serves this part in HD automatically!
        const resolvedTargets = Array.isArray(workerData?.resolvedTargets) && workerData.resolvedTargets.length > 0
          ? workerData.resolvedTargets
          : [realName];

        const nextHdParts = { ...(model.hdParts || {}) };
        const cacheEntry = {
          fileName: hdFileName,
          resolvedTargets,
          sizeBytes: workerData?.stats?.size_bytes || 0,
          updatedAt: Date.now(),
        };
        nextHdParts[realName] = cacheEntry;
        for (const rt of resolvedTargets) {
          if (rt && !nextHdParts[rt]) {
            nextHdParts[rt] = cacheEntry;
          }
        }

        try {
          await app.service('models')._patch(id, { hdParts: nextHdParts });
        } catch (patchErr) {
          logger.warn(`[REFINE-PART] Could not persist hdParts on model ${id}: ${patchErr.message}`);
        }

        const signed = await uploadService.get(hdFileName);
        return res.json({
          status: 'ok',
          source: 'server',
          realName,
          url: signed.url,
          fileName: hdFileName,
          resolvedTargets,
          stats: workerData?.stats || null,
        });
      } catch (e) {
        logger.error(`[REFINE-PART] Unexpected error: ${e.message}`);
        return res.status(e.code || 500).json({ error: e.message || 'HD refinement failed' });
      }
    }
  );
}

export function registerCustomMiddlewares(app) {
  handleDownloadSharedModelFile(app);
  handleDownloadFile(app);
  handlePublishedFileDownload(app);
  handleLocalFileDownload(app);
  handlePublicBrandingFileDownload(app);
  handleStatusEndpoint(app);
  handleViewerTelemetry(app);
  handleModelPartBrep(app);
  handleModelRefinePart(app);
}

