import { query } from '../db.js';

// Shape sent to the frontend
const toApi = (row) => ({
  id: row.id,
  title: row.title,
  category: row.category,
  type: row.type, // 'Image' | 'Video'
  url: row.url, // full-size file
  thumbnail: row.thumbnail_url, // optimized preview for the grid
  featured: row.featured,
  createdAt: row.created_at,
});

const Media = {
  async list({ category, featured } = {}) {
    const where = [];
    const params = [];

    if (category && category !== 'All') {
      params.push(category);
      where.push(`category = $${params.length}`);
    }
    if (featured) where.push('featured = TRUE');

    const { rows } = await query(
      `SELECT * FROM media
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC`,
      params
    );
    return rows.map(toApi);
  },

  // Random photos (never videos), optionally limited to a category or to featured ones.
  // Returns raw rows, because the route builds its own image URL from public_id.
  async random({ category, featured, limit = 1 } = {}) {
    const where = [`type = 'Image'`];
    const params = [];

    if (category && category !== 'All') {
      params.push(category);
      where.push(`category = $${params.length}`);
    }
    if (featured) where.push('featured = TRUE');

    params.push(limit);
    const { rows } = await query(
      `SELECT * FROM media
       WHERE ${where.join(' AND ')}
       ORDER BY RANDOM()
       LIMIT $${params.length}`,
      params
    );
    return rows;
  },

  // Raw row (includes public_id / resource_type, needed for deleting on Cloudinary)
  async findRawById(id) {
    const { rows } = await query('SELECT * FROM media WHERE id = $1', [id]);
    return rows[0] || null;
  },

  async create({ title, category, type, resourceType, url, thumbnailUrl, publicId }) {
    const { rows } = await query(
      `INSERT INTO media (title, category, type, resource_type, url, thumbnail_url, public_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [title, category, type, resourceType, url, thumbnailUrl, publicId]
    );
    return toApi(rows[0]);
  },

  async update(id, { title, category, featured }) {
    const { rows } = await query(
      `UPDATE media SET
         title = COALESCE($2, title),
         category = COALESCE($3, category),
         featured = COALESCE($4, featured)
       WHERE id = $1
       RETURNING *`,
      [id, title ?? null, category ?? null, featured ?? null]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },

  async remove(id) {
    await query('DELETE FROM media WHERE id = $1', [id]);
  },

  async stats() {
    const { rows } = await query(`
      SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE type = 'Image')::int AS images,
        COUNT(*) FILTER (WHERE type = 'Video')::int AS videos,
        COUNT(*) FILTER (WHERE featured)::int AS featured
      FROM media
    `);
    return rows[0];
  },
};

export default Media;
