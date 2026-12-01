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

  // Includes password_hash, only for verifying the current password
  async findAuthById(id) {
    const { rows } = await query('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] || null;
  },

  // Pass only what changes; null/undefined keeps the existing value
  async updateCredentials(id, { email, passwordHash }) {
    const { rows } = await query(
      `UPDATE users SET
         email = COALESCE($2, email),
         password_hash = COALESCE($3, password_hash)
       WHERE id = $1
       RETURNING id, email, role`,
      [id, email ?? null, passwordHash ?? null]
    );
    return rows[0] || null;
  },
};

export default User;