'use strict';

const { getPool, sql } = require('./_shared');

async function execute(name, inputs) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of inputs) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const status = { 52400: 400, 52401: 403, 52402: 404 }[error?.number];
    if (status) throw Object.assign(new Error(error.message), { status });
    throw error;
  }
}

async function setSaved(userId, instanceId, saved) {
  const result = await execute('sp_sponsor_save_set', [
    ['user_id', sql.NVarChar(64), userId],
    ['instance_id', sql.NVarChar(64), instanceId],
    ['saved', sql.Bit, saved],
  ]);
  return result.recordset[0];
}

async function getStatus(userId, instanceId) {
  const result = await execute('sp_sponsor_save_status', [
    ['user_id', sql.NVarChar(64), userId],
    ['instance_id', sql.NVarChar(64), instanceId],
  ]);
  return result.recordset[0];
}

async function list(userId, limit, offset) {
  const result = await execute('sp_sponsor_save_list', [
    ['user_id', sql.NVarChar(64), userId],
    ['limit', sql.Int, limit],
    ['offset', sql.Int, offset],
  ]);
  return { data: result.recordset, limit, offset };
}

module.exports = { setSaved, getStatus, list };
