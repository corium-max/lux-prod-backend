import { query } from '../db.js';

// Shape sent to the frontend
const toApi = (row) => ({
  id: row.id,
  name: row.name,
  category: row.category,
  price: row.price,
  duration: row.duration,
  description: row.description,
  features: row.features || [],
  active: row.active,
  premium: row.premium,
  createdAt: row.created_at,
});

const Package = {
  // activeOnly = true  -> what the public website should see
  // activeOnly = false -> everything, for the admin dashboard
  async list({ activeOnly = false, category } = {}) {
    const where = [];
    const params = [];

    if (activeOnly) where.push('active = TRUE');
    if (category && category !== 'All') {
      params.push(category);
      where.push(`category = $${params.length}`);
    }

    const { rows } = await query(
      `SELECT * FROM packages
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY price ASC, id ASC`,
      params
    );
    return rows.map(toApi);
  },

  async findById(id) {
    const { rows } = await query('SELECT * FROM packages WHERE id = $1', [id]);
    return rows[0] ? toApi(rows[0]) : null;
  },

  async create({ name, category, price, duration, description, features, active, premium }) {
    const { rows } = await query(
      `INSERT INTO packages (name, category, price, duration, description, features, active, premium)
       VALUES ($1, $2, $3, $4, $5, $6::text[], $7, $8)
       RETURNING *`,
      [
        name,
        category ?? 'Photography',
        price ?? 0,
        duration ?? '',
        description ?? '',
        features ?? [],
        active ?? true,
        premium ?? false,
      ]
    );
    return toApi(rows[0]);
  },

  // Partial update: any field left undefined/null keeps its current value
  async update(id, { name, category, price, duration, description, features, active, premium }) {
    const { rows } = await query(
      `UPDATE packages SET
         name = COALESCE($2, name),
         category = COALESCE($3, category),
         price = COALESCE($4, price),
         duration = COALESCE($5, duration),
         description = COALESCE($6, description),
         features = COALESCE($7::text[], features),
         active = COALESCE($8, active),
         premium = COALESCE($9, premium)
       WHERE id = $1
       RETURNING *`,
      [
        id,
        name ?? null,
        category ?? null,
        price ?? null,
        duration ?? null,
        description ?? null,
        features ?? null,
        active ?? null,
        premium ?? null,
      ]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },

  async remove(id) {
    const { rowCount } = await query('DELETE FROM packages WHERE id = $1', [id]);
    return rowCount > 0;
  },
};

export default Package;