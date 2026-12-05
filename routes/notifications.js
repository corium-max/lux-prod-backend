import { Router } from 'express';
import Notification from '../models/Notification.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

router.use(requireAuth, requireAdmin);

// GET /api/notifications  ->  { items, unread }
router.get('/', async (_req, res) => {
  try {
    res.json(await Notification.list(30));
  } catch (err) {
    console.error('List notifications error:', err);
    res.status(500).json({ message: 'Could not load notifications' });
  }
});

// POST /api/notifications/read-all
router.post('/read-all', async (_req, res) => {
  try {
    await Notification.markAllRead();
    res.json({ success: true });
  } catch (err) {
    console.error('Read all notifications error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// PATCH /api/notifications/:id/read
router.patch('/:id/read', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ message: 'Invalid id' });
    }
    const found = await Notification.markRead(id);
    if (!found) return res.status(404).json({ message: 'Notification not found' });
    res.json({ success: true });
  } catch (err) {
    console.error('Read notification error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/notifications  (clear all)
router.delete('/', async (_req, res) => {
  try {
    await Notification.clear();
    res.json({ success: true });
  } catch (err) {
    console.error('Clear notifications error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;