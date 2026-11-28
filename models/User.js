import { query } from '../db.js';

const User = {
  async findByEmail(email) {
    const { rows } = await query('SELECT * FROM users WHERE email = $1', [
      email.toLowerCase().trim(),
    ]);
    return rows[0] || null;
  },

  async findById(id) {
    const { rows } = await query(
      'SELECT id, email, role, created_at FROM users WHERE id = $1',
      [id]
    );
    return rows[0] || null;
  },
};

export default User;