import { query } from '../db.js';

const toApi = (row) => ({
  id: row.id,
  type: row.type, // 'booking' | 'payment'
  title: row.title,
  message: row.message,
  bookingId: row.booking_id,
  read: row.is_read,
  createdAt: row.created_at,
});

const Notification = {
  async list(limit = 30) {
    const [items, unread] = await Promise.all([
      query('SELECT * FROM notifications ORDER BY created_at DESC, id DESC LIMIT $1', [limit]),
      query('SELECT COUNT(*)::int AS count FROM notifications WHERE NOT is_read'),
    ]);
    return { items: items.rows.map(toApi), unread: unread.rows[0].count };
  },

  async create({ type = 'booking', title, message = '', bookingId = null }) {
    const { rows } = await query(
      `INSERT INTO notifications (type, title, message, booking_id)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [type, title, message, bookingId]
    );
    return toApi(rows[0]);
  },

  // Saves the notification only if no notification with the same key exists yet.
  // Returns null when it was already there.
  async createOnce({ type = 'booking', title, message = '', bookingId = null, key }) {
    const { rows } = await query(
      `INSERT INTO notifications (type, title, message, booking_id, dedupe_key)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (dedupe_key) DO NOTHING
       RETURNING *`,
      [type, title, message, bookingId, key]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },

  async markRead(id) {
    const { rowCount } = await query('UPDATE notifications SET is_read = TRUE WHERE id = $1', [id]);
    return rowCount > 0;
  },

  async markAllRead() {
    await query('UPDATE notifications SET is_read = TRUE WHERE NOT is_read');
  },

  async clear() {
    await query('DELETE FROM notifications');
  },
};

export default Notification;