import { Router } from 'express';
import Offer from '../models/Offer.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TYPES = ['Percentage', 'Fixed'];

const isRealDate = (value) => {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
};

// Validates a full offer object and returns { error } or { data }
function validate(input) {
  const title = String(input.title ?? '').trim();
  const description = String(input.description ?? '').trim();
  const promoCode = String(input.promoCode ?? '').trim().toUpperCase();
  const discountType = input.discountType;
  const discount = Number(input.discount);
  const { startDate, endDate } = input;

  if (!title) return { error: 'Offer title is required.' };
  if (title.length > 255) return { error: 'Offer title is too long.' };
  if (!promoCode) return { error: 'Promo code is required.' };
  if (!/^[A-Z0-9_-]{2,50}$/.test(promoCode)) {
    return { error: 'Promo code can only use letters, numbers, dashes and underscores.' };
  }
  if (!TYPES.includes(discountType)) return { error: 'Invalid discount type.' };
  if (!Number.isInteger(discount) || discount <= 0) {
    return { error: 'Enter a whole discount value greater than 0.' };
  }
  if (discountType === 'Percentage' && discount > 100) {
    return { error: 'A percentage discount cannot be more than 100.' };
  }
  if (!isRealDate(startDate) || !isRealDate(endDate)) {
    return { error: 'Start and end dates are required.' };
  }
  if (endDate < startDate) return { error: 'End date cannot be before the start date.' };

  return {
    data: {
      title,
      description,
      discount,
      discountType,
      promoCode,
      startDate,
      endDate,
      active: Boolean(input.active),
    },
  };
}

const parseId = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ message: 'Invalid offer id' });
    return null;
  }
  return id;
};

const handleError = (err, res, label) => {
  if (err.code === '23505') {
    return res.status(409).json({ message: 'That promo code is already used by another offer.' });
  }
  console.error(`${label}:`, err);
  res.status(500).json({ message: 'Server error' });
};

// GET /api/offers  (public, offers live right now, for the website)
router.get('/', async (_req, res) => {
  try {
    res.json({ items: await Offer.listPublic() });
  } catch (err) {
    handleError(err, res, 'List public offers error');
  }
});

// GET /api/offers/all  (admin, every offer incl. paused / expired / scheduled)
router.get('/all', requireAuth, async (_req, res) => {
  try {
    res.json({ items: await Offer.listAll() });
  } catch (err) {
    handleError(err, res, 'List offers error');
  }
});

// POST /api/offers
router.post('/', requireAuth, async (req, res) => {
  try {
    const { error, data } = validate(req.body || {});
    if (error) return res.status(400).json({ message: error });

    const item = await Offer.create(data);
    res.status(201).json({ item });
  } catch (err) {
    handleError(err, res, 'Create offer error');
  }
});

// PATCH /api/offers/:id  (partial updates, e.g. just { active: false })
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const id = parseId(req, res);
    if (id === null) return;

    const current = await Offer.findById(id);
    if (!current) return res.status(404).json({ message: 'Offer not found' });

    const { error, data } = validate({ ...current, ...(req.body || {}) });
    if (error) return res.status(400).json({ message: error });

    const item = await Offer.update(id, data);
    res.json({ item });
  } catch (err) {
    handleError(err, res, 'Update offer error');
  }
});

// DELETE /api/offers/:id
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const id = parseId(req, res);
    if (id === null) return;

    const removed = await Offer.remove(id);
    if (!removed) return res.status(404).json({ message: 'Offer not found' });

    res.json({ success: true });
  } catch (err) {
    handleError(err, res, 'Delete offer error');
  }
});

export default router;