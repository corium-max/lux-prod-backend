import { query } from '../db.js';

// Shape sent to the frontend
const toApi = (row) => ({
  id: row.id,
  fullName: row.full_name,
  email: row.email,
  phone: row.phone,
  shootType: row.shoot_type,
  packageId: row.package_id,
  packageName: row.package_name,
  totalAmount: row.total_amount,
  depositAmount: row.deposit_amount,
  paymentOption: row.payment_option,
  paymentStatus: row.payment_status,
  paystackReference: row.paystack_reference,
  paystackAccessCode: row.paystack_access_code,
  status: row.status,
  preferredDate: row.preferred_date,
  location: row.location,
  notes: row.notes,
  createdAt: row.created_at,
});

const Booking = {
  async list({ status, paymentStatus } = {}) {
    const where = [];
    const params = [];

    if (status && status !== 'All') {
      params.push(status);
      where.push(`status = $${params.length}`);
    }

    if (paymentStatus && paymentStatus !== 'All') {
      params.push(paymentStatus);
      where.push(`payment_status = $${params.length}`);
    }

    const { rows } = await query(
      `SELECT * FROM bookings
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY created_at DESC, id DESC`,
      params
    );

    return rows.map(toApi);
  },

  async findById(id) {
    const { rows } = await query('SELECT * FROM bookings WHERE id = $1', [id]);
    return rows[0] ? toApi(rows[0]) : null;
  },

  async findByPaystackReference(reference) {
    const { rows } = await query('SELECT * FROM bookings WHERE paystack_reference = $1', [reference]);
    return rows[0] ? toApi(rows[0]) : null;
  },

  async create({
    fullName,
    email,
    phone,
    shootType,
    packageId,
    packageName,
    totalAmount = 0,
    paymentOption = 'inquiry_only',
    preferredDate,
    location,
    notes,
  }) {
    let resolvedPackageId = null;
    let resolvedPackageName = packageName ?? '';
    let resolvedTotal = Number(totalAmount) || 0;

    if (packageId !== undefined && packageId !== null && packageId !== '') {
      const pkgId = Number(packageId);
      if (Number.isInteger(pkgId) && pkgId > 0) {
        const pkgResult = await query(
          'SELECT id, name, price FROM packages WHERE id = $1 AND active = TRUE',
          [pkgId]
        );
        if (pkgResult.rows.length > 0) {
          resolvedPackageId = pkgResult.rows[0].id;
          resolvedPackageName = pkgResult.rows[0].name;
          resolvedTotal = Number(pkgResult.rows[0].price) || 0;
        }
      }
    }

    const depositAmount =
      paymentOption === 'deposit_50' ? Math.ceil(resolvedTotal * 0.5) : 0;

    const paymentStatus =
      paymentOption === 'deposit_50' && depositAmount > 0
        ? 'deposit_pending'
        : 'unpaid';

    const { rows } = await query(
      `INSERT INTO bookings (
        full_name,
        email,
        phone,
        shoot_type,
        package_id,
        package_name,
        total_amount,
        deposit_amount,
        payment_option,
        payment_status,
        preferred_date,
        location,
        notes
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *`,
      [
        fullName,
        email.toLowerCase(),
        phone,
        shootType,
        resolvedPackageId,
        resolvedPackageName,
        resolvedTotal,
        depositAmount,
        paymentOption,
        paymentStatus,
        preferredDate || null,
        location ?? '',
        notes,
      ]
    );

    return toApi(rows[0]);
  },

  // Saves the Paystack reference once a payment has been started
  async setPaystackInit(id, { reference, accessCode }) {
    const { rows } = await query(
      `UPDATE bookings
         SET paystack_reference = $2, paystack_access_code = $3
       WHERE id = $1
       RETURNING *`,
      [id, reference, accessCode ?? null]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },

  // Marks the deposit as paid. Safe to call twice (webhook + return page).
  // If your payment_status column only allows certain values, make sure
  // 'deposit_paid' is one of them (or change it here).
  async markPaidByReference(reference) {
    const { rows } = await query(
      `UPDATE bookings
         SET payment_status = 'deposit_paid'
       WHERE paystack_reference = $1
       RETURNING *`,
      [reference]
    );
    return rows[0] ? toApi(rows[0]) : null;
  },

  // Partial update: any field left undefined/null keeps its current value
  async update(id, { status, paymentStatus, preferredDate, location, notes }) {
    const { rows } = await query(
      `UPDATE bookings SET
         status = COALESCE($2, status),
         payment_status = COALESCE($3, payment_status),
         preferred_date = COALESCE($4, preferred_date),
         location = COALESCE($5, location),
         notes = COALESCE($6, notes)
       WHERE id = $1
       RETURNING *`,
      [
        id,
        status ?? null,
        paymentStatus ?? null,
        preferredDate ?? null,
        location ?? null,
        notes ?? null,
      ]
    );

    return rows[0] ? toApi(rows[0]) : null;
  },

  async remove(id) {
    const { rowCount } = await query('DELETE FROM bookings WHERE id = $1', [id]);
    return rowCount > 0;
  },
};

export default Booking;