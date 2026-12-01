'use strict';
/**
 * Denuncia de contenido y bloqueo de usuarios (App Review 2.1).
 * App (sesión): POST /moderacion/reportes (alias /social/report), /social/bloqueos.
 * GT (token de servicio): GET /moderacion/reportes, POST /moderacion/reportes/:id/resolve
 * (iniciar revisión, retirar o descartar),
 * GET /moderacion/lista-negra, POST /moderacion/lista-negra/:id/review. App: GET /me/avisos, POST /me/avisos/:id/read.
 * La lógica vive en SPs antojados_core.sp_moderation_* y sp_user_block*.
 */
const { Router } = require('express');
const svc = require('../../../services/antojados/moderationReports.service');
const sessions = require('../../../services/antojados/authSession.service');
const { requireGtServiceToken } = require('./_gtServiceAuth');
const { send } = require('./_helpers');

const router = Router();

router.post(['/moderacion/reportes', '/social/report'], sessions.requireSession, (req, res) => {
  const body = req.body || {};
  send(res, svc.reportContent(req.authUserId, {
    content_type: body.content_type,
    content_id: body.content_id,
    reason_code: body.reason_code || 'other',
    details: body.details || body.reason,
    source_surface: body.source_surface,
  }), 201);
});

router.get('/moderacion/reportes', requireGtServiceToken, (req, res) => {
  const limit = Number(req.query.limit ?? 50);
  const offset = Number(req.query.offset ?? 0);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
    return res.status(400).json({ error: 'Paginación inválida.' });
  }
  return send(res, svc.listReports({ status: req.query.status || null, limit, offset }));
});

router.get('/moderacion/reportes/:id/politica', requireGtServiceToken, (req, res) => {
  return send(res, svc.getPolicyPreview(req.params.id));
});

router.post('/moderacion/reportes/:id/resolve', requireGtServiceToken, (req, res) => {
  const { resolved_by, action, notes, reasons, expected_level } = req.body || {};
  if (!resolved_by) return res.status(400).json({ error: 'resolved_by es requerido' });
  if (action === 'remove' && (!Array.isArray(reasons) || !reasons.length || !Number.isInteger(expected_level) || expected_level < 1 || expected_level > 5)) {
    return res.status(400).json({ error: 'Selecciona las causas y confirma la medida del dictamen.' });
  }
  return send(res, svc.resolveReport(req.params.id, { resolved_by, action, notes, reasons, expected_level }));
});

router.get('/moderacion/lista-negra', requireGtServiceToken, (req, res) => {
  const limit = Number(req.query.limit ?? 50);
  const offset = Number(req.query.offset ?? 0);
  const view = req.query.view || 'measures';
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0) {
    return res.status(400).json({ error: 'Paginación inválida.' });
  }
  if (!['measures', 'accounts'].includes(view) || (view === 'accounts' && req.query.status)) {
    return res.status(400).json({ error: 'Vista o filtro inválido.' });
  }
  return send(res, svc.listBlacklist({ status: req.query.status || null, limit, offset, view }));
});

router.post('/moderacion/lista-negra/:id/review', requireGtServiceToken, (req, res) => {
  const { actor, action, notes } = req.body || {};
  if (!actor) return res.status(400).json({ error: 'actor es requerido' });
  return send(res, svc.reviewBlacklist(req.params.id, { actor, action, notes }));
});

router.get('/me/avisos', sessions.requireSession, (req, res) => {
  res.set('Cache-Control', 'no-store');
  send(res, svc.listNotices(req.authUserId));
});

router.post('/me/avisos/:id/read', sessions.requireSession, (req, res) => {
  send(res, svc.readNotice(req.authUserId, req.params.id));
});

router.get('/social/bloqueos', sessions.requireSession, (req, res) => {
  send(res, svc.listBlocks(req.authUserId));
});

router.post('/social/bloqueos', sessions.requireSession, (req, res) => {
  send(res, svc.blockUser(req.authUserId, req.body?.user_id), 201);
});

router.delete('/social/bloqueos/:userId', sessions.requireSession, (req, res) => {
  send(res, svc.unblockUser(req.authUserId, req.params.userId));
});

module.exports = router;
