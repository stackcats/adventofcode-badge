// ==UserScript==
// @name         Advent of Code Badge Sync
// @namespace    https://github.com/stackcats/adventofcode-badge
// @version      1.0.1
// @description  Sync yearly star counts to your Vercel badge when you visit Advent of Code.
// @match        https://adventofcode.com/*
// @noframes
// @run-at       document-idle
// @connect      vercel.app
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM.xmlHttpRequest
// ==/UserScript==

(() => {
  'use strict';

  const isEvents = location.pathname === '/events';
  const isAnswer = /\/day\/\d+\/answer$/.test(location.pathname);
  const isLoggedIn = doc => doc.querySelector('header .user, header a[href="/auth/logout"]');

  function parseEvents(doc) {
    if (!isLoggedIn(doc)) throw new Error('Log in to Advent of Code first.');
    const counts = {};
    for (const row of doc.querySelectorAll('main .eventlist-event')) {
      // Only calendar links identify years. The current year's href can be "/".
      const link = row.querySelector('a');
      const year = link?.textContent.trim().match(/^\[(\d{4})\]$/)?.[1];
      if (!year) continue;
      if (Object.hasOwn(counts, year)) throw new Error('Duplicate event year: ' + year);

      // AoC shows "12* / 24*". Never count the maximum as earned stars.
      const text = row.textContent.replace(link.textContent, '').trim();
      const match = text.match(/^(?:(\d+)\s*\*)?\s*(?:\/\s*(\d+)\s*\*)?$/);
      if (!match || (match[2] && Number(match[1] || 0) > Number(match[2]))) {
        throw new Error('Unexpected star count for ' + year + '. Sync cancelled.');
      }
      counts[year] = Number(match[1] || 0);
    }
    if (!Object.keys(counts).length) throw new Error('No events found.');
    const now = new Date();
    const latest = now.getUTCFullYear() - (now.getUTCMonth() === 11 ? 0 : 1);
    for (let year = 2015; year <= latest; year++) {
      if (!Object.hasOwn(counts, year)) throw new Error('Missing event year: ' + year);
    }
    return counts;
  }

  async function loadEvents() {
    if (isEvents) return document;
    const response = await fetch('/events', {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    });
    if (!response.ok) throw new Error('Could not load AoC events.');
    return new DOMParser().parseFromString(await response.text(), 'text/html');
  }

  async function sync(manual = false) {
    const config = GM_getValue('config');
    try {
      if (!config) throw new Error('Run "Configure badge sync" first.');
      if (!isLoggedIn(document)) throw new Error('Log in to Advent of Code first.');
      const counts = parseEvents(await loadEvents());
      const data = JSON.stringify(counts);
      if (manual || data !== GM_getValue('lastSynced')) {
        const response = await GM.xmlHttpRequest({
          method: 'POST',
          url: config.origin + '/api/sync',
          anonymous: true,
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + config.secret,
          },
          data,
          responseType: 'json',
        });
        if (response.status !== 200 || typeof response.response?.updated !== 'boolean') {
          throw new Error('Sync failed (HTTP ' + response.status + '). Check your deployment and SYNC_SECRET.');
        }
        GM_setValue('lastSynced', data);
      }
      GM_setValue('lastCheck', Date.now());
      if (manual) alert('Badge synced. Total stars: ' + Object.values(counts).reduce((a, b) => a + b, 0));
    } catch (error) {
      const message = error.message || 'Badge sync request failed.';
      if (manual) alert(message);
      else console.warn('[AoC Badge]', message);
    }
  }

  GM_registerMenuCommand('Configure badge sync', () => {
    const origin = prompt('Your Vercel project URL (https://your-project.vercel.app)',
      GM_getValue('config')?.origin || '')?.trim().replace(/\/$/, '');
    if (!origin) return;
    if (!/^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)) {
      return alert('Enter an HTTPS vercel.app project URL without a path.');
    }
    const secret = prompt('SYNC_SECRET for ' + origin)?.trim();
    if (!secret) return;
    GM_setValue('config', { origin, secret });
    GM_setValue('lastSynced', '');
    return sync(true);
  });
  GM_registerMenuCommand('Sync badge now', () => sync(true));

  const due = Date.now() - GM_getValue('lastCheck', 0) >= 60 * 60 * 1000;
  if (GM_getValue('config') && isLoggedIn(document) && (isEvents || isAnswer || due)) {
    return sync();
  }
})();
