'use strict';

const { getPool, sql } = require('../../db');

async function listPlaces({ query, limit, offset }) {
  const escaped = query.replace(/[~%_\[]/g, '~$&');
  const result = await getPool('antojados').request()
    .input('query', sql.NVarChar(200), escaped)
    .input('limit', sql.Int, limit)
    .input('offset', sql.Int, offset)
    .query(`
      SELECT p.place_id, p.name, p.address, p.city_code
      FROM antojados_core.soc_places p
      WHERE p.status = 'active'
        AND p.lat BETWEEN -90 AND 90 AND p.lng BETWEEN -180 AND 180
        AND NOT (p.lat = 0 AND p.lng = 0)
        AND EXISTS (SELECT 1 FROM antojados_core.biz_tenants t
          JOIN antojados_core.sys_instancia i ON i.tenant_id = t.id
          WHERE t.id = p.gt_tenant_id AND i.instance_type = 'sponsor' AND i.status = 'active')
        AND (@query = '' OR p.name LIKE '%' + @query + '%' ESCAPE '~'
          OR p.address LIKE '%' + @query + '%' ESCAPE '~')
      ORDER BY p.name, p.place_id OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return result.recordset;
}

async function nearbyPlaces({ lat, lng, accuracy, limit, offset }) {
  const result = await getPool('antojados').request()
    .input('lat', sql.Float, lat)
    .input('lng', sql.Float, lng)
    .input('accuracy', sql.Float, accuracy)
    .input('limit', sql.Int, limit)
    .input('offset', sql.Int, offset)
    .query(`
      DECLARE @position geography = geography::Point(@lat, @lng, 4326);
      SELECT p.place_id, p.name, p.address, p.city_code, d.distance_m
      FROM antojados_core.soc_places p
      CROSS APPLY (SELECT @position.STDistance(geography::Point(
        CASE WHEN p.lat BETWEEN -90 AND 90 THEN p.lat ELSE 0 END,
        CASE WHEN p.lng BETWEEN -180 AND 180 THEN p.lng ELSE 0 END, 4326)) AS distance_m) d
      WHERE p.status = 'active'
        AND p.lat BETWEEN -90 AND 90 AND p.lng BETWEEN -180 AND 180
        AND NOT (p.lat = 0 AND p.lng = 0)
        AND EXISTS (SELECT 1 FROM antojados_core.biz_tenants t
          JOIN antojados_core.sys_instancia i ON i.tenant_id = t.id
          WHERE t.id = p.gt_tenant_id AND i.instance_type = 'sponsor' AND i.status = 'active')
        AND d.distance_m <= 20 + CASE WHEN @accuracy < 20 THEN @accuracy ELSE 20 END
      ORDER BY d.distance_m, p.place_id OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY
    `);
  return result.recordset;
}

async function getReview(postId) {
  const result = await getPool('antojados').request()
    .input('post_id', sql.NVarChar(64), postId)
    .query(`
      SELECT r.post_id, r.place_id, p.name AS place_name,
        r.taste, r.price, r.service, r.cleanliness, r.ambience, r.wait_time
      FROM antojados_core.neta_reviews r
      JOIN antojados_core.soc_posts s ON s.post_id = r.post_id
      JOIN antojados_core.soc_places p ON p.place_id = r.place_id
      WHERE r.post_id = @post_id AND s.channel = 'neta' AND s.status = 'active'
    `);
  return result.recordset[0] || null;
}

async function getPlaceSummary(placeId) {
  const pool = getPool('antojados');
  const exists = await pool.request()
    .input('place_id', sql.NVarChar(64), placeId)
    .query(`SELECT place_id FROM antojados_core.soc_places WHERE place_id = @place_id AND status = 'active'`);
  if (!exists.recordset.length) return null;
  const result = await pool.request()
    .input('place_id', sql.NVarChar(64), placeId)
    .execute('antojados_core.usp_neta_rating_summary');
  return { place_id: placeId, criteria: result.recordset };
}

async function getTenantSummary(tenantId, userId) {
  const pool = getPool('antojados');
  const authorization = await pool.request()
    .input('tenant_id', sql.NVarChar(64), tenantId)
    .input('user_id', sql.NVarChar(64), userId)
    .query(`
      SELECT TOP (1) t.id
      FROM antojados_core.biz_tenants t
      JOIN antojados_core.sys_instancia i ON i.tenant_id = t.id
      JOIN antojados_core.biz_tenant_users u ON u.instance_id = i.instance_id
      WHERE t.id = @tenant_id AND u.user_id = @user_id AND u.status = 'active'
        AND i.instance_type = 'sponsor' AND i.status = 'active'
    `);
  if (!authorization.recordset.length) return null;
  const result = await pool.request()
    .input('tenant_id', sql.NVarChar(64), tenantId)
    .execute('antojados_core.usp_neta_rating_summary');
  return { tenant_id: tenantId, criteria: result.recordset };
}

module.exports = { listPlaces, nearbyPlaces, getReview, getPlaceSummary, getTenantSummary };
