const express = require('express');
const path = require('node:path');
const { randomBytes, randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { openLocal, openMongo } = require('./store');

const root = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });

const categories = ['Electronics', 'ID & Cards', 'Bottles', 'Bags', 'Books', 'Clothing', 'Other'];
const project = 'CampusFind';
const sessionName = 'campusfind_session';
const sessionAge = 60 * 60 * 8;
const images = {
  'image/jpeg': bytes => bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
  'image/png': bytes => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
  'image/webp': bytes => bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
};

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, label, min, max) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length < min || result.length > max) fail(400, `${label} must be ${min}–${max} characters.`);
  return result;
}

function email(value) {
  const result = text(value, 'Email', 5, 180).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400, 'Enter a valid email address.');
  return result;
}

function reportFields(body) {
  const type = text(body.type, 'Type', 4, 5);
  if (type !== 'lost' && type !== 'found') fail(400, 'Choose Lost or Found.');
  const category = text(body.category, 'Category', 3, 30);
  if (!categories.includes(category)) fail(400, 'Choose a report category.');
  const date = text(body.date, 'Date', 10, 10);
  const parsed = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) ||
      parsed.toISOString().slice(0, 10) !== date || date > new Date().toISOString().slice(0, 10)) {
    fail(400, 'Choose a valid date on or before today.');
  }
  return {
    title: text(body.title, 'Title', 3, 80),
    location: text(body.location, 'Location', 2, 100),
    description: text(body.description, 'Description', 10, 700),
    type, category, date
  };
}

function parsePhoto(input) {
  if (input == null || input === '') return null;
  const match = typeof input === 'string' && /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input);
  if (!match) fail(400, 'Choose a JPG, PNG, or WebP photo.');
  const [, contentType, data] = match;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > 1024 * 1024 || !images[contentType](bytes)) fail(400, 'Choose a valid photo of at most 1 MB.');
  return { contentType, data };
}

function publicItem(item) {
  const { id, title, type, category, description, location, date, status, createdAt, demo } = item;
  return { id, title, type, category, description, location, date, status, createdAt, demo: Boolean(demo),
    imageUrl: item.imageUrl || (item.hasPhoto ? '/api/items/' + id + '/photo' : null) };
}

function dateAgo(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

async function seed(store) {
  const samples = [
    ['headphones', 'Black headphones', 'lost', 'Electronics', 'Library', 'Black over-ear headphones in a soft zip case. Last seen near the reading tables.'],
    ['bottle', 'Blue water bottle', 'lost', 'Bottles', 'Main Block', 'Blue reusable water bottle with a screw cap. Last seen near the ground-floor seating.'],
    ['id-card', 'Student ID card', 'found', 'ID & Cards', 'Library', 'Student ID card found by the library entrance. No identifying details are displayed.'],
    ['grey-backpack', 'Grey backpack', 'lost', 'Bags', 'Student Centre', 'Grey backpack with an orange zipper pull, last seen beside the notice board.'],
    ['graph-notebook', 'Graph-paper notebook', 'lost', 'Books', 'Computing Lab', 'A ruled graph notebook with a green cover, last seen near the lab exit.'],
    ['navy-hoodie', 'Navy hoodie', 'lost', 'Clothing', 'Sports Court', 'Plain navy zip-up hoodie, last seen on the benches beside the court.'],
    ['usb-adapter', 'USB-C adapter', 'found', 'Electronics', 'Seminar Hall', 'A silver USB-C adapter was found under a seat near the front row.'],
    ['red-lanyard', 'Red lanyard', 'found', 'ID & Cards', 'Main Block', 'A plain red lanyard was found near the lift. No personal details are displayed.'],
    ['canvas-tote', 'Canvas tote bag', 'found', 'Bags', 'Cafeteria', 'An off-white tote bag with a printed leaf was found near a corner table.'],
    ['folding-umbrella', 'Folding umbrella', 'found', 'Other', 'Security Desk', 'A small black folding umbrella with a wrist strap was handed to the security desk.']
  ];
  for (const [index, sample] of samples.entries()) {
    const [key, title, type, category, location, description] = sample;
    const id = 'sample-' + key;
    try {
      await store.items.updateOne({ id }, { $setOnInsert: {
        id, title, type, category, location, description, date: dateAgo(index), createdAt: dateAgo(index) + 'T00:00:00.000Z',
        status: 'open', imageUrl: index < 3 ? '/images/' + key + '.jpg' : null,
        ownerId: null, revision: 0, claims: [], demo: true
      } }, { upsert: true });
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
}

async function createApp({
  uri = process.env.MONGODB_URI, secret = process.env.JWT_SECRET, production = process.env.NODE_ENV === 'production',
  adminUserId = process.env.ADMIN_USER_ID?.trim(),
  dataFile = process.env.CAMPUSFIND_DATA_FILE || path.join(root, 'data', 'campusfind.json')
} = {}) {
  if (production && (!uri || !secret || secret.length < 32)) {
    throw new Error('Production requires MONGODB_URI and a JWT_SECRET of at least 32 characters.');
  }
  secret ||= randomBytes(32).toString('hex');
  const store = uri ? await openMongo(uri) : await openLocal(dataFile);
  try {
    if (process.env.DEMO_REPORTS !== 'false') await seed(store);
  } catch (error) {
    await store.close();
    throw error;
  }
  const app = express();
  app.disable('x-powered-by');
  if (production) app.set('trust proxy', 1);
  const cookie = { httpOnly: true, sameSite: 'lax', secure: production, path: '/api' };
  const attempts = new Map();
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'"
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '1500kb' }));

  function identity(req) {
    const cookieValue = req.headers.cookie?.split(';').map(entry => entry.trim())
      .find(entry => entry.startsWith(sessionName + '='))?.split('=')[1];
    const bearer = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    const token = bearer || cookieValue;
    if (!token) return null;
    try {
      return jwt.verify(token, secret, { algorithms: ['HS256'], issuer: project }).sub;
    } catch {
      return null;
    }
  }
  async function signedIn(req, res, next) {
    const id = identity(req);
    const user = id && await store.users.findOne({ id });
    if (!user) fail(401, 'Sign in to continue.');
    req.user = user;
    next();
  }
  function isAdmin(user) {
    return Boolean(adminUserId && user.id === adminUserId);
  }
  function requireAdmin(req, res, next) {
    if (!isAdmin(req.user)) fail(403, 'Administrator access is required.');
    next();
  }
  function profile(user) {
    return { id: user.id, name: user.name, email: user.email, isAdmin: isAdmin(user) };
  }
  function sendSession(req, res, user, status = 200) {
    const token = jwt.sign({}, secret, { subject: user.id, issuer: project, algorithm: 'HS256', expiresIn: sessionAge });
    res.cookie(sessionName, token, { ...cookie, maxAge: sessionAge * 1000 });
    res.status(status).json(req.get('X-Client') === 'postman' ? { user: profile(user), token } : { user: profile(user) });
  }
  function limitAuth(req, res, next) {
    const now = Date.now();
    for (const [ip, value] of attempts) if (value.until <= now) attempts.delete(ip);
    const value = attempts.get(req.ip) || { until: now + 900000, count: 0 };
    if (value.count >= 25) fail(429, 'Too many attempts. Try again in 15 minutes.');
    value.count++;
    attempts.set(req.ip, value);
    next();
  }
  async function itemOr404(id) {
    const item = await store.items.findOne({ id });
    if (!item) fail(404, 'Report not found.');
    return item;
  }
  async function saveItem(item, changes) {
    const result = await store.items.updateOne({ id: item.id, revision: item.revision }, { $set: changes, $inc: { revision: 1 } });
    if (!result.matchedCount) fail(409, 'This report changed. Refresh and try again.');
    return { ...item, ...changes };
  }

  app.get('/api/health', (req, res) => res.json({ status: 'ok', project, storage: store.mode }));
  app.post('/api/auth/register', limitAuth, async (req, res) => {
    const body = req.body || {};
    const name = text(body.name, 'Name', 2, 80);
    const address = email(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8 || Buffer.byteLength(password) > 72) fail(400, 'Use at least 8 characters and at most 72 bytes for the password.');
    const user = { id: randomUUID(), name, email: address, hash: await bcrypt.hash(password, 12) };
    try {
      await store.users.insertOne(user);
    } catch (error) {
      if (error.code === 11000) fail(409, 'An account already uses this email.');
      throw error;
    }
    sendSession(req, res, user, 201);
  });
  const missingUserHash = await bcrypt.hash(randomBytes(24).toString('hex'), 12);
  app.post('/api/auth/login', limitAuth, async (req, res) => {
    const body = req.body || {};
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || Buffer.byteLength(password) > 72) fail(401, 'Email or password is incorrect.');
    const user = await store.users.findOne({ email: email(body.email) });
    const valid = await bcrypt.compare(password, user?.hash || missingUserHash);
    if (!valid || !user) fail(401, 'Email or password is incorrect.');
    sendSession(req, res, user);
  });
  app.get('/api/auth/me', signedIn, (req, res) => res.json({ user: profile(req.user) }));
  app.post('/api/auth/logout', (req, res) => res.clearCookie(sessionName, cookie).sendStatus(204));

  app.get('/api/items', async (req, res) => {
    const { type, category, q } = req.query;
    const filter = {};
    if (type === 'lost' || type === 'found') filter.type = type;
    if (categories.includes(category)) filter.category = category;
    const term = typeof q === 'string' ? q.trim().slice(0, 100).toLowerCase() : '';
    const items = await store.items.find(filter, { photo: 0, claims: 0 });
    const results = items.filter(item => !term ||
      [item.title, item.location, item.description, item.category].some(value => value.toLowerCase().includes(term)));
    results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ items: results.slice(0, 150).map(publicItem) });
  });
  app.get('/api/items/mine', signedIn, async (req, res) => {
    const all = await store.items.find({}, { photo: 0 });
    const items = all.filter(item => item.ownerId === req.user.id)
      .map(item => ({ ...publicItem(item), claims: item.claims.map(({ userId, ...claim }) => claim) }));
    const claims = all.flatMap(item => item.claims.filter(claim => claim.userId === req.user.id)
      .map(({ id, message, status }) => ({ id, title: item.title, itemId: item.id, message, status })));
    res.json({ items, claims });
  });
  app.get('/api/items/:id', async (req, res) => res.json({ item: publicItem(await itemOr404(req.params.id)) }));
  app.get('/api/items/:id/photo', async (req, res) => {
    const item = await itemOr404(req.params.id);
    if (!item.photo) fail(404, 'Photo not found.');
    res.type(item.photo.contentType).send(Buffer.from(item.photo.data, 'base64'));
  });
  app.post('/api/items', signedIn, async (req, res) => {
    const body = req.body || {};
    const fields = reportFields(body);
    const photo = parsePhoto(body.photo);
    const item = {
      ...fields, id: randomUUID(), ownerId: req.user.id, photo, hasPhoto: Boolean(photo), revision: 0,
      status: 'open', claims: [], createdAt: new Date().toISOString()
    };
    await store.items.insertOne(item);
    res.status(201).json({ item: publicItem(item) });
  });
  async function resolveReport(req, res, item) {
    if (req.body?.status !== 'resolved') fail(400, 'Use the resolved status to close a report.');
    if (item.status === 'resolved') return res.json({ item: publicItem(item) });
    const claims = item.claims.map(claim => claim.status === 'pending' ? { ...claim, status: 'declined' } : claim);
    res.json({ item: publicItem(await saveItem(item, { status: 'resolved', claims })) });
  }
  app.patch('/api/items/:id/status', signedIn, async (req, res) => {
    const item = await itemOr404(req.params.id);
    if (item.ownerId !== req.user.id) fail(403, 'Only the reporter can close this report.');
    await resolveReport(req, res, item);
  });
  app.post('/api/items/:id/claims', signedIn, async (req, res) => {
    const item = await itemOr404(req.params.id);
    if (item.type !== 'found' || item.status !== 'open' || item.demo) fail(409, 'This report is not accepting claims.');
    if (item.ownerId === req.user.id) fail(403, 'You cannot claim your own report.');
    if (item.claims.some(claim => claim.userId === req.user.id)) fail(409, 'You already claimed this item.');
    if (item.claims.length >= 100) fail(409, 'This report has reached the maximum number of claims.');
    const claim = {
      id: randomUUID(), userId: req.user.id, name: req.user.name,
      message: text(req.body?.message, 'Claim details', 10, 500), status: 'pending'
    };
    await saveItem(item, { claims: [...item.claims, claim] });
    res.status(201).json({ claim: { id: claim.id, status: claim.status } });
  });
  async function reviewClaim(req, res, item) {
    const status = req.body?.status;
    if (status !== 'accepted' && status !== 'declined') fail(400, 'Choose accepted or declined.');
    const claim = item.claims.find(candidate => candidate.id === req.params.claimId);
    if (!claim) fail(404, 'Claim not found.');
    if (item.status !== 'open' || claim.status !== 'pending') fail(409, 'This claim has already been reviewed.');
    const changes = { claims: item.claims.map(candidate => {
      if (candidate.id === claim.id) return { ...candidate, status };
      if (status === 'accepted' && candidate.status === 'pending') return { ...candidate, status: 'declined' };
      return candidate;
    }) };
    if (status === 'accepted') changes.status = 'resolved';
    await saveItem(item, changes);
    res.json({ claim: { id: claim.id, status } });
  }
  app.patch('/api/items/:id/claims/:claimId', signedIn, async (req, res) => {
    const item = await itemOr404(req.params.id);
    if (item.ownerId !== req.user.id) fail(403, 'Only the reporter can review claims.');
    await reviewClaim(req, res, item);
  });

  app.get('/api/admin/items', signedIn, requireAdmin, async (req, res) => {
    const all = await store.items.find({}, { photo: 0 });
    const items = all.filter(item => !item.demo);
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({
      stats: {
        reports: items.length,
        open: items.filter(item => item.status === 'open').length,
        resolved: items.filter(item => item.status === 'resolved').length,
        pendingClaims: items.reduce((count, item) => count + item.claims.filter(claim => claim.status === 'pending').length, 0),
        demoReports: all.length - items.length
      },
      items: items.map(item => ({ ...publicItem(item), claims: item.claims.map(({ userId, ...claim }) => claim) }))
    });
  });
  app.patch('/api/admin/items/:id/status', signedIn, requireAdmin, async (req, res) => {
    const item = await itemOr404(req.params.id);
    if (item.demo) fail(409, 'Demo reports cannot be moderated.');
    await resolveReport(req, res, item);
  });
  app.patch('/api/admin/items/:id/claims/:claimId', signedIn, requireAdmin, async (req, res) => {
    const item = await itemOr404(req.params.id);
    if (item.demo) fail(409, 'Demo reports cannot be moderated.');
    await reviewClaim(req, res, item);
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
  app.use(express.static(path.join(root, 'frontend')));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request must contain valid JSON.' });
    if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message });
    console.error(error.name, error.code || '');
    res.status(500).json({ error: 'The server could not complete the request.' });
  });
  return { app, close: store.close };
}

if (require.main === module) {
  createApp().then(({ app, close }) => {
    const port = Number(process.env.PORT || 5062);
    const server = app.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`${project} listening on port ${port}`));
    const stop = () => server.close(() => void close());
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }).catch(error => {
    console.error('Startup failed:', error.name, error.name === 'Error' ? error.message : error.code || '');
    process.exitCode = 1;
  });
}

module.exports = { createApp };
