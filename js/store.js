// 저장소 (PRD 8.1). localStorage: 설정·사용량·모델 목록 캐시 / IndexedDB: 현재 세션 결과와 이미지.
// API 키는 어디에도 저장하지 않습니다(keys.js 메모리 전용).

import { normalizeSettings } from './settings.js';
import { normalizeUsage } from './cost.js';

const K = { settings: 'pnc.settings', usage: 'pnc.usage', catalog: 'pnc.orCatalog' };
export const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export const loadSettings = () => normalizeSettings(readJson(K.settings));
export const saveSettings = (s) => writeJson(K.settings, s);
export const loadUsage = () => normalizeUsage(readJson(K.usage));
export const saveUsage = (u) => writeJson(K.usage, u);

export function loadCatalog() {
  const c = readJson(K.catalog);
  return c && Array.isArray(c.models) ? c : null;
}
export const saveCatalog = (c) => writeJson(K.catalog, c);
export const catalogFresh = (c) => Boolean(c && Date.now() - c.fetchedAt < CATALOG_TTL_MS);

// ───────── IndexedDB ─────────
const DB_NAME = 'pnc';
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('results')) db.createObjectStore('results', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** 저장할 때 화면 전용 값(objectURL 등)은 뺍니다. */
function plainResult(r) {
  const { url, ...rest } = r;
  return rest;
}

export const db = {
  putResult: (r) => run('results', 'readwrite', (s) => s.put(plainResult(r))),
  deleteResult: (id) => run('results', 'readwrite', (s) => s.delete(id)),
  allResults: () => run('results', 'readonly', (s) => s.getAll()),
  putBlob: (key, blob) => run('blobs', 'readwrite', (s) => s.put(blob, key)),
  getBlob: (key) => run('blobs', 'readonly', (s) => s.get(key)),
  deleteBlob: (key) => run('blobs', 'readwrite', (s) => s.delete(key)),
  async clearAll() {
    await run('results', 'readwrite', (s) => s.clear());
    await run('blobs', 'readwrite', (s) => s.clear());
  },
};

export async function storageUsage() {
  try {
    const e = await navigator.storage?.estimate?.();
    return e ? { usage: e.usage || 0, quota: e.quota || 0 } : null;
  } catch {
    return null;
  }
}
