'use strict';
/**
 * CONTRATO: AREA-FIN-COBRO-001
 * SOLUCIÓN: ANTOJADOS API (Gateway) | PROVIDER ADAPTER
 * CAPA: PROVIDER ADAPTER
 * RESPONSABILIDAD: Adaptador Mercado Pago. Usa process.env.MP_ACCESS_TOKEN y
 *                  process.env.MP_PUBLIC_KEY (viven en /opt/.env del servidor,
 *                  NUNCA en repo, front, logs ni respuesta HTTP).
 * CONSUMO: https://api.mercadopago.com/checkout/preferences, /v1/payments
 * SEGURIDAD: Token y public key solo backend. No se exponen al cliente.
 * GOBIERNO: CONTRATO_SEGUIMIENTO_INTERACCIONES.md 0.0-0.5 + CONTRATO_AREA_COBRO.
 * ESTADO: CODIGO PREPARADO
 */

const MP_BASE = 'https://api.mercadopago.com';

function required(name) {
  const value = process.env[name];
  if (!value) {
    const err = new Error(`${name}_missing`);
    err.code = `${name}_missing`;
    err.status = 503;
    throw err;
  }
  return value;
}

function getEnv() { return process.env.MERCADOPAGO_ENV || 'test'; }

function getToken() { return required('MERCADOPAGO_ACCESS_TOKEN'); }

function getPublicKey() { return process.env.MERCADOPAGO_PUBLIC_KEY || null; }

function getWebhookSecret() { return process.env.MERCADOPAGO_WEBHOOK_SECRET || null; }

async function request(method, path, body, extraHeaders = {}) {
  const token = getToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...extraHeaders,
  };
  if (headers['X-Idempotency-Key'] === undefined) delete headers['X-Idempotency-Key'];

  const response = await fetch(`${MP_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.message || `MercadoPago error ${response.status}`);
    err.status = response.status;
    err.code = data.error || 'MP_API_ERROR';
    err.details = data.cause || [];
    throw err;
  }
  return data;
}

/** Crea preferencia/checkout seguro (solo necesita access_token del servidor) */
async function createPreference({ amount, currency = 'MXN', description, external_reference, notification_url }) {
  const body = {
    items: [{ title: description || 'Cargo AntojadosMx', quantity: 1, unit_price: Number(amount), currency_id: currency }],
    external_reference,
    back_urls: {
      success: 'https://antojadosmx.mx',
      failure: 'https://antojadosmx.mx',
      pending: 'https://antojadosmx.mx',
    },
    auto_return: 'approved',
  };
  if (notification_url) body.notification_url = notification_url;
  return request('POST', '/checkout/preferences', body);
}

/** Consulta estado de un pago */
async function getPayment(paymentId) {
  return request('GET', `/v1/payments/${paymentId}`);
}

module.exports = { createPreference, getPayment, getPublicKey, getWebhookSecret, getEnv, MP_BASE };
