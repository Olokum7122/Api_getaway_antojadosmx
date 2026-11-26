'use strict';

function normalizeMediaGallery(mediaGallery, fallbackUrl, mediaType = 'photo') {
  if (mediaGallery != null && !Array.isArray(mediaGallery)) {
    throw Object.assign(new Error('media_gallery debe ser una lista'), { status: 400 });
  }
  const normalized = (mediaGallery || []).map((item, index) => {
    const candidate = typeof item === 'string' ? { media_url: item } : item;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      throw Object.assign(new Error(`Medio inválido en posición ${index + 1}`), { status: 400 });
    }
    const mediaUrl = candidate.media_url || candidate.feed_url || candidate.full_url || candidate.url;
    if (typeof mediaUrl !== 'string' || !mediaUrl.trim()) {
      throw Object.assign(new Error(`Falta URL del medio en posición ${index + 1}`), { status: 400 });
    }
    return {
      media_type: candidate.media_type || mediaType,
      media_url: mediaUrl,
      sort_order: Number.isInteger(candidate.sort_order) ? candidate.sort_order : index,
      asset_id: candidate.asset_id || candidate.intake_id || null,
      thumb_url: candidate.thumb_url || candidate.media_thumbnail_url || null,
      feed_url: candidate.feed_url || mediaUrl,
      full_url: candidate.full_url || mediaUrl,
    };
  });
  if (normalized.length === 0 && fallbackUrl) {
    normalized.push({ media_type: mediaType, media_url: fallbackUrl, sort_order: 0, asset_id: null, thumb_url: null, feed_url: fallbackUrl, full_url: fallbackUrl });
  }
  return normalized;
}

module.exports = { normalizeMediaGallery };
