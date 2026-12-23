import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { initDB } from './initdb.js';
import authRoutes from './routes/auth.js';
import mediaRoutes from './routes/media.js';
import packageRoutes from './routes/packages.js';
import offerRoutes from './routes/offers.js';
import settingsRoutes from './routes/settings.js';
import bookingRoutes from './routes/bookings.js';
import analyticsRoutes from './routes/analytics.js';
import notificationRoutes from './routes/notifications.js';
import galleryRoutes from './routes/galleries.js';

const app = express();
const PORT = process.env.PORT || 10000;

// Origins from the CLIENT_URL env var (the dashboard), plus the public website.
// "https://a.com, https://b.com/" -> ['https://a.com', 'https://b.com']
const allowedOrigins = [
  ...(process.env.CLIENT_URL || '').split(','),
  'https://lux-productions-client.vercel.app',
  'https://www.luxstudio.co.ke',
  'https://luxstudios-prod-front.vercel.app',
  'https://dashboard.luxstudio.co.ke',
]
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

app.set('trust proxy', 1); // behind Render's proxy

app.use(helmet());
app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  })
);
app.use('/api/bookings/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
app.use('/api/auth', authRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/packages', packageRoutes);
app.use('/api/offers', offerRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/galleries', galleryRoutes);

app.use((_req, res) => res.status(404).json({ message: 'Route not found' }));

const start = async () => {
  try {
    await initDB(); // creates tables on every boot (IF NOT EXISTS)
    app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
};

start();
