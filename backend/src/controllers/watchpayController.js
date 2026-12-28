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
  if (process.env.APP_URL) return String(process.env.APP_URL).replace(/\/+$/, '');
  if (process.env.PUBLIC_URL) return String(process.env.PUBLIC_URL).replace(/\/+$/, '');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.headers['x-forwarded-host'] || req.get('host') || '1xpay.live';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function isTerminalDepositStatus(status) {
  const s = String(status || '').trim().toUpperCase();
  return ['SUCCESS', 'PARTIAL', 'FAILED', 'COMPLETED'].includes(s);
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
    const merchantOrderId = String(req.body?.merchant_order_id || '').trim();
    const utr = String(req.body?.utr || '').trim();
    if (!merchantOrderId || !utr) {
      return res.status(400).json({ success: false, error: 'merchant_order_id and utr are required.' });
    }
    const wpRes = await bindUtr(merchantOrderId, utr);
    await query.run('UPDATE orders SET utr = ? WHERE merchant_order_id = ? OR order_id = ?', [utr, merchantOrderId, merchantOrderId]);
    return res.json({ success: true, data: wpRes });
  } catch (err) {
    return res.status(502).json({ success: false, error: err.message });
  }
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
  settleDepositAtomic,
  handleDepositWebhook,
  createWatchPayDeposit,
  getWatchPayDepositStatus,
  bindWatchPayUtr,
  renderDepositReturnPage
};
