'use strict';

function mapWardrobe(row, postId) {
  const coordinates = Number.isFinite(row.lat) && Number.isFinite(row.lng) &&
    Math.abs(row.lat) <= 90 && Math.abs(row.lng) <= 180 && !(row.lat === 0 && row.lng === 0)
    ? { lat: row.lat, lng: row.lng } : null;
  if (row.maps && !coordinates) console.warn('[feed] Ubicación sponsor no disponible para post', postId);
  return { whatsapp: Boolean(row.whatsapp), maps: Boolean(row.maps) && !!coordinates, coordinates };
}

module.exports = { mapWardrobe };
