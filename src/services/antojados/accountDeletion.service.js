'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('./_shared');

async function requestDeletion(userId) {
  const transaction = new sql.Transaction(getPool('antojados'));
  let open = false;
  try {
    await transaction.begin();
    open = true;
    const identity = await new sql.Request(transaction)
      .input('userId', sql.NVarChar(64), userId)
      .query(`
        SELECT user_id FROM antojados_core.auth_identities WITH (UPDLOCK, HOLDLOCK)
        WHERE user_id = @userId AND status = 'active';
      `);
    if (!identity.recordset.length) {
      throw Object.assign(new Error('La cuenta ya no está activa.'), { status: 409 });
    }

    await new sql.Request(transaction)
      .input('requestId', sql.NVarChar(64), randomUUID())
      .input('userId', sql.NVarChar(64), userId)
      .query(`
        DECLARE @now DATETIME2(3) = SYSUTCDATETIME();
        DECLARE @sponsorInstance NVARCHAR(128) = (
          SELECT TOP 1 instance_id FROM antojados_core.sys_instancia
          WHERE cuenta_id = @userId AND instance_type = 'sponsor'
          ORDER BY created_at DESC
        );
        DECLARE @employeeInstance NVARCHAR(128) = (
          SELECT TOP 1 btu.instance_id
          FROM antojados_core.biz_tenant_users btu
          JOIN antojados_core.sys_instancia si ON si.instance_id = btu.instance_id
          WHERE btu.user_id = @userId AND btu.status = 'active'
            AND si.instance_type = 'sponsor' AND si.cuenta_id <> @userId
          ORDER BY btu.created_at DESC
        );
        INSERT INTO antojados_core.account_deletion_requests
          (request_id, user_id, account_kind, instance_id, requested_at, due_at, status, source)
        VALUES
          (@requestId, @userId,
           CASE WHEN @sponsorInstance IS NOT NULL THEN 'sponsor'
                WHEN @employeeInstance IS NOT NULL THEN 'employee' ELSE 'user' END,
           COALESCE(@sponsorInstance, @employeeInstance), @now, DATEADD(DAY, 30, @now), 'pending', 'app');
        UPDATE antojados_core.auth_identities
        SET status = 'inactive', updated_at = @now WHERE user_id = @userId;
        UPDATE antojados_core.auth_sessions
        SET revoked_at = @now WHERE user_id = @userId AND revoked_at IS NULL;
      `);
    await transaction.commit();
    open = false;
    return { requested: true };
  } catch (error) {
    if (open) {
      try { await transaction.rollback(); } catch (rollbackError) {
        console.error('[accountDeletion] Error al revertir la solicitud:', rollbackError);
      }
    }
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

module.exports = { requestDeletion, findPendingDeletionAccount, recoverAccount };
