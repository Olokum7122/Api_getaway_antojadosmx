'use strict';
/**
 * ════════════════════════════════════════════════════════════════
 * CONTRATO: AREA-FIN-COBRO-001
 * SOLUCIÓN: ANTOJADOS API (Gateway)
 * CAPA: SERVICE (Provider Adapter → SQL → ATLX_ANTOJADOS_APP)
 * RESPONSABILIDAD: Persistir facturas, metodos de pago, intentos de
 *                  cobro, cargos periodicos y eventos webhook del Area
 *                  de Cobro y Mercado Pago en dbo.biz_payment_*.
 * CONSUMO: gt_antojadosmx_finanzas_cobros.biz_payment_invoices, gt_antojadosmx_finanzas_cobros.biz_payment_methods,
 *          gt_antojadosmx_finanzas_cobros.biz_payment_intents, gt_antojadosmx_finanzas_cobros.biz_subscription_charges,
 *          gt_antojadosmx_finanzas_cobros.biz_payment_events
 * INSTANCIA/AUTH: instance_id validado por el mecanismo vigente.
 * SEGURIDAD: Sin secretos cliente, sin PAN/CVV, importe del servidor,
 *            webhook con idempotencia y procesamiento unico.
 * NO HACE: No redefine catalogo/card/detalle/expediente/contrato.
 * GOBIERNO: CONTRATO_SEGUIMIENTO_INTERACCIONES.md seccion 0.0, 0.1, 0.3, 0.5
 *           y CONTRATO_AREA_COBRO_MERCADO_PAGO.md
 * ESTADO: SQL APLICADO; CODIGO PREPARADO (requiere E2E con sandbox MP)
 * ════════════════════════════════════════════════════════════════
 */

const { getPool, sql } = require('../../db');
const mp = require('./mercadopago-adapter');

function pool() {
  return getPool('antojados');
}

function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function text(value) {
  return String(value || '').trim();
}

function httpError(message, status = 400, code = 'PAYMENTS_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isOperator(payload) {
  return Boolean(text(payload?.operator_id));
}

function requireInstanceId(payload, allowOperatorGlobal = false) {
  const instanceId = text(payload?.instance_id);
  if (!instanceId && !(allowOperatorGlobal && isOperator(payload))) {
    throw httpError('instance_id es requerido', 400, 'INSTANCE_ID_REQUIRED');
  }
  return instanceId;
}

// ─── Facturas (invoices) ─────────────────────────────────────────────

async function listCollections() {
  const result = await pool().request().query(`
    SELECT i.instance_id, i.cuenta_id, i.status,
           t.business_name, own.username AS owner_username,
           COUNT(*) AS pending_count, MIN(f.due_at) AS next_due_at
    FROM gt_antojadosmx_finanzas_cobros.biz_payment_invoices f
    JOIN antojados_core.sys_instancia i
      ON i.instance_id = f.instance_id AND i.instance_type = N'sponsor'
    LEFT JOIN antojados_core.biz_tenants t ON t.id = i.tenant_id
    LEFT JOIN antojados_core.auth_identities own ON own.user_id = i.cuenta_id
    WHERE f.status IN (N'pending', N'processing', N'overdue')
    GROUP BY i.instance_id, i.cuenta_id, i.status, t.business_name, own.username
    ORDER BY MIN(f.due_at), i.instance_id
  `);
  return result.recordset;
}

async function listInvoices(payload) {
  const instanceId = requireInstanceId(payload, true);
  const req = pool().request();
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  const q = `
    SELECT invoice_id, instance_id, requester_account_id, service_order_document_id,
           catalog_item_id, instance_card_id, instance_item_detail_id, invoice_number,
           concept, subtotal, tax_amount, total_amount, currency, status,
           due_at, paid_at, cancelled_at, created_at, updated_at
    FROM gt_antojadosmx_finanzas_cobros.biz_payment_invoices
    WHERE 1=1 ${instanceId ? 'AND instance_id = @inst' : ''}
    ORDER BY created_at DESC
  `;
  const result = await req.query(q);
  return result.recordset;
}

async function getInvoice(invoiceId, payload = {}) {
  const instanceId = requireInstanceId(payload, true);
  const req = pool().request()
    .input('id', sql.NVarChar(128), invoiceId);
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  const result = await req.query(`SELECT * FROM gt_antojadosmx_finanzas_cobros.biz_payment_invoices WHERE invoice_id = @id ${instanceId ? 'AND instance_id = @inst' : ''}`);
  return result.recordset[0] || null;
}

async function markInvoicePaidForTest(invoiceId, payload = {}) {
  const instanceId = requireInstanceId(payload);
  if (!text(invoiceId)) throw httpError('invoice_id es requerido', 400, 'INVOICE_ID_REQUIRED');
  try {
    const result = await pool().request()
      .input('invoice_id', sql.NVarChar(128), invoiceId)
      .input('instance_id', sql.NVarChar(128), instanceId)
      .execute('gt_antojadosmx_finanzas_cobros.usp_invoice_paid_test');
    return result.recordset[0];
  } catch (error) {
    if (Number(error.number) === 53601) throw httpError('Factura no encontrada para la cuenta.', 404, 'INVOICE_NOT_FOUND');
    if (Number(error.number) === 53602) throw httpError('La factura no está pendiente de pago.', 409, 'INVOICE_NOT_PAYABLE');
    throw error;
  }
}

async function createInvoice(payload) {
  const instanceId = requireInstanceId(payload);
  const invoiceId = payload.invoice_id || uid('INV');
  const invoiceNumber = payload.invoice_number || `INV-${Date.now()}`;
  const totalOverride = payload.total_amount ?? (payload.subtotal || 0) + (payload.tax_amount || 0);
  await pool().request()
    .input('invoiceId', sql.NVarChar(128), invoiceId)
    .input('instanceId', sql.NVarChar(128), instanceId || text(payload.instance_id))
    .input('requester', sql.NVarChar(128), payload.requester_account_id || payload.actor_id || '')
    .input('serviceOrderDocumentId', sql.NVarChar(128), payload.service_order_document_id || null)
    .input('catalogItemId', sql.NVarChar(128), payload.catalog_item_id || null)
    .input('instanceCardId', sql.NVarChar(128), payload.instance_card_id || null)
    .input('instanceItemDetailId', sql.NVarChar(128), payload.instance_item_detail_id || null)
    .input('invoiceNumber', sql.NVarChar(40), invoiceNumber)
    .input('concept', sql.NVarChar(500), payload.concept || 'Cargo de suscripción')
    .input('subtotal', sql.Decimal(18, 2), payload.subtotal || 0)
    .input('taxAmount', sql.Decimal(18, 2), payload.tax_amount || 0)
    .input('totalAmount', sql.Decimal(18, 2), totalOverride)
    .input('currency', sql.NVarChar(5), payload.currency || 'MXN')
    .input('dueAt', sql.DateTime2, payload.due_at || null)
    .query(`
      INSERT INTO gt_antojadosmx_finanzas_cobros.biz_payment_invoices
        (invoice_id, instance_id, requester_account_id, service_order_document_id,
         catalog_item_id, instance_card_id, instance_item_detail_id, invoice_number,
         concept, subtotal, tax_amount, total_amount, currency, status, due_at)
      VALUES
        (@invoiceId, @instanceId, @requester, @serviceOrderDocumentId,
         @catalogItemId, @instanceCardId, @instanceItemDetailId, @invoiceNumber,
         @concept, @subtotal, @taxAmount, @totalAmount, @currency, 'pending', @dueAt)
    `);
  return { invoice_id: invoiceId, invoice_number: invoiceNumber, status: 'pending' };
}

// ─── Métodos de pago ─────────────────────────────────────────────────

async function listMethods(payload) {
  const instanceId = requireInstanceId(payload, true);
  const req = pool().request();
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  const q = `
    SELECT method_id, instance_id, provider, provider_customer_id, provider_method_id,
           payment_method_type, card_last4, card_brand, expiration_month, expiration_year,
           is_default, status, created_at, updated_at
    FROM gt_antojadosmx_finanzas_cobros.biz_payment_methods
    WHERE 1=1 ${instanceId ? 'AND instance_id = @inst' : ''}
    ORDER BY is_default DESC, created_at DESC
  `;
  const result = await req.query(q);
  return result.recordset;
}

async function createMethod(payload) {
  const instanceId = requireInstanceId(payload);
  const methodId = uid('MET');
  await pool().request()
    .input('methodId', sql.NVarChar(128), methodId)
    .input('instanceId', sql.NVarChar(128), instanceId || text(payload.instance_id))
    .input('provider', sql.NVarChar(30), payload.provider || 'mercadopago')
    .input('providerCustomerId', sql.NVarChar(128), payload.provider_customer_id || null)
    .input('providerMethodId', sql.NVarChar(255), payload.provider_method_id || null)
    .input('paymentMethodType', sql.NVarChar(30), payload.payment_method_type || 'card')
    .input('cardLast4', sql.NVarChar(4), payload.card_last4 || null)
    .input('cardBrand', sql.NVarChar(30), payload.card_brand || null)
    .input('expMonth', sql.TinyInt, payload.expiration_month || null)
    .input('expYear', sql.SmallInt, payload.expiration_year || null)
    .input('isDefault', sql.Bit, payload.is_default || false)
    .query(`
      INSERT INTO gt_antojadosmx_finanzas_cobros.biz_payment_methods
        (method_id, instance_id, provider, provider_customer_id, provider_method_id,
         payment_method_type, card_last4, card_brand, expiration_month, expiration_year,
         is_default, status)
      VALUES
        (@methodId, @instanceId, @provider, @providerCustomerId, @providerMethodId,
         @paymentMethodType, @cardLast4, @cardBrand, @expMonth, @expYear,
         @isDefault, 'active')
    `);
  return { method_id: methodId, status: 'active' };
}

// ─── Intentos de pago ────────────────────────────────────────────────

async function listIntents(payload) {
  const instanceId = requireInstanceId(payload, true);
  const req = pool().request();
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  const q = `
    SELECT payment_intent_id, invoice_id, instance_id, method_id, provider,
           provider_preference_id, provider_payment_id, payment_method_type,
           idempotency_key, amount, currency, status, checkout_url, external_reference,
           expires_at, approved_at, created_at, updated_at
    FROM gt_antojadosmx_finanzas_cobros.biz_payment_intents
    WHERE 1=1 ${instanceId ? 'AND instance_id = @inst' : ''}
    ORDER BY created_at DESC
  `;
  const result = await req.query(q);
  return result.recordset;
}

async function createIntent(payload) {
  const instanceId = requireInstanceId(payload);
  const invoiceId = text(payload.invoice_id);
  if (!invoiceId) throw httpError('invoice_id es requerido', 400, 'INVOICE_ID_REQUIRED');

  const invoiceResult = await pool().request()
    .input('invoiceId', sql.NVarChar(128), invoiceId)
    .input('instanceId', sql.NVarChar(128), instanceId)
    .query(`
      SELECT TOP 1 invoice_id, instance_id, invoice_number, concept, total_amount, currency, status
      FROM gt_antojadosmx_finanzas_cobros.biz_payment_invoices
      WHERE invoice_id = @invoiceId AND instance_id = @instanceId
    `);
  const invoice = invoiceResult.recordset[0];
  if (!invoice) throw httpError('Factura no encontrada para la instancia', 404, 'INVOICE_NOT_FOUND');
  if (!['pending', 'overdue', 'processing'].includes(String(invoice.status || '').toLowerCase())) {
    throw httpError('La factura no esta disponible para pago', 409, 'INVOICE_NOT_PAYABLE');
  }

  const existingIntent = await pool().request()
    .input('invoiceId', sql.NVarChar(128), invoiceId)
    .input('instanceId', sql.NVarChar(128), instanceId)
    .query(`
      SELECT TOP 1 payment_intent_id, invoice_id, instance_id, amount, currency, status,
             checkout_url, external_reference, expires_at, created_at
      FROM gt_antojadosmx_finanzas_cobros.biz_payment_intents
      WHERE invoice_id = @invoiceId
        AND instance_id = @instanceId
        AND status IN (N'pending', N'in_process')
        AND (expires_at IS NULL OR expires_at > SYSUTCDATETIME())
      ORDER BY created_at DESC
    `);
  if (existingIntent.recordset[0]) return existingIntent.recordset[0];

  const intentId = uid('INT');
  const idempotencyKey = payload.idempotency_key || `${payload.invoice_id}-${Date.now()}`;
  const now = new Date();
  const expiresAt = payload.expires_at || new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24h

  // Generar preferencia MP real solo si provider=mercadopago y no viene checkout_url externo.
  // external_reference = intentId (identificador local inequívoco). Token vive en servidor (process.env.MP_ACCESS_TOKEN).
  const provider = isOperator(payload) ? (payload.provider || 'mercadopago') : 'mercadopago';
  let checkoutUrl = isOperator(payload) ? (payload.checkout_url || null) : null;
  let providerPreferenceId = isOperator(payload) ? (payload.provider_preference_id || null) : null;
  if (!checkoutUrl && provider === 'mercadopago') {
    try {
      const pref = await mp.createPreference({
        amount: invoice.total_amount || 0,
        currency: invoice.currency || 'MXN',
        description: invoice.concept || 'Cargo AntojadosMx',
        external_reference: intentId,
        notification_url: 'https://api.antojadosmx.mx/api/v1/antojados/payments/webhooks/mercadopago',
      });
      checkoutUrl = pref.init_point || pref.sandbox_init_point || null;
      providerPreferenceId = pref.id || null;
    } catch (mpErr) {
      console.error('[payments] MP createPreference fallo:', mpErr.code || mpErr.message);
      throw mpErr;
    }
  }

  await pool().request()
    .input('intentId', sql.NVarChar(128), intentId)
    .input('invoiceId', sql.NVarChar(128), invoice.invoice_id)
    .input('instanceId', sql.NVarChar(128), invoice.instance_id)
    .input('methodId', sql.NVarChar(128), payload.method_id || null)
    .input('provider', sql.NVarChar(30), provider)
    .input('providerPreferenceId', sql.NVarChar(128), providerPreferenceId)
    .input('paymentMethodType', sql.NVarChar(30), payload.payment_method_type || 'card')
    .input('idempotencyKey', sql.NVarChar(128), idempotencyKey)
    .input('amount', sql.Decimal(18, 2), invoice.total_amount || 0)
    .input('currency', sql.NVarChar(5), invoice.currency || 'MXN')
    .input('checkoutUrl', sql.NVarChar(1000), checkoutUrl)
    .input('externalReference', sql.NVarChar(128), payload.external_reference || intentId)
    .input('expiresAt', sql.DateTime2, expiresAt)
    .query(`
      INSERT INTO gt_antojadosmx_finanzas_cobros.biz_payment_intents
        (payment_intent_id, invoice_id, instance_id, method_id, provider,
         provider_preference_id, payment_method_type, idempotency_key,
         amount, currency, status, checkout_url, external_reference, expires_at)
      VALUES
        (@intentId, @invoiceId, @instanceId, @methodId, @provider,
         @providerPreferenceId, @paymentMethodType, @idempotencyKey,
         @amount, @currency, 'pending', @checkoutUrl, @externalReference, @expiresAt)
    `);

  // Marcar factura como processing
  await pool().request()
    .input('invoiceId', sql.NVarChar(128), invoice.invoice_id)
    .input('instanceId', sql.NVarChar(128), invoice.instance_id)
    .query(`UPDATE gt_antojadosmx_finanzas_cobros.biz_payment_invoices SET status='processing', updated_at=SYSUTCDATETIME() WHERE invoice_id=@invoiceId AND instance_id=@instanceId`);

  return {
    payment_intent_id: intentId,
    status: 'pending',
    checkout_url: checkoutUrl,
    external_reference: intentId,
    expires_at: expiresAt.toISOString(),
  };
}

async function getIntent(intentId, payload = {}) {
  const instanceId = requireInstanceId(payload, true);
  const req = pool().request()
    .input('id', sql.NVarChar(128), intentId);
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  const result = await req.query(`SELECT * FROM gt_antojadosmx_finanzas_cobros.biz_payment_intents WHERE payment_intent_id = @id ${instanceId ? 'AND instance_id = @inst' : ''}`);
  return result.recordset[0] || null;
}

async function cancelIntent(intentId, payload) {
  const instanceId = requireInstanceId(payload);
  const req = pool().request()
    .input('id', sql.NVarChar(128), intentId);
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  await req.query(`UPDATE gt_antojadosmx_finanzas_cobros.biz_payment_intents SET status='cancelled', updated_at=SYSUTCDATETIME() WHERE payment_intent_id=@id ${instanceId ? 'AND instance_id=@inst' : ''}`);
  return { payment_intent_id: intentId, status: 'cancelled' };
}

async function refundIntent(intentId, payload) {
  const instanceId = requireInstanceId(payload);
  const updateIntentReq = pool().request()
    .input('id', sql.NVarChar(128), intentId)
    .input('approvedAt', sql.DateTime2, new Date());
  if (instanceId) updateIntentReq.input('inst', sql.NVarChar(128), instanceId);
  await updateIntentReq.query(`UPDATE gt_antojadosmx_finanzas_cobros.biz_payment_intents SET status='refunded', approved_at=@approvedAt, updated_at=SYSUTCDATETIME() WHERE payment_intent_id=@id ${instanceId ? 'AND instance_id=@inst' : ''}`);
  const updateInvoiceReq = pool().request()
    .input('intentId', sql.NVarChar(128), intentId);
  if (instanceId) updateInvoiceReq.input('inst', sql.NVarChar(128), instanceId);
  await updateInvoiceReq.query(`
      UPDATE inv SET inv.status='refunded', inv.updated_at=SYSUTCDATETIME()
      FROM gt_antojadosmx_finanzas_cobros.biz_payment_invoices inv
      INNER JOIN gt_antojadosmx_finanzas_cobros.biz_payment_intents pi ON pi.invoice_id = inv.invoice_id
      WHERE pi.payment_intent_id = @intentId ${instanceId ? 'AND pi.instance_id=@inst AND inv.instance_id=@inst' : ''}
    `);
  return { payment_intent_id: intentId, status: 'refunded' };
}

// ─── Cargos periódicos ───────────────────────────────────────────────

async function listCharges(payload) {
  const instanceId = requireInstanceId(payload, true);
  const req = pool().request();
  if (instanceId) req.input('inst', sql.NVarChar(128), instanceId);
  const q = `
    SELECT charge_id, invoice_id, payment_intent_id, instance_id, catalog_item_id,
           instance_card_id, instance_item_detail_id, period_start, period_end,
           amount, currency, billing_period, status, created_at, updated_at
    FROM gt_antojadosmx_finanzas_cobros.biz_subscription_charges
    WHERE 1=1 ${instanceId ? 'AND instance_id = @inst' : ''}
    ORDER BY period_start DESC
  `;
  const result = await req.query(q);
  return result.recordset;
}

// ─── Webhooks (eventos) ──────────────────────────────────────────────

async function registerWebhook(payload) {
  const providerEventId = payload.id || payload.data?.id || payload.provider_event_id || uid('EVT');
  const eventId = uid('EVT');
  const provider = payload.provider || 'mercadopago';
  const eventType = payload.type || payload.action || 'payment.updated';

  // Idempotencia: si ya existe un evento con este provider+event_id, no duplicar
  const existing = await pool().request()
    .input('provider', sql.NVarChar(30), provider)
    .input('providerEventId', sql.NVarChar(128), providerEventId)
    .query(`SELECT event_id FROM gt_antojadosmx_finanzas_cobros.biz_payment_events WHERE provider=@provider AND provider_event_id=@providerEventId`);
  if (existing.recordset.length > 0) {
    return { ok: true, ignored: true, event_id: existing.recordset[0].event_id };
  }

  await pool().request()
    .input('eventId', sql.NVarChar(128), eventId)
    .input('provider', sql.NVarChar(30), provider)
    .input('providerEventId', sql.NVarChar(128), providerEventId)
    .input('eventType', sql.NVarChar(80), String(eventType).slice(0, 80))
    .input('payloadJson', sql.NVarChar(sql.MAX), JSON.stringify(payload))
    .input('instanceId', sql.NVarChar(128), payload.instance_id || null)
    .input('intentId', sql.NVarChar(128), payload.payment_intent_id || null)
    .query(`
      INSERT INTO gt_antojadosmx_finanzas_cobros.biz_payment_events
        (event_id, payment_intent_id, instance_id, provider, provider_event_id, event_type, payload_json, processing_status)
      VALUES
        (@eventId, @intentId, @instanceId, @provider, @providerEventId, @eventType, @payloadJson, 'pending')
    `);
  return { ok: true, event_id: eventId };
}

module.exports = {
  listCollections,
  listInvoices,
  getInvoice,
  markInvoicePaidForTest,
  createInvoice,
  listMethods,
  createMethod,
  listIntents,
  createIntent,
  getIntent,
  cancelIntent,
  refundIntent,
  listCharges,
  registerWebhook,
};
