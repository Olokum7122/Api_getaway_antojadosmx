'use strict';

/**
 * Tiles E2E. Creatividad, moderación, campaña, entrega facturable y conversión
 * son recursos independientes. `items/detail` define la tarifa CPM; el sponsor
 * elige el presupuesto de cada campaña.
 */
const { getPool, sql, randomUUID, _emitEvent } = require('./_shared');

const PLACEMENTS = new Set(['GALLERY_MEDIA_BOX', 'POST_MEDIA_CAROUSEL_BOX']);
const CONVERSIONS = new Set([
  'tile_landing_view', 'arre_event_view', 'arre_event_info_request',
  'arre_event_contact', 'vas_ir_stage2_view', 'vas_ir_follow',
  'vas_ir_maps', 'vas_ir_whatsapp',
  'vas_ir_interaction',
]);

function apiError(message, status = 400, code = 'TILE_CONTRACT_ERROR') {
  return Object.assign(new Error(message), { status, code });
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function positiveMoney(value, field) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw apiError(`${field} debe ser mayor a cero`);
  return Math.round(n * 10000) / 10000;
}

async function resolveSponsorContext({ actorId, instanceId, allowOperator = false }) {
  const req = getPool('antojados').request()
    .input('actorId', sql.NVarChar(128), actorId || null)
    .input('instanceId', sql.NVarChar(128), instanceId || null);
  const result = await req.query(`
    SELECT TOP 1 si.instance_id, si.tenant_id, si.cuenta_id
    FROM antojados_core.sys_instancia si
    LEFT JOIN antojados_core.biz_tenant_users tu
      ON tu.instance_id = si.instance_id AND tu.status = 'active'
    WHERE si.instance_type = 'sponsor'
      AND (@instanceId IS NULL OR si.instance_id = @instanceId)
      AND (
        @actorId IS NULL OR @actorId = '' OR
        si.cuenta_id = @actorId OR tu.user_id = @actorId OR tu.id = @actorId
      )
    ORDER BY CASE WHEN si.instance_id = @instanceId THEN 0 ELSE 1 END, si.updated_at DESC
  `);
  const row = result.recordset[0];
  if (!row && allowOperator && instanceId) {
    const op = await getPool('antojados').request().input('instanceId', sql.NVarChar(128), instanceId).query(`
      SELECT TOP 1 instance_id, tenant_id, cuenta_id
      FROM antojados_core.sys_instancia
      WHERE instance_id = @instanceId AND instance_type = 'sponsor'
    `);
    if (op.recordset[0]) return op.recordset[0];
  }
  if (!row) throw apiError('No se pudo resolver la instancia sponsor activa', 403, 'SPONSOR_CONTEXT_REQUIRED');
  return row;
}

function mapTile(row) {
  return {
    id: row.id,
    instanceId: row.instance_id,
    tenantId: row.tenant_id,
    tileType: row.tile_type,
    contentJson: parseJson(row.content_json, {}),
    status: String(row.status || '').toLowerCase(),
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at,
    reviewedBy: row.reviewed_by,
    rejectReason: row.reject_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapCampaign(row) {
  const budgetTotal = Number(row.budget_total || 0);
  const budgetSpent = Number(row.budget_spent || 0);
  const impressions = Number(row.impressions_count || 0);
  const taps = Number(row.taps_count || 0);
  return {
    id: row.id,
    instanceId: row.instance_id,
    tenantId: row.tenant_id,
    tileId: row.tile_id,
    itemId: row.item_id || null,
    detailId: row.detail_id || null,
    campaignName: row.campaign_name,
    startDate: row.start_date,
    endDate: row.end_date,
    budgetTotal,
    budgetSpent,
    budgetRemaining: Math.max(0, budgetTotal - budgetSpent),
    currency: row.currency || 'MXN',
    billingModel: row.billing_model || 'CPM',
    cpmRate: Number(row.cpm_rate || 0),
    impressionsCount: impressions,
    tapsCount: taps,
    conversionsCount: Number(row.conversions_count || 0),
    ctr: impressions ? taps / impressions : 0,
    pacingMode: row.pacing_mode,
    targeting: parseJson(row.targeting_json || row.target_zones_json, {}),
    frequencyCapDaily: Number(row.frequency_cap_daily || 3),
    status: String(row.status || '').toLowerCase(),
    stopReason: row.stop_reason || null,
    placements: parseJson(row.placements_json, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function createTile(context, body = {}) {
  const ctx = await resolveSponsorContext(context);
  // CONTRATO §10.1/§10.5: tipos canónicos brand|event (normalizamos 'evento' legacy).
  // destination_id para brand = instance_id del sponsor (nunca tenant_id como identidad);
  // para event = id del evento ARRE. El tenant se resuelve desde sys_instancia.
  const rawType = String(body.tileType || body.tile_type || 'brand').toLowerCase();
  const tileType = rawType === 'evento' ? 'event' : rawType;
  if (!['brand', 'event'].includes(tileType)) throw apiError('tileType debe ser brand o event');
  const destinationType = tileType === 'event' ? 'ARRE_EVENT' : 'VAS_IR_SPONSOR';
  const destinationId = tileType === 'brand' ? ctx.instance_id : (body.destinationId || body.destination_id);
  if (!destinationId) throw apiError('destinationId es requerido para el destino del Tile');
  const id = randomUUID();
  const content = {
    name: String(body.name || '').trim(),
    description: body.description || null,
    mediaId: body.mediaId || null,
    thumbUrl: body.mediaUrls?.thumbUrl || body.thumbUrl || null,
    feedUrl: body.mediaUrls?.feedUrl || body.feedUrl || null,
    fullUrl: body.mediaUrls?.fullUrl || body.fullUrl || null,
    destinationType,
    destinationId,
    metadata: body.metadata || {},
  };
  if (!content.name) throw apiError('name es requerido');
  if (!content.mediaId && !content.feedUrl) throw apiError('mediaId o feedUrl es requerido');

  await getPool('antojados').request()
    .input('id', sql.NVarChar(64), id)
    .input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .input('tenantId', sql.NVarChar(128), ctx.tenant_id)
    .input('tileType', sql.NVarChar(30), tileType)
    .input('content', sql.NVarChar(sql.MAX), JSON.stringify(content))
    .query(`
      INSERT INTO antojados_core.biz_tenant_tiles
        (id, instance_id, tenant_id, tile_type, content_json, status, created_at, updated_at)
      VALUES (@id, @instanceId, @tenantId, @tileType, @content, 'draft', SYSUTCDATETIME(), SYSUTCDATETIME())
    `);
  return { id, tileType, status: 'draft', createdAt: new Date().toISOString(), name: content.name };
}

async function listTiles(context, { status, tile_type: tileType, limit = 50, offset = 0 } = {}) {
  // allowOperator=true permite a GT API (Operaciones) listar tiles de una instancia
  // sin identidad de sponsor. CONTRATO §10.4.
  const ctx = await resolveSponsorContext(context, context.allowOperator === true);
  const req = getPool('antojados').request()
    .input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .input('limit', sql.Int, Math.min(Number(limit) || 50, 200))
    .input('offset', sql.Int, Number(offset) || 0)
    .input('status', sql.NVarChar(30), status || null)
    .input('tileType', sql.NVarChar(30), tileType || null);
  const result = await req.query(`
    SELECT t.* FROM antojados_core.biz_tenant_tiles t
    WHERE t.instance_id = @instanceId
      AND (@status IS NULL OR LOWER(t.status) = LOWER(@status))
      AND (@tileType IS NULL OR t.tile_type = @tileType)
    ORDER BY t.created_at DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
  `);
  return result.recordset.map(mapTile);
}

async function getTile(tileId, context, allowOperator = false) {
  const ctx = await resolveSponsorContext(context, allowOperator);
  const result = await getPool('antojados').request()
    .input('tileId', sql.NVarChar(64), tileId)
    .input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .query('SELECT * FROM antojados_core.biz_tenant_tiles WHERE id=@tileId AND instance_id=@instanceId');
  return result.recordset[0] ? mapTile(result.recordset[0]) : null;
}

async function deleteTile(tileId, context) {
  const tile = await getTile(tileId, context);
  if (!tile) throw apiError('Tile no encontrado', 404, 'TILE_NOT_FOUND');
  if (!['draft', 'rejected'].includes(tile.status)) throw apiError('Sólo se eliminan Tiles draft o rejected', 409);
  await getPool('antojados').request().input('tileId', sql.NVarChar(64), tileId)
    .query('DELETE FROM antojados_core.biz_tenant_tiles WHERE id=@tileId');
  return { success: true, id: tileId };
}

async function submitToModeration(tileId, context) {
  const tile = await getTile(tileId, context);
  if (!tile) throw apiError('Tile no encontrado', 404, 'TILE_NOT_FOUND');
  if (!['draft', 'rejected'].includes(tile.status)) throw apiError(`Tile ${tile.status} no puede enviarse`, 409);
  const reviewId = randomUUID();
  await getPool('antojados').request()
    .input('tileId', sql.NVarChar(64), tileId).input('reviewId', sql.NVarChar(64), reviewId)
    .input('tenantId', sql.NVarChar(128), tile.tenantId).input('actor', sql.NVarChar(128), context.actorId)
    .query(`
      UPDATE antojados_core.biz_tenant_tiles SET status='pending_review', submitted_at=SYSUTCDATETIME(), updated_at=SYSUTCDATETIME() WHERE id=@tileId;
      INSERT INTO antojados_core.biz_tile_review_history(id,tile_id,tenant_id,action,reviewed_by,reviewed_at)
      VALUES(@reviewId,@tileId,@tenantId,'submitted',@actor,SYSUTCDATETIME());
    `);
  return { id: reviewId, tileId, status: 'pending_review' };
}

async function reviewTile(tileId, { action, reason, operatorId }) {
  const normalized = String(action || '').toLowerCase();
  if (!['approve', 'reject', 'disable'].includes(normalized)) throw apiError('action debe ser approve, reject o disable');
  const result = await getPool('antojados').request().input('tileId', sql.NVarChar(64), tileId)
    .query('SELECT TOP 1 * FROM antojados_core.biz_tenant_tiles WHERE id=@tileId');
  const tile = result.recordset[0];
  if (!tile) throw apiError('Tile no encontrado', 404, 'TILE_NOT_FOUND');
  if (normalized !== 'disable' && String(tile.status).toLowerCase() !== 'pending_review') throw apiError('Tile no está pendiente de revisión', 409);
  if (normalized === 'reject' && !String(reason || '').trim()) throw apiError('reason es requerido al rechazar');
  const status = normalized === 'approve' ? 'approved' : normalized === 'reject' ? 'rejected' : 'disabled';
  await getPool('antojados').request()
    .input('tileId', sql.NVarChar(64), tileId).input('status', sql.NVarChar(30), status)
    .input('operatorId', sql.NVarChar(128), operatorId || 'GT_OPERATOR')
    .input('reason', sql.NVarChar(1000), reason || null).input('reviewId', sql.NVarChar(64), randomUUID())
    .input('tenantId', sql.NVarChar(128), tile.tenant_id).input('action', sql.NVarChar(20), normalized)
    .query(`
      UPDATE antojados_core.biz_tenant_tiles SET status=@status, reviewed_at=SYSUTCDATETIME(), reviewed_by=@operatorId,
        reject_reason=CASE WHEN @status='rejected' THEN @reason ELSE NULL END, updated_at=SYSUTCDATETIME() WHERE id=@tileId;
      INSERT INTO antojados_core.biz_tile_review_history(id,tile_id,tenant_id,action,reviewed_by,reviewed_at,notes)
      VALUES(@reviewId,@tileId,@tenantId,@action,@operatorId,SYSUTCDATETIME(),@reason);
      IF @status='disabled' UPDATE antojados_core.biz_tile_delivery_campaigns SET status='paused',stop_reason='TILE_DISABLED',updated_at=SYSUTCDATETIME() WHERE tile_id=@tileId AND status='active';
    `);
  return { tileId, status };
}

// ─── Asignación comercial TILES (sin operables, sin Card publicable) ──────
// CONTRATO §10.2/§10.4/§10.10: la "asignación comercial" liga la instancia al
// item TILES + detalle CPM. NO crea una Card publicable ni requiere operables.
// La relación instance-item es la capacidad TILES activa; las Cards de
// suscripción del modelo 3-capas no aplican aquí.
async function assignTilesProduct(instanceId, { itemId, operatorId } = {}) {
  const ctx = await resolveSponsorContext({ instanceId }, true);
  if (!itemId) throw apiError('itemId es requerido para asignar producto TILES', 400, 'ITEM_REQUIRED');

  const itemResult = await getPool('antojados').request()
    .input('itemId', sql.NVarChar(64), itemId)
    .input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .query(`
      SELECT i.id AS item_id, i.item_name, i.status
      FROM gt_antojadosmx_finanzas_ingresos.biz_tenant_catalog_items i
      WHERE i.id = @itemId AND i.item_type = 'TILES'
        AND i.status IN ('published','active')
    `);
  const item = itemResult.recordset[0];
  if (!item) throw apiError('item TILES no encontrado o no publicado', 404, 'TILES_ITEM_NOT_FOUND');

  const detailResult = await getPool('antojados').request()
    .input('itemId', sql.NVarChar(64), itemId)
    .input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .query(`
      SELECT detail_id, price, currency, payment_status
      FROM gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail
      WHERE item_id = @itemId AND instance_id = @instanceId
    `);
  const detail = detailResult.recordset[0];
  if (!detail || Number(detail.price || 0) <= 0) {
    throw apiError('La instancia no tiene detalle CPM válido para el producto TILES; configúralo primero en Finanzas', 409, 'TILES_CPM_DETAIL_REQUIRED');
  }

  // Crear/actualizar la relación instance-item TILES como capacidad activa.
  // NO se requiere checked/operables ni se crea una Card publicable.
  const relationResult = await getPool('antojados').request()
    .input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .input('itemId', sql.NVarChar(64), itemId)
    .input('operatorId', sql.NVarChar(128), operatorId || 'GT_OPERATOR')
    .query(`
      IF NOT EXISTS (SELECT 1 FROM antojados_core.biz_instance_card
        WHERE instance_id = @instanceId AND item_id = @itemId)
      BEGIN
        INSERT INTO antojados_core.biz_instance_card
          (id, instance_id, item_id, status, created_at, updated_at)
        VALUES (LOWER(NEWID()), @instanceId, @itemId, 'active', SYSUTCDATETIME(), SYSUTCDATETIME());
        SELECT 'created' AS action;
      END
      ELSE
      BEGIN
        UPDATE antojados_core.biz_instance_card
        SET status = 'active', updated_at = SYSUTCDATETIME()
        WHERE instance_id = @instanceId AND item_id = @itemId;
        SELECT 'updated' AS action;
      END
    `);
  return {
    instanceId: ctx.instance_id,
    itemId,
    itemName: item.item_name,
    cpmRate: Number(detail.price),
    currency: detail.currency || 'MXN',
    status: 'active',
    action: relationResult.recordset[0]?.action || 'updated',
    note: 'Asignación TILES sin operables ni Card publicable (CONTRATO §10.4)',
  };
}

// Verifica si la instancia tiene capacidad TILES activa (relación instance-item).
async function hasTilesCapacity(instanceId) {
  const result = await getPool('antojados').request()
    .input('instanceId', sql.NVarChar(128), instanceId)
    .query(`
      SELECT TOP 1 c.id AS card_id, c.item_id, d.price AS cpm_rate, d.currency
      FROM antojados_core.biz_instance_card c
      JOIN gt_antojadosmx_finanzas_ingresos.biz_tenant_catalog_items i ON i.id = c.item_id AND i.item_type = 'TILES'
      JOIN gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail d ON d.item_id = c.item_id AND d.instance_id = c.instance_id
      WHERE c.instance_id = @instanceId AND c.status = 'active'
        AND i.status IN ('published','active')
    `);
  return result.recordset[0] || null;
}

async function createCampaign(tileId, context, body = {}) {
  const tile = await getTile(tileId, context);
  if (!tile) throw apiError('Tile no encontrado', 404, 'TILE_NOT_FOUND');
  if (tile.status !== 'approved') throw apiError('La creatividad debe estar aprobada', 409);
  const budgetTotal = positiveMoney(body.budgetTotal ?? body.budget_total, 'budgetTotal');
  // CONTRATO §10.3/§10.10: el detalle TILES se resuelve por instance_id + item_id
  // (identidad lógica de biz_instance_item_detail), NO por card_id. TILES no usa
  // cards operables; usa la relación instance-item como capacidad comercial.
  const itemResult = await getPool('antojados').request().input('instanceId', sql.NVarChar(128), tile.instanceId).query(`
    SELECT TOP 1 d.detail_id, d.item_id, d.price AS cpm_rate, d.currency, d.payment_status
    FROM gt_antojadosmx_finanzas_ingresos.biz_instance_item_detail d
    JOIN gt_antojadosmx_finanzas_ingresos.biz_tenant_catalog_items i ON i.id = d.item_id
    WHERE d.instance_id = @instanceId AND i.item_type = 'TILES'
      AND (i.status IN ('published','active'))
    ORDER BY d.updated_at DESC
  `);
  const product = itemResult.recordset[0];
  if (!product) throw apiError('La instancia no tiene un producto TILES activo', 409, 'TILES_PRODUCT_REQUIRED');
  const cpmRate = positiveMoney(body.cpmRate ?? body.cpm_rate ?? product.cpm_rate, 'cpmRate');
  const startDate = body.startDate || body.start_date;
  const endDate = body.endDate || body.end_date;
  if (!startDate || !endDate || new Date(endDate) < new Date(startDate)) throw apiError('Rango de fechas inválido');
  const allocations = Array.isArray(body.placements) && body.placements.length
    ? body.placements
    : [{ placementCode: 'GALLERY_MEDIA_BOX', budgetAllocated: budgetTotal }];
  const allocated = allocations.reduce((sum, p) => sum + Number(p.budgetAllocated ?? p.budget_allocated ?? 0), 0);
  if (Math.abs(allocated - budgetTotal) > 0.01) throw apiError('La suma de ubicaciones debe igualar budgetTotal');
  for (const p of allocations) if (!PLACEMENTS.has(p.placementCode || p.placement_code)) throw apiError('placementCode inválido');

  const id = randomUUID();
  const pool = getPool('antojados');
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    await new sql.Request(tx)
      .input('id', sql.NVarChar(64), id).input('instanceId', sql.NVarChar(128), tile.instanceId)
      .input('tenantId', sql.NVarChar(128), tile.tenantId).input('tileId', sql.NVarChar(64), tileId)
      .input('itemId', sql.NVarChar(64), product.item_id).input('detailId', sql.NVarChar(64), product.detail_id)
      .input('name', sql.NVarChar(400), body.campaignName || body.campaign_name || tile.contentJson.name)
      .input('startDate', sql.Date, new Date(startDate)).input('endDate', sql.Date, new Date(endDate))
      .input('budget', sql.Decimal(19, 4), budgetTotal).input('currency', sql.NVarChar(5), product.currency || 'MXN')
      .input('cpm', sql.Decimal(19, 4), cpmRate).input('pacing', sql.NVarChar(40), body.pacingMode || 'EVEN')
      .input('targeting', sql.NVarChar(sql.MAX), JSON.stringify(body.targeting || {}))
      .input('frequency', sql.Int, Math.max(1, Number(body.frequencyCapDaily || 3)))
      .query(`INSERT INTO antojados_core.biz_tile_delivery_campaigns
        (id,instance_id,tenant_id,tile_id,item_id,detail_id,campaign_name,start_date,end_date,quota_total,quota_consumed,pacing_mode,status,
         budget_total,budget_spent,currency,billing_model,cpm_rate,impressions_count,taps_count,conversions_count,targeting_json,frequency_cap_daily,created_at,updated_at)
        VALUES(@id,@instanceId,@tenantId,@tileId,@itemId,@detailId,@name,@startDate,@endDate,0,0,@pacing,'draft',
         @budget,0,@currency,'CPM',@cpm,0,0,0,@targeting,@frequency,SYSUTCDATETIME(),SYSUTCDATETIME())`);
    for (const placement of allocations) {
      await new sql.Request(tx).input('id', sql.NVarChar(64), randomUUID()).input('campaignId', sql.NVarChar(64), id)
        .input('code', sql.NVarChar(50), placement.placementCode || placement.placement_code)
        .input('budget', sql.Decimal(19, 4), positiveMoney(placement.budgetAllocated ?? placement.budget_allocated, 'budgetAllocated'))
        .input('cpm', sql.Decimal(19, 4), positiveMoney(placement.cpmRate ?? placement.cpm_rate ?? cpmRate, 'placement cpmRate'))
        .query(`INSERT INTO antojados_core.biz_tile_campaign_placements
          (placement_id,campaign_id,placement_code,budget_allocated,budget_spent,cpm_rate_snapshot,impressions_count,status)
          VALUES(@id,@campaignId,@code,@budget,0,@cpm,0,'active')`);
    }
    await tx.commit();
  } catch (error) { await tx.rollback(); throw error; }
  return { id, tileId, status: 'draft', budgetTotal, currency: product.currency || 'MXN', cpmRate };
}

async function setCampaignStatus(campaignId, context, { status, stopReason }) {
  const allowed = new Set(['scheduled', 'active', 'paused', 'cancelled']);
  const normalized = String(status || '').toLowerCase();
  if (!allowed.has(normalized)) throw apiError('Estado de campaña inválido');
  const ctx = await resolveSponsorContext(context, context.allowOperator);
  const result = await getPool('antojados').request()
    .input('campaignId', sql.NVarChar(64), campaignId).input('instanceId', sql.NVarChar(128), ctx.instance_id)
    .input('status', sql.NVarChar(30), normalized).input('reason', sql.NVarChar(80), stopReason || null)
    .query(`UPDATE antojados_core.biz_tile_delivery_campaigns SET status=@status, stop_reason=@reason,updated_at=SYSUTCDATETIME()
      WHERE id=@campaignId AND instance_id=@instanceId; SELECT @@ROWCOUNT AS affected;`);
  if (!result.recordset[0]?.affected) throw apiError('Campaña no encontrada', 404);
  return { campaignId, status: normalized, stopReason: stopReason || null };
}

async function listCampaigns(tileId, context) {
  const tile = await getTile(tileId, context, context.allowOperator);
  if (!tile) throw apiError('Tile no encontrado', 404);
  const result = await getPool('antojados').request().input('tileId', sql.NVarChar(64), tileId).query(`
    SELECT c.*, (SELECT placement_code,budget_allocated,budget_spent,cpm_rate_snapshot,impressions_count,status
      FROM antojados_core.biz_tile_campaign_placements p WHERE p.campaign_id=c.id FOR JSON PATH) placements_json
    FROM antojados_core.biz_tile_delivery_campaigns c WHERE c.tile_id=@tileId ORDER BY c.created_at DESC`);
  return result.recordset.map(mapCampaign);
}

async function getConsumption(tileId, context) { return listCampaigns(tileId, context); }
async function getAllWithConsumption(context) {
  const tiles = await listTiles(context, { limit: 200 });
  const rows = [];
  for (const tile of tiles) {
    const campaigns = await listCampaigns(tile.id, context);
    if (!campaigns.length) rows.push({ tileId: tile.id, tileName: tile.contentJson.name, tileType: tile.tileType, tileStatus: tile.status });
    for (const campaign of campaigns) rows.push({ ...campaign, campaignId: campaign.id, tileId: tile.id, tileName: tile.contentJson.name, tileType: tile.tileType, tileStatus: tile.status });
  }
  return rows;
}

async function selectForPlacement({ placementCode, viewerKey, feedScope, cityCode, contextPostId }) {
  if (!PLACEMENTS.has(placementCode)) throw apiError('placementCode inválido');
  let row = null;
  try {
    const result = await getPool('antojados').request()
      .input('placement', sql.NVarChar(50), placementCode).input('viewer', sql.NVarChar(128), viewerKey || null)
      .input('scope', sql.NVarChar(30), feedScope || null).input('city', sql.NVarChar(64), cityCode || null)
      .query(`
        SELECT TOP 1 c.*, t.tile_type, t.content_json, p.cpm_rate_snapshot, p.budget_allocated AS placement_budget,
               p.budget_spent AS placement_spent
        FROM antojados_core.biz_tile_delivery_campaigns c WITH (UPDLOCK, READPAST)
        JOIN antojados_core.biz_tile_campaign_placements p ON p.campaign_id=c.id AND p.placement_code=@placement AND p.status='active'
        JOIN antojados_core.biz_tenant_tiles t ON t.id=c.tile_id AND t.status='approved'
        WHERE c.status='active' AND CAST(SYSUTCDATETIME() AS DATE) BETWEEN c.start_date AND c.end_date
          AND c.budget_spent + (p.cpm_rate_snapshot / 1000.0) <= c.budget_total
          AND p.budget_spent + (p.cpm_rate_snapshot / 1000.0) <= p.budget_allocated
          AND (@viewer IS NULL OR (SELECT COUNT(*) FROM antojados_core.biz_tile_delivery_ledger l
            WHERE l.campaign_id=c.id AND l.viewer_key=@viewer AND l.viewable_at >= DATEADD(day,DATEDIFF(day,0,SYSUTCDATETIME()),0)) < c.frequency_cap_daily)
        ORDER BY NEWID()
      `);
    row = result.recordset[0] || null;
  } catch (err) {
    // Tabla faltante (V021 no aplicada) o error transitorio → sin candidato
    // (CONTRATO §10.6 regla 3: caja oculta, layout orgánico continúa).
    if (err?.number === 208 || /Invalid object name/.test(err?.message || '')) return null;
    throw err;
  }
  if (!row) return null;
  const token = randomUUID();
  const cost = Math.round((Number(row.cpm_rate_snapshot) / 1000) * 1000000) / 1000000;
  await getPool('antojados').request()
    .input('id', sql.NVarChar(64), randomUUID()).input('token', sql.NVarChar(128), token)
    .input('campaignId', sql.NVarChar(64), row.id).input('tileId', sql.NVarChar(64), row.tile_id)
    .input('instanceId', sql.NVarChar(128), row.instance_id).input('placement', sql.NVarChar(50), placementCode)
    .input('viewer', sql.NVarChar(128), viewerKey || null).input('scope', sql.NVarChar(30), feedScope || null)
    .input('postId', sql.NVarChar(64), contextPostId || null).input('city', sql.NVarChar(64), cityCode || null)
    .input('cost', sql.Decimal(19, 6), cost)
    .query(`INSERT INTO antojados_core.biz_tile_delivery_ledger
      (delivery_id,delivery_token,campaign_id,tile_id,instance_id,placement_code,viewer_key,feed_scope,context_post_id,city_code,status,impression_cost)
      VALUES(@id,@token,@campaignId,@tileId,@instanceId,@placement,@viewer,@scope,@postId,@city,'reserved',@cost)`);
  const content = parseJson(row.content_json, {});
  return { deliveryToken: token, campaignId: row.id, tileId: row.tile_id, tileType: row.tile_type,
    placementCode, mediaUrl: content.feedUrl || content.fullUrl || content.thumbUrl, thumbUrl: content.thumbUrl,
    name: content.name, description: content.description, destinationType: content.destinationType,
    destinationId: content.destinationId, sponsored: true };
}

async function recordDeliveryEvent(deliveryToken, { eventType, actorUserId, metadata = {} }) {
  const normalized = String(eventType || '').toLowerCase();
  if (normalized === 'tile_impression') {
    const pool = getPool('antojados'); const tx = new sql.Transaction(pool); await tx.begin();
    try {
      const req = new sql.Request(tx).input('token', sql.NVarChar(128), deliveryToken);
      const found = await req.query(`SELECT TOP 1 * FROM antojados_core.biz_tile_delivery_ledger WITH (UPDLOCK,HOLDLOCK) WHERE delivery_token=@token`);
      const row = found.recordset[0];
      if (!row) throw apiError('deliveryToken no encontrado', 404);
      if (row.viewable_at) { await tx.commit(); return { accepted: true, duplicate: true, billable: false }; }
      const funds = await new sql.Request(tx).input('campaignId', sql.NVarChar(64), row.campaign_id)
        .input('placement', sql.NVarChar(50), row.placement_code).query(`
          SELECT TOP 1 c.budget_total,c.budget_spent,p.budget_allocated,p.budget_spent AS placement_spent
          FROM antojados_core.biz_tile_delivery_campaigns c WITH (UPDLOCK,HOLDLOCK)
          JOIN antojados_core.biz_tile_campaign_placements p WITH (UPDLOCK,HOLDLOCK)
            ON p.campaign_id=c.id AND p.placement_code=@placement
          WHERE c.id=@campaignId AND c.status='active' AND p.status='active'`);
      const balance = funds.recordset[0];
      const cost = Number(row.impression_cost || 0);
      if (!balance || Number(balance.budget_spent) + cost > Number(balance.budget_total)
        || Number(balance.placement_spent) + cost > Number(balance.budget_allocated)) {
        await new sql.Request(tx).input('token', sql.NVarChar(128), deliveryToken)
          .query("UPDATE antojados_core.biz_tile_delivery_ledger SET status='cancelled',updated_at=SYSUTCDATETIME() WHERE delivery_token=@token");
        await tx.commit();
        return { accepted: false, duplicate: false, billable: false, reason: 'BUDGET_EXHAUSTED' };
      }
      await new sql.Request(tx).input('token', sql.NVarChar(128), deliveryToken).input('cost', sql.Decimal(19,6), row.impression_cost)
        .input('campaignId', sql.NVarChar(64), row.campaign_id).input('placement', sql.NVarChar(50), row.placement_code)
        .query(`UPDATE antojados_core.biz_tile_delivery_ledger SET status='viewable',viewable_at=SYSUTCDATETIME(),updated_at=SYSUTCDATETIME() WHERE delivery_token=@token;
          UPDATE antojados_core.biz_tile_delivery_campaigns SET impressions_count=impressions_count+1,budget_spent=budget_spent+@cost,
            quota_consumed=quota_consumed+1,status=CASE WHEN budget_spent+@cost>=budget_total THEN 'completed' ELSE status END,
            stop_reason=CASE WHEN budget_spent+@cost>=budget_total THEN 'BUDGET_EXHAUSTED' ELSE stop_reason END,updated_at=SYSUTCDATETIME() WHERE id=@campaignId;
          UPDATE antojados_core.biz_tile_campaign_placements SET impressions_count=impressions_count+1,budget_spent=budget_spent+@cost,updated_at=SYSUTCDATETIME()
            WHERE campaign_id=@campaignId AND placement_code=@placement;`);
      await tx.commit();
      await _emitEvent({ user_id: actorUserId, campaign_id: row.campaign_id, tile_id: row.tile_id, event_type: normalized,
        source_placement: row.placement_code, payload: { delivery_token: deliveryToken, ...metadata } });
      return { accepted: true, duplicate: false, billable: true, cost: Number(row.impression_cost) };
    } catch (error) { await tx.rollback(); throw error; }
  }
  const ledgerResult = await getPool('antojados').request().input('token', sql.NVarChar(128), deliveryToken)
    .query('SELECT TOP 1 * FROM antojados_core.biz_tile_delivery_ledger WHERE delivery_token=@token');
  const row = ledgerResult.recordset[0];
  if (!row) throw apiError('deliveryToken no encontrado', 404);
  const isTap = normalized === 'tile_tap';
  if (!isTap && !CONVERSIONS.has(normalized)) throw apiError('eventType de Tile inválido');
  const ikey = String(metadata.idempotencyKey || `${deliveryToken}:${normalized}:${metadata.destinationId || ''}:${metadata.action || ''}`);
  await getPool('antojados').request()
    .input('token', sql.NVarChar(128), deliveryToken).input('campaignId', sql.NVarChar(64), row.campaign_id)
    .input('tileId', sql.NVarChar(64), row.tile_id).input('id', sql.NVarChar(64), randomUUID())
    .input('ikey', sql.NVarChar(128), ikey).input('eventType', sql.NVarChar(80), normalized)
    .input('destinationType', sql.NVarChar(40), metadata.destinationType || null)
    .input('destinationId', sql.NVarChar(128), metadata.destinationId || null)
    .input('actor', sql.NVarChar(128), actorUserId || null).input('metadata', sql.NVarChar(sql.MAX), JSON.stringify(metadata))
    .query(`IF NOT EXISTS(SELECT 1 FROM antojados_core.biz_tile_conversion_events WHERE idempotency_key=@ikey)
      BEGIN
        INSERT INTO antojados_core.biz_tile_conversion_events(conversion_id,idempotency_key,delivery_token,campaign_id,tile_id,event_type,destination_type,destination_id,actor_user_id,metadata_json)
        VALUES(@id,@ikey,@token,@campaignId,@tileId,@eventType,@destinationType,@destinationId,@actor,@metadata);
        UPDATE antojados_core.biz_tile_delivery_campaigns SET taps_count=taps_count+CASE WHEN @eventType='tile_tap' THEN 1 ELSE 0 END,
          conversions_count=conversions_count+CASE WHEN @eventType<>'tile_tap' THEN 1 ELSE 0 END,updated_at=SYSUTCDATETIME() WHERE id=@campaignId;
        IF @eventType='tile_tap' UPDATE antojados_core.biz_tile_delivery_ledger SET status='tapped',tapped_at=COALESCE(tapped_at,SYSUTCDATETIME()),updated_at=SYSUTCDATETIME() WHERE delivery_token=@token;
      END`);
  await _emitEvent({ user_id: actorUserId, campaign_id: row.campaign_id, tile_id: row.tile_id, event_type: normalized,
    source_placement: row.placement_code, payload: { delivery_token: deliveryToken, ...metadata } });
  return { accepted: true, billable: false };
}

module.exports = { createTile, listTiles, getTile, deleteTile, submitToModeration, reviewTile,
  createCampaign, setCampaignStatus, listCampaigns, getConsumption, getAllWithConsumption,
  selectForPlacement, recordDeliveryEvent, resolveSponsorContext,
  assignTilesProduct, hasTilesCapacity };
