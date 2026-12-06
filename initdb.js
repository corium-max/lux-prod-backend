import { query } from './db.js';

const DEFAULT_CATEGORIES = [
  'Weddings',
  'Baby Bump',
  'Drone Shots',
  'Portraits',
  'Events',
  'Studio',
  'Real Estate & BnB',
  'Couples',
  'Family',
];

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

  // Media library (files live on Cloudinary, metadata lives here)
  await query(`
    CREATE TABLE IF NOT EXISTS media (
      id SERIAL PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      category VARCHAR(100) NOT NULL DEFAULT 'Weddings',
      type VARCHAR(10) NOT NULL DEFAULT 'Image',
      resource_type VARCHAR(20) NOT NULL DEFAULT 'image',
      url TEXT NOT NULL,
      thumbnail_url TEXT NOT NULL,
      public_id TEXT UNIQUE NOT NULL,
      featured BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(
    'CREATE INDEX IF NOT EXISTS idx_media_created_at ON media (created_at DESC);'
  );

  // Media categories (names are unique, ignoring upper/lower case)
  await query(`
    CREATE TABLE IF NOT EXISTS media_categories (
      id SERIAL PRIMARY KEY,
      name VARCHAR(50) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_media_categories_name ON media_categories (LOWER(name));'
  );

  // Make sure every default category exists (existing ones are left alone)
  await query(
    `INSERT INTO media_categories (name)
     SELECT unnest($1::text[])
     ON CONFLICT DO NOTHING`,
    [DEFAULT_CATEGORIES]
  );

  // Package rates (price is whole KES)
  await query(`
    CREATE TABLE IF NOT EXISTS packages (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      category VARCHAR(100) NOT NULL DEFAULT 'Photography',
      price INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),
      duration VARCHAR(100) NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      features TEXT[] NOT NULL DEFAULT '{}',
      active BOOLEAN NOT NULL DEFAULT TRUE,
      premium BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(
    'CREATE INDEX IF NOT EXISTS idx_packages_active ON packages (active);'
  );

  // Offers & promotions
  await query(`
    CREATE TABLE IF NOT EXISTS offers (
      id SERIAL PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      discount INTEGER NOT NULL DEFAULT 10 CHECK (discount > 0),
      discount_type VARCHAR(20) NOT NULL DEFAULT 'Percentage'
        CHECK (discount_type IN ('Percentage', 'Fixed')),
      promo_code VARCHAR(50) UNIQUE NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (end_date >= start_date)
    );
  `);
  await query(
    'CREATE INDEX IF NOT EXISTS idx_offers_active ON offers (active, end_date);'
  );

  // Shoot bookings & deposit tracking (amounts in whole KES)
  await query(`
    CREATE TABLE IF NOT EXISTS bookings (
      id SERIAL PRIMARY KEY,
      full_name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL,
      phone VARCHAR(50) NOT NULL,
      shoot_type VARCHAR(100) NOT NULL,
      package_id INTEGER REFERENCES packages(id) ON DELETE SET NULL,
      package_name VARCHAR(255) NOT NULL DEFAULT '',
      total_amount INTEGER NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
      deposit_amount INTEGER NOT NULL DEFAULT 0 CHECK (deposit_amount >= 0),
      payment_option VARCHAR(20) NOT NULL DEFAULT 'inquiry_only'
        CHECK (payment_option IN ('inquiry_only', 'deposit_50')),
      payment_status VARCHAR(30) NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN ('unpaid', 'deposit_pending', 'deposit_paid', 'paid_in_full')),
      paystack_reference VARCHAR(120) UNIQUE,
      paystack_access_code VARCHAR(120),
      status VARCHAR(30) NOT NULL DEFAULT 'new'
        CHECK (status IN ('new', 'confirmed', 'completed', 'cancelled')),
      preferred_date DATE,
      location VARCHAR(255) NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Ensure Paystack columns exist even if the table was created earlier
  await query(`
    ALTER TABLE bookings
      ADD COLUMN IF NOT EXISTS paystack_reference VARCHAR(120) UNIQUE,
      ADD COLUMN IF NOT EXISTS paystack_access_code VARCHAR(120);
  `);

  // When money was received (stamped by a small trigger, see below)
  await query('ALTER TABLE bookings ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;');
  await query(`
    UPDATE bookings SET paid_at = created_at
    WHERE paid_at IS NULL AND payment_status IN ('deposit_paid', 'paid_in_full');
  `);

  await query(
    'CREATE INDEX IF NOT EXISTS idx_bookings_created_at ON bookings (created_at DESC);'
  );
  await query(
    'CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings (status);'
  );

  // Dashboard notifications (created by routes/bookings.js)
  await query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      type VARCHAR(30) NOT NULL DEFAULT 'booking',
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      booking_id INTEGER REFERENCES bookings(id) ON DELETE SET NULL,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      dedupe_key VARCHAR(120) UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(
    'ALTER TABLE notifications ADD COLUMN IF NOT EXISTS dedupe_key VARCHAR(120) UNIQUE;'
  );
  await query(
    'CREATE INDEX IF NOT EXISTS idx_notifications_created_at ON notifications (created_at DESC);'
  );
  await query(
    'CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications (is_read);'
  );

  // Notifications now come from the route code, so remove the earlier
  // "new booking" trigger to avoid duplicates
  await query('DROP TRIGGER IF EXISTS lux_booking_created ON bookings;');
  await query('DROP FUNCTION IF EXISTS lux_notify_booking_created();');

  // Small trigger that only stamps paid_at when a payment is recorded
  await query(`
    CREATE OR REPLACE FUNCTION lux_on_booking_payment() RETURNS trigger AS $$
    BEGIN
      IF NEW.payment_status IS DISTINCT FROM OLD.payment_status
         AND NEW.payment_status IN ('deposit_paid', 'paid_in_full') THEN
        NEW.paid_at := NOW();
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);
  await query('DROP TRIGGER IF EXISTS lux_booking_payment ON bookings;');
  await query(`
    CREATE TRIGGER lux_booking_payment
    BEFORE UPDATE OF payment_status ON bookings
    FOR EACH ROW EXECUTE FUNCTION lux_on_booking_payment();
  `);

  // Client galleries: one private link (token) per client.
  // Files live on Cloudinary under lux-galleries/g<id>/, only metadata is stored here.
  await query(`
    CREATE TABLE IF NOT EXISTS galleries (
      id SERIAL PRIMARY KEY,
      token VARCHAR(64) UNIQUE NOT NULL,
      title VARCHAR(255) NOT NULL,
      client_name VARCHAR(255) NOT NULL,
      client_email VARCHAR(255) NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      allow_downloads BOOLEAN NOT NULL DEFAULT TRUE,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      view_count INTEGER NOT NULL DEFAULT 0,
      last_viewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS gallery_items (
      id SERIAL PRIMARY KEY,
      gallery_id INTEGER NOT NULL REFERENCES galleries(id) ON DELETE CASCADE,
      public_id TEXT UNIQUE NOT NULL,
      resource_type VARCHAR(10) NOT NULL CHECK (resource_type IN ('image', 'video')),
      format VARCHAR(20) NOT NULL DEFAULT '',
      original_name VARCHAR(255) NOT NULL DEFAULT '',
      bytes BIGINT NOT NULL DEFAULT 0,
      width INTEGER,
      height INTEGER,
      duration REAL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(
    'CREATE INDEX IF NOT EXISTS idx_gallery_items_gallery ON gallery_items (gallery_id, id);'
  );
  await query(
    'CREATE INDEX IF NOT EXISTS idx_gallery_items_type ON gallery_items (gallery_id, resource_type, id);'
  );

  // Studio info (single row, powers the website footer)
  await query(`
    CREATE TABLE IF NOT EXISTS studio_settings (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      name VARCHAR(255) NOT NULL DEFAULT 'Lux Studios',
      email VARCHAR(255) NOT NULL DEFAULT '',
      phone VARCHAR(50) NOT NULL DEFAULT '',
      location VARCHAR(255) NOT NULL DEFAULT '',
      instagram VARCHAR(255) NOT NULL DEFAULT '',
      tiktok VARCHAR(255) NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await query(
    'INSERT INTO studio_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;'
  );

  console.log('✅ Tables ready');

  await seedAdmin();
}

// Creates the first admin from .env, only when no users exist yet.
// After that, credentials are managed from the Settings page.
async function seedAdmin() {
  const { rows } = await query('SELECT COUNT(*)::int AS count FROM users');
  if (rows[0].count > 0) {
    console.log('✅ Admin already exists, skipping seed');
    return;
  }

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
    `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'admin')`,
    [email, hash]
  );

  console.log(`✅ Admin created: ${email}`);
}