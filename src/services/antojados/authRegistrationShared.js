'use strict';
/**
 * authRegistrationShared.js — Lógica Compartida de Registro
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Autenticación (Auth)
 * RESPONSABLE:  Validar disponibilidad de registro (verificar duplicados
 *               de user_id y email_hash) para evitar colisiones, y resolver
 *               el CONSENTIMIENTO del alta: aceptación del aviso de privacidad
 *               (auditada en sys_audit_log) y opt-in de marketing (persistido
 *               en auth_identities).
 *
 * NO HACE:
 *   - No crea usuarios (lo hacen authSocialResolver/authSponsorResolver)
 *   - No maneja sesiones (lo hace authResolver)
 *   - No crea tabla propia de consentimientos: la aceptación se audita
 *     sobre antojados_core.sys_audit_log (decisión "auditoria_sin_tabla").
 *
 * FUNCIONES:
 *   assertRegistrationAvailable → verifica que user_id y email no estén tomados
 *   getRegistrationRequest      → obtiene Request de pool 'antojados'
 *   ensureConsentSchema         → garantiza columnas de marketing en auth_identities
 *   normalizePrivacyConsent     → interpreta privacy_policy_accepted/_version
 *   normalizeMarketingOptIn     → interpreta marketing_opt_in (1/0/bool/string)
 *   writeConsentAudit           → registra la aceptación en sys_audit_log
 *
 * TABLAS QUE TOCA:
 *   antojados_core.auth_identities → ADD COLUMN marketing_opt_in, marketing_opt_in_at
 *   antojados_core.sys_audit_log   → INSERT de la aceptación del aviso
 *
 * REFERENCIAS:
 *   - authSocialResolver.js, authSponsorResolver.js
 *   - api/public/aviso-privacidad.html (documento aceptado)
 * ══════════════════════════════════════════════════════════════════════════════
 */

const { getPool, sql } = require('./_shared');

const CONSENT_ACTION = 'privacy_policy_accept';
const CONSENT_ENTITY_TYPE = 'auth_identity';
const CONSENT_POLICY_ID = 'aviso-privacidad';
const CONSENT_POLICY_VERSION_DEFAULT = '2026-01';
const CONSENT_SOURCE = 'auth_register';

async function assertRegistrationAvailable({ request, user_id, email_hash }) {
  const duplicate = await request
    .input('user_id', sql.NVarChar(64), user_id)
    .input('emailHash', sql.NVarChar(128), email_hash)
    .query(`
      SELECT TOP 1
        CASE
          WHEN user_id = @user_id THEN 'same_user'
          ELSE 'email_taken'
        END AS duplicate_reason
      FROM antojados_core.auth_identities
      WHERE user_id = @user_id
         OR email_hash = @emailHash
      ORDER BY CASE WHEN user_id = @user_id THEN 0 ELSE 1 END
    `);

  const reason = duplicate.recordset[0]?.duplicate_reason || null;
  if (!reason) return;

  if (reason === 'same_user') {
    throw Object.assign(new Error('user_id ya registrado.'), { status: 409 });
  }
  throw Object.assign(new Error('Ya existe una cuenta con ese correo.'), { status: 409 });
}

function getRegistrationRequest() {
  return getPool('antojados').request();
}

/**
 * Columnas del opt-in de marketing en auth_identities.
 * Aditivo e idempotente: no altera columnas existentes ni rompe consumidores.
 *   marketing_opt_in     → BIT NOT NULL DEFAULT 0 (evidencia del estado actual)
 *   marketing_opt_in_at  → momento en que se otorgó (NULL si nunca se otorgó)
 */
async function ensureConsentSchema(request) {
  await request.query(`
    IF COL_LENGTH(N'antojados_core.auth_identities', N'marketing_opt_in') IS NULL
      ALTER TABLE antojados_core.auth_identities
        ADD marketing_opt_in BIT NOT NULL CONSTRAINT DF_auth_identities_marketing_opt_in DEFAULT 0;

    IF COL_LENGTH(N'antojados_core.auth_identities', N'marketing_opt_in_at') IS NULL
      ALTER TABLE antojados_core.auth_identities
        ADD marketing_opt_in_at DATETIME2(3) NULL;
  `);
}

/**
 * Interpreta la aceptación del aviso de privacidad declarada por el cliente.
 * Contrato vigente: privacy_policy_accepted (1|true) + privacy_policy_version.
 * Si el cliente no lo declara (builds anteriores al code 13 incluido), se
 * devuelve accepted=false y NO se escribe evidencia de una aceptación que
 * el cliente no afirmó.
 */
function normalizePrivacyConsent(payload) {
  const raw = payload?.privacy_policy_accepted;
  let accepted = false;
  if (raw === true || raw === 1) accepted = true;
  else if (typeof raw === 'string') {
    const value = raw.trim().toLowerCase();
    accepted = value === '1' || value === 'true' || value === 'yes' || value === 'si' || value === 'sí';
  }

  const rawVersion = String(payload?.privacy_policy_version ?? '').trim();
  const policy_version = rawVersion || CONSENT_POLICY_VERSION_DEFAULT;

  return { accepted, policy_version };
}

function normalizeMarketingOptIn(value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'si';
  }
  return false;
}

/**
 * Audita la aceptación del aviso de privacidad en sys_audit_log.
 * Sin tabla propia: se reutiliza el log de auditoría existente y sus columnas
 * de evidencia (ip_address, user_agent, new_value_json).
 * Debe invocarse con un Request ligado a la MISMA transacción del alta, para
 * que no exista cuenta sin evidencia ni evidencia sin cuenta.
 */
async function writeConsentAudit({
  request,
  user_id,
  instance_type,
  flow,
  consent,
  marketing_opt_in,
  ip_address,
  user_agent,
}) {
  if (!consent || consent.accepted !== true) return false;

  const payload = {
    policy: CONSENT_POLICY_ID,
    policy_version: consent.policy_version,
    accepted: true,
    accepted_at: new Date().toISOString(),
    marketing_opt_in: marketing_opt_in === true,
    instance_type: instance_type || null,
    flow: flow || CONSENT_SOURCE,
    source: CONSENT_SOURCE,
  };

  const operatorId = String(user_id || '').slice(0, 64);
  const entityId = String(user_id || '').slice(0, 64);
  const ip = ip_address ? String(ip_address).slice(0, 50) : null;
  const ua = user_agent ? String(user_agent).slice(0, 500) : null;

  await request
    .input('operatorId', sql.NVarChar(64), operatorId)
    .input('action', sql.NVarChar(100), CONSENT_ACTION)
    .input('entityType', sql.NVarChar(60), CONSENT_ENTITY_TYPE)
    .input('entityId', sql.NVarChar(64), entityId)
    .input('newVal', sql.NVarChar(sql.MAX), JSON.stringify(payload))
    .input('ipAddress', sql.NVarChar(50), ip)
    .input('userAgent', sql.NVarChar(500), ua)
    .query(`
      INSERT INTO antojados_core.sys_audit_log
        (operator_id, action, entity_type, entity_id, new_value_json, ip_address, user_agent, created_at)
      VALUES
        (@operatorId, @action, @entityType, @entityId, @newVal, @ipAddress, @userAgent, SYSUTCDATETIME())
    `);

  return true;
}

module.exports = {
  CONSENT_ACTION,
  CONSENT_ENTITY_TYPE,
  CONSENT_POLICY_ID,
  CONSENT_POLICY_VERSION_DEFAULT,
  assertRegistrationAvailable,
  getRegistrationRequest,
  ensureConsentSchema,
  normalizePrivacyConsent,
  normalizeMarketingOptIn,
  writeConsentAudit,
};
