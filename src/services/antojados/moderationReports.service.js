'use strict';

const { getPool, sql } = require('./_shared');

const SP_ERROR_STATUS = new Set([50400, 50403, 50404, 50409, 50423, 50429]);

function mapSqlError(error) {
  if (SP_ERROR_STATUS.has(error?.number)) {
    return Object.assign(new Error(error.message), { status: error.number - 50000 });
  }
  return error;
}

async function execute(name, inputs) {
  const req = getPool('antojados').request();
  for (const [key, type, value] of inputs) req.input(key, type, value);
  try {
    return await req.execute(`antojados_core.${name}`);
  } catch (error) {
    throw mapSqlError(error);
  }
}

async function reportContent(reporterUserId, { content_type, content_id, reason_code, details, source_surface }) {
  const result = await execute('sp_moderation_report_content', [
    ['reporter_user_id', sql.NVarChar(64), reporterUserId],
    ['content_type', sql.NVarChar(40), String(content_type || '')],
    ['content_id', sql.NVarChar(64), String(content_id || '')],
    ['reason_code', sql.NVarChar(30), String(reason_code || '')],
    ['details', sql.NVarChar(500), details ? String(details).slice(0, 500) : null],
    ['source_surface', sql.NVarChar(30), source_surface ? String(source_surface).slice(0, 30) : null],
  ]);
  return result.recordset[0];
}

async function listReports({ status, limit, offset }) {
  const result = await execute('sp_moderation_report_list', [
    ['status', sql.NVarChar(20), status || null],
    ['limit', sql.Int, limit],
    ['offset', sql.Int, offset],
  ]);
  return { data: result.recordsets[0], total: Number(result.recordsets[1][0].total), limit, offset };
}

async function getPolicyPreview(reportId) {
  const result = await execute('sp_moderation_policy_preview', [
    ['report_id', sql.NVarChar(64), reportId],
  ]);
  return result.recordset[0];
}

async function resolveReport(reportId, { resolved_by, action, notes, reasons, expected_level }) {
  if (action === 'start_review') {
    const result = await execute('sp_moderation_report_start_review', [
      ['report_id', sql.NVarChar(64), reportId],
      ['actor', sql.NVarChar(64), resolved_by],
    ]);
    return result.recordset[0];
  }
  const result = await execute('sp_moderation_report_resolve', [
    ['report_id', sql.NVarChar(64), reportId],
    ['resolved_by', sql.NVarChar(64), resolved_by],
    ['action', sql.NVarChar(10), String(action || '')],
    ['notes', sql.NVarChar(1000), notes ? String(notes).slice(0, 1000) : null],
    ['reasons_json', sql.NVarChar(sql.MAX), reasons === undefined ? null : JSON.stringify(reasons)],
    ['expected_level', sql.Int, expected_level ?? null],
  ]);
  return result.recordset[0];
}

async function blockUser(blockerId, blockedId) {
  return (await execute('sp_user_block', [
    ['blocker_user_id', sql.NVarChar(64), blockerId],
    ['blocked_user_id', sql.NVarChar(64), String(blockedId || '')],
  ])).recordset[0];
}

async function unblockUser(blockerId, blockedId) {
  return (await execute('sp_user_unblock', [
    ['blocker_user_id', sql.NVarChar(64), blockerId],
    ['blocked_user_id', sql.NVarChar(64), String(blockedId || '')],
  ])).recordset[0];
}

async function listBlocks(blockerId) {
  const result = await execute('sp_user_block_list', [['blocker_user_id', sql.NVarChar(64), blockerId]]);
  return { data: result.recordset };
}

async function listBlacklist({ status, limit, offset, view = 'measures' }) {
  const result = await execute('sp_blacklist_list', [
    ['status', sql.NVarChar(12), status || null],
    ['limit', sql.Int, limit],
    ['offset', sql.Int, offset],
    ['view', sql.NVarChar(12), view],
  ]);
  return { data: result.recordsets[0], total: Number(result.recordsets[1][0].total), limit, offset };
}

async function reviewBlacklist(blacklistId, { actor, action, notes }) {
  const result = await execute('sp_blacklist_review', [
    ['blacklist_id', sql.NVarChar(64), blacklistId],
    ['actor', sql.NVarChar(64), actor],
    ['action', sql.NVarChar(10), String(action || '')],
    ['notes', sql.NVarChar(500), notes ? String(notes).slice(0, 500) : null],
  ]);
  return result.recordset[0];
}

async function getActiveSuspension(userId) {
  const result = await execute('sp_account_suspension_get', [['user_id', sql.NVarChar(64), userId]]);
  return result.recordset[0]?.ends_at || null;
}

async function listNotices(userId) {
  const result = await execute('sp_user_notices_list', [['user_id', sql.NVarChar(64), userId]]);
  return { data: result.recordset };
}

async function readNotice(userId, noticeId) {
  const result = await execute('sp_user_notice_read', [
    ['user_id', sql.NVarChar(64), userId],
    ['notice_id', sql.NVarChar(64), String(noticeId || '')],
  ]);
  return result.recordset[0];
}

module.exports = {
  reportContent, listReports, getPolicyPreview, resolveReport, blockUser, unblockUser, listBlocks, mapSqlError,
  listBlacklist, reviewBlacklist, getActiveSuspension, listNotices, readNotice,
};
