import { query } from '../db.js';

const Category = {
  async list() {
    const { rows } = await query('SELECT name FROM media_categories ORDER BY id ASC');
    return rows.map((row) => row.name);
  },

  // Returns the saved name, or null if a category with that name already exists
  async create(name) {
    const { rows } = await query(
      `INSERT INTO media_categories (name)
       VALUES ($1)
       ON CONFLICT DO NOTHING
       RETURNING name`,
      [name]
    );
    return rows[0]?.name ?? null;
  },
};

export default Category;