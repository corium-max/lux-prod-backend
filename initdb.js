import { query } from './db.js';

export async function initDB() {
  // Users table (admins)
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role VARCHAR(50) NOT NULL DEFAULT 'admin',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  console.log('✅ Tables ready');

  await seedAdmin();
}

// Creates (or updates) the single allowed admin from .env
async function seedAdmin() {
  const email = process.env.ADMIN_EMAIL?.toLowerCase().trim();
  const hash = process.env.ADMIN_PASSWORD_HASH?.trim();

  if (!email || !hash) {
    console.warn('⚠️  ADMIN_EMAIL / ADMIN_PASSWORD_HASH not set, skipping admin seed');
    return;
  }

  if (!hash.startsWith('$2')) {
    console.warn('⚠️  ADMIN_PASSWORD_HASH does not look like a bcrypt hash, skipping admin seed');
    return;
  }

  await query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
    [email, hash]
  );

  console.log(`✅ Admin ready: ${email}`);
}