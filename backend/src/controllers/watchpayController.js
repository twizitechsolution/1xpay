const QRCode = require('qrcode');
const { mysqlPool, query } = require('../db');
const {
  verifySign,
  getWatchPayConfig,
  createDeposit,
  queryDeposit,
  bindUtr
} = require('../services/watchpayService');

function generateMerchantOrderId(prefix) {
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `${prefix}_${Date.now()}_${rand}`;
}

function getBaseUrl(req) {
  const envBase = (process.env.APP_URL || process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const isStaleDomain = /1xpay\.cc|1xpay\.us\.cc|tpayx/i.test(envBase);
  if (envBase && !isStaleDomain) return envBase;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host') || '1xpay.live';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function isTerminalDepositStatus(status) {
  const s = String(status || '').trim().toUpperCase();
  return ['SUCCESS', 'PARTIAL', 'FAILED', 'COMPLETED'].includes(s);
}

/**
 * Extract real UPI deep link, UPI ID, QR payload, expiry timestamp, and iframe embed URL
 * from WatchPay response (checks direct JSON fields first, then inspects pay_url & 1-hop iframe).
 */
function parseExpiryMs(src = {}) {
  const candidates = [
    src.expires_at,
    src.expire_at,
    src.expire_time,
    src.expired_at,
    src.expiration_time,
    src.expiry
  ];
  for (const val of candidates) {
    if (val === undefined || val === null || val === '') continue;
    if (typeof val === 'number' && val > 0) {
      return val < 1e12 ? val * 1000 : val;
    }
    const str = String(val).trim();
    if (/^\d{10,13}$/.test(str)) {
      const n = Number(str);
      return n < 1e12 ? n * 1000 : n;
    }
    const parsed = Date.parse(str);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  const ttl = Number(src.remaining_seconds || src.expire_seconds || src.ttl || src.timeout_seconds || 0);
  if (ttl > 0 && ttl <= 7200) {
    return Date.now() + ttl * 1000;
  }
  return null;
}

async function fetchTextWithTimeout(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36' },
      signal: controller.signal
    });
    return await resp.text();
  } finally {
    clearTimeout(timer);
  }
}

function scanHtmlForPaymentDetails(text = '') {
  let upiLink = '';
  let upiId = '';
  let qrImage = '';
  let embedUrl = '';

  const iframeMatch = text.match(/<iframe[^>]+src=["'](https?:\/\/[^"']+)["']/i);
  if (iframeMatch) {
    embedUrl = iframeMatch[1].replace(/&amp;/g, '&');
  }

  const upiMatch = text.match(/upi:\/\/pay\?[^"'<>\s\\]+/i);
  if (upiMatch) {
    upiLink = upiMatch[0].replace(/&amp;/g, '&');
    const paMatch = upiLink.match(/[?&]pa=([^&]+)/i);
    if (paMatch) upiId = decodeURIComponent(paMatch[1]);
  }
  if (!upiId) {
    const vpaMatch = text.match(/\b([a-zA-Z0-9.\-_]{2,}@[a-zA-Z]{2,})\b/);
    if (vpaMatch) {
      const cand = vpaMatch[1].toLowerCase();
      if (!cand.includes('example') && !cand.includes('w3.org') && !cand.includes('cloudflare')) {
        upiId = vpaMatch[1];
      }
    }
  }
  const qrMatch = text.match(/data:image\/png;base64,[A-Za-z0-9+/=]+/);
  if (qrMatch) qrImage = qrMatch[0];

  return { upiLink, upiId, qrImage, embedUrl };
}

async function fetchToWalletOrderDetails(embedUrl) {
  if (!embedUrl) return null;
  try {
    const parsed = new URL(embedUrl);
    const orderNo = parsed.searchParams.get('orderNo');
    if (!orderNo) return null;
    const origin = parsed.origin;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(`${origin}/prod-api/api/wallet/getOrder`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json;charset=UTF-8',
          'Accept': 'application/json'
        },
        body: JSON.stringify({ orderNo }),
        signal: controller.signal
      });
      const json = await resp.json();
      if (!json || Number(json.code) !== 200 || !json.data) return null;
      const d = json.data;
      const links = d.payUpiLinkList || {};
      const countDown = Number(d.countDown);
      return {
        orderNo: d.orderNo || orderNo,
        upstreamOrigin: origin,
        upiId: d.upi || '',
        remark: d.remark || d.orderNo || orderNo,
        payAmount: Number(d.payAmount || d.amount || 0),
        upiLink: d.payUrl || links.upi || '',
        paytmLink: links.paytm || '',
        phonepeLink: links.phonepe || '',
        expiresAtMs: Number.isFinite(countDown) && countDown >= 0 ? Date.now() + countDown * 1000 : null,
        upstreamStatus: Number(d.status || 1)
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    console.warn('[WatchPay] fetchToWalletOrderDetails error:', err.message);
    return null;
  }
}

async function submitToWalletUtr(upstreamOrigin, orderNo, utr) {
  if (!upstreamOrigin || !orderNo || !utr) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const resp = await fetch(`${upstreamOrigin}/prod-api/api/wallet/submit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ utr: String(utr).trim(), orderNo: String(orderNo).trim() }),
      signal: controller.signal
    });
    return await resp.json();
  } catch (err) {
    console.warn('[WatchPay] submitToWalletUtr error:', err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function extractWatchPayPaymentDetails(wpRes = {}) {
  const src = wpRes.data || wpRes || {};
  let upiLink = src.upi_link || src.upi_url || src.intent_url || src.deeplink || src.deep_link || '';
  let upiId = src.upi_id || src.vpa || src.upi || src.payee_vpa || '';
  let qrImage = src.qr_code || src.qr_url || src.qrcode || src.qr_image || '';
  let embedUrl = src.embed_url || '';
  let paytmLink = '';
  let phonepeLink = '';
  let remark = src.remark || '';
  let orderNo = '';
  let upstreamOrigin = '';
  let expiresAtMs = parseExpiryMs(src) || parseExpiryMs(wpRes);
  const payUrl = src.pay_url || wpRes.pay_url || '';

  // Parse upi_id from upi://pay?pa=... if provided
  if (upiLink && !upiId) {
    const m = String(upiLink).match(/[?&]pa=([^&]+)/i);
    if (m) upiId = decodeURIComponent(m[1]);
  }

  // Server-side inspect pay_url (and 1-hop iframe + live wallet JSON API if present)
  if (payUrl && (!upiLink || !upiId) && !embedUrl) {
    try {
      const text = await fetchTextWithTimeout(payUrl, 5000);
      const found = scanHtmlForPaymentDetails(text);
      if (found.upiLink && !upiLink) upiLink = found.upiLink;
      if (found.upiId && !upiId) upiId = found.upiId;
      if (found.qrImage && !qrImage) qrImage = found.qrImage;
      if (found.embedUrl && !embedUrl) embedUrl = found.embedUrl;

      // Primary path: query live JSON API of embedded cashier (e.g. fast.to-wallet.com/prod-api/api/wallet/getOrder)
      if (embedUrl) {
        const liveData = await fetchToWalletOrderDetails(embedUrl);
        if (liveData) {
          if (liveData.upiId) upiId = liveData.upiId;
          if (liveData.upiLink) upiLink = liveData.upiLink;
          if (liveData.paytmLink) paytmLink = liveData.paytmLink;
          if (liveData.phonepeLink) phonepeLink = liveData.phonepeLink;
          if (liveData.remark) remark = liveData.remark;
          if (liveData.orderNo) orderNo = liveData.orderNo;
          if (liveData.upstreamOrigin) upstreamOrigin = liveData.upstreamOrigin;
          if (liveData.expiresAtMs) expiresAtMs = liveData.expiresAtMs;
        } else if (!upiLink) {
          // Fallback: scan inner HTML
          try {
            const innerText = await fetchTextWithTimeout(embedUrl, 4000);
            const innerFound = scanHtmlForPaymentDetails(innerText);
            if (innerFound.upiLink && !upiLink) upiLink = innerFound.upiLink;
            if (innerFound.upiId && !upiId) upiId = innerFound.upiId;
            if (innerFound.qrImage && !qrImage) qrImage = innerFound.qrImage;
          } catch {}
        }
      }
    } catch (err) {
      console.warn('[WatchPay Extract] Could not inspect pay_url:', err.message);
    }
  }

  return {
    payUrl,
    embedUrl: embedUrl || '',
    orderNo: orderNo || '',
    upstreamOrigin: upstreamOrigin || '',
    upiLink: upiLink || '',
    upiId: upiId || '',
    remark: remark || '',
    paytmLink: paytmLink || '',
    phonepeLink: phonepeLink || '',
    qrImage: qrImage || '',
    expiresAtMs
  };
}

/**
 * Atomic, row-locked deposit settlement (used by both webhook and return-page query fallback).
 * Guarantee: wallet is credited AT MOST ONCE per merchant_order_id.
 */
async function settleDepositAtomic(payload, rawPayloadObj = payload) {
  const merchantOrderId = String(payload.merchant_order_id || '').trim();
  if (!merchantOrderId) {
    return { ok: false, reason: 'missing_merchant_order_id' };
  }

  const incomingStatus = String(payload.status || '').trim().toUpperCase();
  const isSuccess = incomingStatus === 'SUCCESS' || incomingStatus === 'PARTIAL';
  const isFailed = incomingStatus === 'FAILED';
  if (!isSuccess && !isFailed) {
    return { ok: true, skipped: true, status: incomingStatus };
  }

  const platformOrderId = String(payload.platform_order_id || payload.order_id || '').trim() || null;
  const utr = String(payload.utr || '').trim() || null;
  const rawCallback = JSON.stringify(rawPayloadObj || payload);
  const rawAmount = Number(payload.amount || 0);
  const rawActual = Number(payload.actual_amount || 0);

  const conn = await mysqlPool.getConnection();
  try {
    await conn.beginTransaction();

    // Lock the deposit row
    const [orderRows] = await conn.query(
      'SELECT * FROM orders WHERE merchant_order_id = ? OR order_id = ? LIMIT 1 FOR UPDATE',
      [merchantOrderId, merchantOrderId]
    );
    if (!orderRows || orderRows.length === 0) {
      await conn.rollback();
      return { ok: false, reason: 'order_not_found' };
    }

    const order = orderRows[0];
    if (isTerminalDepositStatus(order.status)) {
      await conn.commit();
      return { ok: true, duplicate: true, status: order.status, order };
    }

    if (isFailed) {
      const [upd] = await conn.query(
        `UPDATE orders
         SET status = 'FAILED',
             platform_order_id = COALESCE(?, platform_order_id),
             utr = COALESCE(?, utr),
             raw_callback = ?,
             completed_at = NOW()
         WHERE id = ? AND UPPER(status) = 'PENDING'`,
        [platformOrderId, utr, rawCallback, order.id]
      );

      if (upd.affectedRows > 0) {
        await conn.query(
          `INSERT INTO transactions (user_id, type, amount, balance_before, balance_after, reference_id, status, gateway, description)
           SELECT id, 'DEPOSIT', ?, inr_balance, inr_balance, ?, 'FAILED', 'watchpay', ?
           FROM users WHERE id = ?`,
          [
            Number(order.amount || rawAmount || 0),
            merchantOrderId,
            `WatchPay deposit failed (Order: ${merchantOrderId})`,
            order.user_id
          ]
        );
      }

      await conn.commit();
      return { ok: true, status: 'FAILED', credited: false };
    }

    // SUCCESS or PARTIAL: credit verified actual_amount (fallback to order/payload amount if <= 0)
    const creditAmount = rawActual > 0 ? rawActual : (rawAmount > 0 ? rawAmount : Number(order.amount || 0));
    const finalStatus = incomingStatus === 'PARTIAL' ? 'PARTIAL' : 'SUCCESS';

    const [updOrder] = await conn.query(
      `UPDATE orders
       SET status = ?,
           platform_order_id = COALESCE(?, platform_order_id),
           actual_amount = ?,
           utr = COALESCE(?, utr),
           raw_callback = ?,
           completed_at = NOW()
       WHERE id = ? AND UPPER(status) = 'PENDING'`,
      [finalStatus, platformOrderId, creditAmount, utr, rawCallback, order.id]
    );

    if (updOrder.affectedRows === 0) {
      await conn.commit();
      return { ok: true, duplicate: true, status: finalStatus };
    }

    // Lock user row and credit wallet atomically
    const [userRows] = await conn.query('SELECT id, inr_balance FROM users WHERE id = ? FOR UPDATE', [order.user_id]);
    if (!userRows || userRows.length === 0) {
      await conn.rollback();
      return { ok: false, reason: 'user_not_found' };
    }

    const balanceBefore = Number(userRows[0].inr_balance || 0);
    const balanceAfter = Number((balanceBefore + creditAmount).toFixed(2));

    await conn.query('UPDATE users SET inr_balance = ? WHERE id = ?', [balanceAfter, order.user_id]);

    const refId = utr || merchantOrderId;
    const desc = `WatchPay deposit ${finalStatus} | Order: ${merchantOrderId}${utr ? ` | UTR: ${utr}` : ''}`;
    await conn.query(
      `INSERT INTO transactions (user_id, type, amount, balance_before, balance_after, reference_id, status, gateway, description)
       VALUES (?, 'CREDIT', ?, ?, ?, ?, 'SUCCESS', 'watchpay', ?)`,
      [order.user_id, creditAmount, balanceBefore, balanceAfter, refId, desc]
    );

    await conn.commit();
    return {
      ok: true,
      status: finalStatus,
      credited: true,
      creditAmount,
      balanceBefore,
      balanceAfter
    };
  } catch (err) {
    try { await conn.rollback(); } catch {}
    throw err;
  } finally {
    conn.release();
  }
}

/**
 * POST /api/webhooks/watchpay/deposit
 */
async function handleDepositWebhook(req, res) {
  try {
    const payload = req.body || {};
    const cfg = await getWatchPayConfig();

    if (!cfg.apiSecret || !verifySign(payload, cfg.apiSecret)) {
      console.warn('[WatchPay Deposit Webhook] Invalid signature rejected.');
      return res.status(400).type('text/plain').send('invalid sign');
    }

    const result = await settleDepositAtomic(payload, payload);
    console.log('[WatchPay Deposit Webhook] Processed:', JSON.stringify({
      merchant_order_id: payload.merchant_order_id,
      status: payload.status,
      result: result.ok ? (result.duplicate ? 'duplicate' : result.status) : result.reason
    }));

    return res.status(200).type('text/plain').send('success');
  } catch (err) {
    console.error('[WatchPay Deposit Webhook Error]:', err.message);
    return res.status(500).type('text/plain').send('error');
  }
}

/**
 * POST /api/watchpay/deposit/create
 * Never credits the wallet on order creation.
 */
async function createWatchPayDeposit(req, res) {
  try {
    const cfg = await getWatchPayConfig();
    if (!cfg.enabled) {
      return res.status(400).json({ success: false, error: 'WatchPay gateway is currently disabled.' });
    }
    if (!cfg.apiKey || !cfg.apiSecret) {
      return res.status(400).json({ success: false, error: 'WatchPay API credentials are not configured.' });
    }

    const userId = req.user?.id;
    const amount = Number(req.body?.amount || 0);
    if (!userId) return res.status(401).json({ success: false, error: 'Unauthorized' });
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, error: 'Please enter a valid deposit amount.' });
    }

    const merchantOrderId = generateMerchantOrderId('DEP');
    const baseUrl = getBaseUrl(req);
    const notifyUrl = `${baseUrl}/api/webhooks/watchpay/deposit`;
    const redirectUrl = `${baseUrl}/deposit/return?order=${encodeURIComponent(merchantOrderId)}`;
    const userName = req.user?.username || req.user?.uid || `USER_${userId}`;

    // 1. Insert PENDING deposit row first
    await query.run(
      `INSERT INTO orders (order_id, merchant_order_id, gateway, user_id, asset_type, type, amount, actual_amount, currency, status, payment_method)
       VALUES (?, ?, 'watchpay', ?, 'INR', 'Buy', ?, 0, 'INR', 'PENDING', 'WatchPay')`,
      [merchantOrderId, merchantOrderId, userId, amount]
    );

    // 2. Call WatchPay /api/v1/pay/create
    let wpRes;
    try {
      wpRes = await createDeposit({
        merchant_order_id: merchantOrderId,
        amount,
        user_name: userName,
        notify_url: notifyUrl,
        redirect_url: redirectUrl,
        currency: 'INR',
        ext: String(req.body?.ext || merchantOrderId)
      });
    } catch (apiErr) {
      await query.run(
        "UPDATE orders SET status = 'FAILED', raw_callback = ?, completed_at = NOW() WHERE merchant_order_id = ?",
        [JSON.stringify({ error: apiErr.message, response: apiErr.response || null }), merchantOrderId]
      );
      return res.status(502).json({ success: false, error: apiErr.message || 'WatchPay order creation failed.' });
    }

    const platformOrderId = wpRes.order_id || wpRes.platform_order_id || null;
    const payUrl = wpRes.pay_url || wpRes.data?.pay_url || null;

    if (!payUrl) {
      await query.run(
        "UPDATE orders SET status = 'FAILED', platform_order_id = ?, raw_callback = ?, completed_at = NOW() WHERE merchant_order_id = ?",
        [platformOrderId, JSON.stringify(wpRes), merchantOrderId]
      );
      return res.status(502).json({ success: false, error: wpRes.message || wpRes.error || 'WatchPay did not return a payment URL.' });
    }

    await query.run(
      'UPDATE orders SET platform_order_id = ?, pay_url = ? WHERE merchant_order_id = ?',
      [platformOrderId, payUrl, merchantOrderId]
    );

    return res.status(201).json({
      success: true,
      merchant_order_id: merchantOrderId,
      platform_order_id: platformOrderId,
      gateway: 'watchpay',
      pay_url: payUrl,
      amount,
      status: 'PENDING'
    });
  } catch (err) {
    console.error('[WatchPay Create Deposit Error]:', err.message);
    return res.status(500).json({ success: false, error: 'Failed to create deposit order.' });
  }
}

/**
 * Check real DB deposit status; if PENDING, optionally do one quick server-side WatchPay query (5s timeout).
 */
async function checkDepositStatusWithFallback(merchantOrderId) {
  let order = await query.get(
    'SELECT * FROM orders WHERE merchant_order_id = ? OR order_id = ? LIMIT 1',
    [merchantOrderId, merchantOrderId]
  );
  if (!order) return null;

  if (!isTerminalDepositStatus(order.status) && order.gateway === 'watchpay') {
    try {
      const wpRes = await queryDeposit(order.merchant_order_id || order.order_id, 5000);
      const wpStatus = String(wpRes?.status || wpRes?.data?.status || '').trim().toUpperCase();
      if (['SUCCESS', 'PARTIAL', 'FAILED'].includes(wpStatus)) {
        const merged = {
          ...(wpRes.data || wpRes),
          merchant_order_id: order.merchant_order_id || order.order_id,
          status: wpStatus
        };
        await settleDepositAtomic(merged, wpRes);
        order = await query.get('SELECT * FROM orders WHERE id = ? LIMIT 1', [order.id]);
      }
    } catch (err) {
      console.warn('[WatchPay Query Deposit Warning]:', err.message);
    }
  }

  return order;
}

async function getWatchPayDepositStatus(req, res) {
  try {
    const merchantOrderId = String(req.query.order || req.query.merchant_order_id || '').trim();
    if (!merchantOrderId) {
      return res.status(400).json({ success: false, error: 'Missing order parameter.' });
    }
    const order = await checkDepositStatusWithFallback(merchantOrderId);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Order not found.' });
    }
    return res.json({
      success: true,
      order: {
        merchant_order_id: order.merchant_order_id || order.order_id,
        platform_order_id: order.platform_order_id || null,
        gateway: order.gateway || 'watchpay',
        amount: Number(order.amount || 0),
        actual_amount: Number(order.actual_amount || 0),
        currency: order.currency || 'INR',
        status: String(order.status || 'PENDING').toUpperCase(),
        utr: order.utr || null,
        completed_at: order.completed_at || null
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

async function bindWatchPayUtr(req, res) {
  try {
    const merchantOrderId = String(req.body?.merchant_order_id || req.body?.order_id || '').trim();
    const utr = String(req.body?.utr || '').trim();
    if (!merchantOrderId || !utr) {
      return res.status(400).json({ success: false, error: 'Order ID and 12-digit UTR are required.' });
    }
    if (!/^[A-Za-z0-9]{8,22}$/.test(utr)) {
      return res.status(400).json({ success: false, error: 'Please enter a valid 12-digit UTR number.' });
    }

    const existing = await query.get(
      'SELECT * FROM orders WHERE merchant_order_id = ? OR order_id = ? LIMIT 1',
      [merchantOrderId, merchantOrderId]
    );
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Order not found.' });
    }

    await query.run('UPDATE orders SET utr = ? WHERE id = ?', [utr, existing.id]);

    let savedMeta = {};
    if (existing.raw_callback) {
      try { savedMeta = JSON.parse(existing.raw_callback) || {}; } catch {}
    }

    // 1. Submit directly to upstream cashier API (e.g. fast.to-wallet.com/prod-api/api/wallet/submit)
    let upstreamRes = null;
    if (savedMeta.upstream_origin && savedMeta.order_no) {
      upstreamRes = await submitToWalletUtr(savedMeta.upstream_origin, savedMeta.order_no, utr);
      console.log('[WatchPay Bind UTR] Upstream submit:', savedMeta.order_no, JSON.stringify(upstreamRes || {}));
    }

    // 2. Also notify WatchPay /api/v1/pay/bind-utr
    let wpRes = null;
    try {
      wpRes = await bindUtr(existing.merchant_order_id || existing.order_id, utr);
    } catch (wpErr) {
      console.warn('[WatchPay Bind UTR Warning]:', wpErr.message);
    }

    // Check status immediately after UTR submission
    const updated = await checkDepositStatusWithFallback(existing.merchant_order_id || existing.order_id);
    const status = String(updated?.status || 'PENDING').toUpperCase();

    return res.json({
      success: true,
      status,
      utr,
      upstream: upstreamRes,
      data: wpRes,
      redirect_url: `/deposit/return?order=${encodeURIComponent(existing.merchant_order_id || existing.order_id)}`
    });
  } catch (err) {
    return res.status(502).json({ success: false, error: err.message });
  }
}

/**
 * GET /pay/:orderId
 * Branded 1XPay self-hosted UPI Payment Checkout Page (Reference UI) powered by WatchPay.
 */
async function renderWatchPayCheckoutPage(req, res) {
  const orderId = String(req.params.orderId || req.query.order || '').trim();
  let order = null;
  if (orderId) {
    try {
      order = await query.get(
        'SELECT * FROM orders WHERE merchant_order_id = ? OR order_id = ? LIMIT 1',
        [orderId, orderId]
      );
    } catch {}
  }

  // Optional demo preview support only if ?preview=1
  const isPreview = req.query.preview === '1' && !order;
  if (!order && !isPreview) {
    return res.redirect(`/deposit/return?order=${encodeURIComponent(orderId)}`);
  }

  const amount = isPreview ? Number(req.query.amount || 500) : Number(order.amount || 0);
  const amountStr = amount.toFixed(2);
  const status = isPreview ? 'PENDING' : String(order.status || 'PENDING').toUpperCase();

  if (!isPreview && isTerminalDepositStatus(status)) {
    return res.redirect(`/deposit/return?order=${encodeURIComponent(orderId)}`);
  }

  let savedMeta = {};
  if (order && order.raw_callback) {
    try { savedMeta = JSON.parse(order.raw_callback) || {}; } catch {}
  }

  let upiId = savedMeta.upi_id || '';
  let upiLink = savedMeta.upi_link || '';
  let qrImage = savedMeta.qr_image || '';
  let embedUrl = savedMeta.embed_url || '';
  let paytmLink = savedMeta.paytm_link || '';
  let phonepeLink = savedMeta.phonepe_link || '';
  let remark = savedMeta.remark || '';
  let upstreamOrderNo = savedMeta.order_no || '';
  let upstreamOrigin = savedMeta.upstream_origin || '';
  let expiresAtMs = savedMeta.expires_at ? Number(savedMeta.expires_at) : null;
  const gatewayPayUrl = order?.pay_url || savedMeta.gateway_pay_url || '';

  // Refresh live UPI/remark/deep-links/timer from upstream JSON API
  if (!isPreview && (!upiLink || !upiId) && gatewayPayUrl && !gatewayPayUrl.includes('/pay/' + orderId)) {
    try {
      const extracted = embedUrl
        ? (await fetchToWalletOrderDetails(embedUrl)) || {}
        : await extractWatchPayPaymentDetails({ pay_url: gatewayPayUrl });
      if (extracted.upiId) upiId = extracted.upiId;
      if (extracted.upiLink) upiLink = extracted.upiLink;
      if (extracted.paytmLink) paytmLink = extracted.paytmLink;
      if (extracted.phonepeLink) phonepeLink = extracted.phonepeLink;
      if (extracted.remark) remark = extracted.remark;
      if (extracted.orderNo) upstreamOrderNo = extracted.orderNo;
      if (extracted.upstreamOrigin) upstreamOrigin = extracted.upstreamOrigin;
      if (extracted.qrImage) qrImage = extracted.qrImage;
      if (extracted.embedUrl) embedUrl = extracted.embedUrl;
      if (extracted.expiresAtMs) expiresAtMs = extracted.expiresAtMs;
      if (upiId || upiLink || qrImage || embedUrl || expiresAtMs || upstreamOrderNo) {
        await query.run(
          'UPDATE orders SET raw_callback = ? WHERE id = ?',
          [JSON.stringify({
            ...savedMeta,
            upi_id: upiId,
            upi_link: upiLink,
            paytm_link: paytmLink,
            phonepe_link: phonepeLink,
            remark,
            order_no: upstreamOrderNo,
            upstream_origin: upstreamOrigin,
            qr_image: qrImage,
            embed_url: embedUrl,
            expires_at: expiresAtMs,
            gateway_pay_url: gatewayPayUrl
          }), order.id]
        );
      }
    } catch {}
  } else if (!isPreview && embedUrl && (!expiresAtMs || expiresAtMs > Date.now())) {
    // Keep countdown strictly live-synced with upstream server on every page open
    try {
      const liveSync = await fetchToWalletOrderDetails(embedUrl);
      if (liveSync && liveSync.expiresAtMs) {
        expiresAtMs = liveSync.expiresAtMs;
        if (liveSync.upiId) upiId = liveSync.upiId;
        if (liveSync.remark) remark = liveSync.remark;
        if (liveSync.upiLink) upiLink = liveSync.upiLink;
        if (liveSync.paytmLink) paytmLink = liveSync.paytmLink;
        if (liveSync.phonepeLink) phonepeLink = liveSync.phonepeLink;
      }
    } catch {}
  }

  // Case B fallback: ONLY if upstream JSON API was completely unreachable AND no UPI data exists
  if (!isPreview && !upiLink && !upiId && embedUrl) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
  <meta name="theme-color" content="#081C33">
  <title>UPI Payment — 1XPay</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
  <style>
    * { box-sizing: border-box; font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; background: #051324; color: #0f172a; height: 100%; overflow: hidden; }
    .shell { max-width: 440px; margin: 0 auto; height: 100vh; height: 100dvh; background: #f5f7fb; display: flex; flex-direction: column; box-shadow: 0 0 40px rgba(0,0,0,0.45); }
    .topbar { height: 50px; flex-shrink: 0; background: #081C33; border-bottom: 1px solid rgba(40,194,255,0.2); display: flex; align-items: center; justify-content: space-between; padding: 0 12px; color: #fff; }
    .icon-btn { width: 34px; height: 34px; border-radius: 9px; border: none; background: rgba(255,255,255,0.08); color: #fff; font-size: 14px; display: flex; align-items: center; justify-content: center; cursor: pointer; text-decoration: none; }
    .brand-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 800; letter-spacing: -0.01em; }
    .amt-pill { background: rgba(26,194,118,0.18); border: 1px solid rgba(26,194,118,0.4); color: #4ade80; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 800; }
    .frame-wrap { flex: 1; position: relative; background: #fff; overflow: hidden; }
    .frame-wrap iframe { width: 100%; height: 100%; border: none; display: block; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <a href="/buy" onclick="history.back();return false;" class="icon-btn" aria-label="Back"><i class="fas fa-chevron-left"></i></a>
      <div class="brand-title"><span>1XPay UPI</span><span class="amt-pill">₹${amountStr}</span></div>
      <a href="https://t.me/1XPay" target="_blank" class="icon-btn" aria-label="Support"><i class="fas fa-headset"></i></a>
    </header>
    <div class="frame-wrap">
      <iframe src="${embedUrl}" allow="clipboard-write *; clipboard-read *; payment *" referrerpolicy="no-referrer"></iframe>
    </div>
  </div>
  <script>
    const ORDER_ID = ${JSON.stringify(orderId)};
    setInterval(async () => {
      try {
        const r = await fetch('/api/watchpay/deposit/status?order=' + encodeURIComponent(ORDER_ID));
        const d = await r.json();
        const st = d?.order?.status;
        if (st === 'SUCCESS' || st === 'PARTIAL' || st === 'FAILED' || st === 'COMPLETED') {
          window.location.href = '/deposit/return?order=' + encodeURIComponent(ORDER_ID);
        }
      } catch {}
    }, 4000);
  </script>
</body>
</html>`);
  }

  if (isPreview && !upiId) {
    upiId = '1xpay.merchant@upi';
    remark = 'TO1XPREVIEW';
  }
  if (!upiLink && upiId) {
    const tn = remark || orderId || '1XPay';
    upiLink = `upi://pay?pa=${encodeURIComponent(upiId)}&pn=${encodeURIComponent('1XPay')}&am=${amountStr}&cu=INR&tn=${encodeURIComponent(tn)}`;
  }

  // Generate QR code locally as base64 PNG (never depends on external api.qrserver.com!)
  let qrSource = qrImage || '';
  if (!qrSource && upiLink) {
    try {
      qrSource = await QRCode.toDataURL(upiLink, {
        width: 280,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: { dark: '#081C33', light: '#FFFFFF' }
      });
    } catch (qrErr) {
      console.warn('[WatchPay QR] Local generation failed:', qrErr.message);
    }
  }

  // Exact native UPI app deep links (prefer upstream-returned exact Paytm/PhonePe native links!)
  const hasRealUpi = Boolean(upiLink);
  const upiQuery = hasRealUpi ? upiLink.replace(/^upi:\/\/pay\?/i, '') : '';
  const paytmIntent = paytmLink || (hasRealUpi ? `intent://pay?${upiQuery}#Intent;scheme=upi;package=net.one97.paytm;end` : '#');
  const phonepeIntent = phonepeLink || (hasRealUpi ? `intent://pay?${upiQuery}#Intent;scheme=upi;package=com.phonepe.app;end` : '#');
  const gpayIntent = hasRealUpi ? `intent://pay?${upiQuery}#Intent;scheme=upi;package=com.google.android.apps.nbu.paisa.user;end` : '#';
  const bhimIntent = hasRealUpi ? upiLink : '#';

  // Live synced expiry timestamp (NO fake Math.max(60, ...) floor!)
  const createdAtMs = order?.created_at ? new Date(order.created_at).getTime() : Date.now();
  const effectiveExpiresAtMs = expiresAtMs || (createdAtMs + 10 * 60 * 1000);
  const initialRemaining = Math.max(0, Math.floor((effectiveExpiresAtMs - Date.now()) / 1000));

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
  <meta name="theme-color" content="#081C33">
  <title>UPI Payment — 1XPay</title>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg">
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css">
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800;900&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif; -webkit-tap-highlight-color: transparent; }
    html, body { margin: 0; padding: 0; background: #f2f5f9; color: #0f172a; min-height: 100vh; }
    .shell { max-width: 440px; margin: 0 auto; min-height: 100vh; background: #f5f7fb; display: flex; flex-direction: column; padding-bottom: 84px; box-shadow: 0 0 40px rgba(8,28,51,0.08); }
    .topbar { height: 54px; background: #ffffff; border-bottom: 1px solid #e6edf5; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; position: sticky; top: 0; z-index: 20; }
    .icon-btn { width: 36px; height: 36px; border-radius: 10px; border: none; background: transparent; color: #0f172a; font-size: 16px; display: flex; align-items: center; justify-content: center; cursor: pointer; text-decoration: none; }
    .icon-btn:hover { background: #f1f5f9; }
    .title { font-size: 15px; font-weight: 800; color: #081C33; letter-spacing: -0.01em; }
    .content { padding: 14px; display: flex; flex-direction: column; gap: 14px; flex: 1; }
    .amount-card { background: linear-gradient(135deg, #0077E6 0%, #199BF1 58%, #28C2FF 100%); border-radius: 16px; padding: 16px 18px; color: #fff; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 10px 24px rgba(0, 119, 230, 0.25); }
    .amt-label { font-size: 12px; font-weight: 600; opacity: 0.9; }
    .amt-val-row { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
    .amt-val { font-size: 26px; font-weight: 900; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
    .copy-mini { background: rgba(255,255,255,0.2); border: none; color: #fff; width: 28px; height: 28px; border-radius: 8px; cursor: pointer; font-size: 12px; display: flex; align-items: center; justify-content: center; }
    .timer-box { text-align: right; }
    .timer-label { font-size: 11px; font-weight: 600; opacity: 0.9; }
    .timer-val { font-size: 16px; font-weight: 800; margin-top: 5px; display: flex; align-items: center; gap: 5px; justify-content: flex-end; font-variant-numeric: tabular-nums; }
    .sec-head { font-size: 13px; font-weight: 800; color: #0f172a; display: flex; align-items: center; gap: 7px; }
    .methods { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .method-card { background: #fff; border: 1px solid #e2eaf4; border-radius: 14px; padding: 12px; display: flex; align-items: center; gap: 10px; text-decoration: none; color: #0f172a; box-shadow: 0 2px 6px rgba(15,23,42,0.03); transition: transform 0.12s, border-color 0.15s; }
    .method-card:hover { border-color: #28C2FF; }
    .method-card:active { transform: scale(0.98); }
    .method-logo { width: 34px; height: 34px; border-radius: 9px; background: #f8fafc; border: 1px solid #eef2f7; padding: 4px; object-fit: contain; flex-shrink: 0; }
    .method-name { font-size: 13px; font-weight: 800; line-height: 1.15; }
    .method-sub { font-size: 10.5px; color: #0077E6; font-weight: 600; margin-top: 2px; }
    .divider { display: flex; align-items: center; gap: 10px; color: #64748b; font-size: 12px; font-weight: 600; }
    .divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: #dce5f0; }
    .qr-card { background: #fff; border: 1px solid #e2eaf4; border-radius: 18px; padding: 18px 16px 14px; text-align: center; box-shadow: 0 4px 14px rgba(15,23,42,0.04); }
    .qr-frame { position: relative; display: inline-block; padding: 12px; margin: 0 auto; }
    .qr-frame img { width: 196px; height: 196px; display: block; border-radius: 8px; }
    .corner { position: absolute; width: 20px; height: 20px; border: 3.5px solid #0077E6; }
    .c-tl { top: 0; left: 0; border-right: none; border-bottom: none; border-top-left-radius: 8px; }
    .c-tr { top: 0; right: 0; border-left: none; border-bottom: none; border-top-right-radius: 8px; }
    .c-bl { bottom: 0; left: 0; border-right: none; border-top: none; border-bottom-left-radius: 8px; }
    .c-br { bottom: 0; right: 0; border-left: none; border-top: none; border-bottom-right-radius: 8px; }
    .upi-row { margin-top: 10px; background: #f1f6fc; border: 1px dashed #b6d4f5; border-radius: 10px; padding: 9px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .upi-text { font-size: 12px; font-weight: 700; color: #081C33; font-family: ui-monospace, monospace; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .copy-pill { background: #0077E6; color: #fff; border: none; border-radius: 7px; padding: 5px 10px; font-size: 11px; font-weight: 700; cursor: pointer; flex-shrink: 0; }
    .hints { margin-top: 12px; text-align: left; font-size: 11.5px; color: #64748b; line-height: 1.55; display: flex; flex-direction: column; gap: 4px; }
    .hints i { color: #0077E6; width: 14px; text-align: center; margin-right: 4px; }
    .utr-card { background: #fff; border: 1px solid #e2eaf4; border-radius: 14px; padding: 12px 14px; }
    .utr-head { display: flex; justify-content: space-between; align-items: center; font-size: 12.5px; font-weight: 800; color: #0f172a; margin-bottom: 8px; }
    .utr-count { font-size: 11.5px; color: #64748b; font-weight: 700; font-variant-numeric: tabular-nums; }
    .utr-input { width: 100%; border: 1.5px solid #d5e1ee; border-radius: 10px; padding: 11px 12px; font-size: 14px; font-weight: 700; letter-spacing: 0.06em; color: #081C33; outline: none; background: #f8fbff; }
    .utr-input:focus { border-color: #0077E6; background: #fff; box-shadow: 0 0 0 3px rgba(0,119,230,0.12); }
    .ext-link { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 11.5px; font-weight: 700; color: #0077E6; text-decoration: none; margin-top: 6px; }
    .bottom-bar { position: fixed; bottom: 0; left: 0; right: 0; max-width: 440px; margin: 0 auto; background: #fff; border-top: 1px solid #e2eaf4; padding: 12px 14px; display: flex; gap: 10px; z-index: 30; }
    .btn-cancel { width: 100px; height: 46px; border-radius: 12px; border: 1.5px solid #cbd5e1; background: #fff; color: #334155; font-size: 14px; font-weight: 700; cursor: pointer; }
    .btn-submit { flex: 1; height: 46px; border-radius: 12px; border: none; background: #1AC276; color: #fff; font-size: 14px; font-weight: 800; cursor: pointer; transition: opacity 0.15s; }
    .btn-submit:disabled { background: #cbd5e1; color: #64748b; cursor: not-allowed; }
    .toast { position: fixed; top: 64px; left: 50%; transform: translateX(-50%); background: #081C33; color: #fff; padding: 10px 16px; border-radius: 10px; font-size: 12px; font-weight: 700; z-index: 50; display: none; box-shadow: 0 10px 25px rgba(0,0,0,0.2); white-space: nowrap; }
  </style>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <a href="/buy" onclick="history.back();return false;" class="icon-btn" aria-label="Back"><i class="fas fa-chevron-left"></i></a>
      <div class="title">UPI Payment</div>
      <a href="https://t.me/1XPay" target="_blank" class="icon-btn" aria-label="Support"><i class="fas fa-headset"></i></a>
    </header>

    <main class="content">
      <!-- Amount & Timer -->
      <section class="amount-card">
        <div>
          <div class="amt-label">Deposit amount</div>
          <div class="amt-val-row">
            <span class="amt-val">₹${amountStr}</span>
            <button type="button" class="copy-mini" onclick="copyText('${amountStr}','Amount copied!')" aria-label="Copy amount"><i class="far fa-copy"></i></button>
          </div>
        </div>
        <div class="timer-box">
          <div class="timer-label">Time left</div>
          <div class="timer-val"><i class="far fa-clock"></i> <span id="timer">15:00</span></div>
        </div>
      </section>

      <!-- Choose a payment method -->
      <div class="sec-head"><i class="fas fa-wallet" style="color:#0077E6"></i> Choose a payment method</div>
      <div class="methods">
        <a href="${paytmIntent}" class="method-card">
          <img src="/paytm_icon.png" alt="Paytm" class="method-logo">
          <div><div class="method-name">Paytm</div><div class="method-sub">Open app ↗</div></div>
        </a>
        <a href="${phonepeIntent}" class="method-card">
          <img src="/phonepe_icon.png" alt="PhonePe" class="method-logo">
          <div><div class="method-name">PhonePe</div><div class="method-sub">Open app ↗</div></div>
        </a>
        <a href="${gpayIntent}" class="method-card">
          <img src="/gpay_icon.png" alt="GPay" class="method-logo">
          <div><div class="method-name">GPay</div><div class="method-sub">Open app ↗</div></div>
        </a>
        <a href="${bhimIntent}" class="method-card">
          <img src="/bhim_icon.png" alt="BHIM" class="method-logo">
          <div><div class="method-name">BHIM</div><div class="method-sub">Open app ↗</div></div>
        </a>
      </div>

      <!-- QR Code Section -->
      <div class="divider">Or scan to pay</div>
      <section class="qr-card">
        ${qrSource ? `
        <div class="qr-frame">
          <span class="corner c-tl"></span><span class="corner c-tr"></span>
          <span class="corner c-bl"></span><span class="corner c-br"></span>
          <img src="${qrSource}" alt="UPI QR Code">
        </div>` : `<div style="padding:26px 10px;color:#64748b;font-size:13px;font-weight:600;">Tap a payment app above or open the gateway page below to complete payment.</div>`}

        ${upiId ? `
        <div class="upi-row">
          <span class="upi-text" id="upi-id-val">UPI: ${upiId}</span>
          <button type="button" class="copy-pill" onclick="copyText('${upiId}','UPI ID copied!')">Copy</button>
        </div>` : ''}

        <div class="upi-row">
          <span class="upi-text">Amount: ₹${amountStr}</span>
          <button type="button" class="copy-pill" onclick="copyText('${amountStr}','Amount copied!')">Copy</button>
        </div>

        ${remark ? `
        <div class="upi-row">
          <span class="upi-text">Remark: ${remark}</span>
          <button type="button" class="copy-pill" onclick="copyText('${remark}','Remark copied!')">Copy</button>
        </div>
        <div style="margin-top:6px;text-align:left;font-size:11px;color:#dc2626;font-weight:600;">Adding the remark ensures your payment is credited in time.</div>` : ''}

        ${qrSource ? `
        <button type="button" onclick="saveQr()" style="margin-top:10px;width:100%;height:38px;border-radius:10px;border:1.5px solid #0077E6;background:#eff6ff;color:#0077E6;font-size:12.5px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;">
          <i class="fas fa-download"></i> Save QR Code
        </button>` : ''}

        <div class="hints">
          <div><i class="fas fa-mobile-alt"></i> Scan with a UPI app on another device.</div>
          <div><i class="far fa-image"></i> Gallery scans may be limited to ₹2,000.</div>
        </div>
      </section>

      <!-- UTR Input -->
      <section class="utr-card">
        <div class="utr-head">
          <span><i class="fas fa-receipt" style="color:#0077E6;margin-right:6px;"></i> Enter your UTR</span>
          <span class="utr-count"><span id="utr-len">0</span> / 12</span>
        </div>
        <input id="utr-input" type="text" maxlength="12" inputmode="numeric" placeholder="Enter 12-digit UTR number" class="utr-input" oninput="onUtrInput(this)">
      </section>
    </main>

    <footer class="bottom-bar">
      <button type="button" class="btn-cancel" onclick="window.location.href='/buy'">Cancel</button>
      <button type="button" id="submit-btn" class="btn-submit" disabled onclick="submitUtr()">Submit (UTR required)</button>
    </footer>
  </div>

  <div id="toast" class="toast"></div>

  <script>
    const ORDER_ID = ${JSON.stringify(orderId || 'PREVIEW')};
    const IS_PREVIEW = ${isPreview ? 'true' : 'false'};
    const EXPIRES_AT = ${effectiveExpiresAtMs};
    let remaining = ${initialRemaining};

    function showToast(msg) {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.style.display = 'block';
      clearTimeout(window.__tt);
      window.__tt = setTimeout(() => t.style.display = 'none', 2400);
    }

    function copyText(val, msg) {
      navigator.clipboard?.writeText(val).then(() => showToast(msg)).catch(() => showToast(msg));
    }

    function saveQr() {
      const img = document.querySelector('.qr-frame img');
      if (!img || !img.src) return;
      const a = document.createElement('a');
      a.href = img.src;
      a.download = '1XPay_QR_' + ORDER_ID + '.png';
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast('QR code saved!');
    }

    function tick() {
      remaining = Math.max(0, Math.floor((EXPIRES_AT - Date.now()) / 1000));
      const m = String(Math.floor(remaining / 60)).padStart(2, '0');
      const s = String(remaining % 60).padStart(2, '0');
      const el = document.getElementById('timer');
      if (el) el.textContent = remaining === 0 ? 'Expired' : (m + ':' + s);
      if (remaining === 0 && !IS_PREVIEW) {
        const btn = document.getElementById('submit-btn');
        if (btn) {
          btn.disabled = true;
          btn.textContent = 'Order Expired';
        }
      }
    }
    tick();
    setInterval(tick, 1000);

    function onUtrInput(el) {
      const v = el.value.replace(/[^0-9A-Za-z]/g, '').slice(0, 12);
      el.value = v;
      document.getElementById('utr-len').textContent = v.length;
      const btn = document.getElementById('submit-btn');
      if (v.length >= 10) {
        btn.disabled = false;
        btn.textContent = 'Submit UTR & Verify';
      } else {
        btn.disabled = true;
        btn.textContent = 'Submit (UTR required)';
      }
    }

    async function submitUtr() {
      if (IS_PREVIEW) { showToast('Preview mode — order ready!'); return; }
      const utr = document.getElementById('utr-input').value.trim();
      const btn = document.getElementById('submit-btn');
      btn.disabled = true;
      btn.textContent = 'Verifying...';
      try {
        const res = await fetch('/api/watchpay/checkout/bind-utr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ merchant_order_id: ORDER_ID, utr })
        });
        const data = await res.json();
        if (data.success) {
          showToast('UTR submitted! Checking payment...');
          setTimeout(() => { window.location.href = data.redirect_url || ('/deposit/return?order=' + encodeURIComponent(ORDER_ID)); }, 700);
        } else {
          showToast(data.error || 'Failed to submit UTR.');
          btn.disabled = false;
          btn.textContent = 'Submit UTR & Verify';
        }
      } catch (e) {
        showToast('Network error. Please retry.');
        btn.disabled = false;
        btn.textContent = 'Submit UTR & Verify';
      }
    }

    if (!IS_PREVIEW) {
      setInterval(async () => {
        try {
          const r = await fetch('/api/watchpay/deposit/status?order=' + encodeURIComponent(ORDER_ID));
          const d = await r.json();
          const st = d?.order?.status;
          if (st === 'SUCCESS' || st === 'PARTIAL' || st === 'FAILED' || st === 'COMPLETED') {
            window.location.href = '/deposit/return?order=' + encodeURIComponent(ORDER_ID);
          }
        } catch {}
      }, 4000);
    }
  </script>
</body>
</html>`);
}

/**
 * GET /deposit/return?order=<merchant_order_id>
 * NEVER shows fake success — renders the real DB / WatchPay-queried state.
 */
async function renderDepositReturnPage(req, res) {
  const merchantOrderId = String(req.query.order || req.query.order_id || req.query.merchant_order_id || '').trim();
  let order = null;
  if (merchantOrderId) {
    try {
      order = await checkDepositStatusWithFallback(merchantOrderId);
    } catch {}
  }

  const status = String(order?.status || (merchantOrderId ? 'PENDING' : 'FAILED')).trim().toUpperCase();
  const isSuccess = status === 'SUCCESS' || status === 'PARTIAL' || status === 'COMPLETED';
  const isPending = status === 'PENDING';

  const color = isSuccess ? '#17A866' : isPending ? '#D97706' : '#DC2626';
  const bg = isSuccess ? 'rgba(23,168,102,0.14)' : isPending ? 'rgba(217,119,6,0.14)' : 'rgba(220,38,38,0.14)';
  const icon = isSuccess ? '&#10003;' : isPending ? '&#8987;' : '&#10007;';
  const title = isSuccess
    ? 'Deposit Confirmed'
    : isPending
      ? 'Awaiting Confirmation'
      : 'Payment Failed or Expired';
  const subtitle = isSuccess
    ? `₹${Number(order?.actual_amount > 0 ? order.actual_amount : order?.amount || 0).toFixed(2)} has been credited to your 1XPay wallet.`
    : isPending
      ? 'We are waiting for final confirmation from the payment gateway. Your balance will update automatically.'
      : 'This deposit could not be completed or the order was not found. No funds were credited.';

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — 1XPay</title>
  <style>
    * { box-sizing: border-box; font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }
    body { margin: 0; min-height: 100vh; background: #051324; color: #eef5fc; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { width: 100%; max-width: 380px; background: #0d2644; border: 1px solid rgba(40,194,255,0.2); border-radius: 20px; padding: 32px 24px; text-align: center; box-shadow: 0 20px 60px rgba(0,0,0,0.5); }
    .badge { width: 68px; height: 68px; border-radius: 50%; margin: 0 auto 18px; display: flex; align-items: center; justify-content: center; font-size: 30px; font-weight: 900; color: ${color}; background: ${bg}; border: 2px solid ${color}; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { font-size: 13px; color: #9db8d4; line-height: 1.5; margin: 0 0 18px; }
    .meta { background: #081c33; border: 1px solid rgba(40,194,255,0.14); border-radius: 12px; padding: 12px; font-size: 12px; text-align: left; margin-bottom: 20px; }
    .row { display: flex; justify-content: space-between; padding: 4px 0; }
    .label { color: #7e9dbb; }
    .val { font-weight: 700; color: #fff; word-break: break-all; }
    .btn { display: block; width: 100%; padding: 13px; border-radius: 12px; text-decoration: none; font-weight: 700; font-size: 14px; background: linear-gradient(135deg, #22b8ff, #0077e6); color: #fff; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${icon}</div>
    <h1>${title}</h1>
    <p>${subtitle}</p>
    <div class="meta">
      <div class="row"><span class="label">Order ID</span><span class="val">${merchantOrderId || 'N/A'}</span></div>
      <div class="row"><span class="label">Status</span><span class="val" style="color:${color}">${status}</span></div>
      ${order?.utr ? `<div class="row"><span class="label">UTR</span><span class="val">${order.utr}</span></div>` : ''}
      ${order?.platform_order_id ? `<div class="row"><span class="label">Ref</span><span class="val">${order.platform_order_id}</span></div>` : ''}
    </div>
    <a class="btn" href="/history">View Transaction History</a>
  </div>
</body>
</html>`);
}

module.exports = {
  extractWatchPayPaymentDetails,
  settleDepositAtomic,
  handleDepositWebhook,
  createWatchPayDeposit,
  getWatchPayDepositStatus,
  bindWatchPayUtr,
  renderWatchPayCheckoutPage,
  renderDepositReturnPage
};
