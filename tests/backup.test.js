// tests/backup.test.js
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildBackup, restoreBackup, validateBackup, listMissingAudio,
  summarizeBackup, extractSurah, estimateSize,
  APP_ID, SCHEMA_VERSION, LOCAL_PREFIX, LOCAL_KEYS,
} from '../src/core/backup.js';

// ---------------------------------------------------------------------------
// Adapter en mémoire pour les tests
// ---------------------------------------------------------------------------
function makeStorage(initial = {}) {
  const local = new Map(Object.entries(initial.local || {}));
  const idb = new Map(Object.entries(initial.idb || {}));
  return {
    getLocal: (k) => (local.has(k) ? local.get(k) : null),
    setLocal: (k, v) => { local.set(k, v); },
    removeLocal: (k) => { local.delete(k); },
    idbKeys: async () => [...idb.keys()],
    idbGet: async (_s, k) => idb.get(k),
    idbSet: async (_s, k, v) => { idb.set(k, v); },
    idbDelete: async (_s, k) => { idb.delete(k); },
    _local: local,
    _idb: idb,
  };
}

function seededStorage() {
  const s = makeStorage();
  s.setLocal(LOCAL_PREFIX + 'cfg', JSON.stringify({ theme: 'dark', lang: 'fr' }));
  s.setLocal(LOCAL_PREFIX + 'last', JSON.stringify({ surah: 2, ayah: 255 }));
  s.setLocal(LOCAL_PREFIX + 'reads', JSON.stringify({ '1': 7, '2': 255 }));
  s.setLocal(LOCAL_PREFIX + 'fav', JSON.stringify([{ surah: 2, ayah: 255 }]));
  s.setLocal(LOCAL_PREFIX + 'bm', JSON.stringify([{ surah: 18, ayah: 10 }]));
  s.setLocal(LOCAL_PREFIX + 'schema', '1');
  s.setLocal(LOCAL_PREFIX + 'fp1', 'abc123');
  s.setLocal(LOCAL_PREFIX + '__log', '[{"t":1}]');
  return s;
}

function seedIdb(s) {
  return Promise.all([
    s.idbSet('kv', 'meta', { version: 3 }),
    s.idbSet('kv', 't:2:fr', 'Traduction française sourate 2'),
    s.idbSet('kv', 'a:1:ar.alafasy', 'Audio sourate 1'),
    s.idbSet('kv', 'ed:tr', 'fr'),
    s.idbSet('kv', 'ed:rec', 'ar.alafasy'),
    s.idbSet('kv', 'basmala', 'بسم الله الرحمن الرحيم'),
    s.idbSet('kv', 'mq:list2', { reciters: ['ar.alafasy'] }),
    s.idbSet('kv', 'b:https://everyayah.com/data/Alafasy_128kbps/001001.mp3', { size: 22000 }),
    s.idbSet('kv', 'b:https://everyayah.com/data/Alafasy_128kbps/002255.mp3', { size: 41000 }),
    s.idbSet('kv', 'weird:unknown', 'à ignorer'),
  ]);
}

// ---------------------------------------------------------------------------
// extractSurah
// ---------------------------------------------------------------------------
test('extractSurah : reconnaît les principaux patterns d\'URL', () => {
  assert.equal(extractSurah('https://everyayah.com/data/Alafasy_128kbps/001001.mp3'), 1);
  assert.equal(extractSurah('https://everyayah.com/data/Alafasy_128kbps/002255.mp3'), 2);
  assert.equal(extractSurah('https://server8.mp3quran.net/afs/018.mp3'), 18);
  assert.equal(extractSurah('https://cdn.islamic.network/quran/audio/128/ar.alafasy/1.mp3'), 1);
  assert.equal(extractSurah('https://cdn.islamic.network/quran/audio/128/ar.alafasy/114.mp3'), 114);
});

test('extractSurah : retourne null pour les cas ambigus', () => {
  assert.equal(extractSurah('https://example.com/audio/track.mp3'), null);
  assert.equal(extractSurah('https://example.com/audio/128/reciter/foo.mp3'), null);
  assert.equal(extractSurah('https://example.com/audio/999.mp3'), null);
  assert.equal(extractSurah(''), null);
  assert.equal(extractSurah(/** @type {any} */ (null)), null);
});

// ---------------------------------------------------------------------------
// buildBackup
// ---------------------------------------------------------------------------
test('buildBackup : forme du document', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s, { now: () => '2026-12-04T00:00:00Z' });

  assert.equal(doc.app, APP_ID);
  assert.equal(doc.schemaVersion, SCHEMA_VERSION);
  assert.equal(doc.exportedAt, '2026-12-04T00:00:00Z');
  assert.ok(Array.isArray(doc.warnings));
  assert.ok(doc.warnings.length >= 2);
});

test('buildBackup : contient toutes les clés localStorage autorisées', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  for (const k of LOCAL_KEYS) {
    if (k === 'np') continue;
    assert.ok(k in doc.localStorage, `clé manquante : ${k}`);
  }
});

test('buildBackup : exclut schema, fp<n>, __log', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  assert.ok(!('schema' in doc.localStorage));
  assert.ok(!('fp1' in doc.localStorage));
  assert.ok(!('__log' in doc.localStorage));
});

test('buildBackup : les blobs audio deviennent des downloads, pas des indexeddb', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);

  assert.ok(!Object.keys(doc.indexeddb).some((k) => k.startsWith('b:')));

  assert.equal(doc.downloads.length, 2);
  const [d1, d2] = doc.downloads.sort((a, b) => a.url.localeCompare(b.url));
  assert.equal(d1.url, 'https://everyayah.com/data/Alafasy_128kbps/001001.mp3');
  assert.equal(d1.surah, 1);
  assert.equal(d1.size, 22000);
  assert.equal(d2.surah, 2);
  assert.equal(d2.size, 41000);
});

test('buildBackup : inclut les clés IndexedDB reconnues', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  const keys = Object.keys(doc.indexeddb);
  for (const expected of ['meta', 't:2:fr', 'a:1:ar.alafasy', 'ed:tr', 'ed:rec', 'basmala', 'mq:list2']) {
    assert.ok(keys.includes(expected), `clé IndexedDB manquante : ${expected}`);
  }
  assert.ok(!keys.includes('weird:unknown'));
});

test('buildBackup : stockage vide', async () => {
  const s = makeStorage();
  const doc = await buildBackup(s);
  assert.deepEqual(doc.localStorage, {});
  assert.deepEqual(doc.indexeddb, {});
  assert.deepEqual(doc.downloads, []);
});

// ---------------------------------------------------------------------------
// validateBackup
// ---------------------------------------------------------------------------
test('validateBackup : accepte un document valide', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  assert.equal(validateBackup(doc).ok, true);
});

test('validateBackup : rejette app manquant', () => {
  const v = validateBackup({ schemaVersion: 1 });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('app')));
});

test('validateBackup : rejette schemaVersion futur', () => {
  const v = validateBackup({ app: APP_ID, schemaVersion: SCHEMA_VERSION + 1 });
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => e.includes('plus récente')));
});

test('validateBackup : rejette les types incorrects', () => {
  const v = validateBackup({ app: APP_ID, schemaVersion: 1, localStorage: 'oops', downloads: {} });
  assert.equal(v.ok, false);
  assert.equal(v.errors.length, 2);
});

// ---------------------------------------------------------------------------
// restoreBackup
// ---------------------------------------------------------------------------
test('restoreBackup : export → wipe → import → état identique', async () => {
  const original = seededStorage();
  await seedIdb(original);

  const snapshotLocal = new Map(original._local);
  const snapshotIdb = new Map(original._idb);

  const doc = await buildBackup(original);

  const target = makeStorage();
  const restore = await restoreBackup(doc, target);

  for (const k of LOCAL_KEYS) {
    const fullKey = LOCAL_PREFIX + k;
    assert.equal(
      target.getLocal(fullKey),
      snapshotLocal.get(fullKey) ?? null,
      `localStorage[${fullKey}] non restauré`,
    );
  }
  assert.equal(target.getLocal(LOCAL_PREFIX + 'schema'), null);
  assert.equal(target.getLocal(LOCAL_PREFIX + 'fp1'), null);
  assert.equal(target.getLocal(LOCAL_PREFIX + '__log'), null);

  for (const [k, v] of snapshotIdb) {
    if (k.startsWith('b:') || k === 'weird:unknown') continue;
    assert.deepEqual(await target.idbGet('kv', k), v, `IndexedDB[${k}] non restauré`);
  }

  assert.equal(target._idb.has('b:https://everyayah.com/data/Alafasy_128kbps/001001.mp3'), false);
  assert.equal(restore.missingAudio.length, 2);
  assert.equal(restore.localRestored, 5);
  assert.equal(restore.idbRestored, 7);
});

test('restoreBackup : mode replace retire les clés reconnues absentes du backup', async () => {
  const source = seededStorage();
  await seedIdb(source);
  const doc = await buildBackup(source);

  const target = makeStorage({ idb: { 'kv': {} } });
  await target.idbSet('kv', 't:99:en', 'traduction obsolète');
  await target.idbSet('kv', 'meta', { version: 1 });

  await restoreBackup(doc, target, { mode: 'replace' });

  assert.equal(await target.idbGet('kv', 't:99:en'), undefined, 'clé obsolète non retirée');
  assert.deepEqual(await target.idbGet('kv', 'meta'), { version: 3 });
});

test('restoreBackup : mode merge conserve les clés non listées dans le backup', async () => {
  const source = seededStorage();
  await seedIdb(source);
  const doc = await buildBackup(source);

  const target = makeStorage();
  await target.idbSet('kv', 't:99:en', 'traduction à conserver');

  await restoreBackup(doc, target, { mode: 'merge' });
  assert.equal(await target.idbGet('kv', 't:99:en'), 'traduction à conserver');
});

test('restoreBackup : ne supprime jamais les blobs audio de la cible', async () => {
  const source = seededStorage();
  await seedIdb(source);
  const doc = await buildBackup(source);

  const target = makeStorage();
  const preservedKey = 'b:https://example.com/preserved.mp3';
  await target.idbSet('kv', preservedKey, { size: 999 });

  await restoreBackup(doc, target, { mode: 'replace' });
  assert.ok(target._idb.has(preservedKey), 'blob audio préservé aurait dû survivre au replace');
});

test('restoreBackup : dryRun ne modifie rien', async () => {
  const source = seededStorage();
  await seedIdb(source);
  const doc = await buildBackup(source);

  const target = makeStorage();
  const before = new Map(target._idb);

  const res = await restoreBackup(doc, target, { dryRun: true });

  assert.deepEqual(target._idb, before);
  assert.equal(res.localRestored, 5);
  assert.equal(res.idbRestored, 7);
});

test('restoreBackup : jette sur document invalide', async () => {
  await assert.rejects(
    () => restoreBackup({ app: 'other-app' }, makeStorage()),
    /Sauvegarde invalide/,
  );
});

// ---------------------------------------------------------------------------
// listMissingAudio
// ---------------------------------------------------------------------------
test('listMissingAudio : vide si tout est présent', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  const missing = await listMissingAudio(doc, s);
  assert.equal(missing.length, 0);
});

test('listMissingAudio : détecte les fichiers absents', async () => {
  const source = seededStorage();
  await seedIdb(source);
  const doc = await buildBackup(source);

  const target = makeStorage();
  await target.idbSet('kv', 'b:https://everyayah.com/data/Alafasy_128kbps/001001.mp3', { size: 22000 });

  const missing = await listMissingAudio(doc, target);
  assert.equal(missing.length, 1);
  assert.equal(missing[0].url, 'https://everyayah.com/data/Alafasy_128kbps/002255.mp3');
});

// ---------------------------------------------------------------------------
// summarizeBackup
// ---------------------------------------------------------------------------
test('summarizeBackup : compteurs corrects', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  const sum = summarizeBackup(doc);

  assert.equal(sum.favCount, 1);
  assert.equal(sum.bmCount, 1);
  assert.equal(sum.readsCount, 2);
  assert.equal(sum.downloadCount, 2);
  assert.equal(sum.downloadBytes, 22000 + 41000);
  assert.ok(sum.sizeBytes > 0);
  assert.equal(sum.schemaVersion, SCHEMA_VERSION);
});

// ---------------------------------------------------------------------------
// estimateSize
// ---------------------------------------------------------------------------
test('estimateSize : retourne un entier positif', async () => {
  const s = seededStorage();
  await seedIdb(s);
  const doc = await buildBackup(s);
  const size = estimateSize(doc);
  assert.ok(Number.isInteger(size));
  assert.ok(size > 100);
});
