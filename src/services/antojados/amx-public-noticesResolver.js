'use strict';

const { getPool, sql } = require('./_shared');

async function execute(name, parameters) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of parameters) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    if (error.number >= 53220 && error.number <= 53225) {
      const status = error.number === 53225 ? 404 : error.number === 53223 || error.number === 53224 ? 409 : 400;
      throw Object.assign(new Error(error.message), { status, code: 'AMX_NOTICE_INVALID' });
    }
    throw error;
  }
}

async function setAccount(userId, actorId) {
  const result = await execute('sp_amx_editorial_account_set', [
    ['user_id', sql.NVarChar(64), userId], ['actor_id', sql.NVarChar(128), actorId],
  ]);
  return result.recordset[0];
}

async function save(noticeId, actorId, input) {
  const result = await execute('sp_amx_notice_save', [
    ['notice_id', sql.NVarChar(64), noticeId], ['actor_id', sql.NVarChar(128), actorId],
    ['notice_type', sql.NVarChar(20), input.notice_type], ['title', sql.NVarChar(120), input.title],
    ['body', sql.NVarChar(1000), input.body], ['starts_at', sql.DateTime2(3), new Date(input.starts_at)],
    ['ends_at', sql.DateTime2(3), new Date(input.ends_at)], ['status', sql.NVarChar(20), input.status],
    ['show_pata', sql.Bit, input.show_pata], ['show_pachanga', sql.Bit, input.show_pachanga],
    ['destination_type', sql.NVarChar(10), input.destination_type],
    ['destination_feed', sql.NVarChar(20), input.destination_feed],
    ['destination_post_id', sql.NVarChar(64), input.destination_post_id ?? null],
  ]);
  return result.recordset[0];
}

async function archive(noticeId, actorId) {
  const result = await execute('sp_amx_notice_archive', [
    ['notice_id', sql.NVarChar(64), noticeId], ['actor_id', sql.NVarChar(128), actorId],
  ]);
  return result.recordset[0];
}

async function listPublic(type, feed, limit, offset) {
  const result = await execute('sp_amx_notice_public_list', [
    ['notice_type', sql.NVarChar(20), type], ['feed', sql.NVarChar(20), feed],
    ['limit', sql.Int, limit], ['offset', sql.Int, offset],
  ]);
  return { data: result.recordsets[0], total: result.recordsets[1][0].total, limit, offset };
}

async function history(limit, offset) {
  const result = await execute('sp_amx_notice_history', [
    ['limit', sql.Int, limit], ['offset', sql.Int, offset],
  ]);
  return { data: result.recordset, limit, offset };
}

async function posts(q, feed, limit, offset) {
  const result = await execute('sp_amx_editorial_posts', [
    ['q', sql.NVarChar(120), q], ['feed', sql.NVarChar(20), feed],
    ['limit', sql.Int, limit], ['offset', sql.Int, offset],
  ]);
  return { data: result.recordset, limit, offset };
}

module.exports = { setAccount, save, archive, listPublic, history, posts };
