const { readSnapshot } = require('../lib/stars');

module.exports = async (req, res) => {
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end();
  }

  res.setHeader('Cache-Control', 'no-store');
  try {
    const snapshot = await readSnapshot();
    if (!snapshot) return res.status(503).json({ error: 'Waiting for the first sync' });

    const doc = {};
    let total = 0;
    for (const [year, stars] of Object.entries(snapshot.counts)) {
      doc[year] = `${stars}*`;
      total += stars;
    }
    doc.allStars = `${total}*`;
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=60');
    return res.json(doc);
  } catch {
    return res.status(503).json({ error: 'Star counts unavailable' });
  }
};
