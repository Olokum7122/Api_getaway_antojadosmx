'use strict';

/**
 * sponsorBrand.routes.js — Brand/SubBrand del sponsor (Mi Chamba)
 *
 *   GET /sponsor-brand/giros → catálogo global de giros (combobox)
 *   GET /sponsor-brand/clasificaciones → catálogo de clasificaciones de la plataforma
 *   GET /sponsor-brand/me    → brand de la instancia sponsor (campos null si vacío)
 *   PUT /sponsor-brand/me    → guarda { brand, giroId | giroOtro, clasificacionId, descripcion, whatsapp, servicios[] }
 */

const express = require('express');
const router = express.Router();
const service = require('../../../services/antojados/sponsorBrand.service');

// Sin identidad, resolveSponsorContext elegiría el sponsor más reciente: se exige actor o instancia.
function sponsorContext(req) {
  const ctx = {
    actorId: req.headers['x-user-id'] || req.query.user_id || req.body?.actorUserId || null,
    instanceId: req.headers['x-instance-id'] || req.query.instance_id || req.body?.instanceId || req.body?.instance_id || null,
  };
  if (!ctx.actorId && !ctx.instanceId) {
    throw Object.assign(new Error('Identidad de sponsor requerida'), { status: 401, code: 'SPONSOR_IDENTITY_REQUIRED' });
  }
  return ctx;
}

router.get('/sponsor-brand/giros', async (req, res, next) => {
  try { res.json({ data: await service.listGiros() }); } catch (err) { next(err); }
});

// Mi Chamba (con identidad) ve también su clasificación interna; el selector del feed usa ?filtro=1.
router.get('/sponsor-brand/clasificaciones', async (req, res, next) => {
  try {
    const soloFiltro = req.query.filtro === '1';
    const hasIdentity = req.headers['x-user-id'] || req.headers['x-instance-id'] || req.query.user_id || req.query.instance_id;
    const ctx = !soloFiltro && hasIdentity ? sponsorContext(req) : null;
    res.json({ data: await service.listClasificaciones(ctx, { soloFiltro }) });
  } catch (err) { next(err); }
});

router.get('/sponsor-brand/me', async (req, res, next) => {
  try { res.json(await service.getMyBrand(sponsorContext(req))); } catch (err) { next(err); }
});

router.put('/sponsor-brand/me', async (req, res, next) => {
  try { res.json(await service.saveMyBrand(sponsorContext(req), req.body)); } catch (err) { next(err); }
});

module.exports = router;
