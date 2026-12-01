'use strict';

const { getPool, sql } = require('./_shared');
const { mapSqlError } = require('./moderationReports.service');

async function listPending({ limit, offset, scope = 'open' }) {
  const result = await getPool('antojados').request()
    .input('limit', sql.Int, limit)
    .input('offset', sql.Int, offset)
    .input('scope', sql.NVarChar(10), scope)
    .execute('antojados_core.sp_account_deletion_list');
  return { data: result.recordsets[0], total: Number(result.recordsets[1][0].total), limit, offset };
}

async function reviewRequest(requestId, { actor, action, notes }) {
  try {
    const result = await getPool('antojados').request()
      .input('request_id', sql.NVarChar(64), requestId)
      .input('actor', sql.NVarChar(64), actor)
      .input('action', sql.NVarChar(20), String(action || ''))
      .input('notes', sql.NVarChar(500), notes ? String(notes).slice(0, 500) : null)
      .execute(action === 'start_review'
        ? 'antojados_core.sp_account_deletion_start_review'
        : 'antojados_core.sp_account_deletion_review');
    return result.recordset[0];
  } catch (error) {
    throw mapSqlError(error);
  }
}

async function listObligations(requestId) {
  try {
    const result = await getPool('antojados').request()
      .input('request_id', sql.NVarChar(64), requestId)
      .execute('antojados_core.sp_account_deletion_obligations');
    return { data: result.recordset };
  } catch (error) {
    throw mapSqlError(error);
  }
}

module.exports = { listPending, reviewRequest, listObligations };
