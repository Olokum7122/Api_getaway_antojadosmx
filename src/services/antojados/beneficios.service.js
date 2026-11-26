'use strict';

const { getPool, sql } = require('../../db');

async function execute(name, parameters) {
  const request = getPool('antojados').request();
  for (const [key, type, value] of parameters) request.input(key, type, value);
  try {
    return await request.execute(`antojados_core.${name}`);
  } catch (error) {
    const status = { 51800: 403, 51801: 400, 51802: 404 }[error.number];
    const messages = {
      51800: 'No tienes permiso para administrar los beneficios de esta instancia.',
      51801: 'Revisa el tipo, contenido y vigencia del beneficio.',
      51802: 'El beneficio no existe en esta instancia.',
    };
    if (status) throw Object.assign(new Error(messages[error.number]), { status });
    throw error;
  }
}

async function listPublic(cityCode) {
  const result = await execute('usp_beneficios_public_list', [['city_code', sql.NVarChar(20), cityCode]]);
  return { data: result.recordset };
}

async function listAdmin(actorId, instanceId, postId) {
  const result = await execute('usp_beneficios_admin_list', [
    ['actor_user_id', sql.NVarChar(64), actorId], ['instance_id', sql.NVarChar(64), instanceId], ['post_id', sql.NVarChar(64), postId],
  ]);
  return { data: result.recordset };
}

async function save(actorId, instanceId, id, body) {
  const result = await execute('usp_beneficios_guardar', [
    ['actor_user_id', sql.NVarChar(64), actorId], ['instance_id', sql.NVarChar(64), instanceId], ['post_id', sql.NVarChar(64), body.post_id],
    ['beneficio_id', sql.UniqueIdentifier, id], ['tipo', sql.NVarChar(20), body.tipo || null],
    ['otro_tipo', sql.NVarChar(120), body.otro_tipo || null], ['titulo', sql.NVarChar(120), body.titulo || null],
    ['descripcion', sql.NVarChar(2000), body.descripcion || null],
    ['desde', sql.DateTime2(3), body.desde ? new Date(body.desde) : null],
    ['hasta', sql.DateTime2(3), body.hasta ? new Date(body.hasta) : null],
    ['publicar', sql.Bit, body.publicar],
  ]);
  if (!result.recordset?.[0]) throw new Error('Respuesta inválida al guardar el beneficio.');
  return result.recordset[0];
}

module.exports = { listPublic, listAdmin, save };
