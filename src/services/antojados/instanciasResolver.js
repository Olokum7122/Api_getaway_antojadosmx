'use strict';
/**
 * instanciasResolver.js — Resolver de Instancias del Sistema
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Instancias del Sistema (sys_instancia)
 * RESPONSABLE:  Consultar información de instancias de usuario o sponsor
 *               desde sys_instancia.
 *
 * TABLA QUE TOCA:
 *   antojados_core.sys_instancia → instancias del sistema
 *
 * REFERENCIAS:
 *   - instanciasMapper.js, instancias.service.js
 * ══════════════════════════════════════════════════════════════════════════════
 */

const { getPool, sql } = require('./_shared');

const SPONSOR_BIZ_KEY = 'tenant' + '_id';

async function getInstanceInfo({ user_id, instance_type }) {
  const result = await getPool('antojados').request()
    .input('userId', sql.NVarChar(64), user_id)
    .input('instanceType', sql.NVarChar(20), instance_type || 'user')
    .query(`
      SELECT
        i.instance_id,
        i.status AS instance_status,
        t.business_name,
        t.biz_type,
        t.city_code,
        t.phone,
        t.description,
        t.billing_email,
        t.razon_social,
        t.rfc,
        t.fiscal_address,
        rep.id AS representative_tenant_user_id,
        ai.display_name AS representative_name,
        ai.phone_e164 AS representative_phone
      FROM antojados_core.sys_instancia i
      LEFT JOIN antojados_core.biz_tenants t
        ON t.id = i.${SPONSOR_BIZ_KEY}
       AND i.instance_type = 'sponsor'
      LEFT JOIN antojados_core.biz_tenant_users rep
        ON rep.instance_id = i.instance_id
       AND rep.is_legal_representative = 1
       AND rep.status = 'active'
       AND i.instance_type = 'sponsor'
      LEFT JOIN antojados_core.auth_identities ai
        ON ai.user_id = rep.user_id
      WHERE i.cuenta_id = @userId
        AND i.instance_type = @instanceType
    `);
  return result.recordset[0] || null;
}

async function transitarInstanciaSP({ instance_id, status }) {
  const pool = getPool('antojados');
  const result = await pool.request()
    .input('instance_id', sql.NVarChar(64), instance_id)
    .input('status', sql.NVarChar(30), status)
    .execute('sp_sys_instancia_set_status');
  return { affected: result.rowsAffected[0] || 0 };
}

module.exports = { getInstanceInfo, transitarInstanciaSP };
