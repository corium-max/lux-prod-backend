import { Router } from 'express';
import crypto from 'crypto';
import Booking from '../models/Booking.js';
import Package from '../models/Package.js';
import Notification from '../models/Notification.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

const PAID_STATUS = 'deposit_paid';

const getPaystackSecret = () => process.env.PAYSTACK_SECRET_KEY?.trim();

// Customers are sent back to the public website after paying.
// CLIENT_URL holds the dashboard address, so it must not be used here.
const getSiteUrl = () =>
  (process.env.SITE_URL || 'https://lux-productions-client.vercel.app').trim().replace(/\/$/, '');

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// "2026-12-04" -> "4 Dec 2026" ('' when missing or invalid)
const prettyDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

// A failed notification must never break a booking or a payment, so errors are only logged
const notify = async (data) => {
  try {
    await Notification.createOnce(data);
  } catch (err) {
    console.error('Notification error:', err?.message);
  }
};

const notifyNewBooking = (booking) => {
  const what = booking.packageName || booking.shootType;
  const date = prettyDate(booking.preferredDate);
  return notify({
    type: 'booking',
    title: 'New booking request',
    message: `${booking.fullName} requested ${what}${date ? ` for ${date}` : ''}.`,
    bookingId: booking.id,
    key: `booking:${booking.id}`,
  });
};

const notifyDepositPaid = (booking) =>
  notify({
    type: 'payment',
    title: 'Deposit received',
    message: `${booking.fullName} paid the KES ${Number(booking.depositAmount).toLocaleString('en-US')} deposit.`,
    bookingId: booking.id,
    key: `payment:${booking.id}:${PAID_STATUS}`,
  });

async function initializePaystackTransaction({ email, amountKes, reference, metadata }) {
  const secret = getPaystackSecret();
  if (!secret) {
    throw new Error('PAYSTACK_SECRET_KEY is not configured.');
  }

  const response = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email,
      amount: Math.round(amountKes * 100), // KES -> smallest currency unit
      currency: 'KES',
      reference,
      callback_url: `${getSiteUrl()}/?booking_ref=${encodeURIComponent(reference)}`,
      metadata,
    }),
  });

  const data = await response.json();
  if (!response.ok || !data.status) {
    throw new Error(data.message || 'Failed to initialize Paystack payment.');
  }
  return data.data; // { authorization_url, access_code, reference }
}

// A payment only counts when Paystack says success AND the amount and
// currency match this booking's deposit
const isPaidTransaction = (tx, booking) =>
  tx?.status === 'success' &&
  tx.currency === 'KES' &&
  Number(booking.depositAmount) > 0 &&
  Number(tx.amount) === Math.round(Number(booking.depositAmount) * 100);

// Only what the website needs: no email, phone or notes
const toPaymentSummary = (booking) => ({
  packageName: booking.packageName,
  depositAmount: booking.depositAmount,
  paymentStatus: booking.paymentStatus,
});

// POST /api/bookings
router.post('/', async (req, res) => {
  try {
    const {
      full_name,
      email,
      phone,
      shoot_type,
      package_id,
      package_name,
      preferred_date,
      location,
      notes,
      payment_option = 'inquiry_only',
    } = req.body;

    if (!full_name?.trim() || !email?.trim() || !phone?.trim() || !shoot_type?.trim() || !notes?.trim()) {
      return res.status(400).json({
        message: 'Full name, email, phone, shoot type, and project notes are required.',
      });
    }

    if (!['inquiry_only', 'deposit_50'].includes(payment_option)) {
      return res.status(400).json({ message: 'Invalid payment option.' });
    }

    // Check the deposit BEFORE saving anything, so a rejected payment
    // doesn't leave a stray booking behind
    if (payment_option === 'deposit_50') {
      const pkgId = parseId(package_id);
      const pkg = pkgId ? await Package.findById(pkgId) : null;

      if (!pkg || !pkg.active) {
        return res.status(400).json({
          message: 'Choose a package in the Services section before paying a 50% deposit.',
        });
      }
      if (!(Number(pkg.price) > 0)) {
        return res.status(400).json({
          message: 'This package has no price set, so a deposit can’t be taken online.',
        });
      }
      if (!getPaystackSecret()) {
        return res.status(503).json({ message: 'Online payment isn’t available yet.' });
      }
    }

    let booking = await Booking.create({
      fullName: full_name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      shootType: shoot_type.trim(),
      packageId: package_id,
      packageName: typeof package_name === 'string' ? package_name.trim() : '',
      preferredDate: preferred_date,
      location: typeof location === 'string' ? location.trim() : '',
      notes: notes.trim(),
      paymentOption: payment_option,
    });

    // Tell the dashboard (bell icon) a new booking arrived
    await notifyNewBooking(booking);

    let payment = null;
    let paymentError = null;

    if (payment_option === 'deposit_50') {
      try {
        const reference = `LUX-${booking.id}-${Date.now()}`;
        const paystackData = await initializePaystackTransaction({
          email: booking.email,
          amountKes: booking.depositAmount,
          reference,
          metadata: {
            booking_id: booking.id,
            full_name: booking.fullName,
            phone: booking.phone,
            shoot_type: booking.shootType,
            package_name: booking.packageName,
            deposit_type: '50_percent',
            custom_fields: [
              { display_name: 'Client Name', variable_name: 'client_name', value: booking.fullName },
              { display_name: 'Phone', variable_name: 'phone', value: booking.phone },
              { display_name: 'Shoot Type', variable_name: 'shoot_type', value: booking.shootType },
            ],
          },
        });

        booking = await Booking.setPaystackInit(booking.id, {
          reference: paystackData.reference,
          accessCode: paystackData.access_code,
        });

        payment = {
          provider: 'paystack',
          reference: paystackData.reference,
          accessCode: paystackData.access_code,
          authorizationUrl: paystackData.authorization_url,
          amountKes: booking.depositAmount,
        };
      } catch (err) {
        // The enquiry is saved either way, so the lead isn't lost
        console.error('Paystack init error:', err?.message);
        paymentError = 'We saved your request but couldn’t start the payment. We’ll be in touch shortly.';
      }
    }

    return res.status(201).json({ booking, payment, paymentError });
  } catch (err) {
    console.error('POST /api/bookings error:', {
      message: err?.message,
      code: err?.code,
      detail: err?.detail,
    });
    return res.status(500).json({ message: 'Failed to create booking.' });
  }
});

// GET /api/bookings/verify/:reference — verify payment after redirect back from Paystack
router.get('/verify/:reference', async (req, res) => {
  try {
    const secret = getPaystackSecret();
    if (!secret) {
      return res.status(500).json({ message: 'PAYSTACK_SECRET_KEY is not configured.' });
    }

    const reference = String(req.params.reference || '').slice(0, 100);
    const booking = await Booking.findByPaystackReference(reference);
    if (!booking) {
      return res.status(404).json({ message: 'Booking not found.' });
    }

    if (booking.paymentStatus === PAID_STATUS) {
      return res.json({ paid: true, paystackStatus: 'success', booking: toPaymentSummary(booking) });
    }

    const response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      { headers: { Authorization: `Bearer ${secret}` } }
    );
    const data = await response.json();

    if (!response.ok || !data.status) {
      return res.status(400).json({ message: data.message || 'Verification failed.' });
    }

    const paid = isPaidTransaction(data.data, booking);
    const updated = paid ? await Booking.markPaidByReference(reference) : booking;

    if (paid) await notifyDepositPaid(booking);

    return res.json({
      paid,
      paystackStatus: data.data?.status,
      booking: toPaymentSummary(updated || booking),
    });
  } catch (err) {
    console.error('GET /api/bookings/verify/:reference error:', err);
    return res.status(500).json({ message: 'Failed to verify payment.' });
  }
});

// POST /api/bookings/webhook — called by Paystack itself, so a paid deposit
// is recorded even if the customer closes the tab.
// Needs req.rawBody: see the express.json({ verify }) line in index.js
router.post('/webhook', async (req, res) => {
  try {
    const secret = getPaystackSecret();
    if (!secret) {
      return res.status(500).send('Missing secret');
    }

    const rawBody = req.rawBody || (Buffer.isBuffer(req.body) ? req.body : null);
    if (!rawBody) {
      return res.status(400).send('Raw body unavailable');
    }

    const expected = Buffer.from(crypto.createHmac('sha512', secret).update(rawBody).digest('hex'));
    const received = Buffer.from(String(req.headers['x-paystack-signature'] || ''));
    if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
      return res.status(401).send('Invalid signature');
    }

    const event = Buffer.isBuffer(req.body) ? JSON.parse(rawBody.toString('utf8')) : req.body;

    if (event.event === 'charge.success' && event.data?.reference) {
      const booking = await Booking.findByPaystackReference(event.data.reference);
      if (booking && booking.paymentStatus !== PAID_STATUS && isPaidTransaction(event.data, booking)) {
        await Booking.markPaidByReference(event.data.reference);
        await notifyDepositPaid(booking);
      }
    }

    return res.sendStatus(200);
  } catch (err) {
    console.error('Paystack webhook error:', err);
    return res.sendStatus(500); // Paystack retries
  }
});

// ---------------------------------------------------------------------------
// Admin routes (the dashboard)
// ---------------------------------------------------------------------------

// GET /api/bookings?status=...&paymentStatus=...
router.get('/', requireAuth, requireAdmin, async (req, res) => {
  try {
    const items = await Booking.list({
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      paymentStatus: typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus : undefined,
    });
    res.json({ items });
  } catch (err) {
    console.error('List bookings error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// PATCH /api/bookings/:id
router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const { status, paymentStatus, preferredDate, location, notes } = req.body || {};
    for (const [key, value] of Object.entries({ status, paymentStatus, preferredDate, location, notes })) {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        return res.status(400).json({ message: `${key} must be text` });
      }
    }

    const item = await Booking.update(id, { status, paymentStatus, preferredDate, location, notes });
    if (!item) return res.status(404).json({ message: 'Booking not found' });
    res.json({ item });
  } catch (err) {
    console.error('Update booking error:', err);
    res.status(500).json({ message: 'Could not update booking' });
  }
});

// DELETE /api/bookings/:id
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const removed = await Booking.remove(id);
    if (!removed) return res.status(404).json({ message: 'Booking not found' });
    res.json({ success: true });
  } catch (err) {
    console.error('Delete booking error:', err);
    res.status(500).json({ message: 'Could not delete booking' });
  }
});

export default router;