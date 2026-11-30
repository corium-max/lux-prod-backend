import { Router } from 'express';
import Package from '../models/Package.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

const CATEGORIES = ['Photography', 'Wedding/Event', 'Studio', 'Mini Event', 'Other'];

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// Validates and cleans a request body.
// partial = true (PATCH): only the fields that were sent are checked.
// partial = false (POST): name is required.
// Returns { error } or { data }.
const validate = (body = {}, { partial = false } = {}) => {
  const data = {};

  if (!partial || body.name !== undefined) {
    if (typeof body.name !== 'string' || !body.name.trim()) {
      return { error: 'Package name is required' };
    }
    data.name = body.name.trim().slice(0, 255);
  }

  if (body.category !== undefined) {
    if (!CATEGORIES.includes(body.category)) {
      return { error: `Category must be one of: ${CATEGORIES.join(', ')}` };
    }
    data.category = body.category;
  }

  if (body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0 || price > 100000000) {
      return { error: 'Price must be a valid positive number' };
    }
    data.price = Math.round(price);
  }

  if (body.duration !== undefined) {
    if (typeof body.duration !== 'string') return { error: 'Duration must be text' };
    data.duration = body.duration.trim().slice(0, 100);
  }

  if (body.description !== undefined) {
    if (typeof body.description !== 'string') return { error: 'Description must be text' };
    data.description = body.description.trim().slice(0, 2000);
  }

  if (body.features !== undefined) {
    if (!Array.isArray(body.features)) return { error: 'Features must be a list' };
    data.features = body.features
      .filter((f) => typeof f === 'string')
      .map((f) => f.trim().slice(0, 200))
      .filter(Boolean)
      .slice(0, 30);
  }

  for (const flag of ['active', 'premium']) {
    if (body[flag] !== undefined) {
      if (typeof body[flag] !== 'boolean') {
        return { error: `${flag} must be true or false` };
      }
      data[flag] = body[flag];
    }
  }

  return { data };
};

// GET /api/packages?category=Studio
// Public on purpose: the Lux Studios website shows only packages marked "Live".
router.get('/', async (req, res) => {
  try {
    const items = await Package.list({ activeOnly: true, category: req.query.category });
    res.json({ items });
  } catch (err) {
    console.error('List packages error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/packages/all  (admin dashboard: includes hidden packages)
router.get('/all', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const items = await Package.list();
    res.json({ items });
  } catch (err) {
    console.error('List all packages error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/packages
router.post('/', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { error, data } = validate(req.body, { partial: false });
    if (error) return res.status(400).json({ message: error });

    const item = await Package.create(data);
    res.status(201).json({ item });
  } catch (err) {
    console.error('Create package error:', err);
    res.status(500).json({ message: 'Could not create package' });
  }
});

// PATCH /api/packages/:id  (any subset of fields)
router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const { error, data } = validate(req.body, { partial: true });
    if (error) return res.status(400).json({ message: error });

    const item = await Package.update(id, data);
    if (!item) return res.status(404).json({ message: 'Package not found' });

    res.json({ item });
  } catch (err) {
    console.error('Update package error:', err);
    res.status(500).json({ message: 'Could not update package' });
  }
});

// DELETE /api/packages/:id
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const removed = await Package.remove(id);
    if (!removed) return res.status(404).json({ message: 'Package not found' });

    res.json({ success: true });
  } catch (err) {
    console.error('Delete package error:', err);
    res.status(500).json({ message: 'Could not delete package' });
  }
});

export default router;