// src/core/backup.js
// @ts-check
/**
 * Sauvegarde et restauration de l'état Noor Quran.
 *
 * Pur : aucune dépendance au DOM, à localStorage ou à indexedDB.
 * L'accès au stockage passe par un StorageAdapter injecté (testable en Node).
 */

export const APP_ID = 'noor-quran';
export const SCHEMA_VERSION = 1;
export const IDB_STORE = 'kv';
export const LOCAL_PREFIX = 'nq:';

/** Clés localStorage sauvegardées (sans le préfixe `nq:`). */
export const LOCAL_KEYS = /** @type {const} */ ([
  'cfg', 'last', 'np', 'reads', 'fav', 'bm',
]);

/** Motifs des clés IndexedDB sauvegardées (les `b:*` sont traités à part). */
const IDB_INCLUDE = [
  /^meta$/,
  /^t:\d+:.+$/,
  /^a:\d+:.+$/,
  /^ed:tr$/,
  /^ed:rec$/,
  /^basmala$/,
  /^mq:list2$/,
];

/**
 * @typedef {Object} StorageAdapter
 * @property {(key: string) => string | null} getLocal
 * @property {(key: string, value: string) => void} setLocal
 * @property {(key: string) => void} removeLocal
 * @property {(store: string) => Promise<string[]>} idbKeys
 * @property {(store: string, key: string) => Promise<any>} idbGet
 * @property {(store: string, key: string, value: any) => Promise<void>} idbSet
 * @property {(store: string, key: string) => Promise<void>} idbDelete
 */

/**
 * @typedef {Object} DownloadEntry
 * @property {string} url
 * @property {number | null} surah
 * @property {number | null} size
 * @property {string | null} reciter
 * @property {string | null} date
 */

/**
 * @typedef {Object} BackupDoc
 * @property {'noor-quran'} app
 * @property {number} schemaVersion
 * @property {string} exportedAt
 * @property {Record<string, string>} localStorage
 * @property {Record<string, any>} indexeddb
 * @property {DownloadEntry[]} downloads
 * @property {string[]} warnings
 */

/**
 * @typedef {Object} RestoreResult
 * @property {number} localRestored
 * @property {number} idbRestored
 * @property {DownloadEntry[]} missingAudio
 * @property {string[]} warnings
 */

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** @param {string} key */
function isIncludedIdbKey(key) {
  return IDB_INCLUDE.some((re) => re.test(key));
}

/**
 * Extrait le numéro de sourate depuis le nom de fichier d'un URL audio.
 * @param {string} url
 * @returns {number | null}
 */
export function extractSurah(url) {
  if (typeof url !== 'string') return null;
  let path = url;
  try { path = new URL(url).pathname; } catch { /* URL relative */ }
  const file = path.split('/').pop() || '';
  const base = file.replace(/\.[a-z0-9]+$/i, '');
  const m6 = base.match(/^(\d{3})(\d{3})$/);
  if (m6) {
    const s = parseInt(m6[1], 10);
    if (s >= 1 && s <= 114) return s;
  }
  const mN = base.match(/^(\d{1,3})$/);
  if (mN) {
    const s = parseInt(mN[1], 10);
    if (s >= 1 && s <= 114) return s;
  }
  return null;
}

/**
 * @param {any} v
 * @returns {number | null}
 */
function sizeOf(v) {
  if (!v) return null;
  if (typeof v.size === 'number') return v.size;
  if (typeof v.byteLength === 'number') return v.byteLength;
  return null;
}

/**
 * @param {BackupDoc} doc
 * @returns {number}
 */
export function estimateSize(doc) {
  const s = JSON.stringify(doc);
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(s, 'utf8');
  }
  return new TextEncoder().encode(s).length;
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

/**
 * @param {StorageAdapter} storage
 * @param {{ now?: () => string }} [opts]
 * @returns {Promise<BackupDoc>}
 */
export async function buildBackup(storage, opts = {}) {
  const now = opts.now || (() => new Date().toISOString());

  /** @type {Record<string, string>} */
  const local = {};
  for (const k of LOCAL_KEYS) {
    const v = storage.getLocal(LOCAL_PREFIX + k);
    if (v !== null) local[k] = v;
  }

  const idbKeys = await storage.idbKeys(IDB_STORE);
  /** @type {Record<string, any>} */
  const idb = {};
  /** @type {DownloadEntry[]} */
  const downloads = [];

  for (const key of idbKeys) {
    if (key.startsWith('b:')) {
      const url = key.slice(2);
      const value = await storage.idbGet(IDB_STORE, key);
      downloads.push({
        url,
        surah: extractSurah(url),
        size: sizeOf(value),
        reciter: null,
        date: null,
      });
      continue;
    }
    if (!isIncludedIdbKey(key)) continue;
    const value = await storage.idbGet(IDB_STORE, key);
    if (value === undefined) continue;
    idb[key] = value;
  }

  return {
    app: APP_ID,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now(),
    localStorage: local,
    indexeddb: idb,
    downloads,
    warnings: [
      'Les empreintes SHA-256 (nq:fp<n>) seront recalculées au chargement.',
      'Les fichiers audio ne sont pas inclus ; seuls les URLs sont sauvegardés.',
    ],
  };
}

// ---------------------------------------------------------------------------
// Validation et migration
// ---------------------------------------------------------------------------

/**
 * @param {any} doc
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateBackup(doc) {
  /** @type {string[]} */
  const errors = [];
  if (!doc || typeof doc !== 'object') {
    return { ok: false, errors: ['Le document n\'est pas un objet JSON valide.'] };
  }
  if (doc.app !== APP_ID) {
    errors.push(`Champ "app" absent ou incorrect (attendu "${APP_ID}").`);
  }
  if (typeof doc.schemaVersion !== 'number' || !Number.isInteger(doc.schemaVersion)) {
    errors.push('Champ "schemaVersion" manquant ou invalide.');
  } else if (doc.schemaVersion > SCHEMA_VERSION) {
    errors.push(
      `Sauvegarde de version ${doc.schemaVersion}, plus récente que la version supportée (${SCHEMA_VERSION}).`,
    );
  }
  if (doc.localStorage != null && typeof doc.localStorage !== 'object') {
    errors.push('"localStorage" doit être un objet.');
  }
  if (doc.indexeddb != null && typeof doc.indexeddb !== 'object') {
    errors.push('"indexeddb" doit être un objet.');
  }
  if (doc.downloads != null && !Array.isArray(doc.downloads)) {
    errors.push('"downloads" doit être un tableau.');
  }
  return { ok: errors.length === 0, errors };
}

/**
 * @param {any} doc
 * @returns {any}
 */
export function migrateDoc(doc) {
  if (!doc || typeof doc !== 'object') return doc;
  let d = doc;
  // Migrations futures ici.
  return d;
}

// ---------------------------------------------------------------------------
// Restauration
// ---------------------------------------------------------------------------

/**
 * @param {any} rawDoc
 * @param {StorageAdapter} storage
 * @param {{ mode?: 'replace' | 'merge', dryRun?: boolean }} [opts]
 * @returns {Promise<RestoreResult>}
 */
export async function restoreBackup(rawDoc, storage, opts = {}) {
  const mode = opts.mode || 'replace';
  const dryRun = !!opts.dryRun;

  const doc = migrateDoc(rawDoc);
  const v = validateBackup(doc);
  if (!v.ok) {
    throw new Error('Sauvegarde invalide : ' + v.errors.join(' '));
  }

  /** @type {string[]} */
  const warnings = [];
  let localRestored = 0;
  let idbRestored = 0;

  // --- localStorage -------------------------------------------------------
  for (const k of LOCAL_KEYS) {
    const fullKey = LOCAL_PREFIX + k;
    const has = Object.prototype.hasOwnProperty.call(doc.localStorage || {}, k);
    if (!has) {
      if (mode === 'replace' && !dryRun) storage.removeLocal(fullKey);
      continue;
    }
    const value = doc.localStorage[k];
    if (typeof value !== 'string') {
      warnings.push(`localStorage["${k}"] ignoré (type non string).`);
      continue;
    }
    if (!dryRun) storage.setLocal(fullKey, value);
    localRestored++;
  }

  // --- IndexedDB (hors audio) --------------------------------------------
  const backupKeys = new Set(Object.keys(doc.indexeddb || {}));
  for (const [key, value] of Object.entries(doc.indexeddb || {})) {
    if (!isIncludedIdbKey(key)) {
      warnings.push(`Clé IndexedDB "${key}" ignorée (non reconnue).`);
      continue;
    }
    if (!dryRun) await storage.idbSet(IDB_STORE, key, value);
    idbRestored++;
  }

  if (mode === 'replace') {
    const current = await storage.idbKeys(IDB_STORE);
    for (const key of current) {
      if (key.startsWith('b:')) continue;
      if (!isIncludedIdbKey(key)) continue;
      if (backupKeys.has(key)) continue;
      if (!dryRun) await storage.idbDelete(IDB_STORE, key);
    }
  }

  const missingAudio = await listMissingAudio(doc, storage);

  return { localRestored, idbRestored, missingAudio, warnings };
}

// ---------------------------------------------------------------------------
// Utilitaires pour l'UI
// ---------------------------------------------------------------------------

/**
 * @param {BackupDoc} doc
 * @param {StorageAdapter} storage
 * @returns {Promise<DownloadEntry[]>}
 */
export async function listMissingAudio(doc, storage) {
  if (!Array.isArray(doc.downloads) || doc.downloads.length === 0) return [];
  const present = new Set(await storage.idbKeys(IDB_STORE));
  return doc.downloads.filter((d) => d && typeof d.url === 'string' && !present.has('b:' + d.url));
}

/**
 * @param {BackupDoc} doc
 */
export function summarizeBackup(doc) {
  const local = doc.localStorage || {};
  const countArray = (s) => {
    if (typeof s !== 'string') return 0;
    try { const a = JSON.parse(s); return Array.isArray(a) ? a.length : 0; } catch { return 0; }
  };
  const countObject = (s) => {
    if (typeof s !== 'string') return 0;
    try { const o = JSON.parse(s); return o && typeof o === 'object' ? Object.keys(o).length : 0; } catch { return 0; }
  };
  const downloads = Array.isArray(doc.downloads) ? doc.downloads : [];
  const downloadBytes = downloads.reduce((s, d) => s + (typeof d?.size === 'number' ? d.size : 0), 0);
  return {
    exportedAt: doc.exportedAt,
    schemaVersion: doc.schemaVersion,
    favCount: countArray(local.fav),
    bmCount: countArray(local.bm),
    readsCount: countObject(local.reads),
    downloadCount: downloads.length,
    downloadBytes,
    sizeBytes: estimateSize(doc),
  };
}
