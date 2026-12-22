import { Router } from 'express';
import multer from 'multer';
import os from 'os';
import fs from 'fs/promises';
import cloudinary from '../cloudinary.js';
import Media from '../models/Media.js';
import Category from '../models/Category.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

const MB = 1024 * 1024;
const MAX_IMAGE_MB = Number(process.env.MAX_IMAGE_MB || 50);
const MAX_VIDEO_MB = Number(process.env.MAX_VIDEO_MB || 200);
const FOLDER = 'lux-studios';

// Files go to a temp file on disk instead of RAM, so big videos
// can't exhaust memory on small servers.
const upload = multer({
  dest: os.tmpdir(),
  limits: { fileSize: Math.max(MAX_IMAGE_MB, MAX_VIDEO_MB) * MB, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (/^(image|video)\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('INVALID_FILE_TYPE'));
  },
});

// Wraps multer so its errors come back as clean JSON
const handleUpload = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        message: `File too large. Images max ${MAX_IMAGE_MB}MB, videos max ${MAX_VIDEO_MB}MB.`,
      });
    }
    if (err.message === 'INVALID_FILE_TYPE') {
      return res.status(400).json({ message: 'Only image and video files are allowed' });
    }
    console.error('Multer error:', err);
    return res.status(400).json({ message: 'Upload failed' });
  });
};

// Videos are sent to Cloudinary in 20MB chunks; images in a single request
const uploadFile = (path, isVideo) => {
  if (isVideo) {
    return new Promise((resolve, reject) => {
      cloudinary.uploader.upload_large(
        path,
        { folder: FOLDER, resource_type: 'video', chunk_size: 20 * MB },
        (err, result) => (err ? reject(err) : resolve(result))
      );
    });
  }
  return cloudinary.uploader.upload(path, { folder: FOLDER, resource_type: 'image' });
};

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

// GET /api/media?category=Weddings&featured=true
// Public on purpose so the Lux Studios website can show the portfolio.
// To make it admin-only, add requireAuth as the second argument.
router.get('/', async (req, res) => {
  try {
    const items = await Media.list({
      category: req.query.category,
      featured: req.query.featured === 'true',
    });
    res.json({ items });
  } catch (err) {
    console.error('List media error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/media/random?count=1&category=Portraits&featured=true
// Public. Random photos (never videos) for places like the dashboard login page.
router.get('/random', async (req, res) => {
  try {
    const count = Math.min(12, Math.max(1, Math.floor(Number(req.query.count)) || 1));
    const rows = await Media.random({
      category: typeof req.query.category === 'string' ? req.query.category : undefined,
      featured: req.query.featured === 'true',
      limit: count,
    });

    const items = rows.map((row) => ({
      id: row.id,
      title: row.title,
      category: row.category,
      // Sized for a full-height panel instead of the multi-megabyte original
      src: cloudinary.url(row.public_id, {
        resource_type: 'image',
        secure: true,
        transformation: [{ width: 1600, crop: 'limit', quality: 'auto', fetch_format: 'auto' }],
      }),
    }));

    res.set('Cache-Control', 'no-store'); // a different photo on every visit
    res.json({ items });
  } catch (err) {
    console.error('Random media error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/media/stats
router.get('/stats', requireAuth, async (_req, res) => {
  try {
    res.json(await Media.stats());
  } catch (err) {
    console.error('Media stats error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/media/categories
// Public, so the website can build its filter tabs from the same list.
router.get('/categories', async (_req, res) => {
  try {
    res.json({ categories: await Category.list() });
  } catch (err) {
    console.error('List categories error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/media/categories  { name }
router.post('/categories', requireAuth, requireAdmin, async (req, res) => {
  try {
    const raw = typeof req.body?.name === 'string' ? req.body.name : '';
    const name = raw.trim().replace(/\s+/g, ' ');

    if (!name) {
      return res.status(400).json({ message: 'Category name is required' });
    }
    if (name.length > 50) {
      return res.status(400).json({ message: 'Category name must be 50 characters or less' });
    }
    if (name.toLowerCase() === 'all') {
      return res.status(400).json({ message: '"All" is reserved. Choose another name.' });
    }

    const category = await Category.create(name);
    if (!category) {
      return res.status(409).json({ message: 'That category already exists' });
    }

    res.status(201).json({ category });
  } catch (err) {
    console.error('Create category error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/media  (multipart: file, title, category)
router.post('/', requireAuth, requireAdmin, handleUpload, async (req, res) => {
  let uploaded = null;
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file received' });
    }

    const isVideo = req.file.mimetype.startsWith('video/');
    const limitMb = isVideo ? MAX_VIDEO_MB : MAX_IMAGE_MB;
    if (req.file.size > limitMb * MB) {
      return res.status(413).json({
        message: `${isVideo ? 'Videos' : 'Images'} can be at most ${limitMb}MB.`,
      });
    }

    const title = (req.body.title || req.file.originalname.replace(/\.[^/.]+$/, ''))
      .toString()
      .trim()
      .slice(0, 255);
    const category = (req.body.category || 'Weddings').toString().trim().slice(0, 100);

    if (!title) {
      return res.status(400).json({ message: 'Title is required' });
    }

    uploaded = await uploadFile(req.file.path, isVideo);

    const thumbnailUrl = isVideo
      ? cloudinary.url(uploaded.public_id, {
          resource_type: 'video',
          format: 'jpg', // poster frame from the video
          secure: true,
          transformation: [{ width: 900, crop: 'limit' }],
        })
      : cloudinary.url(uploaded.public_id, {
          resource_type: 'image',
          secure: true,
          transformation: [
            { width: 900, crop: 'limit' },
            { quality: 'auto', fetch_format: 'auto' },
          ],
        });

    const item = await Media.create({
      title,
      category,
      type: isVideo ? 'Video' : 'Image',
      resourceType: uploaded.resource_type,
      url: uploaded.secure_url,
      thumbnailUrl,
      publicId: uploaded.public_id,
    });

    res.status(201).json({ item });
  } catch (err) {
    console.error('Upload media error:', err);
    // Don't leave an orphaned file on Cloudinary if the DB insert failed
    if (uploaded?.public_id) {
      cloudinary.uploader
        .destroy(uploaded.public_id, { resource_type: uploaded.resource_type })
        .catch(() => {});
    }
    res.status(500).json({ message: 'Upload failed. Please try again.' });
  } finally {
    // Always remove the temp file from disk
    if (req.file?.path) fs.unlink(req.file.path).catch(() => {});
  }
});

// PATCH /api/media/:id  (title, category, featured)
router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const { title, category, featured } = req.body || {};
    const changes = {};

    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim()) {
        return res.status(400).json({ message: 'Title cannot be empty' });
      }
      changes.title = title.trim().slice(0, 255);
    }
    if (category !== undefined) {
      if (typeof category !== 'string' || !category.trim()) {
        return res.status(400).json({ message: 'Category cannot be empty' });
      }
      changes.category = category.trim().slice(0, 100);
    }
    if (featured !== undefined) {
      if (typeof featured !== 'boolean') {
        return res.status(400).json({ message: 'Featured must be true or false' });
      }
      changes.featured = featured;
    }

    const item = await Media.update(id, changes);
    if (!item) return res.status(404).json({ message: 'Media not found' });

    res.json({ item });
  } catch (err) {
    console.error('Update media error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// DELETE /api/media/:id
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const row = await Media.findRawById(id);
    if (!row) return res.status(404).json({ message: 'Media not found' });

    await cloudinary.uploader.destroy(row.public_id, {
      resource_type: row.resource_type,
      invalidate: true,
    });
    await Media.remove(id);

    res.json({ success: true });
  } catch (err) {
    console.error('Delete media error:', err);
    res.status(500).json({ message: 'Could not delete media' });
  }
});

export default router;
