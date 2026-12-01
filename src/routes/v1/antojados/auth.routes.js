'use strict';
/**
 * auth.routes.js — Rutas de Autenticación y Usuarios
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Autenticación (Auth)
 * RESPONSABLE:  Exponer endpoints REST para registro, login, perfil,
 *               recuperación de contraseña y gestión de exploradores.
 *
 * ENDPOINTS:
 *   POST   /auth/register                        → registro de usuario/sponsor
 *   POST   /auth/register-employee               → registro con invitación
 *   POST   /auth/login                           → login
 *   POST   /auth/password-recovery/request       → solicitar código
 *   POST   /auth/password-recovery/verify        → verificar código
 *   POST   /auth/password-recovery/reset         → resetear contraseña
 *   GET    /auth/profile/:user_id                → obtener perfil
 *   PATCH  /auth/profile/:user_id                → actualizar perfil
 *   GET    /auth/explorers                       → listar exploradores
 *   GET    /auth/explorers/activity              → actividad batch
 *   PATCH  /auth/explorers/:user_id              → cambiar status
 *   POST   /auth/explorers/:user_id/associations → asociar explorador
 *   GET    /auth/explorers/:user_id/associations → listar asociaciones
 *   PATCH  /auth/explorers/:user_id/associations/:association_id → status
 *   GET    /auth/explorers/:user_id/activity     → actividad individual
 *
 * REFERENCIAS:
 *   - auth.service.js
 * ══════════════════════════════════════════════════════════════════════════════
 */
const { Router } = require('express');
const svc = require('../../../services/antojados/auth.service');
const sessions = require('../../../services/antojados/authSession.service');
const accountCompletion = require('../../../services/antojados/accountCompletion.service');
const accountDeletion = require('../../../services/antojados/accountDeletion.service');
const moderationReports = require('../../../services/antojados/moderationReports.service');
const { send } = require('./_helpers');

const router = Router();

/**
 * Evidencia de la petición para la auditoría del consentimiento.
 * El log de auditoría guarda ip_address (nvarchar 50) y user_agent (nvarchar 500).
 */
function requestEvidence(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return {
    ip_address: forwarded || req.ip || req.socket?.remoteAddress || null,
    user_agent: (req.get && req.get('user-agent')) || req.headers?.['user-agent'] || null,
  };
}

function parseLimitOffset(query) {
  const rawLimit = parseInt(query.limit || 50, 10);
  const rawOffset = parseInt(query.offset || 0, 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, rawLimit)) : 50;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
  return { limit, offset };
}

async function issueRegisteredSession(result, passwordSecretRef) {
  try {
    return { ...result, ...await sessions.issue(result.user_id, passwordSecretRef) };
  } catch (error) {
    if (error.status === 401) throw error;
    console.error('[AuthAPI] Registro completado, pero falló la sesión:', error);
    throw Object.assign(new Error('La cuenta puede haberse creado, pero no se pudo iniciar sesión. Intenta iniciar sesión antes de volver a registrarte.'), { status: 503 });
  }
}

// POST /api/v1/antojados/auth/register
router.post('/auth/register', (req, res) => {
  const allowed_fields = new Set([
    'email_hash',
    'password_secret_ref',
    'password_confirm_secret_ref',
    'confirm_password_secret_ref',
    'instance_type',
    'display_name',
    'username',
    'city_code',
    'device_id',
    'marketing_opt_in',
    'business_name',
    'biz_type',
    'phone',
    'privacy_policy_accepted',
    'privacy_policy_version',
  ]);
  const unexpected_fields = Object.keys(req.body || {}).filter((key) => !allowed_fields.has(key));
  if (unexpected_fields.length) {
    return res.status(400).json({
      error: `Campos no permitidos en registro: ${unexpected_fields.join(', ')}`,
    });
  }
  const {
    email_hash,
    password_secret_ref,
    password_confirm_secret_ref,
    confirm_password_secret_ref,
    instance_type,
  } = req.body;
  const missingFields = [];
  if (!email_hash) missingFields.push('email_hash');
  if (!password_secret_ref) missingFields.push('password_secret_ref');
  if (!instance_type) missingFields.push('instance_type');
  if (missingFields.length) {
    return res.status(400).json({
      error: `Campos faltantes en registro: ${missingFields.join(', ')}`,
    });
  }
  if (!/^[a-f0-9]{64}$/i.test(String(email_hash))) {
    return res.status(400).json({ error: 'email_hash inválido: debe ser SHA-256 hexadecimal de 64 caracteres' });
  }
  if (!/^sha256:[a-f0-9]{64}$/i.test(String(password_secret_ref))) {
    return res.status(400).json({ error: 'password_secret_ref inválido: debe usar formato sha256:<64 hex>' });
  }

  const normalizedInstanceType = String(instance_type).trim().toLowerCase();
  if (!['user', 'sponsor'].includes(normalizedInstanceType)) {
    return res.status(400).json({ error: 'instance_type inválido: permitidos user | sponsor' });
  }

  if (normalizedInstanceType === 'sponsor') {
    const sponsorMissing = [];
    if (!String(req.body.display_name || '').trim()) sponsorMissing.push('display_name');
    if (!String(req.body.username || '').trim()) sponsorMissing.push('username');
    if (!String(req.body.city_code || '').trim()) sponsorMissing.push('city_code');
    if (!String(req.body.business_name || '').trim()) sponsorMissing.push('business_name');
    if (!String(req.body.biz_type || '').trim()) sponsorMissing.push('biz_type');

    if (sponsorMissing.length) {
      return res.status(400).json({
        error: `Campos faltantes para registro sponsor: ${sponsorMissing.join(', ')}`,
      });
    }
  }

  const passwordConfirmRef = password_confirm_secret_ref || confirm_password_secret_ref || null;
  if (passwordConfirmRef && String(passwordConfirmRef) !== String(password_secret_ref)) {
    return res.status(400).json({ error: 'La confirmación de contraseña no coincide' });
  }
  send(res, svc.registerUser(req.body, requestEvidence(req)).then(result =>
    issueRegisteredSession(result, password_secret_ref)), 201);
});

// POST /api/v1/antojados/auth/register-employee
router.post('/auth/register-employee', (req, res) => {
  const allowed_fields = new Set([
    'email_hash',
    'invite_code',
    'display_name',
    'city_code',
    'device_id',
    'password_secret_ref',
    'password_confirm_secret_ref',
    'confirm_password_secret_ref',
    'marketing_opt_in',
    'privacy_policy_accepted',
    'privacy_policy_version',
  ]);
  const unexpected_fields = Object.keys(req.body || {}).filter((key) => !allowed_fields.has(key));
  if (unexpected_fields.length) {
    return res.status(400).json({
      error: `Campos no permitidos en registro empleado: ${unexpected_fields.join(', ')}`,
    });
  }
  const { email_hash, invite_code, display_name, password_secret_ref } = req.body;
  if (!email_hash || !invite_code || !display_name || !password_secret_ref)
    return res.status(400).json({
      error: 'email_hash, invite_code, display_name y password_secret_ref son requeridos',
    });
  if (!/^sha256:[a-f0-9]{64}$/i.test(String(password_secret_ref))) {
    return res.status(400).json({ error: 'password_secret_ref inválido: debe usar formato sha256:<64 hex>' });
  }
  send(res, svc.registerEmployeeWithInvite(req.body, requestEvidence(req)).then(result =>
    issueRegisteredSession(result, password_secret_ref)), 201);
});

// POST /api/v1/antojados/auth/login
router.post('/auth/login', (req, res) => {
  const { email_hash, login_identifier, password_secret_ref } = req.body;
  console.log('[AuthAPI] /auth/login request', JSON.stringify({
    email_hash_prefix: email_hash ? String(email_hash).slice(0, 12) : null,
    login_identifier: login_identifier ? String(login_identifier).trim().toLowerCase() : null,
    password_secret_ref_prefix: password_secret_ref ? String(password_secret_ref).slice(0, 20) : null,
  }));
  if ((!email_hash && !login_identifier) || !password_secret_ref)
    return res.status(400).json({ error: 'email_hash o login_identifier y password_secret_ref son requeridos' });
  send(res, svc.loginUser({ email_hash, login_identifier, password_secret_ref }).then(async (user) => {
    if (!user) {
      console.warn('[AuthAPI] /auth/login reject', JSON.stringify({
        email_hash_prefix: email_hash ? String(email_hash).slice(0, 12) : null,
        login_identifier: login_identifier ? String(login_identifier).trim().toLowerCase() : null,
      }));
      if (await accountDeletion.findPendingDeletionAccount({ email_hash, login_identifier, password_secret_ref })) {
        return Promise.reject(Object.assign(new Error('Tu cuenta está en proceso de eliminación. Puedes recuperarla.'), { status: 403, code: 'ACCOUNT_PENDING_DELETION' }));
      }
      return Promise.reject(Object.assign(new Error('Credenciales inválidas'), { status: 401 }));
    }
    const suspendedUntil = await moderationReports.getActiveSuspension(user.user_id);
    if (suspendedUntil) {
      return Promise.reject(Object.assign(new Error(`Tu cuenta está suspendida hasta el ${new Date(suspendedUntil).toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })} por incumplir las reglas de la comunidad.`), {
        status: 403, code: 'ACCOUNT_SUSPENDED', suspended_until: suspendedUntil,
      }));
    }
    console.log('[AuthAPI] /auth/login success', JSON.stringify({ user_id: user.user_id, username: user.username || null }));
    return { ...user, ...await sessions.issue(user.user_id, password_secret_ref) };
  }));
});

// POST /api/v1/antojados/auth/account/recover — reactiva una cuenta con baja abierta tras validar credenciales
router.post('/auth/account/recover', (req, res) => {
  const { email_hash, login_identifier, password_secret_ref } = req.body || {};
  if ((!email_hash && !login_identifier) || !password_secret_ref)
    return res.status(400).json({ error: 'email_hash o login_identifier y password_secret_ref son requeridos' });
  send(res, (async () => {
    const account = await accountDeletion.findPendingDeletionAccount({ email_hash, login_identifier, password_secret_ref });
    if (!account) throw Object.assign(new Error('No hay una solicitud de baja que recuperar.'), { status: 404 });
    await accountDeletion.recoverAccount(account.user_id);
    const user = await svc.loginUser({ email_hash, login_identifier, password_secret_ref });
    if (!user) throw Object.assign(new Error('No fue posible recuperar la cuenta.'), { status: 409 });
    return { ...user, ...await sessions.issue(user.user_id, password_secret_ref) };
  })());
});

router.post('/auth/logout', (req, res) => {
  const token = sessions.bearer(req.get('Authorization'));
  if (!token) return res.status(401).json({ error: 'Inicia sesión para continuar.' });
  send(res, sessions.revoke(token).then(() => ({ success: true })));
});

router.post('/auth/account/nickname', sessions.requireSession, (req, res) => {
  send(res, accountCompletion.setMissingNickname(req.authUserId, req.body?.nickname));
});

router.post('/auth/account/deletion-request', sessions.requireSession, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (process.env.ACCOUNT_DELETION_ENABLED !== 'true') {
    return res.status(503).json({ error: 'La solicitud desde la app aún no está disponible. Usa la página de eliminación para solicitarla.' });
  }
  try {
    return res.status(201).json(await accountDeletion.requestDeletion(req.authUserId));
  } catch (error) {
    console.error('[accountDeletion] No se pudo registrar la solicitud:', error);
    return res.status(error.status || 500).json({
      error: error.status ? error.message : 'No se pudo registrar la solicitud. Inténtalo más tarde.',
    });
  }
});

router.post('/auth/account/deletion-survey', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await accountDeletion.submitDeletionSurvey(req.body || {});
    return res.status(201).json({ ok: true });
  } catch (error) {
    if (!error.status) console.error('[accountDeletion] No se pudo guardar la encuesta:', error);
    return res.status(error.status || 500).json({
      error: error.status ? error.message : 'No se pudo guardar la encuesta. Inténtalo más tarde.',
    });
  }
});

// POST /api/v1/antojados/auth/password-recovery/request
router.post('/auth/password-recovery/request', (req, res) => {
  const { email_hash, delivery_channel, email } = req.body;
  if (!email_hash) {
    return res.status(400).json({ error: 'email_hash es requerido' });
  }
  send(res, svc.requestPasswordRecovery({ email_hash, delivery_channel, email }), 201);
});

// POST /api/v1/antojados/auth/password-recovery/verify
router.post('/auth/password-recovery/verify', (req, res) => {
  const { recovery_request_id, recovery_code } = req.body;
  if (!recovery_request_id || !recovery_code) {
    return res.status(400).json({ error: 'recovery_request_id y recovery_code son requeridos' });
  }
  send(res, svc.verifyPasswordRecoveryCode({ recovery_request_id, recovery_code }));
});

// POST /api/v1/antojados/auth/password-recovery/reset
router.post('/auth/password-recovery/reset', (req, res) => {
  const {
    recovery_request_id,
    recovery_code,
    password_secret_ref,
    password_confirm_secret_ref,
    confirm_password_secret_ref,
  } = req.body;
  if (!recovery_request_id || !recovery_code || !password_secret_ref) {
    return res.status(400).json({
      error: 'recovery_request_id, recovery_code y password_secret_ref son requeridos',
    });
  }
  send(res, svc.resetPasswordWithRecovery({
    recovery_request_id,
    recovery_code,
    password_secret_ref,
    password_confirm_secret_ref,
    confirm_password_secret_ref,
  }));
});

// GET /api/v1/antojados/auth/profile/:user_id
router.get('/auth/profile/:user_id', (req, res) => {
  send(res, svc.getProfile(req.params.user_id));
});

// PATCH /api/v1/antojados/auth/profile/:user_id
router.patch('/auth/profile/:user_id', (req, res) => {
  send(res, svc.updateProfile(req.params.user_id, req.body).then(() => ({ user_id: req.params.user_id })));
});

// GET /api/v1/antojados/auth/explorers
router.get('/auth/explorers', (req, res) => {
  const { limit, offset } = parseLimitOffset(req.query);
  send(res, svc.listExplorers({ city_code: req.query.city_code || null, limit, offset })
    .then(data => ({ data, limit, offset })));
});

// GET /api/v1/antojados/auth/explorers/activity?days=14
router.get('/auth/explorers/activity', (req, res) => {
  const { limit, offset } = parseLimitOffset(req.query);
  send(res, svc.listExplorersActivity({
    city_code: req.query.city_code || null,
    days: req.query.days || 14,
    limit,
    offset,
  }));
});

// PATCH /api/v1/antojados/auth/explorers/:user_id
// Body: { enabled?: boolean, updated_by?: user_id }
router.patch('/auth/explorers/:user_id', (req, res) => {
  const enabled = req.body.enabled !== false;
  send(res, svc.setExplorerStatus(req.params.user_id, { ...req.body, enabled }));
});

// POST /api/v1/antojados/auth/explorers/:user_id/associations
// Body: { target_type:'user'|'sponsor', associated_instance_id, association_source?, notes?, created_by? }
router.post('/auth/explorers/:user_id/associations', (req, res) => {
  send(res, svc.linkExplorerAssociation(req.params.user_id, req.body), 201);
});

// GET /api/v1/antojados/auth/explorers/:user_id/associations
router.get('/auth/explorers/:user_id/associations', (req, res) => {
  const { limit, offset } = parseLimitOffset(req.query);
  send(res, svc.listExplorerAssociations(req.params.user_id, {
    status: req.query.status || 'active',
    target_type: req.query.target_type || null,
    limit,
    offset,
  }).then(data => ({ data, limit, offset })));
});

// PATCH /api/v1/antojados/auth/explorers/:user_id/associations/:association_id
// Body: { status: active|inactive, notes?, updated_by? }
router.patch('/auth/explorers/:user_id/associations/:association_id', (req, res) => {
  send(res, svc.updateExplorerAssociation(req.params.user_id, req.params.association_id, req.body));
});

// GET /api/v1/antojados/auth/explorers/:user_id/activity?days=14
router.get('/auth/explorers/:user_id/activity', (req, res) => {
  send(res, svc.getExplorerActivity(req.params.user_id, { days: req.query.days || 14 }));
});

module.exports = router;
