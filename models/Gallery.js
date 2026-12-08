import crypto from 'crypto';
import { query } from '../db.js';
import cloudinary from '../cloudinary.js';

const getSiteUrl = () =>
  (process.env.SITE_URL || 'https://lux-productions-client.vercel.app').trim().replace(/\/$/, '');

// 24 URL-safe characters (144 bits), impossible to guess
const newToken = () => crypto.randomBytes(18).toString('base64url');

export const folderFor = (galleryId) => `lux-galleries/g${galleryId}`;

// ---------- URL builders ----------

const thumbUrl = (row) =>
  row.resource_type === 'video'
    ? cloudinary.url(row.public_id, {
        resource_type: 'video',
        format: 'jpg', // a still frame from the video
        secure: true,
        transformation: [{ width: 600, crop: 'limit', start_offset: 'auto' }],
      })
    : cloudinary.url(row.public_id, {
        resource_type: 'image',
        secure: true,
        transformation: [{ width: 600, crop: 'limit', quality: 'auto', fetch_format: 'auto' }],
      });

// Images: optimized full view. Videos: the original file (large videos can't be transcoded on the fly).
const previewUrl = (row) =>
  row.resource_type === 'video'
    ? cloudinary.url(row.public_id, { resource_type: 'video', format: row.format || 'mp4', secure: true })
    : cloudinary.url(row.public_id, {
        resource_type: 'image',
        secure: true,
        transformation: [{ width: 1800, crop: 'limit', quality: 'auto', fetch_format: 'auto' }],
      });

// The untouched original, forced to download
const downloadUrl = (row) =>
  cloudinary.url(row.public_id, {
    resource_type: row.resource_type,
    format: row.format || undefined,
    secure: true,
    flags: 'attachment',
  });

// ---------- Shapes sent to the frontend ----------

export const itemToApi = (row, allowDownloads = true) => ({
  id: row.id,
  type: row.resource_type === 'video' ? 'Video' : 'Image',
  name: row.original_name,
  thumb: thumbUrl(row),
  preview: previewUrl(row),
  download: allowDownloads ? downloadUrl(row) : null,
  width: row.width,
  height: row.height,
  duration: row.duration,
});

export const galleryToApi = (row) => ({
  id: row.id,
  title: row.title,
  clientName: row.client_name,
  clientEmail: row.client_email,
  message: row.message,
  allowDownloads: row.allow_downloads,
  isActive: row.is_active,
  viewCount: row.view_count,
  lastViewedAt: row.last_viewed_at,
  createdAt: row.created_at,
  // Home page + query string, so it works without any Vercel rewrite rules
  link: `${getSiteUrl()}/?gallery=${row.token}`,
  itemCount: row.item_count,
  imageCount: row.image_count,
  videoCount: row.video_count,
  totalBytes: row.total_bytes,
  cover: row.cover_public_id
    ? thumbUrl({ resource_type: 'image', public_id: row.cover_public_id })
    : null,
});

// What a client is allowed to see (no email, token or stats)
export const publicGalleryToApi = (row) => ({
  title: row.title,
  clientName: row.client_name,
  message: row.message,
  allowDownloads: row.allow_downloads,
  itemCount: row.item_count,
  imageCount: row.image_count,
  videoCount: row.video_count,
  createdAt: row.created_at,
});

// A gallery plus its counts and cover image
const SUMMARY = `
  SELECT
    g.*,
    COALESCE(s.item_count, 0)::int AS item_count,
    COALESCE(s.image_count, 0)::int AS image_count,
    COALESCE(s.video_count, 0)::int AS video_count,
    COALESCE(s.total_bytes, 0)::float8 AS total_bytes,
    c.public_id AS cover_public_id
  FROM galleries g
  LEFT JOIN LATERAL (
    SELECT
      COUNT(*) AS item_count,
      COUNT(*) FILTER (WHERE resource_type = 'image') AS image_count,
      COUNT(*) FILTER (WHERE resource_type = 'video') AS video_count,
      COALESCE(SUM(bytes), 0) AS total_bytes
    FROM gallery_items i
    WHERE i.gallery_id = g.id
  ) s ON TRUE
  LEFT JOIN LATERAL (
    SELECT public_id FROM gallery_items i
    WHERE i.gallery_id = g.id AND i.resource_type = 'image'
    ORDER BY i.id
    LIMIT 1
  ) c ON TRUE
`;

const Gallery = {
  async list() {
    const { rows } = await query(`${SUMMARY} ORDER BY g.created_at DESC`);
    return rows;
  },

  async findById(id) {
    const { rows } = await query(`${SUMMARY} WHERE g.id = $1`, [id]);
    return rows[0] || null;
  },

  async findActiveByToken(token) {
    const { rows } = await query(`${SUMMARY} WHERE g.token = $1 AND g.is_active = TRUE`, [token]);
    return rows[0] || null;
  },

  async create({ title, clientName, clientEmail, message, allowDownloads }) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { rows } = await query(
          `INSERT INTO galleries (token, title, client_name, client_email, message, allow_downloads)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [newToken(), title, clientName, clientEmail, message, allowDownloads]
        );
        return rows[0];
      } catch (err) {
        if (err.code === '23505') continue; // token collision, try a new one
        throw err;
      }
    }
    throw new Error('Could not generate a unique gallery link');
  },

  async update(id, { title, clientName, clientEmail, message, allowDownloads, isActive }) {
    const { rowCount } = await query(
      `UPDATE galleries SET
         title = COALESCE($2::text, title),
         client_name = COALESCE($3::text, client_name),
         client_email = COALESCE($4::text, client_email),
         message = COALESCE($5::text, message),
         allow_downloads = COALESCE($6::boolean, allow_downloads),
         is_active = COALESCE($7::boolean, is_active)
       WHERE id = $1`,
      [
        id,
        title ?? null,
        clientName ?? null,
        clientEmail ?? null,
        message ?? null,
        allowDownloads ?? null,
        isActive ?? null,
      ]
    );
    return rowCount ? Gallery.findById(id) : null;
  },

  // Issues a brand-new link; the old one stops working immediately
  async regenerateToken(id) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const { rowCount } = await query('UPDATE galleries SET token = $2 WHERE id = $1', [id, newToken()]);
        return rowCount ? Gallery.findById(id) : null;
      } catch (err) {
        if (err.code === '23505') continue;
        throw err;
      }
    }
    throw new Error('Could not generate a unique gallery link');
  },

  async markViewed(id) {
    await query('UPDATE galleries SET view_count = view_count + 1, last_viewed_at = NOW() WHERE id = $1', [id]);
  },

  async remove(id) {
    const { rowCount } = await query('DELETE FROM galleries WHERE id = $1', [id]);
    return rowCount > 0;
  },

  // ---------- Items ----------

  // Keyset pagination: pass the last id you received as `after`
  async listItems(galleryId, { after = 0, limit = 60, type } = {}) {
    const params = [galleryId, after, limit + 1];
    let typeClause = '';
    if (type === 'image' || type === 'video') {
      params.push(type);
      typeClause = 'AND resource_type = $4';
    }
    const { rows } = await query(
      `SELECT * FROM gallery_items
       WHERE gallery_id = $1 AND id > $2 ${typeClause}
       ORDER BY id ASC
       LIMIT $3`,
      params
    );
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return { rows: page, nextCursor: hasMore ? page[page.length - 1].id : null };
  },

  async addItems(galleryId, items) {
    const { rows } = await query(
      `INSERT INTO gallery_items
         (gallery_id, public_id, resource_type, format, original_name, bytes, width, height, duration)
       SELECT $1::int, t.public_id, t.resource_type, t.format, t.original_name, t.bytes, t.width, t.height, t.duration
       FROM unnest(
         $2::text[], $3::text[], $4::text[], $5::text[], $6::bigint[], $7::int[], $8::int[], $9::real[]
       ) AS t(public_id, resource_type, format, original_name, bytes, width, height, duration)
       ON CONFLICT (public_id) DO NOTHING
       RETURNING *`,
      [
        galleryId,
        items.map((i) => i.publicId),
        items.map((i) => i.resourceType),
        items.map((i) => i.format),
        items.map((i) => i.originalName),
        items.map((i) => i.bytes),
        items.map((i) => i.width),
        items.map((i) => i.height),
        items.map((i) => i.duration),
      ]
    );
    return rows;
  },

  async findItemsByIds(galleryId, ids) {
    const { rows } = await query(
      'SELECT * FROM gallery_items WHERE gallery_id = $1 AND id = ANY($2::int[])',
      [galleryId, ids]
    );
    return rows;
  },

  async removeItems(galleryId, ids) {
    await query('DELETE FROM gallery_items WHERE gallery_id = $1 AND id = ANY($2::int[])', [galleryId, ids]);
  },
};

export default Gallery;