import { Router } from 'express';
import cloudinary from '../cloudinary.js';
import Gallery, {
  folderFor,
  itemToApi,
  galleryToApi,
  publicGalleryToApi,
} from '../models/Gallery.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';

const router = Router();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN = /^[A-Za-z0-9_-]{10,64}$/;

const parseId = (value) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};
const parseCursor = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
};
const parseLimit = (value) => {
  const n = Number(value);
  return Number.isInteger(n) ? Math.min(100, Math.max(1, n)) : 60;
};
const parseType = (value) => (value === 'image' || value === 'video' ? value : undefined);
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const intOrNull = (value) => (Number.isFinite(Number(value)) && value !== null ? Math.round(Number(value)) : null);
const numOrNull = (value) => (Number.isFinite(Number(value)) && value !== null ? Number(value) : null);

// Removes everything in a gallery's Cloudinary folder (Cloudinary deletes up to 1000 per call)
async function purgeFolder(folder) {
  for (const resourceType of ['image', 'video']) {
    for (let i = 0; i < 100; i++) {
      const result = await cloudinary.api.delete_resources_by_prefix(`${folder}/`, {
        resource_type: resourceType,
        invalidate: true,
      });
      if (!result.partial) break;
    }
  }
  try {
    await cloudinary.api.delete_folder(folder);
  } catch {
    // the empty folder may not exist, nothing to do
  }
}

// ===========================================================================
// PUBLIC: what a client sees when they open their link
// ===========================================================================

// GET /api/galleries/public/:token
router.get('/public/:token', async (req, res) => {
  try {
    if (!TOKEN.test(req.params.token)) {
      return res.status(404).json({ message: 'Gallery not found' });
    }
    const row = await Gallery.findActiveByToken(req.params.token);
    if (!row) return res.status(404).json({ message: 'Gallery not found' });

    Gallery.markViewed(row.id).catch(() => {});
    res.json({ gallery: publicGalleryToApi(row) });
  } catch (err) {
    console.error('Public gallery error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// GET /api/galleries/public/:token/items?after=&limit=&type=image|video
router.get('/public/:token/items', async (req, res) => {
  try {
    if (!TOKEN.test(req.params.token)) {
      return res.status(404).json({ message: 'Gallery not found' });
    }
    const gallery = await Gallery.findActiveByToken(req.params.token);
    if (!gallery) return res.status(404).json({ message: 'Gallery not found' });

    const { rows, nextCursor } = await Gallery.listItems(gallery.id, {
      after: parseCursor(req.query.after),
      limit: parseLimit(req.query.limit),
      type: parseType(req.query.type),
    });
    res.json({
      items: rows.map((row) => itemToApi(row, gallery.allow_downloads)),
      nextCursor,
    });
  } catch (err) {
    console.error('Public gallery items error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// ===========================================================================
// ADMIN: the dashboard
// ===========================================================================

// GET /api/galleries
router.get('/', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const rows = await Gallery.list();
    res.json({ items: rows.map(galleryToApi) });
  } catch (err) {
    console.error('List galleries error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/galleries
router.post('/', requireAuth, requireAdmin, async (req, res) => {
  try {
    const title = text(req.body?.title, 255);
    const clientName = text(req.body?.clientName, 255);
    const clientEmail = text(req.body?.clientEmail, 255);
    const message = text(req.body?.message, 2000);

    if (!title || !clientName) {
      return res.status(400).json({ message: 'Gallery title and client name are required' });
    }
    if (clientEmail && !EMAIL.test(clientEmail)) {
      return res.status(400).json({ message: 'That email address doesn’t look right' });
    }

    const created = await Gallery.create({
      title,
      clientName,
      clientEmail,
      message,
      allowDownloads: req.body?.allowDownloads !== false,
    });
    const row = await Gallery.findById(created.id);
    res.status(201).json({ item: galleryToApi(row) });
  } catch (err) {
    console.error('Create gallery error:', err);
    res.status(500).json({ message: 'Could not create the gallery' });
  }
});

// GET /api/galleries/:id
router.get('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });
    const row = await Gallery.findById(id);
    if (!row) return res.status(404).json({ message: 'Gallery not found' });
    res.json({ item: galleryToApi(row) });
  } catch (err) {
    console.error('Get gallery error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// PATCH /api/galleries/:id
router.patch('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const body = req.body || {};
    const changes = {};

    if (body.title !== undefined) {
      const value = text(body.title, 255);
      if (!value) return res.status(400).json({ message: 'Title cannot be empty' });
      changes.title = value;
    }
    if (body.clientName !== undefined) {
      const value = text(body.clientName, 255);
      if (!value) return res.status(400).json({ message: 'Client name cannot be empty' });
      changes.clientName = value;
    }
    if (body.clientEmail !== undefined) {
      const value = text(body.clientEmail, 255);
      if (value && !EMAIL.test(value)) {
        return res.status(400).json({ message: 'That email address doesn’t look right' });
      }
      changes.clientEmail = value;
    }
    if (body.message !== undefined) changes.message = text(body.message, 2000);
    for (const key of ['allowDownloads', 'isActive']) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== 'boolean') {
          return res.status(400).json({ message: `${key} must be true or false` });
        }
        changes[key] = body[key];
      }
    }

    const row = await Gallery.update(id, changes);
    if (!row) return res.status(404).json({ message: 'Gallery not found' });
    res.json({ item: galleryToApi(row) });
  } catch (err) {
    console.error('Update gallery error:', err);
    res.status(500).json({ message: 'Could not update the gallery' });
  }
});

// POST /api/galleries/:id/regenerate-link
router.post('/:id/regenerate-link', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });
    const row = await Gallery.regenerateToken(id);
    if (!row) return res.status(404).json({ message: 'Gallery not found' });
    res.json({ item: galleryToApi(row) });
  } catch (err) {
    console.error('Regenerate link error:', err);
    res.status(500).json({ message: 'Could not create a new link' });
  }
});

// DELETE /api/galleries/:id  (also removes the files from Cloudinary)
router.delete('/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const row = await Gallery.findById(id);
    if (!row) return res.status(404).json({ message: 'Gallery not found' });

    try {
      await purgeFolder(folderFor(id));
    } catch (err) {
      console.error('Gallery purge error:', err);
      return res.status(502).json({ message: 'Could not remove the files from Cloudinary. Please try again.' });
    }

    await Gallery.remove(id);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete gallery error:', err);
    res.status(500).json({ message: 'Could not delete the gallery' });
  }
});

// GET /api/galleries/:id/items?after=&limit=&type=
router.get('/:id/items', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const { rows, nextCursor } = await Gallery.listItems(id, {
      after: parseCursor(req.query.after),
      limit: parseLimit(req.query.limit),
      type: parseType(req.query.type),
    });
    res.json({ items: rows.map((row) => itemToApi(row, true)), nextCursor });
  } catch (err) {
    console.error('List gallery items error:', err);
    res.status(500).json({ message: 'Server error' });
  }
});

// POST /api/galleries/:id/upload-signature
// Lets the browser upload straight to Cloudinary into this gallery's folder only.
router.post('/:id/upload-signature', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });
    const row = await Gallery.findById(id);
    if (!row) return res.status(404).json({ message: 'Gallery not found' });

    const { cloud_name, api_key, api_secret } = cloudinary.config();
    if (!cloud_name || !api_key || !api_secret) {
      return res.status(500).json({ message: 'Cloudinary is not configured' });
    }

    // These exact parameters are signed, so the browser can't change them
    const params = {
      folder: folderFor(id),
      timestamp: Math.round(Date.now() / 1000),
      unique_filename: 'true',
      use_filename: 'true',
    };
    const signature = cloudinary.utils.api_sign_request(params, api_secret);

    res.json({ cloudName: cloud_name, apiKey: api_key, signature, ...params });
  } catch (err) {
    console.error('Upload signature error:', err);
    res.status(500).json({ message: 'Could not prepare the upload' });
  }
});

// POST /api/galleries/:id/items  { items: [...] }  (up to 50 per call)
// Called by the browser after files finish uploading to Cloudinary.
router.post('/:id/items', requireAuth, requireAdmin, async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });
    const gallery = await Gallery.findById(id);
    if (!gallery) return res.status(404).json({ message: 'Gallery not found' });

    const list = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!list || list.length === 0 || list.length > 50) {
      return res.status(400).json({ message: 'Send between 1 and 50 items' });
    }

    const prefix = `${folderFor(id)}/`;
    const clean = [];
    for (const entry of list) {
      const publicId = typeof entry?.publicId === 'string' ? entry.publicId : '';
      const resourceType =
        entry?.resourceType === 'video' ? 'video' : entry?.resourceType === 'image' ? 'image' : null;
      // Only accept files that were uploaded into this gallery's own folder
      if (!publicId.startsWith(prefix) || !resourceType) continue;

      clean.push({
        publicId,
        resourceType,
        format: /^[a-z0-9]{1,10}$/i.test(entry.format || '') ? entry.format.toLowerCase() : '',
        originalName: text(entry.originalName, 255),
        bytes: Math.max(0, Math.floor(Number(entry.bytes) || 0)),
        width: intOrNull(entry.width),
        height: intOrNull(entry.height),
        duration: numOrNull(entry.duration),
      });
    }
    if (clean.length === 0) {
      return res.status(400).json({ message: 'None of those files belong to this gallery' });
    }

    const rows = await Gallery.addItems(id, clean);
    res.status(201).json({ items: rows.map((row) => itemToApi(row, true)) });
  } catch (err) {
    console.error('Add gallery items error:', err);
    res.status(500).json({ message: 'Could not save the uploaded files' });
  }
});

// POST /api/galleries/:id/items/delete  { ids: [...] }
router.post('/:id/items/delete', requireAuth, requireAdmin, async (req, res) => {
  let deleted = 0;
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid id' });

    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    if (ids.length === 0 || ids.length > 500) {
      return res.status(400).json({ message: 'Send between 1 and 500 ids' });
    }

    const rows = await Gallery.findItemsByIds(id, ids);

    for (const type of ['image', 'video']) {
      const group = rows.filter((row) => row.resource_type === type);
      for (let i = 0; i < group.length; i += 100) {
        const chunk = group.slice(i, i + 100);
        await cloudinary.api.delete_resources(
          chunk.map((row) => row.public_id),
          { resource_type: type, invalidate: true }
        );
        await Gallery.removeItems(id, chunk.map((row) => row.id));
        deleted += chunk.length;
      }
    }

    res.json({ deleted });
  } catch (err) {
    console.error('Delete gallery items error:', err);
    res.status(500).json({ message: 'Could not delete some files', deleted });
  }
});

export default router;