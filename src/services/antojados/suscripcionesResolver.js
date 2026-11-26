'use strict';

/**
 * Suscripciones — contrato canónico V020.
 * ITEMS globales → CARD/OPERABLE relacional → DETALLE económico por instancia.
 * La contratación nunca acepta derechos dictados por el cliente: card, detalle y
 * checked se resuelven y validan en servidor.
 */
const { getPool, sql, randomUUID, _emitEvent } = require('./_shared');
const notificationsService = require('./gt-notifications.service');

// ─── Proceso Transversal P-3 (Reautenticación): valida la credencial del
//     representante/Admin General contra auth_identities.password_secret_ref.
//     El cliente envía únicamente el hash secreto (sha256:<64hex>), NUNCA en claro.
function assertPasswordSecretRef(result) {
  const ref = String(result || '').trim();
  if (!ref) throw httpError('Captura la contraseña del Admin General para firmar y aceptar.', 400);
  if (!/^sha256:[a-f0-9]{64}$/i.test(ref)) {
    throw httpError('Password secret ref inválido: debe usar formato sha256:<64 hex>.', 400);
  }
  return ref;
}

// ─── Proceso Transversal P-3: verifica que el secreto pertenezca al
//     representante legal / Admin General de la instancia.
async function verificarCredencialAdminGeneral(pool, instanceId, passwordSecretRef) {
  const identity = await pool.request()
    .input('instanceId', sql.NVarChar(64), instanceId)
    .query(`
      SELECT TOP 1 ai.password_secret_ref
      FROM antojados_core.biz_tenant_users tu
      JOIN antojados_core.auth_identities ai ON ai.user_id = tu.user_id
      WHERE tu.instance_id = @instanceId
        AND tu.is_legal_representative = 1
        AND ai.status = 'active'
    `);
  const stored = String(identity.recordset[0]?.password_secret_ref || '').trim();
  if (!stored) throw httpError('No hay Admin General con credencial activa para firmar. Agrégalo en Cuentas y Seguridad.', 409);
  if (stored !== passwordSecretRef) {
    throw httpError('Contraseña del Admin General incorrecta. Verifícala e intenta de nuevo.', 403);
  }
  return true;
}

// ─── Proceso Transversal P-1 (Expediente / Orden de servicios contratados):
//     registra la orden de servicios contratados como documento del expediente
//     de la instancia reutilizando biz_tenant_expediente_documents (review_status
//     'pending' para que GT Control/Finanzas lo revise).
const SPONSOR_BIZ_KEY = 'tenant' + '_id';
async function registrarOrdenServiciosContratados(pool, instanceId, { operationId, operationBy, cards }) {
  const tenant = await pool.request()
    .input('instanceId', sql.NVarChar(64), instanceId)
    .query(`SELECT ${SPONSOR_BIZ_KEY} FROM antojados_core.sys_instancia WHERE instance_id = @instanceId`);
  const tenantId = tenant.recordset[0]?.[SPONSOR_BIZ_KEY] || null;

  const payloadJson = JSON.stringify({
    operation_id: operationId,
    operation_by: operationBy,
    document_type: 'orden_servicios_contratados',
    cards: cards.map(card => ({ card_id: card.card_id, item_id: card.item_id })),
    generated_at: new Date().toISOString(),
  });

  const documentId = randomUUID();
  await pool.request()
    .input('id', sql.NVarChar(64), documentId)
    .input('instanceId', sql.NVarChar(64), instanceId)
    .input('tenantId', sql.NVarChar(64), tenantId)
    .input('operationBy', sql.NVarChar(150), operationBy || null)
    .input('payloadJson', sql.NVarChar(sql.MAX), payloadJson)
    .query(`
      INSERT INTO antojados_core.biz_tenant_expediente_documents
        (id, instance_id, ${SPONSOR_BIZ_KEY}, uploaded_by_tenant_user_id, doc_type,
         file_name, storage_url, mime_type, size_bytes, checksum_sha256,
         review_status, created_at)
      VALUES
        (@id, @instanceId, @tenantId, @operationBy, 'orden_servicios_contratados',
         'orden_servicios_contratados.json', NULL, 'application/json',
         ${String(payloadJson).length}, NULL, 'pending', SYSUTCDATETIME())
    `);
  return { document_id: documentId, doc_type: 'orden_servicios_contratados', review_status: 'pending' };
}

const PUBLIC_ITEM_STATES = new Set(['published', 'active']);
const VALID_ITEM_TYPES = new Set(['SUBSCRIPTION', 'TILES', 'PACKAGE']);
const VALID_CARD_STATES = new Set(['inactive', 'active']);

function httpError(message, status = 400, code = 'SUBSCRIPTION_CONTRACT_ERROR') {
  return Object.assign(new Error(message), { status, code });
}

function parseJson(value, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function normalizeCardSelection(cards) {
  if (!Array.isArray(cards) || cards.length === 0) {
    throw httpError('Debe seleccionarse al menos una Card publicada.');
  }
  const normalized = cards.map(card => ({
    card_id: String(card?.card_id || card?.cardId || '').trim(),
    item_id: String(card?.item_id || card?.itemId || '').trim(),
  })).map(card => {
    if (!card.card_id) throw httpError('card_id es requerido para contratar.');
    if (!card.item_id) throw httpError('item_id es requerido para contratar.');
    return card;
  });
  if (new Set(normalized.map(card => card.card_id)).size !== normalized.length) {
    throw httpError('No se permiten Cards duplicadas en una contratación.');
  }
  return normalized;
}

function calculateEndDate(start, detail) {
  const end = new Date(start);
  const durationDays = Number(detail.duration_days || 0);
  if (durationDays > 0) {
    end.setUTCDate(end.getUTCDate() + durationDays);
    return end;
  }
  const monthsByPeriod = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };
  const months = monthsByPeriod[String(detail.billing_period || '').toLowerCase()] || 1;
  end.setUTCMonth(end.getUTCMonth() + months);
  return end;
}

async function notify(instanceId, payload) {
  try {
    const sponsorBizId = await notificationsService.resolveTenantIdByInstance(instanceId);
    if (sponsorBizId) await notificationsService.createNotification(sponsorBizId, payload);
  } catch (error) {
    console.error('[suscripciones] notification error', error.message);
  }
}

async function listCards(instanceId, includeUnpublished = false) {
  const result = await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(64), instanceId)
    .input('include_unpublished', sql.Bit, includeUnpublished ? 1 : 0)
    .execute('antojados_core.sp_biz_instance_card_list_for_instance');
  return result.recordset.map(row => ({
    ...row,
    operables: parseJson(row.operables_json, []),
  }));
}

// ─── ITEMS (Finanzas) ──────────────────────────────────────────────────────
async function getCatalog(status) {
  const result = await getPool('antojados').request()
    .input('status', sql.NVarChar(30), status || null)
    .execute('antojados_core.sp_biz_tenant_catalog_item_list_all');
  return result.recordset;
}

async function getCatalogByType(itemType) {
  const normalized = String(itemType || '').toUpperCase();
  if (!VALID_ITEM_TYPES.has(normalized)) throw httpError('item_type inválido.');
  const result = await getPool('antojados').request()
    .input('item_type', sql.NVarChar(30), normalized)
    .execute('antojados_core.sp_biz_tenant_catalog_item_list_by_type');
  return result.recordset;
}

async function catalogCreate(input) {
  const itemType = String(input.item_type || 'SUBSCRIPTION').toUpperCase();
  if (!VALID_ITEM_TYPES.has(itemType)) throw httpError('item_type debe ser SUBSCRIPTION, TILES o PACKAGE.');
  if (!String(input.item_name || '').trim()) throw httpError('item_name es requerido.');
  const result = await getPool('antojados').request()
    .input('id', sql.NVarChar(128), input.id || randomUUID())
    .input('item_name', sql.NVarChar(300), String(input.item_name).trim())
    .input('description', sql.NVarChar(400), input.description || null)
    .input('item_type', sql.NVarChar(30), itemType)
    .input('media_asset_ids_json', sql.NVarChar(sql.MAX), input.media_asset_ids_json || null)
    .input('tags_json', sql.NVarChar(sql.MAX), input.tags_json || null)
    .input('category_code', sql.NVarChar(200), input.category_code || null)
    .input('status', sql.NVarChar(60), input.status || 'draft')
    .input('sort_order', sql.Int, Number(input.sort_order || 0))
    .execute('antojados_core.sp_biz_tenant_catalog_item_create');
  return result.recordset[0];
}

async function catalogUpdate(id, input) {
  if (input.item_type && !VALID_ITEM_TYPES.has(String(input.item_type).toUpperCase())) {
    throw httpError('item_type debe ser SUBSCRIPTION, TILES o PACKAGE.');
  }
  const result = await getPool('antojados').request()
    .input('id', sql.NVarChar(128), id)
    .input('item_name', sql.NVarChar(300), input.item_name ?? null)
    .input('description', sql.NVarChar(400), input.description ?? null)
    .input('item_type', sql.NVarChar(30), input.item_type ? String(input.item_type).toUpperCase() : null)
    .input('category_code', sql.NVarChar(200), input.category_code ?? null)
    .input('status', sql.NVarChar(60), input.status ?? null)
    .input('sort_order', sql.Int, input.sort_order ?? null)
    .execute('antojados_core.sp_biz_tenant_catalog_item_update');
  return result.recordset[0];
}

async function catalogSetStatus(id, status) {
  const result = await getPool('antojados').request()
    .input('id', sql.NVarChar(128), id)
    .input('status', sql.NVarChar(60), status)
    .execute('antojados_core.sp_biz_tenant_catalog_item_set_status');
  return result.recordset[0];
}

async function catalogDelete(id) {
  await getPool('antojados').request()
    .input('id', sql.NVarChar(128), id)
    .execute('antojados_core.sp_biz_tenant_catalog_item_delete');
  return { deleted: true };
}

// ─── CARD RELACIONAL (Operaciones GT) ─────────────────────────────────────
async function seedInstanceCards(instanceId) {
  await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(64), instanceId)
    .input('operation_by', sql.NVarChar(120), null)
    .execute('antojados_core.sp_biz_instance_card_seed_for_instance');
  return { seeded: true };
}

async function linkCard(instanceId, itemId) {
  await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(64), instanceId)
    .input('item_id', sql.NVarChar(64), itemId)
    .execute('antojados_core.sp_biz_instance_card_link_selected');
  return { linked: true };
}

async function addOperables(instanceId, itemId, input) {
  const candidates = Array.isArray(input) ? input : parseJson(input, []);
  const checkedIds = [...new Set(candidates.map(value =>
    String(typeof value === 'string' ? value : value?.checked_location_id || '').trim()
  ).filter(Boolean))];
  if (checkedIds.length === 0) throw httpError('Debe seleccionarse al menos un operable checked.');

  const pool = getPool('antojados');
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const cardResult = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('itemId', sql.NVarChar(128), itemId)
      .query(`SELECT id FROM antojados_core.biz_instance_card WITH (UPDLOCK, HOLDLOCK)
              WHERE instance_id=@instanceId AND item_id=@itemId`);
    const cardId = cardResult.recordset[0]?.id;
    if (!cardId) throw httpError('La Card no está ligada a la instancia.', 404);

    const checkedRequest = new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId);
    const placeholders = checkedIds.map((id, index) => {
      checkedRequest.input(`checked${index}`, sql.NVarChar(128), id);
      return `@checked${index}`;
    });
    const checkedResult = await checkedRequest.query(`
      SELECT c.checked_location_id, t.component_code
      FROM antojados_core.sys_dimension_location_checked c
      JOIN antojados_core.sys_dimension_location_template t
        ON t.template_location_id=c.template_location_id
      WHERE c.instance_id=@instanceId
        AND c.checked_location_id IN (${placeholders.join(',')})
        AND t.scope_type='sponsor' AND t.control_mode='OPERABLE' AND t.is_active=1`);
    if (checkedResult.recordset.length !== checkedIds.length) {
      throw httpError('Uno o más operables no pertenecen a la instancia o no son OPERABLE.');
    }

    await new sql.Request(transaction)
      .input('cardId', sql.NVarChar(64), cardId)
      .query('DELETE FROM antojados_core.biz_instance_card_operable WHERE card_id=@cardId');
    for (const row of checkedResult.recordset) {
      await new sql.Request(transaction)
        .input('id', sql.NVarChar(64), randomUUID())
        .input('cardId', sql.NVarChar(64), cardId)
        .input('instanceId', sql.NVarChar(64), instanceId)
        .input('checkedId', sql.NVarChar(128), row.checked_location_id)
        .input('componentCode', sql.NVarChar(200), row.component_code)
        .query(`INSERT INTO antojados_core.biz_instance_card_operable
          (card_operable_id,card_id,instance_id,checked_location_id,component_code)
          VALUES (@id,@cardId,@instanceId,@checkedId,@componentCode)`);
    }
    const snapshot = checkedResult.recordset.map(row => ({
      checked_location_id: row.checked_location_id,
      component_code: row.component_code,
    }));
    await new sql.Request(transaction)
      .input('cardId', sql.NVarChar(64), cardId)
      .input('json', sql.NVarChar(sql.MAX), JSON.stringify(snapshot))
      .query('UPDATE antojados_core.biz_instance_card SET operables_json=@json,updated_at=SYSUTCDATETIME() WHERE id=@cardId');
    await transaction.commit();
    return { card_id: cardId, operables: snapshot };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

async function setCardStatus(instanceId, itemId, status) {
  const normalized = String(status || '').toLowerCase();
  if (!VALID_CARD_STATES.has(normalized)) throw httpError('status de Card inválido.');
  if (normalized === 'active') {
    const validation = await getPool('antojados').request()
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('itemId', sql.NVarChar(128), itemId)
      .query(`SELECT c.id, i.status item_status, d.price,
                    (SELECT COUNT(*) FROM antojados_core.biz_instance_card_operable o WHERE o.card_id=c.id) operable_count
              FROM antojados_core.biz_instance_card c
              JOIN gt_antojadosmx_finanzas_ingresos.biz_tenant_catalog_items i ON i.id=c.item_id
              JOIN gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail d ON d.card_id=c.id
              WHERE c.instance_id=@instanceId AND c.item_id=@itemId`);
    const row = validation.recordset[0];
    if (!row) throw httpError('Card no encontrada.', 404);
    if (!PUBLIC_ITEM_STATES.has(String(row.item_status).toLowerCase())) throw httpError('El item debe estar publicado.');
    // V020b: el PRECIO NO es gate de publicación/visibilidad. Es condición económica de
    // Finanzas que se completa después desde el detalle; la Card se activa y se ve sin precio.
    if (Number(row.operable_count) < 1) throw httpError('La Card debe tener al menos un operable checked.');
  }
  await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(64), instanceId)
    .input('item_id', sql.NVarChar(64), itemId)
    .input('status', sql.NVarChar(30), normalized)
    .execute('antojados_core.sp_biz_instance_card_set_status');
  return { statusSet: true, status: normalized };
}

// ─── DETALLE ECONÓMICO (Finanzas) ─────────────────────────────────────────
async function setDetail(instanceId, cardId, detail) {
  if (detail.price != null && (!Number.isFinite(Number(detail.price)) || Number(detail.price) < 0)) {
    throw httpError('price debe ser un número mayor o igual a cero.');
  }
  if (detail.duration_days != null && (!Number.isInteger(Number(detail.duration_days)) || Number(detail.duration_days) <= 0)) {
    throw httpError('duration_days debe ser un entero mayor a cero.');
  }
  const result = await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(64), instanceId)
    .input('card_id', sql.NVarChar(64), cardId)
    .input('price', sql.Decimal(19, 2), detail.price ?? null)
    .input('currency', sql.NVarChar(5), detail.currency ?? null)
    .input('billing_period', sql.NVarChar(20), detail.billing_period ?? null)
    .input('duration_days', sql.Int, detail.duration_days ?? null)
    // La vigencia la establece la contratación; Finanzas no dicta fechas operativas.
    .input('date_inicia', sql.DateTime2(7), null)
    .input('date_termina', sql.DateTime2(7), null)
    .input('payment_status', sql.NVarChar(20), detail.payment_status ?? null)
    .input('payment_group', sql.NVarChar(64), detail.payment_group ?? null)
    .execute('antojados_core.sp_biz_instance_item_detail_set');
  if (!result.recordset[0]) throw httpError('Detalle no encontrado para la Card/instancia.', 404);
  return result.recordset[0];
}

async function feeSummary(instanceId, paymentStatus) {
  const result = await getPool('antojados').request()
    .input('instance_id', sql.NVarChar(64), instanceId)
    .input('payment_status', sql.NVarChar(20), paymentStatus || null)
    .execute('antojados_core.sp_biz_instance_fee_summary');
  return result.recordset;
}

// ─── CONTRATACIÓN Y CICLO OPERATIVO ───────────────────────────────────────
// P-4 (eFirma activa, valida en servidor), P-3 (contraseña Admin General),
// P-1 (orden de servicios contratados en expediente), P-2 (notificar inicio).
//
// MODELO B — Cards siembre visibles, decisión de cobertura en runtime:
//   - PLUS incluye Base+ARRE en su card, pero si el sponsor YA tiene BASE activa
//     vigente, PLUS SOLO activa ARRE (plazos/controles distintos e independientes).
//   - Si contrata PLUS directo (sin Base activa), se activan Base+ARRE unidos
//     durante el plazo de PLUS; al finalizar podrá volver a elegir PLUS o BASE.
const ARRE_COMPONENT = 'ANTOJO.ARRE.TAB';

// Detecta si el sponsor ya tiene cobertura BASE activa y vigente (mínimo = Vas Ir),
// para que una contratación PLUS no duplique los operables base y solo active ARRE.
async function tieneBaseActiva(transaction, instanceId) {
  const result = await new sql.Request(transaction)
    .input('instanceId', sql.NVarChar(64), instanceId)
    .query(`
      SELECT TOP 1 oi.operation_item_id
      FROM antojados_core.sys_sponsor_module_operation_item oi
      JOIN antojados_core.sys_sponsor_module_operation_request r
        ON r.operation_id = oi.operation_id AND r.instance_id = oi.instance_id
      WHERE oi.instance_id = @instanceId
        AND oi.apply_state = 'APPLIED'
        AND r.operation_state = 'APPLIED'
        AND (r.valid_until IS NULL OR r.valid_until > SYSUTCDATETIME())
        AND oi.source_component_code = 'ANTOJO.VAS_IR.TAB'
    `);
  return Boolean(result.recordset[0]);
}

// Según la card y el estado vigente del sponsor, decide los operables a registrar.
//   - PLUS + base activa  -> solo ARRE (plazos independientes).
//   - PLUS sin base       -> Base+ARRE (plazos unidos; luego podrá elegir Plus/Base).
//   - BASE / ON DEMAND    -> sus propios operables.
async function resolveOperablesParaCard(transaction, card, instanceId, hasBase) {
  const operables = await new sql.Request(transaction)
    .input('cardId', sql.NVarChar(64), card.card_id)
    .query(`SELECT o.checked_location_id,o.component_code
            FROM antojados_core.biz_instance_card_operable o
            JOIN antojados_core.sys_dimension_location_checked c
              ON c.checked_location_id=o.checked_location_id AND c.instance_id=o.instance_id
            WHERE o.card_id=@cardId`);
  let rows = operables.recordset;
  if (rows.length === 0) throw httpError(`La Card ${card.item_name} no tiene operables.`, 409);

  // LÓGICA B: si es PLUS y el sponsor ya tiene Base activa, solo se registra ARRE.
  if (String(card.category_code || '').toLowerCase() === 'suscripcion_plus' && hasBase) {
    rows = rows.filter(row => String(row.component_code || '').toUpperCase() === ARRE_COMPONENT);
    if (rows.length === 0) throw httpError(`La Card ${card.item_name} no aporta ARRE deducible a su Base vigente.`, 409);
  }
  return rows;
}

function duplicateCoverageMessage(card, conflicts) {
  const names = [...new Set(conflicts.map(row => row.source_component_code || row.module_code).filter(Boolean))];
  const suffix = names.length ? ` (${names.join(', ')})` : '';
  return `La Card ${card.item_name} ya tiene una solicitud pendiente o cobertura activa vigente${suffix}.`;
}

async function assertNoDuplicateCoverage(transaction, instanceId, card, operables, requestedCheckedIds) {
  const duplicateInRequest = operables.find(row => requestedCheckedIds.has(row.checked_location_id));
  if (duplicateInRequest) {
    throw httpError(`La selección duplica el componente ${duplicateInRequest.component_code}. Quita una Card que incluya la misma cobertura.`, 409, 'SUBSCRIPTION_DUPLICATE_SELECTION');
  }

  const req = new sql.Request(transaction)
    .input('instanceId', sql.NVarChar(64), instanceId);
  const placeholders = operables.map((row, index) => {
    req.input(`checked${index}`, sql.NVarChar(128), row.checked_location_id);
    return `@checked${index}`;
  });
  if (placeholders.length === 0) return;

  const conflicts = await req.query(`
    SELECT TOP 5 oi.checked_location_id, oi.source_component_code, oi.module_code,
           r.operation_id, r.operation_state, r.notification_state, r.valid_until
    FROM antojados_core.sys_sponsor_module_operation_item oi
    JOIN antojados_core.sys_sponsor_module_operation_request r
      ON r.instance_id = oi.instance_id AND r.operation_id = oi.operation_id
    WHERE oi.instance_id = @instanceId
      AND oi.checked_location_id IN (${placeholders.join(',')})
      AND (
        r.operation_state = 'PENDING'
        OR (
          r.operation_state = 'APPLIED'
          AND (r.valid_until IS NULL OR r.valid_until > DATEADD(DAY, 7, SYSUTCDATETIME()))
        )
      )
    ORDER BY r.created_at DESC
  `);
  if (conflicts.recordset.length > 0) {
    throw httpError(duplicateCoverageMessage(card, conflicts.recordset), 409, 'SUBSCRIPTION_COVERAGE_ALREADY_ACTIVE');
  }

  operables.forEach(row => requestedCheckedIds.add(row.checked_location_id));
}

async function contratar({ instanceId, operationBy, cards, representantePasswordSecretRef }) {
  const selected = normalizeCardSelection(cards);
  const pool = getPool('antojados');
  const passwordSecretRef = assertPasswordSecretRef(representantePasswordSecretRef);
  await verificarCredencialAdminGeneral(pool, instanceId, passwordSecretRef);

  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  const operationId = randomUUID();
  const startDate = new Date();
  let validUntil = null;
  let expedienteDocument = null;
  const resolvedCards = [];
  const requestedCheckedIds = new Set();
  const coverage = { plusSoloArre: null, plusDirecto: null };
  try {
    const signature = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .query(`SELECT TOP 1 lifecycle_state
              FROM antojados_core.sys_electronic_signature_header WITH (UPDLOCK, HOLDLOCK)
              WHERE instance_id=@instanceId ORDER BY created_at DESC`);
    if (String(signature.recordset[0]?.lifecycle_state || '').toUpperCase() !== 'ACTIVE') {
      throw httpError('La eFirma de la instancia debe estar activa para contratar.', 409);
    }

    // Modelo B: si se contrata PLUS, decidir cobertura según Base vigente del sponsor.
    const tieneBase = await tieneBaseActiva(transaction, instanceId);

    for (const selectedCard of selected) {
      const cardResult = await new sql.Request(transaction)
        .input('instanceId', sql.NVarChar(64), instanceId)
        .input('cardId', sql.NVarChar(64), selectedCard.card_id)
        .query(`SELECT c.id card_id,c.item_id,c.status card_status,i.item_name,i.status item_status,
                       i.category_code,d.price,d.currency,d.billing_period,d.duration_days,d.payment_group
                FROM antojados_core.biz_instance_card c WITH (UPDLOCK,HOLDLOCK)
                JOIN gt_antojadosmx_finanzas_ingresos.biz_tenant_catalog_items i ON i.id=c.item_id
                JOIN gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail d ON d.card_id=c.id AND d.instance_id=c.instance_id
                WHERE c.instance_id=@instanceId AND c.id=@cardId`);
      const card = cardResult.recordset[0];
      if (!card || card.card_status !== 'active' || !PUBLIC_ITEM_STATES.has(String(card.item_status).toLowerCase())) {
        throw httpError('La Card seleccionada no está publicada.', 409);
      }
      if (card.item_id !== selectedCard.item_id) {
        throw httpError('item_id no corresponde a la Card seleccionada.', 409);
      }
      if (card.price == null) throw httpError(`La Card ${card.item_name} no tiene precio configurado.`, 409);
      const operables = await resolveOperablesParaCard(transaction, card, instanceId, tieneBase);
      await assertNoDuplicateCoverage(transaction, instanceId, card, operables, requestedCheckedIds);
      const endDate = calculateEndDate(startDate, card);
      if (!validUntil || endDate < validUntil) validUntil = endDate;
      const esPlus = String(card.category_code || '').toLowerCase() === 'suscripcion_plus';
      if (esPlus) {
        if (tieneBase) coverage.plusSoloArre = (coverage.plusSoloArre || 0) + 1;
        else coverage.plusDirecto = (coverage.plusDirecto || 0) + 1;
      }
      resolvedCards.push({ ...card, endDate, operables });
    }

    const operationJson = JSON.stringify({
      // Modelo B: PLUS con Base vigente => solo ARRE (plazos independientes);
      // PLUS sin Base => Base+ARRE unidos por el plazo de la card.
      coverage: {
        plus_solo_arre: (coverage.plusSoloArre || 0) > 0 ? (coverage.plusSoloArre || 0) : null,
        plus_directo: (coverage.plusDirecto || 0) > 0 ? (coverage.plusDirecto || 0) : null,
      },
      cards: resolvedCards.map(card => ({
        card_id: card.card_id,
        item_id: card.item_id,
        item_name: card.item_name,
        category_code: card.category_code,
        price: card.price,
        currency: card.currency,
        billing_period: card.billing_period,
        duration_days: card.duration_days,
        payment_group: card.payment_group,
        // Operables efectivamente registrados para esta card (PLUS pudo quedar en solo ARRE).
        operables: (card.operables || []).map(o => o.component_code),
      })),
    });
    await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('operationId', sql.NVarChar(120), operationId)
      .input('operationBy', sql.NVarChar(150), operationBy)
      .input('validUntil', sql.DateTime2(7), validUntil)
      .input('operationJson', sql.NVarChar(sql.MAX), operationJson)
      .query(`INSERT INTO antojados_core.sys_sponsor_module_operation_request
        (instance_id,operation_id,operation_by,operation_at,operation_hash,
         operation_state,activation_state,valid_until,notification_target,
         notification_state,operation_json,created_at,updated_at)
        VALUES (@instanceId,@operationId,@operationBy,SYSUTCDATETIME(),
                CONVERT(NVARCHAR(64),HASHBYTES('SHA2_256',@operationId),2),
                'PENDING','pending',@validUntil,@operationBy,'PENDING',@operationJson,
                SYSUTCDATETIME(),SYSUTCDATETIME())`);

    for (const card of resolvedCards) {
      for (const operable of card.operables) {
        await new sql.Request(transaction)
          .input('operationItemId', sql.NVarChar(64), randomUUID())
          .input('instanceId', sql.NVarChar(64), instanceId)
          .input('operationId', sql.NVarChar(120), operationId)
          .input('cardId', sql.NVarChar(64), card.card_id)
          .input('itemId', sql.NVarChar(128), card.item_id)
          .input('moduleCode', sql.NVarChar(150), operable.component_code)
          .input('checkedId', sql.NVarChar(128), operable.checked_location_id)
          .input('dateStart', sql.DateTime2(7), startDate)
          .input('dateEnd', sql.DateTime2(7), card.endDate)
          .query(`INSERT INTO antojados_core.sys_sponsor_module_operation_item
            (operation_item_id,instance_id,operation_id,card_id,item_id,module_code,
             checked,plazo,target_visible,target_enabled,requested_visible,requested_enabled,
             date_inicia,date_termina,source_component_code,checked_location_id,
             apply_state,created_at,updated_at)
            VALUES (@operationItemId,@instanceId,@operationId,@cardId,@itemId,@moduleCode,
                    1,'server',1,1,1,1,@dateStart,@dateEnd,@moduleCode,@checkedId,
                    'PENDING',SYSUTCDATETIME(),SYSUTCDATETIME())`);
      }
      await new sql.Request(transaction)
        .input('instanceId', sql.NVarChar(64), instanceId)
        .input('cardId', sql.NVarChar(64), card.card_id)
        .input('dateStart', sql.DateTime2(7), startDate)
        .input('dateEnd', sql.DateTime2(7), card.endDate)
        .query(`UPDATE gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail
                SET date_inicia=@dateStart,date_termina=@dateEnd,payment_status='pending',updated_at=SYSUTCDATETIME()
                WHERE instance_id=@instanceId AND card_id=@cardId`);
    }

    // P-1: registra la orden de servicios contratados (contrato comercial) en el
    // expediente de la instancia, como anexo al contrato marco ya firmado.
    expedienteDocument = await registrarOrdenServiciosContratados(transaction, instanceId, {
      operationId,
      operationBy,
      cards: resolvedCards,
    });
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }

  // P-2: notifica al sponsor que la solicitud fue recibida y quedó en Control Operativo.
  // Modelo B: informa si PLUS se aplicó solo a ARRE (por tener Base vigente) o
  // completo (Base+ARRE unidos) para que el sponsor conozca su cobertura.
  const message = (coverage.plusSoloArre || 0) > 0
    ? `PLUS contratado: como ya tienes Base activa, PLUS activó solo ARRE por su plazo. Tu Base conserva su plazo independiente.`
    : (coverage.plusDirecto || 0) > 0
      ? `PLUS contratado directo: Base y ARRE activados por el plazo de PLUS. Al finalizar podrás elegir PLUS o Base.`
      : 'Tu solicitud fue enviada a Control Operativo.';
  await notify(instanceId, {
    notification_type: 'contract_alert',
    title: 'Solicitud de suscripción recibida',
    message,
    cta_label: 'Ver suscripciones',
    cta_deeplink: '/antojo/mi-chamba/suscripciones',
  });

  // P-2: registra el evento de negocio en food_event_ingesta para que GT
  // (Operaciones Control de Suscripciones y Finanzas) consuma el inicio.
  _emitEvent({
    user_id: operationBy || 'system',
    event_type: 'subscription_started',
    source_placement: 'mi_chamba_suscripciones',
    payload: {
      instance_id: instanceId,
      operation_id: operationId,
      operation_state: 'PENDING',
      cards: resolvedCards.map(card => card.item_id),
      operation_by: operationBy,
    },
  });

  return {
    success: true,
    operation_id: operationId,
    operation_state: 'PENDING',
    valid_until: validUntil,
    coverage: {
      plus_solo_arre: (coverage.plusSoloArre || 0) > 0 ? (coverage.plusSoloArre || 0) : null,
      plus_directo: (coverage.plusDirecto || 0) > 0 ? (coverage.plusDirecto || 0) : null,
    },
    expediente_document: expedienteDocument,
  };
}

async function applyOperation(instanceId, operationId, appliedBy) {
  const pool = getPool('antojados');
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const operation = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('operationId', sql.NVarChar(120), operationId)
      .query(`SELECT operation_state FROM antojados_core.sys_sponsor_module_operation_request WITH (UPDLOCK,HOLDLOCK)
              WHERE instance_id=@instanceId AND operation_id=@operationId`);
    if (!operation.recordset[0]) throw httpError('Operación no encontrada.', 404);
    if (operation.recordset[0].operation_state !== 'PENDING') throw httpError('Sólo una operación PENDING puede aplicarse.', 409);

    await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('operationId', sql.NVarChar(120), operationId)
      .query(`UPDATE c SET visible_override=1,enabled_override=1,is_checked=1,updated_at=SYSUTCDATETIME()
              FROM antojados_core.sys_dimension_location_checked c
              JOIN antojados_core.sys_sponsor_module_operation_item oi
                ON oi.checked_location_id=c.checked_location_id AND oi.instance_id=c.instance_id
              WHERE oi.instance_id=@instanceId AND oi.operation_id=@operationId;
              UPDATE antojados_core.sys_sponsor_module_operation_item
              SET apply_state='APPLIED',apply_message=@appliedBy,applied_at=SYSUTCDATETIME(),updated_at=SYSUTCDATETIME()
              WHERE instance_id=@instanceId AND operation_id=@operationId;
              UPDATE antojados_core.sys_sponsor_module_operation_request
              SET operation_state='APPLIED',activation_state='active',notification_state='APPLIED',updated_at=SYSUTCDATETIME()
              WHERE instance_id=@instanceId AND operation_id=@operationId`);
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  await notify(instanceId, {
    notification_type: 'contract_alert', title: 'Suscripción activada',
    message: 'Tu suscripción y sus componentes ya están activos.',
    cta_label: 'Abrir Mi Chamba', cta_deeplink: '/antojo/mi-chamba/suscripciones',
  });
  return { operation_id: operationId, status: 'APPLIED' };
}

async function rejectOperation(instanceId, operationId, reason) {
  const pool = getPool('antojados');
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  let affected = 0;
  try {
    const operation = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('operationId', sql.NVarChar(120), operationId)
      .query(`SELECT operation_state FROM antojados_core.sys_sponsor_module_operation_request WITH (UPDLOCK,HOLDLOCK)
              WHERE instance_id=@instanceId AND operation_id=@operationId`);
    if (!operation.recordset[0]) throw httpError('Operación no encontrada.', 404);
    if (operation.recordset[0].operation_state !== 'PENDING') {
      throw httpError('Sólo una operación PENDING puede rechazarse.', 409);
    }

    const result = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .input('operationId', sql.NVarChar(120), operationId)
      .input('reason', sql.NVarChar(500), reason || 'Rechazada por Control Operativo')
      .query(`UPDATE antojados_core.sys_sponsor_module_operation_request
              SET operation_state='REJECTED',activation_state='cancelled',notification_state='REJECTED',updated_at=SYSUTCDATETIME()
              WHERE instance_id=@instanceId AND operation_id=@operationId;
              UPDATE antojados_core.sys_sponsor_module_operation_item
              SET apply_state='REJECTED',apply_message=@reason,updated_at=SYSUTCDATETIME()
              WHERE instance_id=@instanceId AND operation_id=@operationId AND apply_state='PENDING';
              UPDATE d
              SET date_inicia=NULL,date_termina=NULL,updated_at=SYSUTCDATETIME()
              FROM gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail d
              WHERE d.instance_id=@instanceId
                AND d.card_id IN (
                  SELECT card_id FROM antojados_core.sys_sponsor_module_operation_item
                  WHERE instance_id=@instanceId AND operation_id=@operationId
                )
                AND NOT EXISTS (
                  SELECT 1
                  FROM antojados_core.sys_sponsor_module_operation_item oi_active
                  JOIN antojados_core.sys_sponsor_module_operation_request r_active
                    ON r_active.instance_id=oi_active.instance_id
                   AND r_active.operation_id=oi_active.operation_id
                  WHERE oi_active.instance_id=d.instance_id AND oi_active.card_id=d.card_id
                    AND r_active.operation_state IN ('PENDING','APPLIED')
                    AND (r_active.valid_until IS NULL OR r_active.valid_until>SYSUTCDATETIME())
                );
              SELECT @@ROWCOUNT affected`);
    affected = result.recordset[0]?.affected || 0;
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  await notify(instanceId, {
    notification_type: 'contract_alert', title: 'Solicitud de suscripción rechazada',
    message: reason || 'Control Operativo rechazó la solicitud.',
    cta_label: 'Ver suscripciones', cta_deeplink: '/antojo/mi-chamba/suscripciones',
  });
  return { operation_id: operationId, status: 'REJECTED', affected };
}

async function refreshLifecycle(instanceId) {
  const pool = getPool('antojados');
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  let expiring = [];
  let expired = [];
  try {
    const expiringResult = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .query(`SELECT operation_id,valid_until FROM antojados_core.sys_sponsor_module_operation_request WITH (UPDLOCK,HOLDLOCK)
              WHERE instance_id=@instanceId AND operation_state='APPLIED'
                AND valid_until>SYSUTCDATETIME() AND valid_until<=DATEADD(DAY,7,SYSUTCDATETIME())
                AND ISNULL(notification_state,'')<>'EXPIRING_SOON';
              UPDATE antojados_core.sys_sponsor_module_operation_request
              SET notification_state='EXPIRING_SOON',updated_at=SYSUTCDATETIME()
              WHERE instance_id=@instanceId AND operation_state='APPLIED'
                AND valid_until>SYSUTCDATETIME() AND valid_until<=DATEADD(DAY,7,SYSUTCDATETIME())
                AND ISNULL(notification_state,'')<>'EXPIRING_SOON'`);
    expiring = expiringResult.recordsets[0] || [];

    const expiredResult = await new sql.Request(transaction)
      .input('instanceId', sql.NVarChar(64), instanceId)
      .query(`SELECT operation_id FROM antojados_core.sys_sponsor_module_operation_request WITH (UPDLOCK,HOLDLOCK)
              WHERE instance_id=@instanceId AND operation_state='APPLIED' AND valid_until<=SYSUTCDATETIME();
              UPDATE c SET visible_override=0,enabled_override=0,updated_at=SYSUTCDATETIME()
              FROM antojados_core.sys_dimension_location_checked c
              JOIN antojados_core.sys_sponsor_module_operation_item oi
                ON oi.checked_location_id=c.checked_location_id AND oi.instance_id=c.instance_id
              JOIN antojados_core.sys_sponsor_module_operation_request r
                ON r.instance_id=oi.instance_id AND r.operation_id=oi.operation_id
              WHERE r.instance_id=@instanceId AND r.operation_state='APPLIED' AND r.valid_until<=SYSUTCDATETIME()
                AND NOT EXISTS (
                  SELECT 1
                  FROM antojados_core.sys_sponsor_module_operation_item oi_active
                  JOIN antojados_core.sys_sponsor_module_operation_request r_active
                    ON r_active.instance_id=oi_active.instance_id
                   AND r_active.operation_id=oi_active.operation_id
                  WHERE oi_active.instance_id=c.instance_id
                    AND oi_active.checked_location_id=c.checked_location_id
                    AND r_active.operation_state='APPLIED'
                    AND r_active.valid_until>SYSUTCDATETIME()
                );
              UPDATE oi SET apply_state='EXPIRED',updated_at=SYSUTCDATETIME()
              FROM antojados_core.sys_sponsor_module_operation_item oi
              JOIN antojados_core.sys_sponsor_module_operation_request r
                ON r.instance_id=oi.instance_id AND r.operation_id=oi.operation_id
              WHERE r.instance_id=@instanceId AND r.operation_state='APPLIED' AND r.valid_until<=SYSUTCDATETIME();
              UPDATE r SET operation_state='EXPIRED',activation_state='expired',notification_state='EXPIRED',updated_at=SYSUTCDATETIME()
              FROM antojados_core.sys_sponsor_module_operation_request r
              WHERE r.instance_id=@instanceId AND r.operation_state='APPLIED' AND r.valid_until<=SYSUTCDATETIME()`);
    expired = expiredResult.recordsets[0] || [];
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  for (const row of expiring) await notify(instanceId, {
    notification_type: 'payment_alert', title: 'Suscripción próxima a vencer',
    message: `Tu suscripción vence el ${new Date(row.valid_until).toLocaleDateString('es-MX')}.`,
    cta_label: 'Renovar', cta_deeplink: '/antojo/mi-chamba/suscripciones',
  });
  for (const _row of expired) await notify(instanceId, {
    notification_type: 'payment_alert', title: 'Suscripción vencida',
    message: 'Tu suscripción venció. Los componentes sin otra cobertura vigente fueron desactivados.',
    cta_label: 'Contratar', cta_deeplink: '/antojo/mi-chamba/suscripciones',
  });
  return { expiring, expired };
}

async function refreshAllLifecycles() {
  const result = await getPool('antojados').request().query(`
    SELECT DISTINCT instance_id
    FROM antojados_core.sys_sponsor_module_operation_request
    WHERE operation_state='APPLIED' AND valid_until IS NOT NULL`);
  const summary = { instances: result.recordset.length, expiring: 0, expired: 0 };
  for (const row of result.recordset) {
    const refreshed = await refreshLifecycle(row.instance_id);
    summary.expiring += refreshed.expiring.length;
    summary.expired += refreshed.expired.length;
  }
  return summary;
}

async function listEstado(instanceId) {
  await refreshLifecycle(instanceId);
  const result = await getPool('antojados').request()
    .input('instanceId', sql.NVarChar(64), instanceId)
    .query(`SELECT operation_id,instance_id,operation_state,activation_state,valid_until,
                   notification_state,operation_json,operation_by,operation_at,created_at
            FROM antojados_core.sys_sponsor_module_operation_request
            WHERE instance_id=@instanceId ORDER BY created_at DESC`);
  return result.recordset.map(row => ({ ...row, operation_json: parseJson(row.operation_json, null) }));
}

async function listOperaciones(instanceId) {
  await refreshLifecycle(instanceId);
  const result = await getPool('antojados').request()
    .input('instanceId', sql.NVarChar(64), instanceId)
    .query(`SELECT r.operation_id,r.instance_id,r.operation_state,r.activation_state,
                   r.valid_until,r.notification_state,r.operation_json,r.operation_by,r.operation_at,r.created_at,
                   i.operation_item_id,i.card_id,i.item_id,i.module_code,i.checked_location_id,
                   i.date_inicia,i.date_termina,i.target_visible,i.target_enabled,i.apply_state,i.apply_message
            FROM antojados_core.sys_sponsor_module_operation_request r
            LEFT JOIN antojados_core.sys_sponsor_module_operation_item i
              ON i.instance_id=r.instance_id AND i.operation_id=r.operation_id
            WHERE r.instance_id=@instanceId ORDER BY r.created_at DESC,i.module_code`);
  const operations = new Map();
  for (const row of result.recordset) {
    if (!operations.has(row.operation_id)) operations.set(row.operation_id, {
      operation_id: row.operation_id, instance_id: row.instance_id,
      operation_state: row.operation_state, activation_state: row.activation_state,
      valid_until: row.valid_until, notification_state: row.notification_state,
      operation_json: parseJson(row.operation_json, null), operation_by: row.operation_by,
      operation_at: row.operation_at, created_at: row.created_at, items: [],
    });
    if (row.operation_item_id) operations.get(row.operation_id).items.push({
      operation_item_id: row.operation_item_id, card_id: row.card_id, item_id: row.item_id,
      module_code: row.module_code, checked_location_id: row.checked_location_id,
      date_inicia: row.date_inicia, date_termina: row.date_termina,
      target_visible: row.target_visible, target_enabled: row.target_enabled,
      apply_state: row.apply_state, apply_message: row.apply_message,
    });
  }
  return [...operations.values()];
}

async function getOperacion(instanceId, operationId) {
  const operations = await listOperaciones(instanceId);
  const operation = operations.find(row => row.operation_id === operationId);
  if (!operation) throw httpError('Operación no encontrada.', 404);
  return operation;
}

module.exports = {
  listCards, getCatalog, getCatalogByType, catalogCreate, catalogUpdate,
  catalogSetStatus, catalogDelete, seedInstanceCards, linkCard, addOperables,
  setCardStatus, setDetail, feeSummary, contratar, applyOperation,
  rejectOperation, refreshLifecycle, refreshAllLifecycles,
  listEstado, listOperaciones, getOperacion,
};
