'use strict';

const { randomUUID } = require('node:crypto');
const { getPool, sql } = require('../../db');

function createGtAuthRepository({ getDatabase = () => getPool('antojados'), sqlTypes = sql } = {}) {
  function request() {
    const pool = getDatabase();
    if (!pool) throw Object.assign(new Error('La base de datos de GT no está disponible.'), { status: 503, code: 'GT_DATABASE_UNAVAILABLE' });
    return pool.request();
  }

  return {
    async findUser(username) {
      const result = await request().input('username', sqlTypes.NVarChar(160), username).query(`
        SELECT TOP (2) u.UserId, u.DisplayName, u.InstanceId, u.PasswordHash,
          CASE WHEN u.IsActive = 1 AND i.is_active = 1 AND e.employment_status = N'active'
            THEN 1 ELSE 0 END AS active
        FROM GT_configuracion_seguridad.sec_users u
        JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = u.InstanceId
        JOIN gt_antojadosmx_administracion_nomina.adm_employees e
          ON e.employee_id = u.EmployeeId AND e.instance_id = u.InstanceId
        WHERE u.UserName = @username;
      `);
      if (result.recordset.length !== 1) return null;
      const row = result.recordset[0];
      return {
        userId: row.UserId, displayName: row.DisplayName, instanceId: row.InstanceId,
        passwordHash: row.PasswordHash, active: row.active === 1,
      };
    },

    async createSession({ userId, passwordHash, tokenHash }) {
      const result = await request()
        .input('sessionId', sqlTypes.NVarChar(120), randomUUID())
        .input('userId', sqlTypes.NVarChar(64), userId)
        .input('passwordHash', sqlTypes.NVarChar(512), passwordHash)
        .input('tokenHash', sqlTypes.NVarChar(512), tokenHash)
        .query(`
          INSERT INTO GT_configuracion_seguridad.sec_sessions
            (SessionId, UserId, AccessTokenHash, IssuedAt, ExpiresAt, CreatedAt)
          SELECT @sessionId, u.UserId, @tokenHash, SYSUTCDATETIME(),
            DATEADD(HOUR, 8, SYSUTCDATETIME()), SYSUTCDATETIME()
          FROM GT_configuracion_seguridad.sec_users u
          JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = u.InstanceId
          JOIN gt_antojadosmx_administracion_nomina.adm_employees e
            ON e.employee_id = u.EmployeeId AND e.instance_id = u.InstanceId
          WHERE u.UserId = @userId AND u.IsActive = 1 AND i.is_active = 1
            AND e.employment_status = N'active'
            AND u.PasswordHash COLLATE Latin1_General_100_BIN2 = @passwordHash COLLATE Latin1_General_100_BIN2;
        `);
      return result.rowsAffected[0] === 1;
    },

    async findSession(tokenHash) {
      const result = await request().input('tokenHash', sqlTypes.NVarChar(512), tokenHash).query(`
        SELECT TOP (2) s.SessionId, u.UserId, u.DisplayName, u.InstanceId
        FROM GT_configuracion_seguridad.sec_sessions s
        JOIN GT_configuracion_seguridad.sec_users u ON u.UserId = s.UserId
        JOIN GT_configuracion_seguridad.loc_instancias i ON i.location_instancia_id = u.InstanceId
        JOIN gt_antojadosmx_administracion_nomina.adm_employees e
          ON e.employee_id = u.EmployeeId AND e.instance_id = u.InstanceId
        WHERE s.AccessTokenHash = @tokenHash AND s.RevokedAt IS NULL
          AND s.ExpiresAt > SYSUTCDATETIME() AND u.IsActive = 1
          AND i.is_active = 1 AND e.employment_status = N'active';
      `);
      if (result.recordset.length !== 1) return null;
      const row = result.recordset[0];
      return { sessionId: row.SessionId, userId: row.UserId, displayName: row.DisplayName, instanceId: row.InstanceId };
    },

    async revokeSession(tokenHash) {
      await request().input('tokenHash', sqlTypes.NVarChar(512), tokenHash).query(`
        UPDATE GT_configuracion_seguridad.sec_sessions
        SET RevokedAt = SYSUTCDATETIME(), RevokeReason = N'logout'
        WHERE AccessTokenHash = @tokenHash AND RevokedAt IS NULL;
      `);
    },
  };
}

module.exports = { createGtAuthRepository };
