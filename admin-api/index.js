// Microservicio admin-api: cuentas (API Key), ABM de sitios, corridas y documentos. Protegido con Auth0 (JWT).
const express = require('express');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { MongoClient, ObjectId } = require('mongodb');
const { auth } = require('express-oauth2-jwt-bearer');

const { MONGO_URL = 'mongodb://localhost:27017', PORT = 4000, AUTH0_DOMAIN, AUTH0_AUDIENCE } = process.env;

const app = express();
app.use(express.json({ limit: '200kb' }));

if (AUTH0_DOMAIN) {
  const checkJwt = auth({ issuerBaseURL: `https://${AUTH0_DOMAIN}/`, audience: AUTH0_AUDIENCE });
  app.use('/api', checkJwt, (req, _res, next) => { req.userId = req.auth.payload.sub; next(); });
} else {
  // Modo desarrollo sin Auth0: la cuenta sale del header x-dev-user. Nunca desplegar así.
  console.warn('AUTH0_DOMAIN vacío: admin-api corre SIN autenticación (modo dev)');
  app.use('/api', (req, _res, next) => { req.userId = req.get('x-dev-user') || 'dev-user'; next(); });
}

let db;
const col = (name) => db.collection(name);
const oid = (id) => (ObjectId.isValid(id) ? new ObjectId(id) : null);
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

// --- Cuenta / API Key ---
app.get('/api/me', wrap(async (req, res) => {
  const account = await col('accounts').findOneAndUpdate(
    { _id: req.userId },
    { $setOnInsert: { apiKey: randomUUID(), createdAt: new Date() } },
    { upsert: true, returnDocument: 'after' }
  );
  res.json(account);
}));

app.post('/api/me/apikey', wrap(async (req, res) => {
  const account = await col('accounts').findOneAndUpdate(
    { _id: req.userId },
    { $set: { apiKey: randomUUID() }, $setOnInsert: { createdAt: new Date() } },
    { upsert: true, returnDocument: 'after' }
  );
  res.json(account);
}));

// --- Sitios ---
function validateSite(b) {
  const errors = [];
  if (typeof b.name !== 'string' || !b.name.trim()) errors.push('name es obligatorio');
  try {
    if (!['http:', 'https:'].includes(new URL(b.url).protocol)) throw 0;
  } catch { errors.push('url debe ser http(s) válida'); }
  if (!Number.isInteger(b.depth) || b.depth < 1 || b.depth > 5) errors.push('depth debe ser entero entre 1 y 5');
  if (!Number.isInteger(b.frequencyMinutes) || b.frequencyMinutes < 1) errors.push('frequencyMinutes debe ser entero >= 1');
  for (const [field, fn, required] of [['extractor', 'extract', true], ['pageResolver', 'pageResolver', false]]) {
    const code = b[field];
    if (!code?.trim?.()) { if (required) errors.push(`${field} es obligatorio`); continue; }
    if (!new RegExp(`function\\s+${fn}\\s*\\(`).test(code)) errors.push(`${field} debe definir function ${fn}(request, response)`);
    try { new vm.Script(code); } catch (e) { errors.push(`${field}: error de sintaxis: ${e.message}`); }
  }
  return errors;
}

const siteFields = (b) => ({
  name: b.name.trim(), url: b.url, depth: b.depth, frequencyMinutes: b.frequencyMinutes,
  extractor: b.extractor, pageResolver: b.pageResolver || '',
});

app.get('/api/sites', wrap(async (req, res) => {
  res.json(await col('sites').find({ ownerId: req.userId }).sort({ createdAt: -1 }).toArray());
}));

app.post('/api/sites', wrap(async (req, res) => {
  const errors = validateSite(req.body);
  if (errors.length) return res.status(400).json({ errors });
  const site = { ...siteFields(req.body), ownerId: req.userId, createdAt: new Date(), nextRunAt: new Date() };
  const { insertedId } = await col('sites').insertOne(site);
  res.status(201).json({ _id: insertedId, ...site });
}));

app.get('/api/sites/:id', wrap(async (req, res) => {
  const site = await col('sites').findOne({ _id: oid(req.params.id), ownerId: req.userId });
  site ? res.json(site) : res.sendStatus(404);
}));

app.put('/api/sites/:id', wrap(async (req, res) => {
  const errors = validateSite(req.body);
  if (errors.length) return res.status(400).json({ errors });
  const site = await col('sites').findOneAndUpdate(
    { _id: oid(req.params.id), ownerId: req.userId }, { $set: siteFields(req.body) }, { returnDocument: 'after' }
  );
  site ? res.json(site) : res.sendStatus(404);
}));

app.delete('/api/sites/:id', wrap(async (req, res) => {
  const filter = { _id: oid(req.params.id), ownerId: req.userId };
  const { deletedCount } = await col('sites').deleteOne(filter);
  if (!deletedCount) return res.sendStatus(404);
  await col('runs').deleteMany({ siteId: filter._id });
  await col('documents').deleteMany({ siteId: filter._id });
  res.sendStatus(204);
}));

// "Correr ahora": el crawler lo toma en su próximo tick.
app.post('/api/sites/:id/run', wrap(async (req, res) => {
  const { matchedCount } = await col('sites').updateOne(
    { _id: oid(req.params.id), ownerId: req.userId }, { $set: { nextRunAt: new Date() } }
  );
  res.sendStatus(matchedCount ? 202 : 404);
}));

// --- Corridas (snapshots) y documentos ---
app.get('/api/sites/:id/runs', wrap(async (req, res) => {
  res.json(await col('runs').find({ siteId: oid(req.params.id), ownerId: req.userId })
    .sort({ startedAt: -1 }).limit(100).toArray());
}));

app.get('/api/runs/:id/documents', wrap(async (req, res) => {
  const run = await col('runs').findOne({ _id: oid(req.params.id), ownerId: req.userId });
  if (!run) return res.sendStatus(404);
  const skip = Math.max(0, Number(req.query.skip) || 0);
  const docs = await col('documents').find({ runId: run._id }, { projection: { text: 0 } })
    .skip(skip).limit(50).toArray();
  res.json({ run, documents: docs, skip, total: run.documentsCount });
}));

app.use((err, _req, res, _next) => {
  if (err.status === 401 || err.statusCode === 401) return res.status(401).json({ error: 'no autorizado' });
  console.error(err);
  res.status(500).json({ error: 'error interno' });
});

MongoClient.connect(MONGO_URL).then((client) => {
  db = client.db('searchservice');
  app.listen(PORT, () => console.log(`admin-api en :${PORT}`));
}).catch((e) => { console.error(e); process.exit(1); });
