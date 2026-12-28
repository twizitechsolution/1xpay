import React, { useState, useEffect } from 'react';
import axios from 'axios';

export default function SettingsManager({ apiBase, token, theme, handleLogout }) {
  const [activeSettingsTab, setActiveSettingsTab] = useState('gateways');

  // Commission / General Settings State
  const [level1, setLevel1] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.level1_commission ?? 10;
    } catch { return 10; }
  });
  const [level2, setLevel2] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.level2_commission ?? 5;
    } catch { return 5; }
  });
  const [level3, setLevel3] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.level3_commission ?? 2;
    } catch { return 2; }
  });
  const [minPlanAmount, setMinPlanAmount] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.min_plan_amount ?? 200;
    } catch { return 200; }
  });
  const [maxPlanAmount, setMaxPlanAmount] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.max_plan_amount ?? 100000;
    } catch { return 100000; }
  });
  const [telegramLink, setTelegramLink] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.telegram_link || 'https://t.me/1XPay';
    } catch { return 'https://t.me/1XPay'; }
  });

  // Payment Mode & Gateways
  const [paymentMode, setPaymentMode] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.payment_mode || 'gateway';
    } catch { return 'gateway'; }
  });
  const [upiIds, setUpiIds] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('admin_cached_settings'));
      return s?.upi_ids ? s.upi_ids.split(',').join('\n') : '';
    } catch { return ''; }
  });

  // WatchPay Pay-in Gateway (secret never cached in localStorage)
  const [watchpayEnabled, setWatchpayEnabled] = useState(false);
  const [watchpayBaseUrl, setWatchpayBaseUrl] = useState('https://watchpay.cc');
  const [watchpayApiKey, setWatchpayApiKey] = useState('');
  const [watchpayApiSecret, setWatchpayApiSecret] = useState('');
  const [watchpaySecretSet, setWatchpaySecretSet] = useState(false);
  const [showWatchpaySecret, setShowWatchpaySecret] = useState(false);

  // Legacy Winpey Gateway
  const [winpeyApiKey, setWinpeyApiKey] = useState('');
  const [winpeyApiSecret, setWinpeyApiSecret] = useState('');
  const [showWinpey, setShowWinpey] = useState(false);

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState('');
  const [error, setError] = useState('');
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  // Bonus Slabs State
  const [slabs, setSlabs] = useState(() => {
    try {
      const c = localStorage.getItem('admin_cached_slabs');
      return c ? JSON.parse(c) : [];
    } catch { return []; }
  });
  const [slabLoading, setSlabLoading] = useState(false);
  const [newMin, setNewMin] = useState('');
  const [newMax, setNewMax] = useState('');
  const [newPct, setNewPct] = useState('');
  const [newFlat, setNewFlat] = useState('');
  const [addingSlab, setAddingSlab] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editMin, setEditMin] = useState('');
  const [editMax, setEditMax] = useState('');
  const [editPct, setEditPct] = useState('');
  const [editFlat, setEditFlat] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [slabMsg, setSlabMsg] = useState('');
  const [slabErr, setSlabErr] = useState('');

  // Auto Plan Rotation State
  const [rotationEnabled, setRotationEnabled] = useState(true);
  const [rotationInterval, setRotationInterval] = useState(2);
  const [rotationMin, setRotationMin] = useState(35);
  const [rotationMax, setRotationMax] = useState(50);
  const [rotationMsg, setRotationMsg] = useState('');
  const [rotationSaving, setRotationSaving] = useState(false);
  const [triggering, setTriggering] = useState(false);

  const resolvedBase = (apiBase || (typeof window !== 'undefined' && window.location?.protocol?.startsWith('http') ? `${window.location.origin}/api/admin` : (import.meta.env.VITE_API_URL || '/api/admin'))).replace(/\/$/, '');
  const API_ADMIN_BASE = resolvedBase.endsWith('/admin') ? resolvedBase : `${resolvedBase}/admin`;

  const getHeaders = () => {
    const authToken = token || localStorage.getItem('adminToken') || localStorage.getItem('admin_token') || '';
    return { headers: { Authorization: `Bearer ${authToken}` } };
  };

  const fetchSettings = async () => {
    setError('');
    try {
      const res = await axios.get(`${API_ADMIN_BASE}/settings`, getHeaders());
      if (res.data.success && res.data.settings) {
        const s = res.data.settings;
        try {
          const toCache = { ...s };
          delete toCache.watchpay_api_secret;
          localStorage.setItem('admin_cached_settings', JSON.stringify(toCache));
        } catch {}
        setLevel1(s.level1_commission ?? 10);
        setLevel2(s.level2_commission ?? 5);
        setLevel3(s.level3_commission ?? 2);
        if (s.min_plan_amount !== undefined) setMinPlanAmount(s.min_plan_amount);
        if (s.max_plan_amount !== undefined) setMaxPlanAmount(s.max_plan_amount);
        if (s.telegram_link) setTelegramLink(s.telegram_link);
        if (s.winpey_api_key) setWinpeyApiKey(s.winpey_api_key);
        if (s.winpey_api_secret) setWinpeyApiSecret(s.winpey_api_secret);
        setWatchpayEnabled(Boolean(s.watchpay_enabled));
        setWatchpayBaseUrl(s.watchpay_base_url || 'https://watchpay.cc');
        setWatchpayApiKey(s.watchpay_api_key || '');
        setWatchpaySecretSet(Boolean(s.watchpay_api_secret_set));
        setWatchpayApiSecret('');
        setPaymentMode(s.payment_mode || 'gateway');
        setUpiIds(s.upi_ids ? s.upi_ids.split(',').join('\n') : '');
      }
    } catch (err) {
      if (err.response?.status === 401 || err.response?.status === 403) {
        setError('Session expired. Please re-login.');
        if (typeof handleLogout === 'function') handleLogout();
      } else {
        setError(err.response?.data?.error || err.message || 'Failed to load settings.');
      }
    } finally {
      setLoading(false);
    }

    try {
      const rRes = await axios.get(`${API_ADMIN_BASE}/rotation-config`, getHeaders());
      if (rRes.data.success) {
        const c = rRes.data.config;
        setRotationEnabled(c.enabled);
        setRotationInterval(c.intervalMinutes);
        setRotationMin(c.minTotal);
        setRotationMax(c.maxTotal);
      }
    } catch {}
  };

  const fetchSlabs = async () => {
    setSlabLoading(true);
    setSlabErr('');
    try {
      const res = await axios.get(`${API_ADMIN_BASE}/commission-slabs`, getHeaders());
      if (res.data.success && res.data.slabs) {
        setSlabs(res.data.slabs || []);
        try { localStorage.setItem('admin_cached_slabs', JSON.stringify(res.data.slabs)); } catch {}
      }
    } catch (e) {
      if (e.response?.status === 401 || e.response?.status === 403) {
        setSlabErr('Session expired. Please re-login.');
        if (typeof handleLogout === 'function') handleLogout();
      } else {
        setSlabErr(e.response?.data?.error || e.message || 'Failed to load bonus slabs.');
      }
    } finally {
      setSlabLoading(false);
    }
  };

  useEffect(() => {
    fetchSettings();
    fetchSlabs();
  }, [token]);

  const handleSave = async (e) => {
    e.preventDefault();
    setError(''); setSuccess('');
    const l1 = Number(level1), l2 = Number(level2), l3 = Number(level3);
    const minP = Number(minPlanAmount), maxP = Number(maxPlanAmount);
    if (isNaN(l1) || isNaN(l2) || isNaN(l3)) { setError('Please enter valid numeric commission values.'); return; }
    if (isNaN(minP) || isNaN(maxP) || minP < 0 || maxP <= minP) { setError('Please enter valid Minimum and Maximum Plan Amounts.'); return; }
    if ([l1, l2, l3].some(v => v < 0 || v > 100)) { setError('Referral percentages must be between 0 and 100.'); return; }

    setSubmitting(true);
    try {
      const res = await axios.post(`${API_ADMIN_BASE}/settings`, {
        level1_commission: l1,
        level2_commission: l2,
        level3_commission: l3,
        min_plan_amount: minP,
        max_plan_amount: maxP,
        telegram_link: telegramLink,
        winpey_api_key: winpeyApiKey,
        winpey_api_secret: winpeyApiSecret,
        watchpay_enabled: watchpayEnabled,
        watchpay_base_url: (watchpayBaseUrl || 'https://watchpay.cc').replace(/\/+$/, ''),
        watchpay_api_key: watchpayApiKey,
        watchpay_api_secret: watchpayApiSecret,
        payment_mode: paymentMode,
        upi_ids: upiIds.split('\n').map(s => s.trim()).filter(Boolean).join(',')
      }, getHeaders());
      if (res.data.success) {
        setSuccess('Admin settings saved successfully!');
        fetchSettings();
        setTimeout(() => setSuccess(''), 4000);
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to save settings.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddSlab = async (e) => {
    e.preventDefault();
    setSlabMsg(''); setSlabErr('');
    if (!newMin || !newMax || !newPct) { setSlabErr('Enter Min Amount, Max Amount, and Bonus %.'); return; }
    setAddingSlab(true);
    try {
      const res = await axios.post(`${API_ADMIN_BASE}/commission-slabs`, {
        min_amount: Number(newMin),
        max_amount: Number(newMax),
        commission_percent: Number(newPct),
        flat_bonus: Number(newFlat || 0)
      }, getHeaders());
      if (res.data.success) {
        setNewMin(''); setNewMax(''); setNewPct(''); setNewFlat('');
        setSlabMsg('Bonus slab added.');
        fetchSlabs();
        setTimeout(() => setSlabMsg(''), 3000);
      }
    } catch (err) {
      setSlabErr(err.response?.data?.error || 'Failed to add slab.');
    } finally {
      setAddingSlab(false);
    }
  };

  const startEdit = (s) => {
    setEditingId(s.id);
    setEditMin(s.min_amount);
    setEditMax(s.max_amount);
    setEditPct(s.commission_percent);
    setEditFlat(s.flat_bonus ?? 0);
  };

  const handleSaveEdit = async (id) => {
    setSavingEdit(true); setSlabErr('');
    try {
      const res = await axios.put(`${API_ADMIN_BASE}/commission-slabs/${id}`, {
        min_amount: Number(editMin),
        max_amount: Number(editMax),
        commission_percent: Number(editPct),
        flat_bonus: Number(editFlat || 0)
      }, getHeaders());
      if (res.data.success) {
        setEditingId(null);
        setSlabMsg('Bonus slab updated.');
        fetchSlabs();
        setTimeout(() => setSlabMsg(''), 3000);
      }
    } catch (err) {
      setSlabErr(err.response?.data?.error || 'Failed to update slab.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteSlab = async (id) => {
    if (!window.confirm('Delete this bonus slab rule?')) return;
    try {
      await axios.delete(`${API_ADMIN_BASE}/commission-slabs/${id}`, getHeaders());
      setSlabMsg('Bonus slab deleted.');
      fetchSlabs();
      setTimeout(() => setSlabMsg(''), 3000);
    } catch (err) {
      setSlabErr(err.response?.data?.error || 'Failed to delete slab.');
    }
  };

  const handleSaveRotation = async () => {
    setRotationSaving(true); setRotationMsg('');
    try {
      const res = await axios.post(`${API_ADMIN_BASE}/rotation-config`, {
        enabled: rotationEnabled,
        intervalMinutes: Number(rotationInterval),
        minTotal: Number(rotationMin),
        maxTotal: Number(rotationMax)
      }, getHeaders());
      if (res.data.success) {
        setRotationMsg('Auto plan rotation saved.');
        setTimeout(() => setRotationMsg(''), 3500);
      }
    } catch (e) {
      setRotationMsg('Error: ' + (e.response?.data?.error || e.message));
    } finally {
      setRotationSaving(false);
    }
  };

  const handleTriggerRotation = async () => {
    setTriggering(true); setRotationMsg('');
    try {
      const res = await axios.post(`${API_ADMIN_BASE}/rotation-trigger`, {}, getHeaders());
      setRotationMsg(res.data.message || 'Plan rotation triggered!');
      setTimeout(() => setRotationMsg(''), 4000);
    } catch {
      setRotationMsg('Failed to trigger rotation.');
    } finally {
      setTriggering(false);
    }
  };

  const depositWebhookUrl = `${typeof window !== 'undefined' ? window.location.origin : 'https://1xpay.live'}/api/webhooks/watchpay/deposit`;
  const copyWebhook = () => {
    navigator.clipboard?.writeText(depositWebhookUrl);
    setCopiedWebhook(true);
    setTimeout(() => setCopiedWebhook(false), 2000);
  };

  // Theme tokens matching 1XPay dark navy + electric cyan + emerald palette
  const isDark = theme === 'dark';
  const card = isDark ? 'bg-[#081C33] border-[#28C2FF]/15 text-slate-100' : 'bg-white border-slate-200 text-slate-900';
  const subCard = isDark ? 'bg-[#0D2644]/75 border-[#28C2FF]/15' : 'bg-slate-50 border-slate-200';
  const inp = isDark
    ? 'bg-[#06182C] border-[#28C2FF]/20 text-white placeholder-[#5f7fa0] focus:border-[#28C2FF]'
    : 'bg-white border-slate-300 text-slate-900 placeholder-slate-400 focus:border-[#0077E6]';
  const text1 = isDark ? 'text-white' : 'text-slate-900';
  const text2 = isDark ? 'text-[#89A9C9]' : 'text-slate-500';

  const tabs = [
    { id: 'gateways', label: 'Payment Gateways', icon: 'fas fa-bolt', badge: paymentMode === 'gateway' ? 'AUTO' : 'MANUAL' },
    { id: 'slabs', label: 'Bonus Slabs', icon: 'fas fa-percent', badge: `${slabs.length}` },
    { id: 'referral', label: 'Referral & Limits', icon: 'fas fa-sitemap', badge: `${level1}/${level2}/${level3}%` },
    { id: 'rotation', label: 'Auto Rotation', icon: 'fas fa-sync-alt', badge: rotationEnabled ? 'ON' : 'OFF' }
  ];

  return (
    <div className="max-w-5xl mx-auto space-y-5">

      {/* Header Banner */}
      <div className={`border rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 ${card}`}>
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-gradient-to-tr from-[#0077E6] to-[#28C2FF] flex items-center justify-center text-white shadow-lg shadow-[#0077E6]/25 shrink-0">
            <i className="fas fa-sliders-h text-base" />
          </div>
          <div>
            <h2 className={`text-base font-black tracking-wide uppercase ${text1}`}>Admin Settings</h2>
            <p className={`text-xs font-medium mt-0.5 ${text2}`}>Manage payment gateways, bonus slabs, referral rules, and automation.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider px-3 py-1.5 rounded-lg border ${
            paymentMode === 'gateway'
              ? 'bg-[#17B877]/15 text-[#1FD18A] border-[#1FD18A]/30'
              : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
          }`}>
            <span className={`w-1.5 h-1.5 rounded-full ${paymentMode === 'gateway' ? 'bg-[#1FD18A]' : 'bg-amber-400'}`} />
            {paymentMode === 'gateway' ? 'Automatic Gateway Active' : 'Manual UPI Active'}
          </span>
        </div>
      </div>

      {/* Horizontal Tab Bar */}
      <div className={`border rounded-2xl p-1.5 grid grid-cols-2 lg:grid-cols-4 gap-1.5 ${card}`}>
        {tabs.map(t => {
          const isActive = activeSettingsTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveSettingsTab(t.id)}
              className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-xs font-bold transition-all ${
                isActive
                  ? 'bg-gradient-to-r from-[#0077E6] to-[#28C2FF] text-white shadow-md shadow-[#0077E6]/25'
                  : isDark
                  ? 'text-[#89A9C9] hover:bg-[#0D2644] hover:text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-2 truncate">
                <i className={`${t.icon} text-[11px]`} />
                <span className="truncate">{t.label}</span>
              </span>
              <span className={`text-[9px] font-black uppercase px-1.5 py-0.5 rounded shrink-0 ${
                isActive ? 'bg-white/20 text-white' : isDark ? 'bg-[#06182C] text-[#28C2FF]' : 'bg-slate-200 text-slate-700'
              }`}>
                {t.badge}
              </span>
            </button>
          );
        })}
      </div>

      {/* Global Alerts */}
      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs font-semibold flex items-center gap-2">
          <i className="fas fa-exclamation-circle" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="p-3.5 rounded-xl bg-[#17B877]/15 border border-[#1FD18A]/35 text-[#1FD18A] text-xs font-semibold flex items-center gap-2">
          <i className="fas fa-check-circle" />
          <span>{success}</span>
        </div>
      )}

      {/* ═══════════════ TAB 1: PAYMENT GATEWAYS ═══════════════ */}
      {activeSettingsTab === 'gateways' && (
        <form onSubmit={handleSave} className="space-y-4">
          {/* Mode Selector */}
          <div className={`border rounded-2xl p-5 space-y-4 ${card}`}>
            <div>
              <h3 className={`text-sm font-black uppercase tracking-wide ${text1}`}>Active Deposit Mode</h3>
              <p className={`text-xs mt-0.5 ${text2}`}>When Automatic Gateway is selected, Manual UPI is automatically disabled across all new deposit orders.</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => { setPaymentMode('gateway'); setWatchpayEnabled(true); }}
                className={`text-left border rounded-xl p-4 transition-all flex items-start justify-between gap-3 ${
                  paymentMode === 'gateway'
                    ? 'bg-[#17B877]/12 border-[#1FD18A] ring-1 ring-[#1FD18A]/40'
                    : `${subCard} hover:border-[#28C2FF]/40`
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${paymentMode === 'gateway' ? 'bg-[#17B877] text-white' : isDark ? 'bg-[#06182C] text-[#28C2FF]' : 'bg-white text-slate-600'}`}>
                    <i className="fas fa-bolt text-sm" />
                  </div>
                  <div>
                    <div className={`text-xs font-black uppercase ${text1}`}>Automatic Gateway (Pay-in)</div>
                    <div className={`text-[11px] mt-0.5 ${text2}`}>Redirects users directly to WatchPay checkout with instant webhook crediting.</div>
                  </div>
                </div>
                <i className={`fas ${paymentMode === 'gateway' ? 'fa-check-circle text-[#1FD18A]' : 'fa-circle text-slate-600/40'} text-base shrink-0 mt-0.5`} />
              </button>

              <button
                type="button"
                onClick={() => setPaymentMode('manual')}
                className={`text-left border rounded-xl p-4 transition-all flex items-start justify-between gap-3 ${
                  paymentMode === 'manual'
                    ? 'bg-amber-500/12 border-amber-400 ring-1 ring-amber-400/40'
                    : `${subCard} hover:border-[#28C2FF]/40`
                }`}
              >
                <div className="flex items-start gap-3">
                  <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${paymentMode === 'manual' ? 'bg-amber-500 text-white' : isDark ? 'bg-[#06182C] text-amber-400' : 'bg-white text-slate-600'}`}>
                    <i className="fas fa-hand-holding-usd text-sm" />
                  </div>
                  <div>
                    <div className={`text-xs font-black uppercase ${text1}`}>Manual UPI Transfer</div>
                    <div className={`text-[11px] mt-0.5 ${text2}`}>Users pay to your UPI IDs and submit UTR + screenshot for manual approval.</div>
                  </div>
                </div>
                <i className={`fas ${paymentMode === 'manual' ? 'fa-check-circle text-amber-400' : 'fa-circle text-slate-600/40'} text-base shrink-0 mt-0.5`} />
              </button>
            </div>
          </div>

          {/* WatchPay Pay-in Config */}
          <div className={`border rounded-2xl p-5 space-y-4 ${card}`}>
            <div className="flex items-center justify-between gap-3 flex-wrap border-b border-white/[0.06] pb-3.5">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-[#28C2FF]/15 border border-[#28C2FF]/30 text-[#28C2FF] flex items-center justify-center">
                  <i className="fas fa-shield-alt text-sm" />
                </div>
                <div>
                  <h3 className={`text-sm font-black uppercase tracking-wide ${text1}`}>WatchPay Pay-in Configuration</h3>
                  <p className={`text-[11px] ${text2}`}>Deposits Only &bull; SHA256 Verified Webhooks &bull; Zero Hardcoded Keys</p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <span className={`text-[10px] font-black uppercase tracking-wider ${watchpayEnabled ? 'text-[#1FD18A]' : text2}`}>
                  {watchpayEnabled ? 'Enabled' : 'Disabled'}
                </span>
                <input type="checkbox" checked={watchpayEnabled} onChange={e => setWatchpayEnabled(e.target.checked)} className="w-4 h-4 accent-[#17B877]" />
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>WatchPay Base URL</label>
                <input type="text" placeholder="https://watchpay.cc" value={watchpayBaseUrl} onChange={e => setWatchpayBaseUrl(e.target.value)}
                  className={`w-full border rounded-xl px-3.5 py-2.5 text-xs font-mono font-semibold focus:outline-none ${inp}`} />
              </div>

              <div>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>WatchPay API Key (X-Api-Key)</label>
                <input type="text" placeholder="Enter WatchPay API Key" value={watchpayApiKey} onChange={e => setWatchpayApiKey(e.target.value)}
                  className={`w-full border rounded-xl px-3.5 py-2.5 text-xs font-mono font-semibold focus:outline-none ${inp}`} />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className={`block text-[10px] font-black uppercase tracking-wider ${text2}`}>WatchPay API Secret (X-Api-Secret)</label>
                {watchpaySecretSet && (
                  <span className="text-[10px] font-bold text-[#1FD18A]"><i className="fas fa-lock mr-1" />Stored Securely</span>
                )}
              </div>
              <div className="relative">
                <input
                  type={showWatchpaySecret ? 'text' : 'password'}
                  placeholder={watchpaySecretSet ? 'Leave blank to keep existing secret' : 'Enter WatchPay API Secret'}
                  value={watchpayApiSecret}
                  onChange={e => setWatchpayApiSecret(e.target.value)}
                  className={`w-full border rounded-xl pl-3.5 pr-10 py-2.5 text-xs font-mono font-semibold focus:outline-none ${inp}`}
                  autoComplete="new-password"
                />
                <button type="button" onClick={() => setShowWatchpaySecret(v => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#28C2FF]">
                  <i className={`fas ${showWatchpaySecret ? 'fa-eye-slash' : 'fa-eye'} text-xs`} />
                </button>
              </div>
            </div>

            <div className={`border rounded-xl p-3 flex items-center justify-between gap-3 ${subCard}`}>
              <div className="min-w-0">
                <div className={`text-[9px] font-black uppercase tracking-widest ${text2}`}>Deposit Webhook URL (Paste in WatchPay Portal)</div>
                <div className={`text-xs font-mono truncate mt-0.5 ${text1}`}>{depositWebhookUrl}</div>
              </div>
              <button type="button" onClick={copyWebhook} className="shrink-0 px-3 py-1.5 rounded-lg bg-[#0077E6]/20 hover:bg-[#0077E6]/35 border border-[#28C2FF]/30 text-[#28C2FF] text-[10px] font-black uppercase tracking-wider">
                {copiedWebhook ? 'Copied!' : 'Copy'}
              </button>
            </div>
          </div>

          {/* Manual UPI Fallback */}
          <div className={`border rounded-2xl p-5 space-y-3 ${card} ${paymentMode === 'gateway' ? 'opacity-70' : ''}`}>
            <div className="flex items-center justify-between">
              <div>
                <h3 className={`text-xs font-black uppercase tracking-wide ${text1}`}>Manual UPI IDs</h3>
                <p className={`text-[11px] ${text2}`}>One UPI ID per line. Used only when Manual UPI mode is active.</p>
              </div>
              <span className={`text-[9px] font-black uppercase px-2 py-0.5 rounded ${paymentMode === 'manual' ? 'bg-amber-500/15 text-amber-400' : 'bg-slate-500/15 text-slate-400'}`}>
                {paymentMode === 'manual' ? 'Active' : 'Inactive (Auto Mode On)'}
              </span>
            </div>
            <textarea rows="3" placeholder="1xpay1@upi&#10;1xpay2@upi" value={upiIds} onChange={e => setUpiIds(e.target.value)}
              className={`w-full border rounded-xl px-3.5 py-2.5 text-xs font-mono focus:outline-none ${inp}`} />
          </div>

          {/* Collapsible Legacy Winpey */}
          <div className={`border rounded-2xl overflow-hidden ${card}`}>
            <button type="button" onClick={() => setShowWinpey(v => !v)} className="w-full px-5 py-3.5 flex items-center justify-between text-left">
              <span className={`text-xs font-bold uppercase tracking-wider ${text2}`}>
                <i className="fas fa-key mr-2 text-amber-400" />Legacy Winpey Credentials (Optional)
              </span>
              <i className={`fas fa-chevron-${showWinpey ? 'up' : 'down'} text-xs ${text2}`} />
            </button>
            {showWinpey && (
              <div className="px-5 pb-5 grid grid-cols-1 md:grid-cols-2 gap-3 border-t border-white/[0.06] pt-4">
                <div>
                  <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Winpey API Key</label>
                  <input type="text" value={winpeyApiKey} onChange={e => setWinpeyApiKey(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-xs font-mono focus:outline-none ${inp}`} />
                </div>
                <div>
                  <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Winpey API Secret</label>
                  <input type="password" value={winpeyApiSecret} onChange={e => setWinpeyApiSecret(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-xs font-mono focus:outline-none ${inp}`} />
                </div>
              </div>
            )}
          </div>

          <button type="submit" disabled={submitting}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#1AC276] to-[#129E5E] hover:brightness-105 text-white font-black text-xs uppercase tracking-widest shadow-lg shadow-[#17B877]/25 transition-all disabled:opacity-60 flex items-center justify-center gap-2">
            {submitting ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-save" /> Save Gateway Settings</>}
          </button>
        </form>
      )}

      {/* ═══════════════ TAB 2: BONUS SLABS ═══════════════ */}
      {activeSettingsTab === 'slabs' && (
        <div className="space-y-4">
          <div className={`border rounded-2xl overflow-hidden ${card}`}>
            <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between">
              <div>
                <h3 className={`text-sm font-black uppercase tracking-wide ${text1}`}>Dynamic Bonus Slabs</h3>
                <p className={`text-[11px] ${text2}`}>Configure bonus % and flat ₹ rewards based on deposit amount ranges.</p>
              </div>
              <span className="text-[10px] font-black uppercase px-2.5 py-1 rounded-full bg-[#28C2FF]/15 text-[#28C2FF] border border-[#28C2FF]/30">
                {slabs.length} Rules
              </span>
            </div>

            {slabErr && <div className="mx-5 mt-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs font-semibold">{slabErr}</div>}
            {slabMsg && <div className="mx-5 mt-4 p-3 rounded-xl bg-[#17B877]/15 border border-[#1FD18A]/30 text-[#1FD18A] text-xs font-semibold">{slabMsg}</div>}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className={isDark ? 'bg-[#06182C] text-[#7DA0C2]' : 'bg-slate-50 text-slate-500'}>
                  <tr className="text-[10px] uppercase tracking-wider font-black">
                    <th className="px-5 py-3">#</th>
                    <th className="px-5 py-3">Amount Range (₹)</th>
                    <th className="px-5 py-3">Bonus %</th>
                    <th className="px-5 py-3">Flat Bonus (₹)</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {slabLoading ? (
                    <tr><td colSpan="5" className="px-5 py-8 text-center text-xs text-slate-400"><i className="fas fa-spinner fa-spin mr-2" />Loading bonus slabs...</td></tr>
                  ) : slabs.length === 0 ? (
                    <tr><td colSpan="5" className="px-5 py-8 text-center text-xs text-slate-400">No bonus slabs configured yet.</td></tr>
                  ) : slabs.map((s, idx) => (
                    <tr key={s.id} className={isDark ? 'hover:bg-[#0D2644]/40' : 'hover:bg-slate-50'}>
                      <td className="px-5 py-3.5 font-mono text-[#28C2FF] font-bold">{idx + 1}</td>
                      {editingId === s.id ? (
                        <>
                          <td className="px-5 py-2.5">
                            <div className="flex items-center gap-2">
                              <input type="number" value={editMin} onChange={e => setEditMin(e.target.value)} className={`w-24 border rounded-lg px-2 py-1 text-xs ${inp}`} />
                              <span>–</span>
                              <input type="number" value={editMax} onChange={e => setEditMax(e.target.value)} className={`w-24 border rounded-lg px-2 py-1 text-xs ${inp}`} />
                            </div>
                          </td>
                          <td className="px-5 py-2.5">
                            <input type="number" step="0.1" value={editPct} onChange={e => setEditPct(e.target.value)} className={`w-20 border rounded-lg px-2 py-1 text-xs ${inp}`} />
                          </td>
                          <td className="px-5 py-2.5">
                            <input type="number" value={editFlat} onChange={e => setEditFlat(e.target.value)} className={`w-20 border rounded-lg px-2 py-1 text-xs ${inp}`} />
                          </td>
                          <td className="px-5 py-2.5 text-right space-x-2">
                            <button type="button" onClick={() => handleSaveEdit(s.id)} disabled={savingEdit} className="px-2.5 py-1 rounded-lg bg-[#17B877] text-white text-[10px] font-bold">Save</button>
                            <button type="button" onClick={() => setEditingId(null)} className="px-2.5 py-1 rounded-lg bg-slate-600/30 text-slate-300 text-[10px] font-bold">Cancel</button>
                          </td>
                        </>
                      ) : (
                        <>
                          <td className={`px-5 py-3.5 font-bold ${text1}`}>₹{Number(s.min_amount).toLocaleString('en-IN')} – ₹{Number(s.max_amount).toLocaleString('en-IN')}</td>
                          <td className="px-5 py-3.5 font-black text-[#1FD18A]">{s.commission_percent}%</td>
                          <td className={`px-5 py-3.5 font-semibold ${text2}`}>₹{Number(s.flat_bonus || 0).toLocaleString('en-IN')}</td>
                          <td className="px-5 py-3.5 text-right space-x-1.5">
                            <button type="button" onClick={() => startEdit(s)} className="w-7 h-7 rounded-lg bg-[#28C2FF]/15 text-[#28C2FF] hover:bg-[#28C2FF]/25"><i className="fas fa-pen text-[10px]" /></button>
                            <button type="button" onClick={() => handleDeleteSlab(s.id)} className="w-7 h-7 rounded-lg bg-rose-500/15 text-rose-400 hover:bg-rose-500/25"><i className="fas fa-trash text-[10px]" /></button>
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <form onSubmit={handleAddSlab} className={`border rounded-2xl p-5 space-y-4 ${card}`}>
            <h4 className={`text-xs font-black uppercase tracking-wider ${text1}`}><i className="fas fa-plus-circle text-[#28C2FF] mr-2" />Add New Slab Rule</h4>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <div>
                <label className={`block text-[10px] font-bold uppercase mb-1 ${text2}`}>Min Amount (₹)</label>
                <input type="number" placeholder="500" value={newMin} onChange={e => setNewMin(e.target.value)} className={`w-full border rounded-xl px-3 py-2.5 text-xs ${inp}`} />
              </div>
              <div>
                <label className={`block text-[10px] font-bold uppercase mb-1 ${text2}`}>Max Amount (₹)</label>
                <input type="number" placeholder="14000" value={newMax} onChange={e => setNewMax(e.target.value)} className={`w-full border rounded-xl px-3 py-2.5 text-xs ${inp}`} />
              </div>
              <div>
                <label className={`block text-[10px] font-bold uppercase mb-1 ${text2}`}>Bonus %</label>
                <input type="number" step="0.1" placeholder="3.5" value={newPct} onChange={e => setNewPct(e.target.value)} className={`w-full border rounded-xl px-3 py-2.5 text-xs ${inp}`} />
              </div>
              <div>
                <label className={`block text-[10px] font-bold uppercase mb-1 ${text2}`}>Extra Flat (₹)</label>
                <input type="number" placeholder="0" value={newFlat} onChange={e => setNewFlat(e.target.value)} className={`w-full border rounded-xl px-3 py-2.5 text-xs ${inp}`} />
              </div>
            </div>
            <button type="submit" disabled={addingSlab} className="w-full py-3 rounded-xl bg-gradient-to-r from-[#0077E6] to-[#28C2FF] text-white font-black text-xs uppercase tracking-widest hover:brightness-105 disabled:opacity-60">
              {addingSlab ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-plus mr-1.5" />Add Slab Rule</>}
            </button>
          </form>
        </div>
      )}

      {/* ═══════════════ TAB 3: REFERRAL & LIMITS ═══════════════ */}
      {activeSettingsTab === 'referral' && (
        <form onSubmit={handleSave} className="space-y-4">
          <div className={`border rounded-2xl p-5 space-y-4 ${card}`}>
            <div>
              <h3 className={`text-sm font-black uppercase tracking-wide ${text1}`}>Multi-Level Referral Commissions</h3>
              <p className={`text-[11px] ${text2}`}>Percentage rewards earned by sponsors when downline users complete orders.</p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className={`border rounded-xl p-4 ${subCard}`}>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 text-[#28C2FF]`}>Level 1 (Direct %)</label>
                <input type="number" step="0.1" value={level1} onChange={e => setLevel1(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-black ${inp}`} />
              </div>
              <div className={`border rounded-xl p-4 ${subCard}`}>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 text-[#1FD18A]`}>Level 2 (%)</label>
                <input type="number" step="0.1" value={level2} onChange={e => setLevel2(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-black ${inp}`} />
              </div>
              <div className={`border rounded-xl p-4 ${subCard}`}>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 text-amber-400`}>Level 3 (%)</label>
                <input type="number" step="0.1" value={level3} onChange={e => setLevel3(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-black ${inp}`} />
              </div>
            </div>
          </div>

          <div className={`border rounded-2xl p-5 space-y-4 ${card}`}>
            <h3 className={`text-sm font-black uppercase tracking-wide ${text1}`}>Plan Display Bounds &amp; Support</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Minimum Plan Amount (₹)</label>
                <input type="number" value={minPlanAmount} onChange={e => setMinPlanAmount(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-bold ${inp}`} />
              </div>
              <div>
                <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Maximum Plan Amount (₹)</label>
                <input type="number" value={maxPlanAmount} onChange={e => setMaxPlanAmount(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-bold ${inp}`} />
              </div>
            </div>
            <div>
              <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Telegram Support Link</label>
              <input type="text" placeholder="@1XPay or https://t.me/1XPay" value={telegramLink} onChange={e => setTelegramLink(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-xs font-semibold ${inp}`} />
            </div>
          </div>

          <button type="submit" disabled={submitting}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-[#1AC276] to-[#129E5E] hover:brightness-105 text-white font-black text-xs uppercase tracking-widest shadow-lg shadow-[#17B877]/25 disabled:opacity-60">
            {submitting ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-save mr-1.5" />Save Referral &amp; Limits</>}
          </button>
        </form>
      )}

      {/* ═══════════════ TAB 4: AUTO ROTATION ═══════════════ */}
      {activeSettingsTab === 'rotation' && (
        <div className={`border rounded-2xl p-5 space-y-4 ${card}`}>
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h3 className={`text-sm font-black uppercase tracking-wide ${text1}`}>Auto Plan Rotation</h3>
              <p className={`text-[11px] ${text2}`}>Automatically refreshes displayed deposit plans to keep the platform active.</p>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <span className={`text-[10px] font-black uppercase tracking-wider ${rotationEnabled ? 'text-[#1FD18A]' : text2}`}>
                {rotationEnabled ? 'Enabled' : 'Disabled'}
              </span>
              <input type="checkbox" checked={rotationEnabled} onChange={e => setRotationEnabled(e.target.checked)} className="w-4 h-4 accent-[#17B877]" />
            </label>
          </div>

          {rotationMsg && <div className="p-3 rounded-xl bg-[#28C2FF]/15 border border-[#28C2FF]/30 text-[#28C2FF] text-xs font-semibold">{rotationMsg}</div>}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Interval (Minutes)</label>
              <input type="number" min="1" value={rotationInterval} onChange={e => setRotationInterval(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-bold ${inp}`} />
            </div>
            <div>
              <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Min Plans</label>
              <input type="number" min="1" value={rotationMin} onChange={e => setRotationMin(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-bold ${inp}`} />
            </div>
            <div>
              <label className={`block text-[10px] font-black uppercase tracking-wider mb-1.5 ${text2}`}>Max Plans</label>
              <input type="number" min="1" value={rotationMax} onChange={e => setRotationMax(e.target.value)} className={`w-full border rounded-xl px-3.5 py-2.5 text-sm font-bold ${inp}`} />
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 pt-1">
            <button type="button" onClick={handleSaveRotation} disabled={rotationSaving}
              className="flex-1 py-3 rounded-xl bg-gradient-to-r from-[#0077E6] to-[#28C2FF] text-white font-black text-xs uppercase tracking-widest disabled:opacity-60">
              {rotationSaving ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-save mr-1.5" />Save Rotation Config</>}
            </button>
            <button type="button" onClick={handleTriggerRotation} disabled={triggering}
              className={`sm:w-52 py-3 rounded-xl border font-black text-xs uppercase tracking-widest ${subCard} ${text1} hover:border-[#28C2FF]/40 disabled:opacity-60`}>
              {triggering ? <i className="fas fa-spinner fa-spin" /> : <><i className="fas fa-sync-alt mr-1.5" />Trigger Now</>}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
