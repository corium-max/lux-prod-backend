import { query } from '../db.js';

// Dates are formatted in SQL so they reach the frontend as plain
// "YYYY-MM-DD" strings (no JS Date / timezone shifting)
const COLUMNS = `
  id, title, description, discount, discount_type, promo_code,
  to_char(start_date, 'YYYY-MM-DD') AS start_date,
  to_char(end_date, 'YYYY-MM-DD') AS end_date,
  active, created_at
`;

// Shape sent to the frontend
const toApi = (row) => ({
  id: row.id,
  title: row.title,
  description: row.description,
  discount: row.discount,
  discountType: row.discount_type, // 'Percentage' | 'Fixed'
  promoCode: row.promo_code,
  startDate: row.start_date,
  endDate: row.end_date,
  active: row.active,
  createdAt: row.created_at,
});

const Offer = {
  // Admin: everything, newest first
  async listAll() {
    const { rows } = await query(
      `SELECT ${COLUMNS} FROM offers ORDER BY created_at DESC, id DESC`
    );
    return rows.map(toApi);
  },

  // Public website: only offers that are live today (Nairobi time)
  async listPublic() {
    const { rows } = await query(
      `SELECT ${COLUMNS} FROM offers
       WHERE active = TRUE
         AND start_date <= (NOW() AT TIME ZONE 'Africa/Nairobi')::date
         AND end_date >= (NOW() AT TIME ZONE 'Africa/Nairobi')::date
       ORDER BY end_date ASC, id DESC`
    );
    return rows.map(toApi);
  },

  async findById(id) {
    const { rows } = await query(`SELECT ${COLUMNS} FROM offers WHERE id = $1`, [id]);
    return rows[0] ? toApi(rows[0]) : null;
  },

  async create({ title, description, discount, discountType, promoCode, startDate, endDate, active }) {
    const { rows } = await query(
      `INSERT INTO offers
         (title, description, discount, discount_type, promo_code, start_date, end_date, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${COLUMNS}`,
      [title, description, discount, discountType, promoCode, startDate, endDate, active]
    );
    return toApi(rows[0]);
  },

  // Expects a complete, already-validated offer (the route merges the patch)
  async update(id, { title, description, discount, discountType, promoCode, startDate, endDate, active }) {
    const { rows } = await query(
      `UPDATE offers SET
         title = $2,
         description = $3,
         discount = $4,
         discount_type = $5,
         promo_code = $6,
         start_date = $7,
         end_date = $8,
         active = $9
       WHERE id = $1
       RETURNING ${COLUMNS}`,
      [id, title, description, discount, discountType, promoCode, startDate, endDate, active]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },

  async remove(id) {
    const { rowCount } = await query('DELETE FROM offers WHERE id = $1', [id]);
    return rowCount > 0;
  },
};

export default Offer;