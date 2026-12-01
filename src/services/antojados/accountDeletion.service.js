'use strict';

const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { getPool, sql } = require('./_shared');

async function requestDeletion(userId) {
  const surveyToken = randomBytes(32).toString('base64url');
  const surveyHash = createHash('sha256').update(surveyToken).digest();
  try {
    const result = await getPool('antojados').request()
      .input('request_id', sql.NVarChar(64), randomUUID())
      .input('user_id', sql.NVarChar(64), userId)
      .input('survey_token_hash', sql.Binary(32), surveyHash)
      .execute('antojados_core.sp_account_deletion_request_create');
    const kind = result.recordset[0]?.account_kind;
    const surveyAvailable = result.recordset[0]?.survey_available;
    if (!['user', 'sponsor', 'employee'].includes(kind)) {
      throw new Error('El procedimiento no confirmó el tipo de cuenta.');
    }
    return kind === 'user' || (kind === 'sponsor' && surveyAvailable === true)
      ? { requested: true, survey_token: surveyToken, survey_kind: kind }
      : { requested: true };
  } catch (error) {
    throw require('./moderationReports.service').mapSqlError(error);
  }
}

async function submitDeletionSurvey({ token, reason, comments }) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      typeof reason !== 'string' || reason.length > 40 ||
      (comments != null && (typeof comments !== 'string' || comments.length > 900))) {
    throw Object.assign(new Error('Los datos de la encuesta no son válidos.'), { status: 400 });
  }
  try {
    await getPool('antojados').request()
      .input('token_hash', sql.Binary(32), createHash('sha256').update(token).digest())
      .input('reason_code', sql.NVarChar(40), reason)
      .input('comments', sql.NVarChar(900), comments?.trim() || null)
      .execute('antojados_core.sp_account_deletion_survey_submit');
  } catch (error) {
    if (error.number === 53500) throw Object.assign(new Error('Motivo de encuesta no válido.'), { status: 400 });
    if (error.number === 53504) throw Object.assign(new Error('El enlace de encuesta no es válido o ya venció.'), { status: 410 });
    throw error;
  }
}

// Credenciales válidas de una cuenta inactiva con solicitud de baja abierta (para ofrecer la recuperación).
async function findPendingDeletionAccount({ email_hash, login_identifier, password_secret_ref }) {
  const result = await getPool('antojados').request()
    .input('emailHash', sql.NVarChar(128), email_hash || null)
    .input('loginIdentifier', sql.NVarChar(150), login_identifier ? String(login_identifier).trim().toLowerCase() : null)
    .input('passwordSecretRef', sql.NVarChar(200), password_secret_ref)
    .query(`
      SELECT TOP 1 ai.user_id
      FROM antojados_core.auth_identities ai
      WHERE (ai.email_hash = @emailHash OR LOWER(ai.username) = @loginIdentifier)
        AND ai.password_secret_ref = @passwordSecretRef
        AND ai.status = 'inactive'
        AND EXISTS (SELECT 1 FROM antojados_core.account_deletion_requests r
                    WHERE r.user_id = ai.user_id AND r.status IN ('pending', 'in_review', 'blocked_obligations'));
    `);
  return result.recordset[0] || null;
}

async function recoverAccount(userId) {
  try {
    await getPool('antojados').request()
      .input('user_id', sql.NVarChar(64), userId)
      .execute('antojados_core.sp_account_deletion_recover');
  } catch (error) {
    throw require('./moderationReports.service').mapSqlError(error);
  }
}

module.exports = { requestDeletion, submitDeletionSurvey, findPendingDeletionAccount, recoverAccount };
