'use strict';

const express = require('express');
const attentionService = require('../../../services/antojados/attention.service');

const router = express.Router();

function payload(req) {
  return {
    ...req.body,
    ...req.query,
    actor_id: req.headers['x-user-id'] || req.body?.actor_id || null,
    instance_id: req.headers['x-instance-id'] || req.query.instance_id || req.body?.instance_id || null,
    operator_id: req.headers['x-operator-id'] || req.query.operator_id || req.body?.operator_id || req.body?.operatorId || null,
  };
}

router.get('/attention/conversations', async (req, res, next) => {
  try { res.json(await attentionService.listConversations(payload(req))); } catch (err) { next(err); }
});

router.post('/attention/conversations', async (req, res, next) => {
  try { res.status(201).json(await attentionService.createConversation(payload(req))); } catch (err) { next(err); }
});

router.get('/attention/conversations/:conversationId/messages', async (req, res, next) => {
  try { res.json(await attentionService.getConversationMessages(req.params.conversationId, payload(req))); } catch (err) { next(err); }
});

router.post('/attention/conversations/:conversationId/messages', async (req, res, next) => {
  try { res.status(201).json(await attentionService.sendConversationMessage(req.params.conversationId, payload(req))); } catch (err) { next(err); }
});

router.get('/attention/cases', async (req, res, next) => {
  try { res.json(await attentionService.listCases(payload(req))); } catch (err) { next(err); }
});

router.post('/attention/cases', async (req, res, next) => {
  try { res.status(201).json(await attentionService.createCase(payload(req))); } catch (err) { next(err); }
});

router.get('/attention/cases/:caseId', async (req, res, next) => {
  try {
    const result = await attentionService.getCase(req.params.caseId, payload(req));
    if (!result) return res.status(404).json({ error: 'not_found' });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/attention/cases/:caseId/messages', async (req, res, next) => {
  try { res.json(await attentionService.listCaseMessages(req.params.caseId, payload(req))); } catch (err) { next(err); }
});

router.post('/attention/cases/:caseId/messages', async (req, res, next) => {
  try { res.status(201).json(await attentionService.sendCaseMessage(req.params.caseId, payload(req))); } catch (err) { next(err); }
});

router.post('/attention/cases/:caseId/assignments', async (req, res, next) => {
  try { res.json(await attentionService.assignCase(req.params.caseId, payload(req))); } catch (err) { next(err); }
});

router.post('/attention/cases/:caseId/status', async (req, res, next) => {
  try { res.json(await attentionService.updateCaseStatus(req.params.caseId, payload(req))); } catch (err) { next(err); }
});

router.post('/attention/cases/:caseId/report-content', async (req, res, next) => {
  try {
    const ctx = payload(req);
    const message = await attentionService.sendCaseMessage(req.params.caseId, {
      ...ctx,
      message_type: 'report',
      message_text: ctx.message_text || ctx.content || ctx.description || 'Reporte de contenido',
      metadata_json: {
        target_content_id: ctx.target_content_id || null,
        target_channel: ctx.target_channel || null,
        reason: ctx.reason || null,
        details: ctx.details || null,
      },
    });
    res.json({ ok: true, case_id: req.params.caseId, message_id: message.message_id, routed: 'attention/case' });
  } catch (err) { next(err); }
});

router.post('/attention/chatbot/respond', async (req, res, next) => {
  try { res.json({ ok: true, reply: 'Chatbot no configurado aún', echo: payload(req) }); } catch (err) { next(err); }
});

router.post('/attention/chatbot/escalate', async (req, res, next) => {
  try { res.json({ ok: true, escalated: true, echo: payload(req) }); } catch (err) { next(err); }
});

module.exports = router;
