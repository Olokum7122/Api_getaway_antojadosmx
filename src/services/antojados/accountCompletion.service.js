'use strict';

const { getPool, sql } = require('./_shared');

async function setMissingNickname(userId, value) {
  const nickname = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9._]{3,30}$/.test(nickname)) {
    throw Object.assign(new Error('El nickname debe tener de 3 a 30 caracteres: letras, números, punto o guion bajo.'), { status: 400 });
  }
  const tr = new sql.Transaction(getPool('antojados'));
  let open = false;
  try {
    await tr.begin();
    open = true;
    const lock = await new sql.Request(tr).query(`
      DECLARE @result INT;
      EXEC @result = sys.sp_getapplock @Resource = N'auth_nickname_completion',
        @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000;
      SELECT @result AS result;
    `);
    if (lock.recordset[0].result < 0) {
      throw Object.assign(new Error('No fue posible reservar el nickname. Inténtalo de nuevo.'), { status: 503 });
    }
    const identity = await new sql.Request(tr)
      .input('userId', sql.NVarChar(64), userId)
      .query(`
        SELECT username
        FROM antojados_core.auth_identities WITH (UPDLOCK, HOLDLOCK)
        WHERE user_id = @userId AND status = 'active'
          AND (
            EXISTS (SELECT 1 FROM antojados_core.sys_instancia
                    WHERE cuenta_id = @userId AND instance_type = 'user')
            OR (
              NOT EXISTS (SELECT 1 FROM antojados_core.sys_instancia
                          WHERE cuenta_id = @userId AND instance_type = 'sponsor')
              AND NOT EXISTS (
                SELECT 1 FROM antojados_core.biz_tenant_users btu
                JOIN antojados_core.sys_instancia si ON si.instance_id = btu.instance_id
                WHERE btu.user_id = @userId AND btu.status = 'active'
                  AND si.instance_type = 'sponsor'
              )
            )
          )
      `);
    if (!identity.recordset.length) {
      throw Object.assign(new Error('Esta acción está disponible para cuentas personales activas.'), { status: 403 });
    }
    if (String(identity.recordset[0].username || '').trim()) {
      throw Object.assign(new Error('Tu cuenta ya tiene un nickname.'), { status: 409 });
    }
    const taken = await new sql.Request(tr)
      .input('nickname', sql.NVarChar(80), nickname)
      .query(`SELECT TOP 1 1 AS taken FROM antojados_core.auth_identities WITH (UPDLOCK, HOLDLOCK)
              WHERE LOWER(username) = LOWER(@nickname)`);
    if (taken.recordset.length) {
      throw Object.assign(new Error('Ese nickname ya está en uso. Elige otro.'), { status: 409 });
    }
    await new sql.Request(tr)
      .input('userId', sql.NVarChar(64), userId)
      .input('nickname', sql.NVarChar(80), nickname)
      .query(`UPDATE antojados_core.auth_identities SET username = @nickname, updated_at = SYSUTCDATETIME()
              WHERE user_id = @userId`);
    await tr.commit();
    open = false;
    return { username: nickname };
  } catch (error) {
    if (open) {
      try { await tr.rollback(); } catch (rollbackError) {
        console.error('[accountCompletion] Error al revertir:', rollbackError);
      }
    }
    throw error;
  }
}

module.exports = { setMissingNickname };
