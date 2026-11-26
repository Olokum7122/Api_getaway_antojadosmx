'use strict';

const { getPool, sql } = require('../../db');
const CRITERIA = ['taste', 'price', 'service', 'cleanliness', 'ambience', 'wait_time'];

function validateRating(input, postId) {
  const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Calificación inválida.');
  if (typeof postId !== 'string' || !postId.trim() || postId.length > 64) invalid('Publicación inválida.');
  if (typeof input.request_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.request_id)) invalid('Identificador inválido.');
  if (typeof input.place_id !== 'string' || !input.place_id.trim() || input.place_id.length > 64) invalid('Local inválido.');
  if (!input.ratings || typeof input.ratings !== 'object' || Array.isArray(input.ratings)) invalid('Calificaciones inválidas.');
  if (!Object.keys(input.ratings).length) invalid('Selecciona al menos un concepto para calificar.');
  for (const [criterion, value] of Object.entries(input.ratings)) {
    if (!CRITERIA.includes(criterion) || !Number.isInteger(value) || value < 1 || value > 5) invalid('Calificación inválida.');
  }
  const position = input.position;
  if (position != null && (typeof position !== 'object' || Array.isArray(position) ||
      !Number.isFinite(position.lat) || !Number.isFinite(position.lng) ||
      !Number.isFinite(position.accuracy_m) || typeof position.position_at !== 'string' ||
      !Number.isFinite(Date.parse(position.position_at)))) invalid('Ubicación inválida.');
}

async function ratePost(input, postId, userId) {
  validateRating(input, postId);
  const position = input.position || {};
  const request = getPool('antojados').request()
    .input('request_id', sql.NVarChar(64), input.request_id)
    .input('user_id', sql.NVarChar(64), userId)
    .input('post_id', sql.NVarChar(64), postId)
    .input('place_id', sql.NVarChar(64), input.place_id)
    .input('lat', sql.Float, position.lat ?? null)
    .input('lng', sql.Float, position.lng ?? null)
    .input('accuracy_m', sql.Float, position.accuracy_m ?? null)
    .input('position_at', sql.DateTime2(3), position.position_at ? new Date(position.position_at) : null);
  for (const criterion of CRITERIA) request.input(criterion, sql.TinyInt, input.ratings[criterion] ?? null);
  const result = await request.execute('antojados_core.usp_neta_rate_post');
  if (!result.recordset?.[0]?.post_id) throw new Error('El procedimiento no devolvió la calificación.');
  return result.recordset[0];
}

module.exports = { validateRating, ratePost };
