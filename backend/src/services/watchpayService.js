const crypto = require('crypto');
const { mysqlPool, getSettingsMap } = require('../db');

const DEFAULT_BASE_URL = 'https://watchpay.cc';
const DEFAULT_TIMEOUT_MS = 15000;

function normalizeBaseUrl(url) {
  const clean = String(url || DEFAULT_BASE_URL).trim();
  return (clean || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function toBool(val, fallback = false) {
  if (val === undefined || val === null || val === '') return fallback;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val === 1;
  return ['true', '1', 'yes', 'on'].includes(String(val).trim().toLowerCase());
}

/**
 * Exact WatchPay SHA256 Signature Algorithm:
 * 1. Remove `sign` key.
 * 2. Exclude null, undefined, "", "none", or "null" (case-insensitive after trimming).
 * 3. Convert booleans to "true" / "false".
 * 4. Sort remaining keys in ASCII ascending order.
 * 5. Join as raw key=value pairs with "&" (no URL-encoding).
 * 6. Append "&key=<watchpay_api_secret>".
 * 7. Return lowercase SHA256 hex digest.
 */
function buildCanonicalString(payload = {}) {
  const filtered = [];
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'sign') continue;
    if (v === null || v === undefined) continue;

    let strVal;
    if (typeof v === 'boolean') {
      strVal = v ? 'true' : 'false';
    } else {
      strVal = String(v).trim();
    }

    if (strVal === '') continue;
    const lower = strVal.toLowerCase();
    if (lower === 'none' || lower === 'null') continue;

    filtered.push([k, strVal]);
  }

  // Strict ASCII ascending sort
  filtered.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  return filtered.map(([k, v]) => `${k}=${v}`).join('&');
}

function generateSign(payload, apiSecret) {
  const secret = String(apiSecret || '').trim();
  const base = buildCanonicalString(payload);
  const stringToSign = base ? `${base}&key=${secret}` : `key=${secret}`;
  return crypto.createHash('sha256').update(stringToSign, 'utf8').digest('hex').toLowerCase();
}

function verifySign(payload, apiSecret) {
  if (!payload || typeof payload !== 'object') return false;
  const incoming = String(payload.sign || '').trim().toLowerCase();
  const secret = String(apiSecret || '').trim();
  if (!incoming || !secret) return false;

  const expected = generateSign(payload, secret);
  const a = Buffer.from(incoming, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Dynamically read WatchPay configuration from DB settings (zero hardcoded keys).
 */
async function getWatchPayConfig() {
  const settings = (await getSettingsMap()) || {};
  return {
    enabled: toBool(settings.watchpay_enabled, false),
    baseUrl: normalizeBaseUrl(settings.watchpay_base_url || DEFAULT_BASE_URL),
    apiKey: String(settings.watchpay_api_key || '').trim(),
    apiSecret: String(settings.watchpay_api_secret || '').trim()
  };
}

/**
 * Safely apply additive WatchPay schema columns on MySQL without touching existing data.
 */
async function ensureWatchPaySchema() {
  if (!mysqlPool) return;
  const safeAdd = async (table, col, def) => {
    try {
      await mysqlPool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${def}`);
    } catch (e) {
      // Ignore ER_DUP_FIELDNAME or table-not-ready warnings
    }
  };

  // Deposit / Recharge orders table extensions
  await safeAdd('orders', 'merchant_order_id', 'VARCHAR(80) DEFAULT NULL');
  await safeAdd('orders', 'platform_order_id', 'VARCHAR(100) DEFAULT NULL');
  await safeAdd('orders', 'gateway', 'VARCHAR(32) DEFAULT NULL');
  await safeAdd('orders', 'actual_amount', 'DECIMAL(14, 2) DEFAULT 0.00');
  await safeAdd('orders', 'currency', "VARCHAR(10) DEFAULT 'INR'");
  await safeAdd('orders', 'pay_url', 'TEXT DEFAULT NULL');
  await safeAdd('orders', 'raw_callback', 'LONGTEXT DEFAULT NULL');
  await safeAdd('orders', 'completed_at', 'DATETIME DEFAULT NULL');

  // Transactions ledger extensions
  await safeAdd('transactions', 'balance_before', 'DECIMAL(14, 2) DEFAULT 0.00');
  await safeAdd('transactions', 'reference_id', 'VARCHAR(100) DEFAULT NULL');
  await safeAdd('transactions', 'status', "VARCHAR(32) DEFAULT 'SUCCESS'");
  await safeAdd('transactions', 'gateway', 'VARCHAR(32) DEFAULT NULL');
}

async function watchpayPost(endpointPath, rawPayload, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const cfg = await getWatchPayConfig();
  if (!cfg.apiKey || !cfg.apiSecret) {
    const err = new Error('WatchPay API credentials are not configured in Admin Panel settings.');
    err.code = 'WATCHPAY_NOT_CONFIGURED';
    throw err;
  }

  const signedPayload = { ...rawPayload };
  delete signedPayload.sign;
  signedPayload.sign = generateSign(signedPayload, cfg.apiSecret);

  const url = `${cfg.baseUrl}${endpointPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': cfg.apiKey,
        'X-Api-Secret': cfg.apiSecret
      },
      body: JSON.stringify(signedPayload),
      signal: controller.signal
    });

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }

    if (!response.ok) {
      const msg = data.detail || data.message || data.error || `WatchPay HTTP ${response.status}`;
      const err = new Error(String(msg).slice(0, 200));
      err.status = response.status;
      err.response = typeof data.raw === 'string' ? { raw: data.raw.slice(0, 200) } : data;
      throw err;
    }

    return data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 1. Create Deposit (Pay-in): POST {base_url}/api/v1/pay/create
 */
async function createDeposit({ merchant_order_id, amount, user_name, notify_url, redirect_url, currency = 'INR', ext = '' }) {
  const payload = {
    merchant_order_id: String(merchant_order_id),
    amount: Number(amount).toFixed(2),
    user_name: String(user_name || 'Customer'),
    notify_url: String(notify_url),
    redirect_url: String(redirect_url),
    currency: String(currency || 'INR')
  };
  if (ext !== undefined && ext !== null && String(ext).trim() !== '') {
    payload.ext = String(ext).trim();
  }
  return watchpayPost('/api/v1/pay/create', payload);
}

/**
 * 2. Query Deposit Status: POST {base_url}/api/v1/pay/query
 */
async function queryDeposit(merchant_order_id, timeoutMs = 5000) {
  return watchpayPost('/api/v1/pay/query', { merchant_order_id: String(merchant_order_id) }, timeoutMs);
}

/**
 * 3. Bind / Submit UTR: POST {base_url}/api/v1/pay/bind-utr
 */
async function bindUtr(merchant_order_id, utr) {
  return watchpayPost('/api/v1/pay/bind-utr', {
    merchant_order_id: String(merchant_order_id),
    utr: String(utr).trim()
  });
}

module.exports = {
  DEFAULT_BASE_URL,
  normalizeBaseUrl,
  toBool,
  buildCanonicalString,
  generateSign,
  verifySign,
  getWatchPayConfig,
  ensureWatchPaySchema,
  createDeposit,
  queryDeposit,
  bindUtr
};
