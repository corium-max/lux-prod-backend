import { Router } from 'express';
import Analytics from '../models/Analytics.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

// GET /api/analytics/overview  (Overview page)
router.get('/overview', requireAuth, requireAdmin, async (_req, res) => {
  try {
    res.json(await Analytics.overview());
  } catch (err) {
    console.error('Overview error:', err);
    res.status(500).json({ message: 'Could not load the overview' });
  }
});

// GET /api/analytics  (Analytics page)
router.get('/', requireAuth, requireAdmin, async (_req, res) => {
  try {
    res.json(await Analytics.analytics());
  } catch (err) {
    console.error('Analytics error:', err);
    res.status(500).json({ message: 'Could not load analytics' });
  }
});

export default router;