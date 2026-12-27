const blob = require('@vercel/blob');

const pathname = 'stars.json';

// Keep the stored snapshot readable across a new December, even before the next sync.
function validCounts(counts) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) return false;
  const years = Object.keys(counts);
  const currentYear = new Date().getUTCFullYear();
  return years.length > 0 && years.every((year, index) =>
    year === String(2015 + index) && Number(year) <= currentYear &&
    Number.isInteger(counts[year]) && counts[year] >= 0 && counts[year] <= 50
  );
}

function completeCounts(counts) {
  const now = new Date();
  const latest = now.getUTCFullYear() - (now.getUTCMonth() === 11 ? 0 : 1);
  return validCounts(counts) && Object.hasOwn(counts, latest);
}

async function readSnapshot() {
  const result = await blob.get(pathname, { access: 'private', useCache: false });
  if (!result) return null;
  const counts = await new Response(result.stream).json();
  if (!validCounts(counts)) throw new Error('Invalid star counts in storage');
  return { counts, etag: result.blob.etag };
}

async function saveSnapshot(counts, previous) {
  await blob.put(pathname, JSON.stringify(counts), {
    access: 'private',
    contentType: 'application/json',
    addRandomSuffix: false,
    // First sync creates the file. Later syncs must match the version just read.
    allowOverwrite: Boolean(previous),
    ifMatch: previous?.etag,
  });
}

module.exports = { completeCounts, readSnapshot, saveSnapshot };
