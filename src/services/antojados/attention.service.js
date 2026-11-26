'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO: AREA-OPER-ATENCION-001
 * SOLUCIÓN: ANTOJADOS API (Gateway)
 * CAPA: SERVICE (Resolver → SP/SQL → ATLX_ANTOJADOS_APP)
 * RESPONSABILIDAD: Persistir conversaciones, mensajes, casos/órdenes,
 *                  asignaciones y sesiones bot del Área de Atención en
 *                  dbo.biz_support_* (tablas creadas por 30_ddl_biz_support_atencion.sql).
 * CONSUMO: dbo.biz_support_conversations, dbo.biz_support_messages,
 *          dbo.biz_support_cases, dbo.biz_support_assignments,
 *          dbo.biz_support_bot_sessions
 * INSTANCIA/AUTH: instance_id validado por el mecanismo vigente; actor_id
 *                 del header X-User-Id o payload (nunca confiado del cliente).
 * NO HACE: No duplica moderación (moderation_case_id es solo referencia),
 *          no maneja adjuntos binarios, no crea notificaciones paralelas.
 * GOBIERNO: CONTRATO_SEGUIMIENTO_INTERACCIONES.md §0.0, §0.1, §0.3, §0.5
 *           y CONTRATO_AREA_ATENCION.md
 * ESTADO: SQL APLICADO; CÓDIGO PREPARADO (requiere E2E)
 * ════════════════════════════════════════════════════════════════
 */

const { getPool, sql } = require('../../db');

function pool() {
  return getPool('antojados');
}

function text(value) {
  return String(value || '').trim();
}

function httpError(message, status = 400, code = 'ATTENTION_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function scopedRequest(payload) {
  const req = pool().request();
  const instanceId = text(payload?.instance_id);
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  return {
    req,
    instanceId,
    caseClause: instanceId ? 'AND instance_id = @inst' : '',
    conversationClause: instanceId ? 'AND c.instance_id = @inst' : '',
  };
}

// ─── Conversaciones ────────────────────────────────────────────────

async function listConversations(payload) {
  const { req, instanceId } = scopedRequest(payload);
  const q = `
    SELECT conversation_id, instance_id, requester_account_id, conversation_type, origin, channel, subject,
           status, priority, assigned_agent_id, chatbot_engaged, idempotency_key, resolved_at, closed_at,
           created_at, updated_at
    FROM dbo.biz_support_conversations
    WHERE 1=1 ${instanceId ? 'AND instance_id = @inst' : ''}
    ORDER BY created_at DESC
  `;
  const result = await req.query(q);
  return result.recordset;
}

async function createConversation(payload) {
  const conversationId = payload.conversation_id || `CONV-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await pool().request()
    .input('conversationId', sql.NVarChar(128), conversationId)
    .input('instanceId', sql.NVarChar(128), payload.instance_id || '')
    .input('requester', sql.NVarChar(128), payload.requester_account_id || payload.actor_id || '')
    .input('conversationType', sql.NVarChar(20), payload.conversation_type || 'support')
    .input('origin', sql.NVarChar(30), payload.origin || 'app')
    .input('channel', sql.NVarChar(30), payload.channel || 'internal')
    .input('subject', sql.NVarChar(500), payload.subject || null)
    .input('priority', sql.NVarChar(10), payload.priority || 'normal')
    .input('idempotencyKey', sql.NVarChar(128), payload.idempotency_key || null)
    .query(`
      INSERT INTO dbo.biz_support_conversations
        (conversation_id, instance_id, requester_account_id, conversation_type, origin, channel,
         subject, status, priority, assigned_agent_id, chatbot_engaged, idempotency_key)
      VALUES
        (@conversationId, @instanceId, @requester, @conversationType, @origin, @channel,
         @subject, 'open', @priority, NULL, 1, @idempotencyKey)
    `);
  return {
    conversation_id: conversationId,
    instance_id: payload.instance_id || '',
    requester_account_id: payload.requester_account_id || payload.actor_id || '',
    conversation_type: payload.conversation_type || 'support',
    origin: payload.origin || 'app',
    channel: payload.channel || 'internal',
    subject: payload.subject || null,
    status: 'open',
    priority: payload.priority || 'normal',
  };
}

async function getConversationMessages(conversationId, payload = {}) {
  const { req, conversationClause } = scopedRequest(payload);
  const result = await req
    .input('id', sql.NVarChar(128), conversationId)
    .query(`
      SELECT m.*
      FROM dbo.biz_support_messages m
      INNER JOIN dbo.biz_support_conversations c ON c.conversation_id = m.conversation_id
      WHERE m.conversation_id = @id ${conversationClause}
      ORDER BY m.sent_at
    `);
  return result.recordset;
}

async function sendConversationMessage(conversationId, payload) {
  const { req: checkReq, conversationClause } = scopedRequest(payload);
  const exists = await checkReq
    .input('id', sql.NVarChar(128), conversationId)
    .query(`
      SELECT TOP 1 c.conversation_id
      FROM dbo.biz_support_conversations c
      WHERE c.conversation_id = @id ${conversationClause}
    `);
  if (!exists.recordset.length) {
    throw httpError('Conversación no encontrada para la instancia solicitada.', 404, 'CONVERSATION_NOT_FOUND');
  }

  const messageId = `MSG-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await pool().request()
    .input('messageId', sql.NVarChar(128), messageId)
    .input('conversationId', sql.NVarChar(128), conversationId)
    .input('senderId', sql.NVarChar(128), payload.actor_id || payload.sender_id || '')
    .input('senderRole', sql.NVarChar(20), payload.author_type || 'client')
    .input('messageType', sql.NVarChar(20), payload.message_type || 'text')
    .input('content', sql.NVarChar(sql.MAX), payload.message_text || payload.content || '')
    .input('mediaUrl', sql.NVarChar(1000), payload.media_url || null)
    .input('metadataJson', sql.NVarChar(sql.MAX), payload.metadata_json ? JSON.stringify(payload.metadata_json) : null)
    .query(`INSERT INTO dbo.biz_support_messages
              (message_id, conversation_id, sender_id, sender_role, message_type, content, media_url, metadata_json)
            VALUES
              (@messageId, @conversationId, @senderId, @senderRole, @messageType, @content, @mediaUrl, @metadataJson)`);
  return { message_id: messageId, conversation_id: conversationId };
}

// ─── Casos / Órdenes ───────────────────────────────────────────────

async function listCases(payload) {
  const { req, instanceId } = scopedRequest(payload);
  const q = `
    SELECT case_id, conversation_id, instance_id, requester_account_id, case_type, case_category, source_component,
           external_reference_id, moderation_case_id, target_content_id, target_channel, title, description,
           status, priority, resolution_notes, resolved_by, resolved_at, closed_at, created_at, updated_at
    FROM dbo.biz_support_cases
    WHERE 1=1 ${instanceId ? 'AND instance_id = @inst' : ''}
    ORDER BY created_at DESC
  `;
  const result = await req.query(q);
  return result.recordset;
}

async function createCase(payload) {
  const caseId = payload.case_id || `CASE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await pool().request()
    .input('caseId', sql.NVarChar(128), caseId)
    .input('conversationId', sql.NVarChar(128), payload.conversation_id || null)
    .input('instanceId', sql.NVarChar(128), payload.instance_id || '')
    .input('requester', sql.NVarChar(128), payload.requester_account_id || payload.actor_id || '')
    .input('caseType', sql.NVarChar(50), payload.case_type || 'general_inquiry')
    .input('caseCategory', sql.NVarChar(30), payload.case_category || 'general')
    .input('sourceComponent', sql.NVarChar(100), payload.source_component || null)
    .input('externalRef', sql.NVarChar(128), payload.external_reference_id || null)
    .input('moderationId', sql.NVarChar(128), payload.moderation_case_id || null)
    .input('targetContentId', sql.NVarChar(128), payload.target_content_id || null)
    .input('targetChannel', sql.NVarChar(30), payload.target_channel || null)
    .input('title', sql.NVarChar(500), payload.subject || payload.title || 'Atención')
    .input('description', sql.NVarChar(sql.MAX), payload.description || null)
    .input('priority', sql.NVarChar(10), payload.priority || 'normal')
    .query(`
      INSERT INTO dbo.biz_support_cases
        (case_id, conversation_id, instance_id, requester_account_id, case_type, case_category, source_component,
         external_reference_id, moderation_case_id, target_content_id, target_channel, title, description,
         status, priority)
      VALUES
        (@caseId, @conversationId, @instanceId, @requester, @caseType, @caseCategory, @sourceComponent,
         @externalRef, @moderationId, @targetContentId, @targetChannel, @title, @description,
         'open', @priority)
    `);
  return {
    case_id: caseId,
    conversation_id: payload.conversation_id || null,
    instance_id: payload.instance_id || '',
    requester_account_id: payload.requester_account_id || payload.actor_id || '',
    case_type: payload.case_type || 'general_inquiry',
    case_category: payload.case_category || 'general',
    source_component: payload.source_component || null,
    external_reference_id: payload.external_reference_id || null,
    moderation_case_id: payload.moderation_case_id || null,
    target_content_id: payload.target_content_id || null,
    target_channel: payload.target_channel || null,
    title: payload.subject || payload.title || 'Atención',
    description: payload.description || null,
    status: 'open',
    priority: payload.priority || 'normal',
    resolution_notes: null,
    resolved_by: null,
    resolved_at: null,
    closed_at: null,
  };
}

async function getCase(caseId, payload = {}) {
  const { req, caseClause, conversationClause } = scopedRequest(payload);
  const caseRes = await req
    .input('id', sql.NVarChar(128), caseId)
    .query(`SELECT * FROM dbo.biz_support_cases WHERE case_id = @id ${caseClause}`);
  if (!caseRes.recordset.length) return null;
  const messageReq = pool().request()
    .input('id', sql.NVarChar(128), caseId)
  if (text(payload?.instance_id)) messageReq.input('inst', sql.NVarChar(128), text(payload.instance_id));
  const messages = await messageReq.query(`
      SELECT m.* FROM dbo.biz_support_messages m
      INNER JOIN dbo.biz_support_cases c ON c.conversation_id = m.conversation_id
      WHERE c.case_id = @id ${conversationClause} ORDER BY m.sent_at
    `);
  return { ...caseRes.recordset[0], messages: messages.recordset };
}

async function listCaseMessages(caseId, payload = {}) {
  const { req, conversationClause } = scopedRequest(payload);
  const result = await req
    .input('id', sql.NVarChar(128), caseId)
    .query(`
      SELECT m.* FROM dbo.biz_support_messages m
      INNER JOIN dbo.biz_support_cases c ON c.conversation_id = m.conversation_id
      WHERE c.case_id = @id ${conversationClause} ORDER BY m.sent_at
    `);
  return result.recordset;
}

async function sendCaseMessage(caseId, payload) {
  const c = await getCase(caseId, payload);
  if (!c) {
    throw httpError('Caso no encontrado para la instancia solicitada.', 404, 'CASE_NOT_FOUND');
  }
  if (!c?.conversation_id) {
    // Si el caso no tiene conversación, la creamos
    const conv = await createConversation({
      instance_id: c?.instance_id || payload.instance_id,
      requester_account_id: c?.requester_account_id || payload.actor_id,
      subject: c?.title || 'Caso de atención',
    });
    await pool().request()
      .input('caseId', sql.NVarChar(128), caseId)
      .input('conversationId', sql.NVarChar(128), conv.conversation_id)
      .query(`UPDATE dbo.biz_support_cases SET conversation_id = @conversationId WHERE case_id = @caseId`);
    return sendConversationMessage(conv.conversation_id, payload);
  }
  return sendConversationMessage(c.conversation_id, payload);
}

async function assignCase(caseId, payload) {
  const agentId = payload.agent_id || payload.assigned_to || null;
  if (!agentId) {
    throw httpError('agent_id es requerido para asignar un caso', 400, 'AGENT_REQUIRED');
  }

  const currentCase = await getCase(caseId, payload);
  if (!currentCase) {
    throw httpError('Caso no encontrado para la instancia solicitada.', 404, 'CASE_NOT_FOUND');
  }

  // Registrar asignación en historial
  const assignmentId = `ASG-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await pool().request()
    .input('assignmentId', sql.NVarChar(128), assignmentId)
    .input('caseId', sql.NVarChar(128), caseId)
    .input('agentId', sql.NVarChar(128), agentId)
    .input('assignedBy', sql.NVarChar(128), payload.assigned_by || payload.actor_id || null)
    .input('reason', sql.NVarChar(500), payload.assignment_reason || null)
    .query(`
      INSERT INTO dbo.biz_support_assignments
        (assignment_id, case_id, agent_id, assigned_by, assignment_reason, status)
      VALUES
        (@assignmentId, @caseId, @agentId, @assignedBy, @reason, 'active')
    `);

  // Actualizar la cabecera del caso (estado) + la conversación (agente asignado)
  const { req: updateReq, caseClause } = scopedRequest(payload);
  const updateResult = await updateReq
    .input('caseId', sql.NVarChar(128), caseId)
    .input('agentId', sql.NVarChar(128), agentId)
    .input('reason', sql.NVarChar(500), payload.assignment_reason || null)
    .query(`
      UPDATE dbo.biz_support_cases
      SET status='in_progress',
          updated_at = SYSUTCDATETIME(),
          resolution_notes = CASE WHEN resolution_notes IS NULL THEN @reason ELSE resolution_notes END
      WHERE case_id = @caseId ${caseClause}
    `);
  if (!updateResult.rowsAffected?.[0]) {
    throw httpError('Caso no encontrado para la instancia solicitada.', 404, 'CASE_NOT_FOUND');
  }

  await pool().request()
    .input('caseId', sql.NVarChar(128), caseId)
    .input('agentId', sql.NVarChar(128), agentId)
    .query(`
      UPDATE c
      SET c.assigned_agent_id = @agentId, c.updated_at = SYSUTCDATETIME()
      FROM dbo.biz_support_conversations c
      INNER JOIN dbo.biz_support_cases sc ON sc.conversation_id = c.conversation_id
      WHERE sc.case_id = @caseId
    `);

  return { case_id: caseId, status: 'in_progress', assignment_id: assignmentId };
}

async function resolveCase(caseId, payload) {
  const now = new Date().toISOString();
  const { req, caseClause } = scopedRequest(payload);
  const result = await req
    .input('caseId', sql.NVarChar(128), caseId)
    .input('notes', sql.NVarChar(sql.MAX), payload.resolution_notes || '')
    .input('resolvedBy', sql.NVarChar(128), payload.resolved_by || payload.actor_id || null)
    .input('now', sql.DateTime2, now)
    .query(`
      UPDATE dbo.biz_support_cases
      SET status='resolved',
          resolution_notes = @notes,
          resolved_by = @resolvedBy,
          resolved_at = @now,
          closed_at = @now,
          updated_at = @now
      WHERE case_id = @caseId ${caseClause}
    `);
  if (!result.rowsAffected?.[0]) {
    throw httpError('Caso no encontrado para la instancia solicitada.', 404, 'CASE_NOT_FOUND');
  }
  return { case_id: caseId, status: 'resolved' };
}

async function updateCaseStatus(caseId, payload) {
  const validStatuses = ['open', 'in_progress', 'pending_info', 'resolved', 'rejected', 'closed'];
  const status = payload.status;
  if (!validStatuses.includes(status)) {
    const err = new Error(`Estado inválido: ${status}. Valores permitidos: ${validStatuses.join(', ')}`);
    err.status = 400;
    err.code = 'INVALID_STATUS';
    throw err;
  }

  const now = new Date().toISOString();
  const { req, caseClause } = scopedRequest(payload);
  req
    .input('caseId', sql.NVarChar(128), caseId)
    .input('status', sql.NVarChar(20), status)
    .input('now', sql.DateTime2, now);

  let setClause = `status = @status, updated_at = @now`;
  if (payload.priority) {
    req.input('priority', sql.NVarChar(10), payload.priority);
    setClause += `, priority = @priority`;
  }
  if (payload.notes) {
    req.input('notes', sql.NVarChar(sql.MAX), payload.notes);
    setClause += `, resolution_notes = @notes`;
  }
  if (status === 'resolved' || status === 'closed' || status === 'rejected') {
    setClause += `, resolved_at = @now, closed_at = @now`;
    if (payload.actor_id) {
      req.input('actor', sql.NVarChar(128), payload.actor_id);
      setClause += `, resolved_by = @actor`;
    }
  }
  if (status === 'rejected') {
    req.input('rejectedAt', sql.DateTime2, now);
  }

  const result = await req.query(`UPDATE dbo.biz_support_cases SET ${setClause} WHERE case_id = @caseId ${caseClause}`);
  if (!result.rowsAffected?.[0]) {
    throw httpError('Caso no encontrado para la instancia solicitada.', 404, 'CASE_NOT_FOUND');
  }
  return { case_id: caseId, status };
}

module.exports = {
  listConversations,
  createConversation,
  getConversationMessages,
  sendConversationMessage,
  listCases,
  createCase,
  getCase,
  listCaseMessages,
  sendCaseMessage,
  assignCase,
  resolveCase,
  updateCaseStatus,
};
