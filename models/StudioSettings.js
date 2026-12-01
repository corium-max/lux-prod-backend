import { query } from '../db.js';

const toApi = (row) => ({
  name: row.name,
  email: row.email,
  phone: row.phone,
  location: row.location,
  instagram: row.instagram,
  tiktok: row.tiktok,
  updatedAt: row.updated_at,
});

const StudioSettings = {
  async get() {
    const { rows } = await query('SELECT * FROM studio_settings WHERE id = 1');
    return rows[0] ? toApi(rows[0]) : null;
  },

  // Expects a complete, already-validated object
  async update({ name, email, phone, location, instagram, tiktok }) {
    const { rows } = await query(
      `UPDATE studio_settings SET
         name = $1,
         email = $2,
         phone = $3,
         location = $4,
         instagram = $5,
         tiktok = $6,
         updated_at = NOW()
       WHERE id = 1
       RETURNING *`,
      [name, email, phone, location, instagram, tiktok]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },
};

export default StudioSettings;