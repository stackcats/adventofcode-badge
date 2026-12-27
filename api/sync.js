const { timingSafeEqual } = require('node:crypto');
const { BlobPreconditionFailedError } = require('@vercel/blob');
const { completeCounts, readSnapshot, saveSnapshot } = require('../lib/stars');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }

  const secret = process.env.SYNC_SECRET;
  if (!secret) return res.status(503).json({ error: 'Sync is not configured' });
  const expected = Buffer.from(`Bearer ${secret}`);
  const provided = Buffer.from(req.headers.authorization || '');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) {
    return res.status(415).json({ error: 'Expected application/json' });
  }
  const counts = req.body;
  if (!completeCounts(counts)) {
    return res.status(400).json({ error: 'Expected complete yearly star counts' });
  }

  try {
    const previous = await readSnapshot();
    if (previous) {
      for (const [year, stars] of Object.entries(previous.counts)) {
        if (!Object.hasOwn(counts, year) || counts[year] < stars) {
          return res.status(409).json({ error: 'Star counts cannot decrease' });
        }
      }
      if (JSON.stringify(previous.counts) === JSON.stringify(counts)) {
        return res.json({ updated: false });
      }
    }
    await saveSnapshot(counts, previous);
    return res.json({ updated: true });
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) {
      return res.status(409).json({ error: 'Concurrent update, sync again' });
    }
    return res.status(503).json({ error: 'Could not sync star counts' });
  }
};
