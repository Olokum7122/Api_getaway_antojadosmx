'use strict';
/**
 * analyticsResolver.js — Resolver de Analíticas (GT Web)
 *
 * ══════════════════════════════════════════════════════════════════════════════
 * DOMINIO:      AntojadosMX — Analíticas y Métricas (GT Web)
 * RESPONSABLE:  Consultar engagement, place scores, user scores,
 *               tenant summary, sponsor metrics y tile performance
 *               desde la base de datos de analíticas (esquema gt_antojados).
 *
 * NO HACE:
 *   - No transforma datos (lo hace analyticsMapper)
 *   - No expone rutas HTTP
 *
 * TABLAS QUE TOCA:
 *   gt_antojados.usp_api_engagement_v2         → engagement
 *   gt_antojados.usp_api_place_scores_v2        → place scores
 *   gt_antojados.food_user_score_pmonth         → user score
 *   gt_antojados.analytics_antojados_user_summary → user summary
 *   gt_antojados.usp_api_tenant_summary_v2      → tenant summary
 *   gt_antojados.usp_api_sponsor_metrics_v2     → sponsor metrics
 *   gt_antojados.food_tile_performance_pmonth   → tile performance
 *
 * REFERENCIAS:
 *   - analyticsMapper.js, analytics.service.js
 * ══════════════════════════════════════════════════════════════════════════════
 */

const { getPool, sql } = require('./_shared');
const { normalizeScopeFilter } = require('./_scope');

async function getEngagement({ place_id, city_code, year, month }) {
  const scope = normalizeScopeFilter(arguments[0] || {});
  const result = await getPool('analytics').request()
    // Contrato real de usp_api_engagement_v2: @place_id (no @id). Verificado en sys.parameters.
    .input('place_id', sql.NVarChar(64), place_id || null)
    .input('scope_level', sql.NVarChar(20), scope.scope_level || null)
    .input('scope_code', sql.NVarChar(64), scope.scope_code || null)
    .input('city_code', sql.NVarChar(30), scope.city_code_legacy || null)
    .input('year', sql.SmallInt, year ? parseInt(year, 10) : null)
    .input('month', sql.TinyInt, month ? parseInt(month, 10) : null)
    .execute('gt_antojados.usp_api_engagement_v2');
  return result.recordset;
}

async function getPlaceScores(payload) {
  const { year, month, category, limit } = payload;
  const scope = normalizeScopeFilter(payload);
  const result = await getPool('analytics').request()
    .input('scope_level', sql.NVarChar(20), scope.scope_level || null)
    .input('scope_code', sql.NVarChar(64), scope.scope_code || null)
    .input('city_code', sql.NVarChar(30), scope.city_code_legacy || null)
    .input('year', sql.SmallInt, year ? parseInt(year, 10) : null)
    .input('month', sql.TinyInt, month ? parseInt(month, 10) : null)
    .input('category', sql.NVarChar(80), category || null)
    .input('limit', sql.Int, limit)
    .execute('gt_antojados.usp_api_place_scores_v2');
  return result.recordset;
}

// Nombre y metricas del lugar viven en soc_places (BD app); el SP de analytics
// solo devuelve place_id. Se agregan campos sin quitar ninguno de los existentes.
async function enrichPlaceScores(rows) {
  if (!rows.length) return [];
  const req = (await getPool('antojados')).request();
  const names = rows.map((r, i) => { req.input(`p${i}`, sql.NVarChar(64), String(r.place_id)); return `@p${i}`; });
  const result = await req.query(`
    SELECT place_id, name, category, avg_rating, post_count, verified, saves_count
    FROM antojados_core.soc_places WHERE place_id IN (${names.join(',')})`);
  const byId = new Map(result.recordset.map((p) => [p.place_id, p]));
  return rows
    .filter((r) => byId.has(String(r.place_id)))
    .map((r) => {
      const p = byId.get(String(r.place_id));
      return {
        ...r,
        id: r.place_id,
        place_name: p.name,
        category: r.category || p.category,
        rank_position: r.rank_in_city,
        avg_rating: Number(p.avg_rating || 0),
        post_count: Number(p.post_count || 0),
        verified_visit_count: p.verified ? 1 : 0,
        saves_count: Number(p.saves_count || 0),
      };
    });
}

// Respaldo mientras food_place_score_pmonth no tenga datos reales: ranking en
// vivo con lo que ya miden los lugares (rating, posts publicados, guardados).
async function getLivePlaceRanking(payload) {
  const { category, limit } = payload;
  const scope = normalizeScopeFilter(payload);
  const city = scope.scope_level === 'ciudad' ? scope.scope_code : (scope.city_code_legacy || null);
  const result = await (await getPool('antojados')).request()
    .input('city', sql.NVarChar(30), city || null)
    .input('category', sql.NVarChar(80), category || null)
    .input('limit', sql.Int, limit)
    .query(`
      SELECT TOP (@limit) place_id, name, category, city_code, zone_code, avg_rating, post_count, verified, saves_count,
             CAST(avg_rating * 4.0 + LOG(post_count + 1) * 2.0 + LOG(saves_count + 1) * 2.0 AS FLOAT) AS score
      FROM antojados_core.soc_places
      WHERE status = 'active' AND place_id NOT LIKE 'smoke-%'
        AND (@city IS NULL OR city_code = @city)
        AND (@category IS NULL OR category = @category)
      ORDER BY score DESC, post_count DESC, name ASC`);
  const year = new Date().getFullYear();
  const month = new Date().getMonth() + 1;
  return result.recordset.map((p, i) => ({
    id: p.place_id, place_id: p.place_id, place_name: p.name, category: p.category,
    city_code: p.city_code, zone_code: p.zone_code, score: p.score,
    rank_in_city: i + 1, rank_in_category: i + 1, rank_position: i + 1,
    avg_rating: Number(p.avg_rating || 0), post_count: Number(p.post_count || 0),
    verified_visit_count: p.verified ? 1 : 0, saves_count: Number(p.saves_count || 0),
    period_year: year, period_month: month,
  }));
}

async function getUserScore({ user_id, year, month }) {
  const now = new Date();
  const y = parseInt(year || now.getFullYear(), 10);
  const m = parseInt(month || now.getMonth() + 1, 10);
  const result = await getPool('analytics').request()
    .input('userId', sql.NVarChar(64), user_id)
    .input('year', sql.SmallInt, y)
    .input('month', sql.TinyInt, m)
    .query(`
      SELECT user_id, period_year, period_month, city_code,
             post_count, likes_total, comments_total, shares_total,
             verified_visits_count, unique_places_visited,
             rewards_earned, engagement_score, reputation_rank_in_city,
             materialized_at
      FROM gt_antojados.food_user_score_pmonth
      WHERE user_id = @userId AND period_year = @year AND period_month = @month
  `);
  return result.recordset[0] || null;
}

async function getUserList(payload) {
  const { search } = payload || {};
  const term = String(search || '').trim();
  const rawLimit = parseInt(payload?.limit, 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
  const result = await getPool('analytics').request()
    .input('limit', sql.Int, limit)
    .input('search', sql.NVarChar(120), term || null)
    .query(`
      SELECT TOP (@limit)
             user_id, display_name, username, city_code, avatar_url,
             reputation_level, verified_reviewer,
             period_year, period_month,
             posts_total, followers_total, engagement_score
      FROM gt_antojados.analytics_antojados_user_summary
      WHERE @search IS NULL
         OR display_name LIKE CHAR(37) + @search + CHAR(37)
         OR username     LIKE CHAR(37) + @search + CHAR(37)
         OR user_id      LIKE CHAR(37) + @search + CHAR(37)
      ORDER BY engagement_score DESC, display_name ASC
    `);
  return result.recordset;
}

async function getUserSummary({ user_id }) {
  const result = await getPool('analytics').request()
    .input('userId', sql.NVarChar(64), user_id)
    .query(`
      SELECT user_id, display_name, username, city_code, avatar_url,
             reputation_level, verified_reviewer,
             period_year, period_month,
             posts_total, likes_received_total, comments_received_total, shares_received_total,
             saved_places_total, following_total, following_users_total, following_places_total,
             followers_total,
             posts_created_month, likes_given_month, comments_made_month, shares_made_month,
             verified_visits_count, unique_places_visited, rewards_earned,
             engagement_score, reputation_rank_in_city, materialized_at
      FROM gt_antojados.analytics_antojados_user_summary
      WHERE user_id = @userId
    `);
  return result.recordset[0] || null;
}

async function getTenantSummary(payload) {
  const { place_id, tenant_instance_id, category, year, month, limit } = payload;
  const scope = normalizeScopeFilter(payload);
  const result = await getPool('analytics').request()
    .input('tenant_instance_id', sql.NVarChar(64), tenant_instance_id || null)
    // Contrato real de usp_api_tenant_summary_v2: @place_id (no @id).
    .input('place_id', sql.NVarChar(64), place_id || null)
    .input('scope_level', sql.NVarChar(20), scope.scope_level || null)
    .input('scope_code', sql.NVarChar(64), scope.scope_code || null)
    .input('city_code', sql.NVarChar(30), scope.city_code_legacy || null)
    .input('category', sql.NVarChar(80), category || null)
    .input('year', sql.SmallInt, year ? parseInt(year, 10) : null)
    .input('month', sql.TinyInt, month ? parseInt(month, 10) : null)
    .input('limit', sql.Int, limit)
    .execute('gt_antojados.usp_api_tenant_summary_v2');
  return result.recordset;
}

async function getSponsorMetrics(payload) {
  const { tenant_instance_id, place_id, category, post_type, year, month, limit } = payload;
  const scope = normalizeScopeFilter(payload);
  const result = await getPool('analytics').request()
    .input('tenant_instance_id', sql.NVarChar(64), tenant_instance_id || null)
    // Contrato real de usp_api_sponsor_metrics_v2: @place_id (no @id) y @post_type (no @feed_type).
    .input('place_id', sql.NVarChar(64), place_id || null)
    .input('scope_level', sql.NVarChar(20), scope.scope_level || null)
    .input('scope_code', sql.NVarChar(64), scope.scope_code || null)
    .input('city_code', sql.NVarChar(30), scope.city_code_legacy || null)
    .input('category', sql.NVarChar(80), category || null)
    .input('post_type', sql.NVarChar(40), post_type || null)
    .input('year', sql.SmallInt, year ? parseInt(year, 10) : null)
    .input('month', sql.TinyInt, month ? parseInt(month, 10) : null)
    .input('limit', sql.Int, limit)
    .execute('gt_antojados.usp_api_sponsor_metrics_v2');
  return result.recordset;
}

async function getTilePerformance({ tenant_id, tile_id, placement, city_code, year, month, limit }) {
  const req = getPool('analytics').request().input('limit', sql.Int, limit);
  let where = 'WHERE 1=1';
  if (tenant_id) { req.input('tenantId', sql.NVarChar(64), tenant_id); where += ' AND tenant_id = @tenantId'; }
  if (tile_id) { req.input('tileId', sql.NVarChar(64), tile_id); where += ' AND tile_id = @tileId'; }
  if (placement) { req.input('placement', sql.NVarChar(50), placement); where += ' AND placement = @placement'; }
  if (city_code) { req.input('cityCode', sql.NVarChar(30), city_code); where += ' AND city_code = @cityCode'; }
  if (year) { req.input('year', sql.SmallInt, parseInt(year, 10)); where += ' AND period_year = @year'; }
  if (month) { req.input('month', sql.TinyInt, parseInt(month, 10)); where += ' AND period_month = @month'; }
  const result = await req.query(`
    SELECT TOP (@limit)
           tile_id, tenant_id, placement, city_code,
           period_year, period_month,
           views_count, clicks_count, follows_count, ctr, follow_rate, materialized_at
    FROM gt_antojados.food_tile_performance_pmonth
    ${where}
    ORDER BY period_year DESC, period_month DESC, views_count DESC, tile_id ASC
  `);
  return result.recordset;
}

module.exports = {
  getEngagement,
  getPlaceScores,
  enrichPlaceScores,
  getLivePlaceRanking,
  getUserScore,
  getUserList,
  getUserSummary,
  getTenantSummary,
  getSponsorMetrics,
  getTilePerformance,
};
