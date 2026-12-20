// Microservicio crawler: cada TICK busca sitios con nextRunAt vencido, los crawlea y guarda un snapshot (run).
const { MongoClient } = require('mongodb');
const { crawlSite } = require('./crawl');

const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017';
const TICK_MS = Number(process.env.TICK_MS || 15000);

// Junta todos los valores string/number del documento extraído para el índice $text.
const flatten = (v) =>
  v == null ? '' : typeof v === 'object' ? Object.values(v).map(flatten).join(' ') : String(v);

async function main() {
  const db = (await new MongoClient(MONGO_URL).connect()).db('searchservice');
  await db.collection('documents').createIndex({ text: 'text' }, { default_language: 'none' });
  await db.collection('documents').createIndex({ runId: 1 });

  // Una corrida que quedó "running" por un reinicio del servicio no va a terminar nunca.
  await db.collection('runs').updateMany(
    { status: 'running' },
    { $set: { status: 'failed', finishedAt: new Date() }, $push: { errors: { message: 'crawler reiniciado' } } }
  );

  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      // Reclamo atómico: evita que dos réplicas del crawler corran el mismo sitio.
      let site;
      while ((site = await claimDueSite(db))) await runSite(db, site);
    } catch (e) {
      console.error('tick error', e);
    } finally {
      busy = false;
    }
  };
  setInterval(tick, TICK_MS);
  tick();
  console.log(`crawler listo, tick cada ${TICK_MS}ms`);
}

async function claimDueSite(db) {
  const now = new Date();
  const site = await db.collection('sites').findOneAndUpdate(
    { nextRunAt: { $lte: now } },
    [{ $set: { nextRunAt: { $add: [now, { $multiply: ['$frequencyMinutes', 60000] }] } } }],
    { returnDocument: 'after' }
  );
  return site;
}

async function runSite(db, site) {
  const runs = db.collection('runs');
  const { insertedId: runId } = await runs.insertOne({
    siteId: site._id, ownerId: site.ownerId, status: 'running',
    startedAt: new Date(), pagesVisited: 0, documentsCount: 0, errors: [],
  });
  let documentsCount = 0;
  try {
    const { pagesVisited, errors } = await crawlSite(site, async (url, data) => {
      await db.collection('documents').insertOne({
        runId, siteId: site._id, ownerId: site.ownerId, url, data, text: flatten(data), createdAt: new Date(),
      });
      documentsCount++;
    });
    await runs.updateOne({ _id: runId }, {
      $set: { status: 'done', finishedAt: new Date(), pagesVisited, documentsCount, errors },
    });
    // La búsqueda usa el último snapshot completo de cada sitio.
    await db.collection('sites').updateOne({ _id: site._id }, { $set: { lastRunId: runId } });
    console.log(`run ${runId} sitio "${site.name}": ${pagesVisited} páginas, ${documentsCount} docs`);
  } catch (e) {
    await runs.updateOne({ _id: runId }, {
      $set: { status: 'failed', finishedAt: new Date(), documentsCount }, $push: { errors: { message: String(e.message || e) } },
    });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
