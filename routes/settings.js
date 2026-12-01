import { Router } from 'express';
import StudioSettings from '../models/StudioSettings.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const text = (value, max, label) => {
  const v = String(value ?? '').trim();
  if (v.length > max) return { error: `${label} is too long (max ${max} characters).` };
  return { value: v };
};

function validate(input) {
  const fields = [
    ['name', 255, 'Business name'],
    ['email', 255, 'Booking email'],
    ['phone', 50, 'Phone'],
    ['location', 255, 'Location'],
    ['instagram', 255, 'Instagram'],
    ['tiktok', 255, 'TikTok'],
  ];

  const data = {};
  for (const [key, max, label] of fields) {
    const { value, error } = text(input[key], max, label);
    if (error) return { error };
    data[key] = value;
  }

  if (!data.name) return { error: 'Business name is required.' };
  if (data.email && !EMAIL_RE.test(data.email)) {
    return { error: 'Enter a valid booking email.' };
  }

  return { data };
}

// GET /api/settings  (public, used by the website footer)
router.get('/', async (_req, res) => {
  try {
    res.json({ item: await StudioSettings.get() });
  } catch (err) {
    console.error('Get settings error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// PUT /api/settings  (admin)
router.put('/', requireAuth, async (req, res) => {
  try {
    const { error, data } = validate(req.body || {});
    if (error) return res.status(400).json({ message: error });

    const item = await StudioSettings.update(data);
    res.json({ item });
  } catch (err) {
    console.error('Update settings error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;