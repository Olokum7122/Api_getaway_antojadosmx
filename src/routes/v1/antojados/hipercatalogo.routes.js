'use strict';

const { Router } = require('express');
const sessions = require('../../../services/antojados/authSession.service');
const service = require('../../../services/antojados/hipercatalogo.service');
const postFields = require('../../../services/antojados/postHipercampos.service');
const postAdminAuth = require('../../../services/antojados/postAdminAuth.service');
const sponsorLogo = require('../../../services/antojados/sponsorLogo.service');
const sponsorVestuario = require('../../../services/antojados/sponsorVestuario.service');
const sponsorGallery = require('../../../services/antojados/sponsorGallery.service');

const router = Router();
if (process.env.AMX_SPONSOR_LOCATION_ENABLED === 'true') {
  const instanceLocation = async (req, res, operation) => {
    res.set('Cache-Control', 'no-store');
    if (typeof req.params.instanceId !== 'string' || !req.params.instanceId.trim() || req.params.instanceId.length > 64) {
      return res.status(400).json({ error: 'La instancia es inválida.' });
    }
    try { return res.json(await operation()); }
    catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('[sponsor-location] Error:', error.message);
      return res.status(status).json({ error: status < 500 ? error.message : 'No se pudo administrar la ubicación.' });
    }
  };
  router.get('/hipercatalogo/sponsors/:instanceId/ubicacion', sessions.requireSession, (req, res) =>
    instanceLocation(req, res, () => sponsorVestuario.getInstanceLocation(req.authUserId, req.params.instanceId)));
  router.put('/hipercatalogo/sponsors/:instanceId/ubicacion', sessions.requireSession, (req, res) =>
    instanceLocation(req, res, () => sponsorVestuario.setInstanceLocation(req.authUserId, req.params.instanceId, req.body)));
}
router.get('/hipercatalogo/post-sponsor', sessions.requireSession, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await service.consultarPublicado());
  } catch (error) {
    console.error('[hipercatalogo] Error al consultar formato:', error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'No se pudo consultar el Hipercatálogo.' });
  }
});

if (process.env.AMX_POST_HIPERCAMPOS_ENABLED === 'true') {
  router.get('/hipercatalogo/post-sponsor/versiones/:version', sessions.requireSession, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const raw = req.params.version;
    if (!/^[1-9]\d*$/.test(raw) || Number(raw) > 2147483647) {
      return res.status(400).json({ error: 'La versión del Hipercatálogo es inválida.' });
    }
    try {
      return res.json(await service.consultarVersion('post_sponsor', Number(raw)));
    } catch (error) {
      if (!error.status || error.status >= 500) console.error('[hipercatalogo] Error al consultar versión:', error.message);
      return res.status(error.status || 500).json({ error: error.status ? error.message : 'No se pudo consultar el Hipercatálogo.' });
    }
  });
  const path = '/hipercatalogo/posts/:postId/borrador';
  const respond = async (req, res, operation) => {
    res.set('Cache-Control', 'no-store');
    if (typeof req.params.postId !== 'string' || !req.params.postId.trim() || req.params.postId.length > 64) {
      return res.status(400).json({ error: 'El identificador del post es inválido.' });
    }
    try {
      return res.json(await operation());
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error('[hipercatalogo] Error al administrar campos:', error.message);
      return res.status(status).json({
        error: status < 500 ? error.message : 'No se pudieron administrar los campos.',
        ...(status < 500 && error.detalles ? { detalles: error.detalles } : {}),
      });
    }
  };
  router.post('/hipercatalogo/posts/:postId/autorizar', sessions.requireSession, (req, res) =>
    respond(req, res, async () => {
      await postAdminAuth.verifyPassword(req, req.params.postId, req.body?.password_secret_ref);
      return { autorizado: true };
    }));
  const requirePostAdmin = postAdminAuth.requirePostAdmin(req => req.params.postId);
  router.get(path, sessions.requireSession, requirePostAdmin, (req, res) =>
    respond(req, res, () => postFields.get(req.authUserId, req.params.postId)));
  router.put(path, sessions.requireSession, requirePostAdmin, (req, res) =>
    respond(req, res, () => postFields.save(req.authUserId, req.params.postId, req.body)));
  router.post('/hipercatalogo/posts/:postId/publicar', sessions.requireSession, requirePostAdmin, (req, res) =>
    respond(req, res, () => postFields.publish(req.authUserId, req.params.postId, req.body?.revision, req.body?.validUntil)));
  if (process.env.AMX_SPONSOR_BADGE_CATALOG_ENABLED === 'true') {
    router.get('/hipercatalogo/posts/:postId/badges', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => postFields.badges(req.authUserId, req.params.postId)));
  }
  if (process.env.AMX_SPONSOR_LOGO_ENABLED === 'true') {
    router.get('/hipercatalogo/posts/:postId/logo', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorLogo.get(req.authUserId, req.params.postId)));
    router.post('/hipercatalogo/posts/:postId/logo/subidas', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorLogo.createUpload(req.authUserId, req.params.postId, req.body)));
    router.put('/hipercatalogo/posts/:postId/logo', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorLogo.set(req.authUserId, req.params.postId, req.body)));
    router.delete('/hipercatalogo/posts/:postId/logo', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorLogo.remove(req.authUserId, req.params.postId, req.body?.revision)));
  }
  if (process.env.AMX_SPONSOR_VESTUARIO_ENABLED === 'true') {
    router.get('/hipercatalogo/posts/:postId/vestuario', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorVestuario.get(req.authUserId, req.params.postId)));
    router.put('/hipercatalogo/posts/:postId/vestuario', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorVestuario.set(req.authUserId, req.params.postId, req.body)));
    router.put('/hipercatalogo/posts/:postId/ubicacion', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorVestuario.setLocation(req.authUserId, req.params.postId, req.body)));
  }
  if (process.env.AMX_SPONSOR_GALLERY_ENABLED === 'true') {
    router.get('/hipercatalogo/posts/:postId/galeria', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorGallery.get(req.authUserId, req.params.postId)));
    router.post('/hipercatalogo/posts/:postId/galeria/subidas', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorGallery.createUpload(req.authUserId, req.params.postId, req.body)));
    router.put('/hipercatalogo/posts/:postId/galeria', sessions.requireSession, requirePostAdmin, (req, res) =>
      respond(req, res, () => sponsorGallery.set(req.authUserId, req.params.postId, req.body)));
  }
}

module.exports = router;
