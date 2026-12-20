// Microservicio search-api: GET /search?q=... con header Authorization: <API Key>.
// Busca con $text sobre el último snapshot completo de cada sitio de la cuenta dueña de la key.
const express = require('express');
const { MongoClient } = require('mongodb');

const { MONGO_URL = 'mongodb://localhost:27017', PORT = 4001 } = process.env;
const app = express();
let db;

// Pensado para integrarse en otros sitios: CORS abierto (la autorización es la API Key).
app.use((req, res, next) => {
  res.set({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization' });
  req.method === 'OPTIONS' ? res.sendStatus(204) : next();
});

app.get('/search', async (req, res, next) => {
  try {
    const apiKey = (req.get('authorization') || '').replace(/^(Bearer|ApiKey)\s+/i, '').trim();
    const account = apiKey && (await db.collection('accounts').findOne({ apiKey }));
    if (!account) return res.status(401).json({ error: 'API Key inválida o ausente' });

    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'falta el parámetro q' });
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));

    const sites = await db.collection('sites')
      .find({ ownerId: account._id, lastRunId: { $exists: true } }, { projection: { lastRunId: 1, name: 1 } }).toArray();
    const siteNames = Object.fromEntries(sites.map((s) => [String(s._id), s.name]));

    const docs = await db.collection('documents')
      .find(
        { $text: { $search: q }, runId: { $in: sites.map((s) => s.lastRunId) } },
        { projection: { score: { $meta: 'textScore' }, url: 1, data: 1, siteId: 1, createdAt: 1 } }
      )
      .sort({ score: { $meta: 'textScore' } })
      .limit(limit)
      .toArray();

    res.json({
      q,
      count: docs.length,
      results: docs.map((d) => ({ ...(typeof d.data === 'object' ? d.data : { value: d.data }), url: d.url, site: siteNames[String(d.siteId)], score: d.score, crawledAt: d.createdAt })),
    });
  } catch (e) {
    next(e);
  }
});

app.get('/health', (_req, res) => res.json({ ok: true }));

MongoClient.connect(MONGO_URL).then((client) => {
  db = client.db('searchservice');
  // mismo índice que crea el crawler; idempotente, por si este servicio arranca primero
  db.collection('documents').createIndex({ text: 'text' }, { default_language: 'none' }).catch(console.error);
  app.listen(PORT, () => console.log(`search-api en :${PORT}`));
}).catch((e) => { console.error(e); process.exit(1); });
