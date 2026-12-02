import { Router } from 'express';
import crypto from 'crypto';
import Booking from '../models/Booking.js';

const router = Router();

const getPaystackSecret = () => process.env.PAYSTACK_SECRET_KEY?.trim();

const getClientBaseUrl = () =>
  (process.env.CLIENT_URL || 'https://lux-productions-client.vercel.app')
    .split(',')[0]
    .trim()
    .replace(/\/$/, '');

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
      callback_url: `${getClientBaseUrl()}/?booking_ref=${encodeURIComponent(reference)}`,
      metadata,
    }),
  });

  const data = await response.json();
  if (!response.ok || !data.status) {
    throw new Error(data.message || 'Failed to initialize Paystack payment.');
  }
  return data.data; // { authorization_url, access_code, reference }
}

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

    if (payment_option === 'deposit_50' && !getPaystackSecret()) {
      return res.status(500).json({ message: 'PAYSTACK_SECRET_KEY is not configured.' });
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

    if (payment_option === 'deposit_50' && booking.depositAmount <= 0) {
      return res.status(400).json({
        message: 'Please select a package with a price before paying a 50% deposit.',
      });
    }

    let payment = null;

    if (payment_option === 'deposit_50' && booking.depositAmount > 0) {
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
    }

    return res.status(201).json({ booking, payment });
  } catch (err) {
    console.error('POST /api/bookings error:', {
      message: err?.message,
      code: err?.code,
      detail: err?.detail,
    });
    return res.status(500).json({ message: err?.message || 'Failed to create booking.' });
  }
});

// GET /api/bookings/verify/:reference — verify payment after redirect back from Paystack
router.get('/verify/:reference', async (req, res) => {
  try {
    const secret = getPaystackSecret();
    if (!secret) {
      return res.status(500).json({ message: 'PAYSTACK_SECRET_KEY is not configured.' });
    }

    const { reference } = req.params;
    const response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: { Authorization: `Bearer ${secret}` },
      }
    );
    const data = await response.json();

    if (!response.ok || !data.status) {
      return res.status(400).json({ message: data.message || 'Verification failed.' });
    }

    const paid = data.data?.status === 'success';
    const booking = paid ? await Booking.markPaidByReference(reference) : null;

    return res.json({
      paid,
      paystackStatus: data.data?.status,
      booking,
    });
  } catch (err) {
    console.error('GET /api/bookings/verify/:reference error:', err);
    return res.status(500).json({ message: 'Failed to verify payment.' });
  }
});

// POST /api/bookings/webhook — Paystack webhook (mount with express.raw in index.js)
router.post('/webhook', async (req, res) => {
  try {
    const secret = getPaystackSecret();
    if (!secret) {
      return res.status(500).send('Missing secret');
    }

    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body));
    const expectedSig = crypto
      .createHmac('sha512', secret)
      .update(rawBody)
      .digest('hex');

    if (req.headers['x-paystack-signature'] !== expectedSig) {
      return res.status(401).send('Invalid signature');
    }

    const event = Buffer.isBuffer(req.body) ? JSON.parse(rawBody.toString('utf8')) : req.body;

    if (event.event === 'charge.success' && event.data?.reference) {
      await Booking.markPaidByReference(event.data.reference);
    }

    return res.sendStatus(200);
  } catch (err) {
    console.error('Paystack webhook error:', err);
    return res.sendStatus(500);
  }
});

export default router;