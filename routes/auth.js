import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// A dummy hash so response time is the same whether or not the email exists
const DUMMY_HASH =
  '$2a$12$C6UzMDM.H6dfI/f/IKcEeO5Qb5a0vN0jZ3Q8yq6r3o3Qx0m8s9G1e';

const signToken = (user) =>
  jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });

// POST /api/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await User.findByEmail(email);
    const valid = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);

    if (!user || !valid) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const token = signToken(user);

    res.json({
      token,
      user: { id: user.id, email: user.email, role: user.role },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/auth/me  (protected, use it to validate a stored token on page load)
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// PATCH /api/auth/credentials  (protected)
// Body: { currentPassword, newEmail?, newPassword? }
router.patch('/credentials', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newEmail, newPassword } = req.body || {};

    if (!currentPassword || typeof currentPassword !== 'string') {
      return res.status(400).json({ message: 'Enter your current password.' });
    }

    const user = await User.findAuthById(req.user.id);
    if (!user) return res.status(401).json({ message: 'Session expired' });

    // 400 (not 401) on purpose: the frontend logs out on any 401
    const valid = await bcrypt.compare(currentPassword, user.password_hash);
    if (!valid) return res.status(400).json({ message: 'Current password is incorrect.' });

    const email = typeof newEmail === 'string' ? newEmail.toLowerCase().trim() : '';
    const changingEmail = Boolean(email) && email !== user.email;
    const changingPassword = typeof newPassword === 'string' && newPassword.length > 0;

    if (!changingEmail && !changingPassword) {
      return res.status(400).json({ message: 'Enter a new email or a new password.' });
    }

    if (changingEmail) {
      if (!EMAIL_RE.test(email) || email.length > 255) {
        return res.status(400).json({ message: 'Enter a valid email address.' });
      }
      const taken = await User.findByEmail(email);
      if (taken && taken.id !== user.id) {
        return res.status(409).json({ message: 'That email is already in use.' });
      }
    }

    let passwordHash;
    if (changingPassword) {
      if (newPassword.length < 8) {
        return res.status(400).json({ message: 'New password must be at least 8 characters.' });
      }
      // bcrypt ignores everything after 72 bytes
      if (Buffer.byteLength(newPassword, 'utf8') > 72) {
        return res.status(400).json({ message: 'New password is too long (max 72 characters).' });
      }
      if (newPassword === currentPassword) {
        return res.status(400).json({ message: 'New password must be different from the current one.' });
      }
      passwordHash = await bcrypt.hash(newPassword, 12);
    }

    const updated = await User.updateCredentials(user.id, {
      email: changingEmail ? email : null,
      passwordHash,
    });

    res.json({
      token: signToken(updated),
      user: { id: updated.id, email: updated.email, role: updated.role },
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ message: 'That email is already in use.' });
    }
    console.error('Update credentials error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;