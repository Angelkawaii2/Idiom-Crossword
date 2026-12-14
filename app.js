// 成语打江山 - 核心交互、飞字动画、舒缓BGM、云端免登录同步与详尽游玩数据采集

(function () {
  'use strict';

  const STORAGE_KEY = 'chengyu_dajiangshan_v3';
  const PENDING_TELEMETRY_KEY = 'cy_pending_telemetry_v1';
  const ARCHIVE_TELEMETRY_KEY = 'cy_archive_telemetry_v1';
  const COOKIE_PID = 'cy_pid';
  const APP_VERSION = '1.1.0';
  const APP_BUILD = '20261215';

  const DEFAULT_SAVE = {
    difficulty: 'medium', // 默认标准模式
    levelByDiff: { easy: 1, medium: 1, hard: 1 },
    clearedCount: 0,
    solvedIdiomsCount: 0,
    soundOn: true,
    bgmOn: true, // 默认开启舒缓背景音乐
    largeFont: false,
    candScale: 100, // 候选字号无级调节比例（75-135，默认 100 折中尺寸）
    flyDurationMs: 500, // 默认更舒缓的飞字速度（可自定义 0-5000ms）
    helpFillCount: 1,
    helpCooldownSec: 30,
    extraDistractors: 0, // 多余干扰字数量，默认 0
    worldSeed: 202601,
    serverUrl: '', // 留空则使用当前页面域名；APK 内由 assets/server_url.txt 或高级设置配置
    inProgress: null, // 实时保存本局已填进度
    updatedAt: 0
  };

  function hasAndroidBridge() {
    return typeof window.AndroidBridge !== 'undefined' && window.AndroidBridge !== null;
  }

  function getApiBase() {
    let url = (saveData && saveData.serverUrl) ? String(saveData.serverUrl).trim() : '';
    if (!url && hasAndroidBridge() && typeof window.AndroidBridge.getServerUrl === 'function') {
      try { url = String(window.AndroidBridge.getServerUrl() || '').trim(); } catch (_) {}
    }
    if (url) return url.replace(/\/+$/, '');
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      if (location.hostname === 'chengyu.app') return '';
      return location.origin;
    }
    return '';
  }

  // ==================== 免登录本地+Cookie+云端玩家标识 ====================
  function generateShortCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 6; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  }

  function readCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function writeCookie(name, val) {
    try {
      document.cookie = `${name}=${encodeURIComponent(val)}; max-age=315360000; path=/; SameSite=Lax`;
    } catch (_) {}
  }

  function resolvePlayerId() {
    let pid = '';
    try { pid = localStorage.getItem('cy_player_id') || ''; } catch (_) {}
    if (!pid) pid = readCookie(COOKIE_PID);
    if (!pid) pid = generateShortCode();
    pid = pid.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || generateShortCode();
    try { localStorage.setItem('cy_player_id', pid); } catch (_) {}
    writeCookie(COOKIE_PID, pid);
    return pid;
  }

  let playerId = resolvePlayerId();
  let saveData = loadSave();

  let puzzle = null;
  let cellState = {};
  let candUsed = new Set();
  let solvedIdiomIds = new Set();
  let activeKey = null;
  let activeIdiomId = null;
  let isAnimating = false;
  let toastTimer = null;

  // 帮助冷却
  let helpCooldownEnd = 0;
  let cooldownInterval = null;

  // Web Audio & 舒缓古筝风 BGM
  let audioCtx = null;
  let bgmTimer = null;
  let bgmStep = 0;
  let bgmGainNode = null;
  let audioUnlocked = false;

  // ==================== 游玩 Session & 详尽埋点采集 ====================
  const sessionId = 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const sessionStartTs = Date.now();
  let levelStartTs = Date.now();
  let lastActionTs = Date.now();
  let levelInputCount = 0;
  let levelWrongCount = 0;
  let levelHelpCount = 0;
  let pendingTelemetry = loadJsonArray(PENDING_TELEMETRY_KEY);
  let archiveTelemetry = loadJsonArray(ARCHIVE_TELEMETRY_KEY);
  let isFlushingTelemetry = false;
  let syncTimer = null;

  function loadJsonArray(key) {
    try {
      const raw = localStorage.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function saveTelemetryStorage() {
    try {
      if (pendingTelemetry.length > 3000) pendingTelemetry = pendingTelemetry.slice(-3000);
      if (archiveTelemetry.length > 3000) archiveTelemetry = archiveTelemetry.slice(-3000);
      localStorage.setItem(PENDING_TELEMETRY_KEY, JSON.stringify(pendingTelemetry));
      localStorage.setItem(ARCHIVE_TELEMETRY_KEY, JSON.stringify(archiveTelemetry));
    } catch (_) {}
    updateTelemetryStatusUI();
  }

  function updateTelemetryStatusUI() {
    if (els && els.telemetryStatusText) {
      els.telemetryStatusText.textContent = `本地遥测缓存：${archiveTelemetry.length} 条（待上传 ${pendingTelemetry.length} 条）`;
    }
  }

  function trackEvent(type, payload) {
    const ev = {
      type,
      sessionId,
      playerId,
      ts: Date.now(),
      ...payload
    };
    pendingTelemetry.push(ev);
    archiveTelemetry.push(ev);
    saveTelemetryStorage();

    if (pendingTelemetry.length >= 10) {
      flushEvents(false);
    }
  }

  // 全界面点击遥测：无论点击位置是否触发响应，均记录坐标与目标元素，便于后续热力图与误触分析
  function bindGlobalTapTelemetry() {
    document.addEventListener('pointerdown', e => {
      const target = e.target;
      const el = target && target.nodeType === 1 ? target : (target && target.parentElement);
      const ctrl = el ? el.closest('button, input, a, .grid-cell, .cand-tile, .diff-card, .modal-card, .board-frame, .top-bar, .tools-bar, .candidates-section') : null;
      const ref = ctrl || el;
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const x = Math.round(e.clientX || 0);
      const y = Math.round(e.clientY || 0);

      let interactive = false;
      if (ref) {
        const tag = ref.tagName;
        if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'A') {
          interactive = !ref.disabled && !ref.classList.contains('cand-used') && !ref.classList.contains('cell-void') && !ref.classList.contains('cell-fixed');
        }
      }

      trackEvent('ui_tap', {
        x,
        y,
        rx: Number((x / vw).toFixed(3)),
        ry: Number((y / vh).toFixed(3)),
        vw,
        vh,
        tag: ref ? ref.tagName : '',
        id: ref && ref.id ? ref.id : '',
        cls: ref && typeof ref.className === 'string' ? ref.className.trim().slice(0, 60) : '',
        cellKey: ref && ref.dataset && ref.dataset.key ? ref.dataset.key : '',
        candId: ref && ref.dataset && ref.dataset.candId ? ref.dataset.candId : '',
        text: ref && ref.textContent ? ref.textContent.trim().replace(/\s+/g, ' ').slice(0, 16) : '',
        interactive,
        level: puzzle ? puzzle.level : 0,
        difficulty: saveData.difficulty
      });
    }, { capture: true, passive: true });
  }

  function flushEvents(useBeacon) {
    const apiBase = getApiBase();
    if (!apiBase || pendingTelemetry.length === 0 || isFlushingTelemetry) return;

    const batch = pendingTelemetry.slice(0, 60);
    const body = JSON.stringify({ playerId, sessionId, events: batch });
    const endpoint = `${apiBase}/api/events`;

    if (useBeacon && navigator.sendBeacon) {
      try {
        const ok = navigator.sendBeacon(endpoint, new Blob([body], { type: 'application/json' }));
        if (ok) {
          pendingTelemetry.splice(0, batch.length);
          saveTelemetryStorage();
        }
        return;
      } catch (_) {}
    }

    isFlushingTelemetry = true;
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true
    })
      .then(resp => {
        if (resp && resp.ok) {
          pendingTelemetry.splice(0, batch.length);
          saveTelemetryStorage();
        }
      })
      .catch(() => {
        // 无法连接后端时自动保留在 pendingTelemetry 中，下次联网补传
      })
      .finally(() => {
        isFlushingTelemetry = false;
      });
  }

  function exportTelemetryData() {
    const exportObj = {
      exportedAt: new Date().toISOString(),
      appVersion: APP_VERSION,
      appBuild: APP_BUILD,
      playerId,
      serverUrl: getApiBase(),
      pendingCount: pendingTelemetry.length,
      totalArchivedCount: archiveTelemetry.length,
      saveData,
      events: archiveTelemetry
    };
    const jsonStr = JSON.stringify(exportObj, null, 2);
    const filename = `chengyu-telemetry-${playerId}-${new Date().toISOString().slice(0, 10)}.json`;

    if (hasAndroidBridge() && typeof window.AndroidBridge.exportTelemetry === 'function') {
      try {
        window.AndroidBridge.exportTelemetry(filename, jsonStr);
        return;
      } catch (_) {}
    }

    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(`已导出 ${archiveTelemetry.length} 条遥测记录`, 'success', 2000);
  }

  // 每 6 秒定时上报 + 心跳
  setInterval(() => flushEvents(false), 6000);
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      trackEvent('session_heartbeat', {
        activeDurationMs: Date.now() - sessionStartTs,
        level: puzzle ? puzzle.level : 1,
        difficulty: saveData.difficulty
      });
    }
  }, 30000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      trackEvent('session_end', {
        activeDurationMs: Date.now() - sessionStartTs,
        level: puzzle ? puzzle.level : 1,
        difficulty: saveData.difficulty
      });
      flushEvents(true);
      syncToCloud(true);
    }
  });

  window.addEventListener('pagehide', () => {
    trackEvent('session_end', {
      activeDurationMs: Date.now() - sessionStartTs,
      level: puzzle ? puzzle.level : 1,
      difficulty: saveData.difficulty
    });
    flushEvents(true);
    syncToCloud(true);
  });

  // ==================== 云端存档同步 ====================
  function setSyncBadge(text) {
    if (els.cloudSyncStatus) els.cloudSyncStatus.textContent = text;
  }

  function syncToCloud(useBeacon) {
    const apiBase = getApiBase();
    if (!apiBase) return;
    saveData.updatedAt = Date.now();
    const payload = JSON.stringify({
      playerId,
      saveData,
      meta: {
        ua: navigator.userAgent,
        viewport: `${window.innerWidth}x${window.innerHeight}`
      }
    });
    const endpoint = `${apiBase}/api/sync`;

    if (useBeacon && navigator.sendBeacon) {
      try {
        navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }));
        return;
      } catch (_) {}
    }

    setSyncBadge('同步中...');
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true
    })
      .then(r => (r.ok ? setSyncBadge('云端已备份') : setSyncBadge('本地已存')))
      .catch(() => setSyncBadge('离线本地存'));
  }

  function scheduleCloudSync() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => syncToCloud(false), 800);
  }

  async function restoreFromCloud(targetPid, forceOverwrite) {
    const apiBase = getApiBase();
    if (!apiBase) return false;
    try {
      const resp = await fetch(`${apiBase}/api/player/${encodeURIComponent(targetPid)}`);
      if (!resp.ok) return false;
      const json = await resp.json();
      if (!json || !json.found || !json.saveData) return false;

      const remote = json.saveData;
      const shouldAdopt = forceOverwrite ||
        (Number(remote.clearedCount || 0) > Number(saveData.clearedCount || 0)) ||
        (Number(remote.updatedAt || 0) > Number(saveData.updatedAt || 0) && saveData.clearedCount === 0);

      if (shouldAdopt) {
        const keepServerUrl = saveData.serverUrl;
        saveData = {
          ...DEFAULT_SAVE,
          ...remote,
          serverUrl: keepServerUrl || remote.serverUrl || '',
          levelByDiff: { ...DEFAULT_SAVE.levelByDiff, ...(remote.levelByDiff || {}) }
        };
        persistLocalOnly();
        setSyncBadge('已从云端恢复');
        return true;
      }
      setSyncBadge('云端已备份');
      return false;
    } catch (_) {
      setSyncBadge('离线本地存');
      return false;
    }
  }

  // ==================== DOM 引用 ====================
  const els = {
    levelTitle: document.getElementById('level-title'),
    levelProgressText: document.getElementById('level-progress-text'),
    diffLabel: document.getElementById('diff-label'),
    soundIcon: document.getElementById('sound-icon'),
    boardFrame: document.getElementById('board-frame'),
    boardToast: document.getElementById('board-toast'),
    gridContainer: document.getElementById('grid-container'),
    candidatesGrid: document.getElementById('candidates-grid'),

    btnHome: document.getElementById('btn-home'),
    homeIconSvg: document.getElementById('home-icon-svg'),
    homeGearIcon: document.getElementById('home-gear-icon'),
    btnDiff: document.getElementById('btn-diff'),
    btnSettings: document.getElementById('btn-settings'),
    btnRestart: document.getElementById('btn-restart'),
    btnExplain: document.getElementById('btn-explain'),
    btnHelp: document.getElementById('btn-help'),
    helpLabel: document.getElementById('help-label'),
    btnInlineNext: document.getElementById('btn-inline-next'),

    modalExplain: document.getElementById('modal-explain'),
    explainList: document.getElementById('explain-list'),
    modalMenu: document.getElementById('modal-menu'),
    modalWin: document.getElementById('modal-win'),
    winTitle: document.getElementById('win-modal-title'),
    winSubtitle: document.getElementById('win-subtitle'),
    winIdiomList: document.getElementById('win-idiom-list'),
    btnNextLevel: document.getElementById('btn-next-level'),

    statCleared: document.getElementById('stat-cleared'),
    statIdioms: document.getElementById('stat-idioms'),
    statPool: document.getElementById('stat-pool'),
    diffCards: document.querySelectorAll('.diff-card'),
    btnPrevLevel: document.getElementById('btn-prev-level'),
    inputJumpLevel: document.getElementById('input-jump-level'),
    btnGoLevel: document.getElementById('btn-go-level'),
    btnSoundToggle: document.getElementById('btn-sound-toggle'),
    btnBgmToggle: document.getElementById('btn-bgm-toggle'),
    btnFontToggle: document.getElementById('btn-font-toggle'),
    rangeCandScale: document.getElementById('range-cand-scale'),
    candScaleVal: document.getElementById('cand-scale-val'),
    btnInstallPwa: document.getElementById('btn-install-pwa'),
    modalInstallGuide: document.getElementById('modal-install-guide'),
    installGuideBody: document.getElementById('install-guide-body'),
    appVersionFooter: document.getElementById('app-version-footer'),

    cloudPlayerCode: document.getElementById('cloud-player-code'),
    cloudSyncStatus: document.getElementById('cloud-sync-status'),
    inputRestoreCode: document.getElementById('input-restore-code'),
    btnRestoreCode: document.getElementById('btn-restore-code'),

    btnAdvToggle: document.getElementById('btn-adv-toggle'),
    advArrow: document.getElementById('adv-arrow'),
    advPanel: document.getElementById('adv-panel'),
    segDistractors: document.getElementById('seg-distractors'),
    segFlySpeed: document.getElementById('seg-fly-speed'),
    inputFlyMs: document.getElementById('input-fly-ms'),
    segHelpCount: document.getElementById('seg-help-count'),
    segHelpCd: document.getElementById('seg-help-cd'),
    inputWorldSeed: document.getElementById('input-world-seed'),
    btnApplySeed: document.getElementById('btn-apply-seed'),
    btnRandSeed: document.getElementById('btn-rand-seed'),
    inputServerUrl: document.getElementById('input-server-url'),
    btnSaveServer: document.getElementById('btn-save-server'),
    btnCheckUpdate: document.getElementById('btn-check-update'),
    btnExportTelemetry: document.getElementById('btn-export-telemetry'),
    telemetryStatusText: document.getElementById('telemetry-status-text'),
    btnDownloadCert: document.getElementById('btn-download-cert'),
    btnDownloadApk: document.getElementById('btn-download-apk'),
    btnOpenHttps: document.getElementById('btn-open-https')
  };

  function loadSave() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_SAVE));
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_SAVE,
        ...parsed,
        levelByDiff: { ...DEFAULT_SAVE.levelByDiff, ...(parsed.levelByDiff || {}) }
      };
    } catch (_) {
      return JSON.parse(JSON.stringify(DEFAULT_SAVE));
    }
  }

  function persistLocalOnly() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saveData));
      localStorage.setItem('cy_player_id', playerId);
      writeCookie(COOKIE_PID, playerId);
    } catch (_) {}
  }

  function persistSave() {
    saveData.updatedAt = Date.now();
    persistLocalOnly();
    scheduleCloudSync();
  }

  // ==================== 音效与舒缓五声音阶 BGM ====================
  function getAudioContext() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function unlockAudioAndMaybeStartBgm() {
    if (audioUnlocked) return;
    audioUnlocked = true;
    getAudioContext();
    if (saveData.bgmOn && !bgmTimer) {
      startBgm();
    }
  }

  function playTone(freq, duration, type, gainVal, delay) {
    if (!saveData.soundOn) return;
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime + (delay || 0);
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(gainVal || 0.11, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.03);
  }

  function sfxTap() { playTone(500, 0.065, 'triangle', 0.08, 0); }
  function sfxCorrect() {
    playTone(523.25, 0.15, 'sine', 0.12, 0);
    playTone(659.25, 0.17, 'sine', 0.12, 0.08);
    playTone(783.99, 0.24, 'sine', 0.13, 0.16);
  }
  function sfxError() {
    playTone(230, 0.16, 'triangle', 0.09, 0);
    playTone(188, 0.2, 'triangle', 0.09, 0.11);
  }
  function sfxWin() {
    [523.25, 587.33, 659.25, 783.99, 1046.5].forEach((n, i) => playTone(n, 0.26, 'sine', 0.12, i * 0.09));
  }

  const BGM_MELODY = [
    [329.63, 130.81, 1],
    [392.00, 0, 1],
    [440.00, 0, 1.5],
    [392.00, 0, 0.5],
    [329.63, 196.00, 1],
    [293.66, 0, 1],
    [261.63, 0, 2],
    [293.66, 146.83, 1],
    [329.63, 0, 1],
    [392.00, 0, 1.5],
    [440.00, 0, 0.5],
    [523.25, 164.81, 1],
    [440.00, 0, 1],
    [392.00, 0, 2],
    [440.00, 110.00, 1],
    [392.00, 0, 1],
    [329.63, 0, 1],
    [293.66, 0, 1],
    [329.63, 130.81, 1.5],
    [261.63, 0, 0.5],
    [261.63, 0, 2]
  ];

  function playBgmPluck(freq, duration, vol) {
    const ctx = getAudioContext();
    if (!ctx || !bgmGainNode) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1150, now);
    filter.frequency.exponentialRampToValueAtTime(420, now + duration);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(vol, now + 0.03);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(filter);
    filter.connect(env);
    env.connect(bgmGainNode);

    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  function scheduleNextBgmNote() {
    if (!saveData.bgmOn) return;
    const item = BGM_MELODY[bgmStep % BGM_MELODY.length];
    bgmStep++;
    const [mel, bass, beats] = item;
    const beatMs = 780;

    if (mel > 0) playBgmPluck(mel, (beats * beatMs) / 1000 * 1.45, 0.22);
    if (bass > 0) playBgmPluck(bass, 2.4, 0.13);

    bgmTimer = setTimeout(scheduleNextBgmNote, beats * beatMs);
  }

  function startBgm() {
    stopBgm();
    if (!saveData.bgmOn) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    bgmGainNode = ctx.createGain();
    bgmGainNode.gain.setValueAtTime(0.001, ctx.currentTime);
    bgmGainNode.gain.linearRampToValueAtTime(0.26, ctx.currentTime + 0.6);
    bgmGainNode.connect(ctx.destination);

    scheduleNextBgmNote();
  }

  function stopBgm() {
    if (bgmTimer) {
      clearTimeout(bgmTimer);
      bgmTimer = null;
    }
    if (bgmGainNode && audioCtx) {
      try {
        const now = audioCtx.currentTime;
        bgmGainNode.gain.cancelScheduledValues(now);
        bgmGainNode.gain.setValueAtTime(bgmGainNode.gain.value, now);
        bgmGainNode.gain.linearRampToValueAtTime(0.0001, now + 0.25);
      } catch (_) {}
      const oldNode = bgmGainNode;
      bgmGainNode = null;
      setTimeout(() => { try { oldNode.disconnect(); } catch (_) {} }, 300);
    }
  }

  // ==================== 提示与帮助冷却 ====================
  function showToast(msg, variant, ms) {
    if (toastTimer) clearTimeout(toastTimer);
    els.boardToast.textContent = msg;
    els.boardToast.className = 'board-toast show' + (variant ? ' toast-' + variant : '');
    toastTimer = setTimeout(() => {
      els.boardToast.classList.remove('show');
    }, ms || 2200);
  }

  function getHelpRemainingSec() {
    const diff = helpCooldownEnd - Date.now();
    return diff > 0 ? Math.ceil(diff / 1000) : 0;
  }

  function startHelpCooldown() {
    const sec = Number(saveData.helpCooldownSec) || 0;
    if (sec <= 0) {
      helpCooldownEnd = 0;
      updateHelpButtonUI();
      return;
    }
    helpCooldownEnd = Date.now() + sec * 1000;
    updateHelpButtonUI();
    if (!cooldownInterval) {
      cooldownInterval = setInterval(() => {
        updateHelpButtonUI();
        if (getHelpRemainingSec() <= 0) {
          clearInterval(cooldownInterval);
          cooldownInterval = null;
        }
      }, 250);
    }
  }

  function updateHelpButtonUI() {
    const rem = getHelpRemainingSec();
    if (rem > 0) {
      els.btnHelp.classList.add('is-cooldown');
      els.btnHelp.disabled = true;
      els.helpLabel.textContent = `${rem}秒`;
    } else {
      els.btnHelp.classList.remove('is-cooldown');
      els.btnHelp.disabled = false;
      els.helpLabel.textContent = '帮助';
    }
  }

  // ==================== 飞字动画 ====================
  function animateTileFly(fromEl, toEl, char, onComplete) {
    const duration = Math.max(0, Math.min(5000, Number(saveData.flyDurationMs) || 0));
    if (duration <= 0 || !fromEl || !toEl) {
      onComplete();
      return;
    }

    const fromRect = fromEl.getBoundingClientRect();
    const toRect = toEl.getBoundingClientRect();

    const flyer = document.createElement('div');
    flyer.className = 'flying-tile';
    flyer.textContent = char;
    flyer.style.left = fromRect.left + 'px';
    flyer.style.top = fromRect.top + 'px';
    flyer.style.width = fromRect.width + 'px';
    flyer.style.height = fromRect.height + 'px';
    flyer.style.fontSize = Math.round(fromRect.width * 0.54) + 'px';

    document.body.appendChild(flyer);

    const dx = toRect.left - fromRect.left;
    const dy = toRect.top - fromRect.top;
    const targetFont = Math.round(toRect.width * 0.58);

    flyer.getBoundingClientRect();

    flyer.style.transition = `transform ${duration}ms cubic-bezier(0.22, 0.85, 0.36, 1), width ${duration}ms ease, height ${duration}ms ease, font-size ${duration}ms ease`;
    flyer.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    flyer.style.width = toRect.width + 'px';
    flyer.style.height = toRect.height + 'px';
    flyer.style.fontSize = targetFont + 'px';

    isAnimating = true;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      flyer.remove();
      isAnimating = false;
      onComplete();
    };

    flyer.addEventListener('transitionend', finish, { once: true });
    setTimeout(finish, duration + 80);
  }

  // ==================== 关卡与渲染 ====================
  function getCurrentLevel() {
    return saveData.levelByDiff[saveData.difficulty] || 1;
  }

  // 实时快照并保存本局填字进度
  function saveCurrentBoardProgress() {
    if (!puzzle) return;
    if (solvedIdiomIds.size === puzzle.idioms.length) {
      saveData.inProgress = null;
    } else {
      const placements = {};
      for (const cell of puzzle.cells) {
        const st = cellState[cell.key];
        if (!st.fixed && st.candId) {
          placements[cell.key] = st.candId;
        }
      }
      saveData.inProgress = {
        level: puzzle.level,
        difficulty: puzzle.difficulty,
        worldSeed: saveData.worldSeed,
        extraDistractors: Number(saveData.extraDistractors) || 0,
        placements
      };
    }
    persistSave();
  }

  function startLevel(levelNumber, difficulty, opts) {
    const options = opts || {};
    if (difficulty) saveData.difficulty = difficulty;
    const lv = Math.max(1, Math.floor(levelNumber || getCurrentLevel()));
    saveData.levelByDiff[saveData.difficulty] = lv;
    if (options.clearProgress) {
      saveData.inProgress = null;
    }
    persistSave();

    isAnimating = false;
    const extraDist = Number(saveData.extraDistractors) || 0;
    puzzle = window.LevelGenerator.generateLevel(lv, saveData.difficulty, saveData.worldSeed, extraDist);
    cellState = {};
    candUsed = new Set();
    solvedIdiomIds = new Set();
    activeKey = null;

    setWinToolsMode(false);

    levelStartTs = Date.now();
    lastActionTs = levelStartTs;
    levelInputCount = 0;
    levelWrongCount = 0;
    levelHelpCount = 0;

    for (const cell of puzzle.cells) {
      cellState[cell.key] = {
        char: cell.fixed ? cell.target : null,
        candId: null,
        fixed: cell.fixed,
        locked: false,
        error: false
      };
    }

    // 尝试恢复本局实时进度
    const ip = saveData.inProgress;
    if (
      !options.clearProgress &&
      ip &&
      ip.level === puzzle.level &&
      ip.difficulty === puzzle.difficulty &&
      ip.worldSeed === saveData.worldSeed &&
      (Number(ip.extraDistractors) || 0) === extraDist &&
      ip.placements
    ) {
      const candMap = new Map(puzzle.candidates.map(c => [c.id, c]));
      for (const [k, cid] of Object.entries(ip.placements)) {
        const st = cellState[k];
        const cand = candMap.get(cid);
        if (st && !st.fixed && cand && !candUsed.has(cid)) {
          st.char = cand.char;
          st.candId = cid;
          candUsed.add(cid);
        }
      }
      // 重建已完成的绿色成语与红字错格状态
      for (const im of puzzle.idioms) {
        const allFilled = im.cellKeys.every(k => cellState[k].char !== null);
        if (allFilled && im.cellKeys.every(k => cellState[k].char === puzzle.cellMap[k].target)) {
          solvedIdiomIds.add(im.id);
          for (const k of im.cellKeys) cellState[k].locked = true;
        }
      }
      recomputeErrors();
    }

    const firstTarget = puzzle.cells.find(c => {
      const st = cellState[c.key];
      return !st.fixed && !st.locked && (st.error || st.char === null);
    }) || puzzle.cells.find(c => !cellState[c.key].fixed && !cellState[c.key].locked);

    activeKey = firstTarget ? firstTarget.key : null;
    activeIdiomId = firstTarget ? pickPreferredIdiomForCell(firstTarget.key, null) : null;

    if (solvedIdiomIds.size === puzzle.idioms.length) {
      setWinToolsMode(true);
    }

    trackEvent('level_start', {
      level: puzzle.level,
      difficulty: puzzle.difficulty,
      worldSeed: saveData.worldSeed,
      idioms: puzzle.idioms.map(i => i.word),
      blankCount: puzzle.cells.filter(c => !c.fixed).length
    });

    updateHeaderUI();
    updateHelpButtonUI();
    renderBoard();
    renderCandidates();
    layoutGrid();
  }

  function updateHeaderUI() {
    const cfg = window.LevelGenerator.DIFFICULTY_CONFIG[saveData.difficulty];
    els.levelTitle.textContent = `第 ${puzzle.level} 关`;
    els.levelProgressText.textContent = `已完成 ${solvedIdiomIds.size} / ${puzzle.idioms.length} 个成语`;
    els.diffLabel.textContent = cfg.name;
    document.body.classList.toggle('large-font', !!saveData.largeFont);
  }

  // 动态适配待选字区 + 棋盘区：
  // 1. 兼容 Android 10 WebView（不依赖 dvh），确保整页绝不超出视窗且待选字永不滚动
  // 2. 先估算棋盘按宽度实际所需高度（如 4x8 横向宽棋盘实际只需 ~200px 高），将多余的纵向空间充分让给底部候选区，
  //    使候选区字块尽可能大、易点中，不再被棋盘空白白白占掉
  function layoutCandidates(naturalBoardH) {
    if (!puzzle || !els.candidatesGrid) return;
    const count = puzzle.candidates.length;
    if (count === 0) return;

    const shell = document.querySelector('.app-shell');
    const topBar = document.querySelector('.top-bar');
    const toolsBar = document.querySelector('.tools-bar');
    const candSection = els.candidatesGrid.parentElement;
    const shellH = (shell && shell.clientHeight > 200) ? shell.clientHeight : window.innerHeight;
    // 必须测量父容器 .candidates-section 的完整可用宽度，避免被上一关锁定后的 candidatesGrid.style.width 越测越窄！
    const availW = ((candSection && candSection.clientWidth > 100) ? candSection.clientWidth : (Math.min(window.innerWidth, 500) - 20)) - 4;
    const usedChromeH = (topBar ? topBar.offsetHeight : 54) + (toolsBar ? toolsBar.offsetHeight : 56) + 22;

    const scale = Math.max(75, Math.min(135, Number(saveData.candScale) || 100)) / 100;
    // 棋盘只保留刚好放下格子的紧致高度，把剩余全部高度尽可能让给底部候选区
    const boardNeededH = (typeof naturalBoardH === 'number' && naturalBoardH > 0)
      ? Math.max(145, Math.min(shellH * 0.50, naturalBoardH))
      : Math.max(170, Math.min(shellH * 0.45, puzzle.rows * 46 + 20));
    const maxCandH = Math.max(100, shellH - usedChromeH - boardNeededH);

    // 根据剩余空间尽可能放大候选字块（默认上限 78px，超大字 86px，乘以用户无级滑块比例）
    const baseMax = saveData.largeFont ? 86 : 78;
    const maxTile = Math.max(48, Math.min(94, Math.round(baseMax * scale)));

    // 枚举列数 cols ∈ [2..7]，严禁出现“最后一行只多出 1 个字”的突兀孤行（count % cols === 1），
    // 在满足视窗高度的前提下，优先选单格更大、且尽量排成整齐矩形（count % cols === 0）或末行饱满的列数。
    let best = null;
    const minCols = count <= 3 ? count : 3;
    const maxCols = Math.min(count, 7);

    for (let cols = minCols; cols <= maxCols; cols++) {
      const rows = Math.ceil(count / cols);
      const lastRow = count % cols || cols;
      const isOrphan = rows > 1 && lastRow === 1;

      const gap = cols >= 6 ? 6 : 8;
      const widthFit = Math.floor((availW - (cols - 1) * gap) / cols);
      const heightFit = Math.floor((maxCandH - 12 - (rows - 1) * gap) / rows);
      const size = Math.min(maxTile, widthFit, heightFit);
      if (size < 40) continue;

      const isRect = lastRow === cols;
      // 孤行重罚 -500；整齐矩形加分 +14；末行越饱满越好；在此基础上尽量让字块大
      const score =
        size * 2.2 +
        (isOrphan ? -500 : 0) +
        (isRect ? 14 : 0) +
        (lastRow / cols) * 8 -
        (rows > 4 ? (rows - 4) * 18 : 0);

      if (!best || score > best.score) {
        best = { cols, rows, size, gap, score };
      }
    }

    // 极端窄屏兜底
    if (!best) {
      const cols = Math.min(count, 5);
      const gap = 6;
      const size = Math.max(38, Math.floor((availW - (cols - 1) * gap) / cols));
      best = { cols, rows: Math.ceil(count / cols), size, gap };
    }

    const { cols, size, gap } = best;
    const exactWidth = cols * size + (cols - 1) * gap;
    const font = Math.max(24, Math.round(size * 0.60));

    els.candidatesGrid.style.boxSizing = 'content-box';
    els.candidatesGrid.style.width = exactWidth + 'px';
    els.candidatesGrid.style.maxWidth = '100%';
    els.candidatesGrid.style.margin = '0 auto';
    els.candidatesGrid.style.padding = '2px 0 4px 0';
    els.candidatesGrid.style.setProperty('--cand-size', size + 'px');
    els.candidatesGrid.style.setProperty('--cand-font', font + 'px');
    els.candidatesGrid.style.setProperty('--cand-gap', gap + 'px');
  }

  function layoutGrid() {
    if (!puzzle) return;

    // 先按可用宽度估算棋盘的自然高度（仅保留 20px 紧致内边距），把多余纵向空间第一时间让给底部候选区
    const estBoardW = Math.max(240, (els.boardFrame.clientWidth || Math.min(window.innerWidth, 500) - 20) - 14);
    const estGap = Math.max(puzzle.rows, puzzle.cols) >= 7 ? 3 : 5;
    const widthLimitedCell = Math.max(36, Math.min(76, Math.floor((estBoardW - estGap * (puzzle.cols - 1)) / puzzle.cols)));
    const naturalBoardH = puzzle.rows * widthLimitedCell + (puzzle.rows - 1) * estGap + 20;

    layoutCandidates(naturalBoardH);

    const measureAndApply = () => {
      const topBar = document.querySelector('.top-bar');
      const toolsBar = document.querySelector('.tools-bar');
      const candSec = document.querySelector('.candidates-section');

      let frameW = els.boardFrame.clientWidth - 14;
      let frameH = els.boardFrame.clientHeight - 14;

      if (frameW <= 40) frameW = Math.min(window.innerWidth, 500) - 34;
      if (frameH <= 40) {
        const used = (topBar ? topBar.offsetHeight : 54) +
          (toolsBar ? toolsBar.offsetHeight : 56) +
          (candSec ? candSec.offsetHeight : 180) + 32;
        frameH = Math.max(150, window.innerHeight - used);
      }

      const gap = Math.max(puzzle.rows, puzzle.cols) >= 7 ? 3 : 5;
      const maxCellW = (frameW - gap * (puzzle.cols - 1)) / puzzle.cols;
      const maxCellH = (frameH - gap * (puzzle.rows - 1)) / puzzle.rows;
      const size = Math.max(36, Math.min(76, Math.floor(Math.min(maxCellW, maxCellH))));
      const cellFont = Math.max(22, Math.round(size * 0.62));

      els.gridContainer.style.setProperty('--cell-size', size + 'px');
      els.gridContainer.style.setProperty('--cell-font', cellFont + 'px');
      els.gridContainer.style.setProperty('--cell-gap', gap + 'px');
      els.gridContainer.style.gridTemplateColumns = `repeat(${puzzle.cols}, ${size}px)`;
      els.gridContainer.style.gridTemplateRows = `repeat(${puzzle.rows}, ${size}px)`;
    };

    measureAndApply();
    requestAnimationFrame(measureAndApply);
  }

  function findCellHoldingCandidate(candId) {
    for (const key of Object.keys(cellState)) {
      if (cellState[key].candId === candId) return key;
    }
    return null;
  }

  function renderBoard(popKeys) {
    els.gridContainer.innerHTML = '';
    const popSet = new Set(popKeys || []);

    for (let r = 0; r < puzzle.rows; r++) {
      for (let c = 0; c < puzzle.cols; c++) {
        const key = `${r},${c}`;
        const cell = puzzle.cellMap[key];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'grid-cell';

        if (!cell) {
          btn.classList.add('cell-void');
          btn.tabIndex = -1;
          btn.setAttribute('aria-hidden', 'true');
          els.gridContainer.appendChild(btn);
          continue;
        }

        const st = cellState[key];
        btn.dataset.key = key;
        btn.textContent = st.char || '';

        if (st.locked) {
          btn.classList.add('cell-correct');
          btn.setAttribute('aria-label', `${st.char}，已正确`);
        } else if (st.fixed) {
          btn.classList.add('cell-fixed');
          btn.setAttribute('aria-label', `${st.char}，固定字`);
        } else if (st.error) {
          btn.classList.add('cell-error');
          btn.setAttribute('aria-label', `${st.char}，填错待更换`);
        } else if (st.char) {
          btn.classList.add('cell-filled');
          btn.setAttribute('aria-label', `${st.char}，已填`);
        } else {
          btn.classList.add('cell-empty');
          btn.setAttribute('aria-label', '空格');
        }

        if (key === activeKey && !st.fixed && !st.locked) {
          btn.classList.add('cell-active');
        }
        if (popSet.has(key)) {
          btn.classList.add('anim-pop');
        }

        btn.addEventListener('click', () => onBoardCellClick(key));
        els.gridContainer.appendChild(btn);
      }
    }
  }

  function renderCandidates() {
    els.candidatesGrid.innerHTML = '';
    for (const cand of puzzle.candidates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cand-tile';

      if (candUsed.has(cand.id)) {
        const holdingKey = findCellHoldingCandidate(cand.id);
        const holdingState = holdingKey ? cellState[holdingKey] : null;
        if (holdingState && holdingState.error && !holdingState.locked) {
          btn.classList.add('cand-error-reusable');
          btn.setAttribute('aria-label', `待选字 ${cand.char}，可点选对调`);
        } else {
          btn.classList.add('cand-used');
          btn.setAttribute('aria-label', `待选字 ${cand.char}，已使用`);
        }
      } else {
        btn.setAttribute('aria-label', `待选字 ${cand.char}`);
      }

      btn.textContent = cand.char;
      btn.dataset.candId = cand.id;
      btn.addEventListener('click', () => onCandidateClick(cand, btn));
      els.candidatesGrid.appendChild(btn);
    }
  }

  // ==================== 核心填字与对调逻辑 ====================
  function openIdiomDetailForCell(key) {
    const cell = puzzle && puzzle.cellMap[key];
    if (!cell || !cell.idiomIds.length) return;
    const solvedIds = cell.idiomIds.filter(id => solvedIdiomIds.has(id));
    if (solvedIds.length === 0) return;

    sfxTap();
    renderExplainItems(els.explainList, true, solvedIds);
    openModal(els.modalExplain);
  }

  function onBoardCellClick(key) {
    if (isAnimating) return;
    const st = cellState[key];
    if (!st) return;

    // 点击已完成的绿色成语格子（尤其是通关后进入下一关之前），弹出该成语的拼音与详细解析
    if (st.locked) {
      openIdiomDetailForCell(key);
      return;
    }

    if (st.fixed) return;

    sfxTap();
    if (activeKey === key && st.char !== null) {
      removeCharFromCell(key);
      recomputeErrors();
      saveCurrentBoardProgress();
      renderBoard();
      renderCandidates();
      return;
    }

    activeKey = key;
    // 用户主动点击格子时，不盲目沿用旧的 activeIdiomId，而是重新按当前格最自然的词组打分（如点【】行【】素应选中“我行我素”）
    activeIdiomId = pickPreferredIdiomForCell(key, null);
    renderBoard();
  }

  function removeCharFromCell(key) {
    const st = cellState[key];
    if (!st || st.fixed || st.locked) return;
    if (st.candId) {
      candUsed.delete(st.candId);
      st.candId = null;
    }
    st.char = null;
    st.error = false;
  }

  function onCandidateClick(cand, candBtn) {
    if (isAnimating) return;

    if (!activeKey || !cellState[activeKey] || cellState[activeKey].fixed || cellState[activeKey].locked) {
      activeKey = findNextCursor(null);
      if (!activeKey) return;
    }

    const targetKey = activeKey;
    let sourceErrorKey = null;

    if (candUsed.has(cand.id)) {
      const holdingKey = findCellHoldingCandidate(cand.id);
      const holdingState = holdingKey ? cellState[holdingKey] : null;
      if (!holdingState || !holdingState.error || holdingState.locked) {
        return;
      }
      if (holdingKey === targetKey) {
        showToast('这个字已经在这个格子里啦，请点其他字替换', '', 1600);
        return;
      }
      sourceErrorKey = holdingKey;
    }

    // 记录本次单字思考耗时与详细输入信息
    const now = Date.now();
    const thinkMs = now - lastActionTs;
    lastActionTs = now;
    levelInputCount++;

    const cellMeta = puzzle.cellMap[targetKey];
    const isCorrectChar = cand.char === cellMeta.target;
    if (!isCorrectChar) levelWrongCount++;

    trackEvent('char_input', {
      level: puzzle.level,
      difficulty: puzzle.difficulty,
      worldSeed: saveData.worldSeed,
      cellKey: targetKey,
      targetChar: cellMeta.target,
      chosenChar: cand.char,
      isCorrectChar,
      isErrorSwap: !!sourceErrorKey,
      thinkMs,
      flyDurationMs: saveData.flyDurationMs,
      idiomsAtCell: cellMeta.idiomIds.map(id => puzzle.idioms[id].word)
    });

    sfxTap();

    const targetCellEl = els.gridContainer.querySelector(`.grid-cell[data-key="${targetKey}"]`);
    const fromEl = candBtn || els.candidatesGrid.querySelector(`.cand-tile[data-cand-id="${cand.id}"]`);

    if (sourceErrorKey) {
      const srcSt = cellState[sourceErrorKey];
      srcSt.char = null;
      srcSt.candId = null;
      srcSt.error = false;
      candUsed.delete(cand.id);
      renderBoard();
    }

    animateTileFly(fromEl, targetCellEl, cand.char, () => {
      const st = cellState[targetKey];
      if (st.candId) {
        candUsed.delete(st.candId);
      }
      st.char = cand.char;
      st.candId = cand.id;
      st.error = false;
      candUsed.add(cand.id);

      evaluateAfterPlacement(targetKey);
    });
  }

  function recomputeErrors() {
    for (const key of Object.keys(cellState)) {
      if (!cellState[key].locked) {
        cellState[key].error = false;
      }
    }

    for (const im of puzzle.idioms) {
      if (solvedIdiomIds.has(im.id)) continue;
      const allFilled = im.cellKeys.every(k => cellState[k].char !== null);
      if (!allFilled) continue;

      const allRight = im.cellKeys.every(k => cellState[k].char === puzzle.cellMap[k].target);
      if (!allRight) {
        for (const k of im.cellKeys) {
          if (!cellState[k].locked && cellState[k].char !== puzzle.cellMap[k].target) {
            cellState[k].error = true;
          }
        }
      }
    }
  }

  function evaluateAfterPlacement(placedKey) {
    const newlySolved = [];
    const popKeys = [];

    for (const im of puzzle.idioms) {
      if (solvedIdiomIds.has(im.id)) continue;
      const allFilled = im.cellKeys.every(k => cellState[k].char !== null);
      if (!allFilled) continue;

      const allRight = im.cellKeys.every(k => cellState[k].char === puzzle.cellMap[k].target);
      if (allRight) {
        solvedIdiomIds.add(im.id);
        newlySolved.push(im);
        for (const k of im.cellKeys) {
          cellState[k].locked = true;
          cellState[k].error = false;
          popKeys.push(k);
        }
        trackEvent('idiom_solved', {
          level: puzzle.level,
          difficulty: puzzle.difficulty,
          word: im.word,
          elapsedMs: Date.now() - levelStartTs
        });
      }
    }

    recomputeErrors();

    const placedCell = puzzle.cellMap[placedKey];
    let triggeredErrorInTouchedIdiom = false;
    let firstErrorInTouched = null;

    for (const imId of placedCell.idiomIds) {
      const im = puzzle.idioms[imId];
      if (solvedIdiomIds.has(im.id)) continue;
      const allFilled = im.cellKeys.every(k => cellState[k].char !== null);
      if (allFilled) {
        const wrongList = [];
        for (const k of im.cellKeys) {
          if (cellState[k].error) {
            triggeredErrorInTouchedIdiom = true;
            if (!firstErrorInTouched) firstErrorInTouched = k;
            wrongList.push({
              cellKey: k,
              entered: cellState[k].char,
              expected: puzzle.cellMap[k].target
            });
          }
        }
        if (wrongList.length > 0) {
          trackEvent('idiom_error', {
            level: puzzle.level,
            difficulty: puzzle.difficulty,
            word: im.word,
            enteredWord: im.cellKeys.map(k => cellState[k].char || '_').join(''),
            wrongChars: wrongList
          });
        }
      }
    }

    if (cellState[placedKey].error) {
      activeKey = placedKey;
      sfxError();
    } else if (triggeredErrorInTouchedIdiom && firstErrorInTouched) {
      activeKey = firstErrorInTouched;
      sfxError();
    } else {
      if (newlySolved.length > 0) {
        sfxCorrect();
      }
      activeKey = findNextCursor(placedKey);
    }

    updateHeaderUI();
    renderBoard(popKeys);
    renderCandidates();
    saveCurrentBoardProgress();

    if (solvedIdiomIds.size === puzzle.idioms.length) {
      onLevelWin();
    }
  }

  // 为某个格子选择最自然的当前所属成语：
  // 1. 若当前 activeIdiomId 已经包含该格且未完成，保持不变（不随意跳词组）
  // 2. 否则在包含该格的未完成成语中，按自然书写直觉打分：
  //    - 优先选该格后面还有待填空格的成语（能继续顺着往后填，如 ()乱【】正）
  //    - 在此基础上，优先选前面已有已知字/前缀已连贯的成语（如 百【花】【】【】 优先于 【】花缭【】）
  //    - 其次选紧邻下一格就是空格、以及剩余空格更少的成语
  function pickPreferredIdiomForCell(key, currentIdiomId) {
    const cell = puzzle && puzzle.cellMap[key];
    if (!cell || !cell.idiomIds.length) return null;

    if (currentIdiomId !== null && cell.idiomIds.includes(currentIdiomId) && !solvedIdiomIds.has(currentIdiomId)) {
      return currentIdiomId;
    }

    const unsolved = cell.idiomIds.filter(id => !solvedIdiomIds.has(id));
    const pool = unsolved.length > 0 ? unsolved : cell.idiomIds;
    if (pool.length === 1) return pool[0];

    let bestId = pool[0];
    let bestScore = -Infinity;
    for (const id of pool) {
      const im = puzzle.idioms[id];
      const idx = im.cellKeys.indexOf(key);
      let hasForwardBlank = false;
      let blanks = 0;
      let fullPrefixFilled = idx > 0;
      for (let i = 0; i < im.cellKeys.length; i++) {
        const st = cellState[im.cellKeys[i]];
        const isBlank = !st.fixed && !st.locked && st.char === null;
        if (isBlank) {
          blanks++;
          if (i > idx) hasForwardBlank = true;
          if (i < idx) fullPrefixFilled = false;
        }
      }
      const prevFilled = idx > 0 && cellState[im.cellKeys[idx - 1]].char !== null;
      const nextSt = idx < 3 ? cellState[im.cellKeys[idx + 1]] : null;
      const nextIsBlank = !!(nextSt && !nextSt.fixed && !nextSt.locked && nextSt.char === null);
      const startsAtZero = idx === 0;

      const score =
        (hasForwardBlank ? 200 : 0) +
        (prevFilled ? 100 : 0) +
        (fullPrefixFilled ? 60 : 0) +
        (nextIsBlank ? 40 : 0) +
        (startsAtZero ? 30 : 0) -
        blanks * 15;

      if (score > bestScore) {
        bestScore = score;
        bestId = id;
      }
    }
    return bestId;
  }

  // 从头（索引 0）找某成语的第一个空格（进入一个新成语时始终从头开始填）
  function findFirstBlankInIdiom(im) {
    for (let i = 0; i < im.cellKeys.length; i++) {
      const k = im.cellKeys[i];
      const st = cellState[k];
      if (!st.fixed && !st.locked && st.char === null) return k;
    }
    return null;
  }

  // 在当前正在填的成语内按“先往后、再回绕补齐本成语开头”的顺序找下一个空格
  function findNextBlankInIdiom(im, fromKey) {
    const curIdx = fromKey ? im.cellKeys.indexOf(fromKey) : -1;
    for (let i = curIdx + 1; i < im.cellKeys.length; i++) {
      const k = im.cellKeys[i];
      const st = cellState[k];
      if (!st.fixed && !st.locked && st.char === null) return k;
    }
    for (let i = 0; i < curIdx; i++) {
      const k = im.cellKeys[i];
      const st = cellState[k];
      if (!st.fixed && !st.locked && st.char === null) return k;
    }
    return null;
  }

  function findNextCursor(fromKey) {
    // 1. 若当前选中的成语（activeIdiomId）还没填完，继续留在同一个成语内顺向往后填
    if (fromKey && activeIdiomId !== null && !solvedIdiomIds.has(activeIdiomId)) {
      const curIm = puzzle.idioms[activeIdiomId];
      if (curIm && curIm.cellKeys.includes(fromKey)) {
        const nextInSame = findNextBlankInIdiom(curIm, fromKey);
        if (nextInSame) return nextInSame;
      }
    }

    // 2. 其次处理尚未修正的红字错格
    for (const c of puzzle.cells) {
      const st = cellState[c.key];
      if (!st.fixed && !st.locked && st.error) {
        activeIdiomId = pickPreferredIdiomForCell(c.key, activeIdiomId);
        return c.key;
      }
    }

    // 3. 当前成语已完成（或需切换新成语）：优先找附近、且最接近完成的未完成成语，并落到其最开始的空格！
    const fromCell = fromKey ? puzzle.cellMap[fromKey] : null;
    const prevIm = activeIdiomId !== null ? puzzle.idioms[activeIdiomId] : null;
    const prevCellSet = new Set(prevIm ? prevIm.cellKeys : []);

    let bestIm = null;
    let bestFirstBlank = null;
    let bestScore = -Infinity;

    for (const im of puzzle.idioms) {
      if (solvedIdiomIds.has(im.id)) continue;
      const firstBlankKey = findFirstBlankInIdiom(im);
      if (!firstBlankKey) continue;

      let blanks = 0;
      for (const k of im.cellKeys) {
        const st = cellState[k];
        if (!st.fixed && !st.locked && st.char === null) blanks++;
      }

      const touchesFrom = !!(fromCell && fromCell.idiomIds.includes(im.id));
      const touchesPrevIdiom = im.cellKeys.some(k => prevCellSet.has(k));
      const firstBlankIdx = im.cellKeys.indexOf(firstBlankKey);
      const hasPrefix = firstBlankIdx > 0; // 如 百花【】【】 前面已有已知字

      let dist = 0;
      if (fromCell) {
        const bc = puzzle.cellMap[firstBlankKey];
        if (bc) dist = Math.abs(bc.r - fromCell.r) + Math.abs(bc.c - fromCell.c);
      }

      const score =
        (touchesFrom ? 160 : 0) +
        (touchesPrevIdiom ? 120 : 0) -
        blanks * 35 +
        (hasPrefix ? 25 : 0) -
        dist * 3;

      if (score > bestScore) {
        bestScore = score;
        bestIm = im;
        bestFirstBlank = firstBlankKey;
      }
    }

    if (bestIm && bestFirstBlank) {
      activeIdiomId = bestIm.id;
      return bestFirstBlank;
    }

    for (const c of puzzle.cells) {
      const st = cellState[c.key];
      if (!st.fixed && !st.locked) {
        activeIdiomId = pickPreferredIdiomForCell(c.key, activeIdiomId);
        return c.key;
      }
    }
    return null;
  }

  // ==================== 合并后的“帮助”按钮 ====================
  function onHelpClick() {
    if (isAnimating || !puzzle || solvedIdiomIds.size === puzzle.idioms.length) return;
    const rem = getHelpRemainingSec();
    if (rem > 0) {
      showToast(`帮助冷却中，请等待 ${rem} 秒`, '', 1400);
      return;
    }

    sfxTap();
    const totalToFill = Number(saveData.helpFillCount) || 1;
    const filledChars = [];

    function fillOneStep(remaining) {
      if (remaining <= 0 || solvedIdiomIds.size === puzzle.idioms.length) {
        if (filledChars.length > 0) {
          levelHelpCount++;
          lastActionTs = Date.now();
          trackEvent('help_used', {
            level: puzzle.level,
            difficulty: puzzle.difficulty,
            filledChars
          });
          startHelpCooldown();
          if (solvedIdiomIds.size < puzzle.idioms.length) {
            showToast(`已为您自动填入 ${filledChars.length} 个字`, 'success', 1600);
          }
        }
        return;
      }

      let key = activeKey;
      if (!key || !cellState[key] || cellState[key].fixed || cellState[key].locked) {
        key = findNextCursor(key);
      }
      if (!key) { fillOneStep(0); return; }

      if (cellState[key].char === puzzle.cellMap[key].target) {
        const alt = puzzle.cells.find(c => {
          const s = cellState[c.key];
          return !s.fixed && !s.locked && s.char !== c.target;
        });
        if (!alt) { fillOneStep(0); return; }
        key = alt.key;
        activeKey = key;
      }

      const targetChar = puzzle.cellMap[key].target;
      let chosenCand = puzzle.candidates.find(c => !candUsed.has(c.id) && c.char === targetChar);

      let pulledFromKey = null;
      if (!chosenCand) {
        for (const other of puzzle.cells) {
          const os = cellState[other.key];
          if (!os.fixed && !os.locked && os.char === targetChar && os.candId) {
            const cObj = puzzle.candidates.find(c => c.id === os.candId);
            if (cObj) {
              pulledFromKey = other.key;
              chosenCand = cObj;
              break;
            }
          }
        }
      }

      if (!chosenCand) { fillOneStep(0); return; }

      const targetEl = els.gridContainer.querySelector(`.grid-cell[data-key="${key}"]`);
      const fromEl = pulledFromKey
        ? els.gridContainer.querySelector(`.grid-cell[data-key="${pulledFromKey}"]`)
        : els.candidatesGrid.querySelector(`.cand-tile[data-cand-id="${chosenCand.id}"]`);

      if (pulledFromKey) {
        removeCharFromCell(pulledFromKey);
        renderBoard();
      }

      animateTileFly(fromEl, targetEl, chosenCand.char, () => {
        const st = cellState[key];
        if (st.candId) candUsed.delete(st.candId);
        st.char = chosenCand.char;
        st.candId = chosenCand.id;
        st.error = false;
        candUsed.add(chosenCand.id);
        filledChars.push({ cellKey: key, char: chosenCand.char });

        evaluateAfterPlacement(key);
        fillOneStep(remaining - 1);
      });
    }

    fillOneStep(totalToFill);
  }

  function setWinToolsMode(isWon) {
    els.btnRestart.classList.toggle('hidden', isWon);
    els.btnExplain.classList.toggle('hidden', isWon);
    els.btnHelp.classList.toggle('hidden', isWon);
    if (els.btnInlineNext) {
      els.btnInlineNext.classList.toggle('hidden', !isWon);
    }
  }

  function onLevelWin() {
    saveData.clearedCount += 1;
    saveData.solvedIdiomsCount += puzzle.idioms.length;
    persistSave();

    trackEvent('level_complete', {
      level: puzzle.level,
      difficulty: puzzle.difficulty,
      worldSeed: saveData.worldSeed,
      durationMs: Date.now() - levelStartTs,
      totalInputs: levelInputCount,
      wrongInputs: levelWrongCount,
      helpCount: levelHelpCount,
      idioms: puzzle.idioms.map(i => i.word)
    });
    flushEvents(false);

    // 不立即弹出结算弹窗，直接将底部三个按钮切换为醒目的“下一关”大按钮
    setWinToolsMode(true);
    setTimeout(() => {
      sfxWin();
    }, 260);
  }

  function openWinSummaryModal() {
    els.winTitle.textContent = `第 ${puzzle.level} 关 过关大吉！`;
    const praises = [
      '妙笔生花，又攻下一座城池！',
      '才高八斗，成语信手拈来！',
      '势如破竹，继续闯下一关吧！',
      '博学多才，轻松拿下本关！'
    ];
    els.winSubtitle.textContent = praises[puzzle.level % praises.length];
    renderExplainItems(els.winIdiomList, true);
    openModal(els.modalWin);
  }

  // ==================== 释义与菜单弹窗 ====================
  function renderExplainItems(container, forceReveal, onlyIdiomIds) {
    container.innerHTML = '';
    const activeCell = activeKey ? puzzle.cellMap[activeKey] : null;
    const activeIdiomIds = new Set(activeCell ? activeCell.idiomIds : []);
    const filterSet = Array.isArray(onlyIdiomIds) && onlyIdiomIds.length > 0 ? new Set(onlyIdiomIds) : null;

    const list = puzzle.idioms
      .filter(im => !filterSet || filterSet.has(im.id))
      .slice()
      .sort((a, b) => {
        if (forceReveal) return a.id - b.id;
        const aCur = activeIdiomIds.has(a.id) ? 0 : 1;
        const bCur = activeIdiomIds.has(b.id) ? 0 : 1;
        if (aCur !== bCur) return aCur - bCur;
        const aDone = solvedIdiomIds.has(a.id) ? 1 : 0;
        const bDone = solvedIdiomIds.has(b.id) ? 1 : 0;
        return aDone - bDone;
      });

    for (const im of list) {
      const done = forceReveal || solvedIdiomIds.has(im.id);
      const isCur = !forceReveal && activeIdiomIds.has(im.id) && !done;

      const card = document.createElement('div');
      card.className = 'explain-item' + (done ? ' is-done' : '') + (isCur ? ' is-current' : '');

      let displayWord = im.word;
      if (!done) {
        displayWord = im.cellKeys.map((k, idx) => {
          const st = cellState[k];
          if (st.fixed || st.locked) return im.word[idx];
          return '□';
        }).join('');
      }

      const tagHtml = done
        ? '<span class="explain-tag tag-done">已掌握</span>'
        : (isCur ? '<span class="explain-tag tag-cur">当前线索</span>' : '<span class="explain-tag tag-todo">待解开</span>');

      card.innerHTML = `
        <div class="explain-word-row">
          <div class="explain-word">${displayWord}</div>
          ${tagHtml}
        </div>
        ${done ? `<div class="explain-pinyin">${im.pinyin}</div>` : ''}
        <div class="explain-desc">${im.explanation || '经典四字成语。'}</div>
      `;
      container.appendChild(card);
    }
  }

  function openModal(modalEl) { modalEl.classList.remove('hidden'); }
  function closeModal(modalEl) { modalEl.classList.add('hidden'); }

  function syncAdvancedUI() {
    const syncSeg = (container, val) => {
      container.querySelectorAll('.seg-btn').forEach(btn => {
        btn.classList.toggle('active', String(btn.dataset.val) === String(val));
      });
    };
    syncSeg(els.segDistractors, saveData.extraDistractors);
    syncSeg(els.segFlySpeed, saveData.flyDurationMs);
    els.inputFlyMs.value = String(saveData.flyDurationMs);
    syncSeg(els.segHelpCount, saveData.helpFillCount);
    syncSeg(els.segHelpCd, saveData.helpCooldownSec);
    els.inputWorldSeed.value = String(saveData.worldSeed);
    if (els.inputServerUrl) {
      els.inputServerUrl.value = getApiBase();
    }
    updateTelemetryStatusUI();
  }

  function updateVersionFooterUI() {
    if (!els.appVersionFooter) return;
    let verText = `版本 v${APP_VERSION} · Build ${APP_BUILD}`;
    if (hasAndroidBridge() && typeof window.AndroidBridge.getAppVersion === 'function') {
      try {
        const nativeVer = window.AndroidBridge.getAppVersion();
        if (nativeVer) verText += ` · ${nativeVer}`;
      } catch (_) {}
    }
    els.appVersionFooter.textContent = verText;
  }

  function openMenuModal() {
    els.statCleared.textContent = String(saveData.clearedCount);
    els.statIdioms.textContent = String(saveData.solvedIdiomsCount);
    els.statPool.textContent = String((window.IDIOM_DATA || []).length);
    els.inputJumpLevel.value = String(puzzle.level);
    els.cloudPlayerCode.textContent = playerId;

    els.diffCards.forEach(card => {
      card.classList.toggle('selected', card.dataset.diff === saveData.difficulty);
    });

    if (els.btnSoundToggle) {
      els.btnSoundToggle.setAttribute('aria-pressed', saveData.soundOn ? 'true' : 'false');
      els.btnSoundToggle.textContent = saveData.soundOn ? '已开启' : '关闭';
    }

    els.btnBgmToggle.setAttribute('aria-pressed', saveData.bgmOn ? 'true' : 'false');
    els.btnBgmToggle.textContent = saveData.bgmOn ? '已开启' : '关闭';

    els.btnFontToggle.setAttribute('aria-pressed', saveData.largeFont ? 'true' : 'false');
    els.btnFontToggle.textContent = saveData.largeFont ? '已开启' : '关闭';

    if (els.rangeCandScale) {
      const sc = Math.max(75, Math.min(135, Number(saveData.candScale) || 100));
      els.rangeCandScale.value = String(sc);
      if (els.candScaleVal) els.candScaleVal.textContent = sc + '%';
    }

    updateInstallButtonUI();
    updateVersionFooterUI();

    els.advPanel.classList.add('hidden');
    els.btnAdvToggle.setAttribute('aria-expanded', 'false');
    els.advArrow.textContent = '▸';
    syncAdvancedUI();

    openModal(els.modalMenu);
  }

  // ==================== 事件绑定 ====================
  function bindEvents() {
    // 任意首次交互自动解锁音频并在默认开启音乐时启动 BGM
    ['pointerdown', 'click', 'touchstart'].forEach(evt => {
      document.addEventListener(evt, unlockAudioAndMaybeStartBgm, { once: true, passive: true });
    });

    // 顶栏按钮模式：Android App 下左上角为「返回桌面」小房子、右上角为「设置」；
    // 网页版下左上角直接为「设置」齿轮，隐藏右上角重复的设置按钮
    const inAndroidApp = hasAndroidBridge() && typeof window.AndroidBridge.goHome === 'function';
    if (els.homeIconSvg && els.homeGearIcon) {
      els.homeIconSvg.classList.toggle('hidden', !inAndroidApp);
      els.homeGearIcon.classList.toggle('hidden', inAndroidApp);
    }
    if (inAndroidApp) {
      els.btnHome.setAttribute('aria-label', '返回桌面');
      els.btnHome.setAttribute('title', '返回桌面');
      if (els.btnSettings) els.btnSettings.classList.remove('hidden');
    } else {
      els.btnHome.setAttribute('aria-label', '打开设置菜单');
      els.btnHome.setAttribute('title', '设置');
      if (els.btnSettings) els.btnSettings.classList.add('hidden');
    }

    // 左上角按钮：Android App 返回桌面，网页版打开设置菜单
    els.btnHome.addEventListener('click', () => {
      sfxTap();
      if (hasAndroidBridge() && typeof window.AndroidBridge.goHome === 'function') {
        saveCurrentBoardProgress();
        flushEvents(true);
        syncToCloud(true);
        try {
          window.AndroidBridge.goHome();
          return;
        } catch (_) {}
      }
      openMenuModal();
    });

    els.btnDiff.addEventListener('click', () => { sfxTap(); openMenuModal(); });

    if (els.btnSettings) {
      els.btnSettings.addEventListener('click', () => { sfxTap(); openMenuModal(); });
    }

    if (els.btnSoundToggle) {
      els.btnSoundToggle.addEventListener('click', () => {
        saveData.soundOn = !saveData.soundOn;
        persistSave();
        els.btnSoundToggle.setAttribute('aria-pressed', saveData.soundOn ? 'true' : 'false');
        els.btnSoundToggle.textContent = saveData.soundOn ? '已开启' : '关闭';
        if (saveData.soundOn) sfxTap();
      });
    }

    els.btnRestart.addEventListener('click', () => {
      sfxTap();
      startLevel(puzzle.level, saveData.difficulty, { clearProgress: true });
      showToast('本关已重置', '', 1400);
    });

    els.btnExplain.addEventListener('click', () => {
      sfxTap();
      renderExplainItems(els.explainList, false);
      openModal(els.modalExplain);
    });

    els.btnHelp.addEventListener('click', onHelpClick);

    els.btnNextLevel.addEventListener('click', () => {
      sfxTap();
      closeModal(els.modalWin);
      startLevel(puzzle.level + 1, saveData.difficulty);
    });

    // 点击底部“过关大吉！下一关”先弹出本关结算页面（展示全部成语释义），再在结算页点“进入下一关”跳转
    if (els.btnInlineNext) {
      els.btnInlineNext.addEventListener('click', () => {
        sfxTap();
        openWinSummaryModal();
      });
    }

    els.diffCards.forEach(card => {
      card.addEventListener('click', () => {
        const diff = card.dataset.diff;
        if (!diff) return;
        sfxTap();
        saveData.difficulty = diff;
        persistSave();
        closeModal(els.modalMenu);
        startLevel(getCurrentLevel(), diff);
        showToast(`已切换至「${window.LevelGenerator.DIFFICULTY_CONFIG[diff].name}模式」`, 'success', 1800);
      });
    });

    els.btnPrevLevel.addEventListener('click', () => {
      sfxTap();
      const target = Math.max(1, puzzle.level - 1);
      closeModal(els.modalMenu);
      startLevel(target, saveData.difficulty);
    });

    els.btnGoLevel.addEventListener('click', () => {
      sfxTap();
      const val = parseInt(els.inputJumpLevel.value, 10);
      const target = Number.isFinite(val) && val >= 1 ? val : 1;
      closeModal(els.modalMenu);
      startLevel(target, saveData.difficulty);
    });

    // 设置菜单内的背景音乐开关
    els.btnBgmToggle.addEventListener('click', () => {
      saveData.bgmOn = !saveData.bgmOn;
      persistSave();
      sfxTap();
      els.btnBgmToggle.setAttribute('aria-pressed', saveData.bgmOn ? 'true' : 'false');
      els.btnBgmToggle.textContent = saveData.bgmOn ? '已开启' : '关闭';
      if (saveData.bgmOn) {
        startBgm();
        showToast('已开启舒缓背景音乐', 'success', 1500);
      } else {
        stopBgm();
        showToast('已关闭背景音乐', '', 1300);
      }
    });

    els.btnFontToggle.addEventListener('click', () => {
      sfxTap();
      saveData.largeFont = !saveData.largeFont;
      persistSave();
      updateHeaderUI();
      els.btnFontToggle.setAttribute('aria-pressed', saveData.largeFont ? 'true' : 'false');
      els.btnFontToggle.textContent = saveData.largeFont ? '已开启' : '关闭';
      layoutGrid();
    });

    // 候选字号无级滑块实时调节
    if (els.rangeCandScale) {
      els.rangeCandScale.addEventListener('input', () => {
        const sc = Math.max(75, Math.min(135, parseInt(els.rangeCandScale.value, 10) || 100));
        saveData.candScale = sc;
        if (els.candScaleVal) els.candScaleVal.textContent = sc + '%';
        layoutGrid();
      });
      els.rangeCandScale.addEventListener('change', () => {
        persistSave();
      });
    }

    // 云端备份码恢复
    els.btnRestoreCode.addEventListener('click', async () => {
      const code = (els.inputRestoreCode.value || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
      if (code.length < 4) {
        showToast('请输入有效的云端备份码', 'error', 1800);
        return;
      }
      sfxTap();
      const ok = await restoreFromCloud(code, true);
      if (ok) {
        playerId = code;
        persistLocalOnly();
        closeModal(els.modalMenu);
        startLevel(getCurrentLevel(), saveData.difficulty);
        showToast(`已成功恢复备份 ${code} 的进度！`, 'success', 2200);
      } else {
        showToast('未找到该备份码的云端记录', 'error', 2000);
      }
    });

    // 高级设置折叠/展开
    els.btnAdvToggle.addEventListener('click', () => {
      sfxTap();
      const isHidden = els.advPanel.classList.toggle('hidden');
      els.btnAdvToggle.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
      els.advArrow.textContent = isHidden ? '▸' : '▾';
    });

    // 多余干扰字数量
    if (els.segDistractors) {
      els.segDistractors.addEventListener('click', e => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        sfxTap();
        saveData.extraDistractors = Number(btn.dataset.val);
        persistSave();
        syncAdvancedUI();
        startLevel(puzzle.level, saveData.difficulty);
      });
    }

    // 飞字动画预设
    els.segFlySpeed.addEventListener('click', e => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      sfxTap();
      saveData.flyDurationMs = Number(btn.dataset.val);
      persistSave();
      syncAdvancedUI();
    });

    // 飞字动画手动自定义毫秒
    els.inputFlyMs.addEventListener('change', () => {
      const v = parseInt(els.inputFlyMs.value, 10);
      const clamped = Number.isFinite(v) ? Math.max(0, Math.min(5000, v)) : 500;
      saveData.flyDurationMs = clamped;
      persistSave();
      syncAdvancedUI();
      showToast(`飞字速度已设为 ${clamped} 毫秒`, 'success', 1500);
    });

    els.segHelpCount.addEventListener('click', e => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      sfxTap();
      saveData.helpFillCount = Number(btn.dataset.val);
      persistSave();
      syncAdvancedUI();
    });

    els.segHelpCd.addEventListener('click', e => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      sfxTap();
      saveData.helpCooldownSec = Number(btn.dataset.val);
      if (saveData.helpCooldownSec === 0) {
        helpCooldownEnd = 0;
        updateHelpButtonUI();
      }
      persistSave();
      syncAdvancedUI();
    });

    // 题库种子设置（无限动态生成）
    els.btnApplySeed.addEventListener('click', () => {
      const s = parseInt(els.inputWorldSeed.value, 10);
      if (!Number.isFinite(s) || s < 1) return;
      sfxTap();
      saveData.worldSeed = s;
      persistSave();
      closeModal(els.modalMenu);
      startLevel(puzzle.level, saveData.difficulty);
      showToast(`已切换至题库种子 ${s}`, 'success', 1800);
    });

    els.btnRandSeed.addEventListener('click', () => {
      sfxTap();
      const s = Math.floor(100000 + Math.random() * 899999);
      saveData.worldSeed = s;
      persistSave();
      syncAdvancedUI();
      closeModal(els.modalMenu);
      startLevel(puzzle.level, saveData.difficulty);
      showToast(`已切换全新题库种子 ${s}`, 'success', 1800);
    });

    if (els.btnSaveServer) {
      els.btnSaveServer.addEventListener('click', () => {
        sfxTap();
        const raw = (els.inputServerUrl.value || '').trim().replace(/\/+$/, '');
        if (raw && !/^https?:\/\//i.test(raw)) {
          showToast('地址需以 http:// 或 https:// 开头', 'error', 2000);
          return;
        }
        saveData.serverUrl = raw;
        persistSave();
        if (hasAndroidBridge() && typeof window.AndroidBridge.setServerUrl === 'function') {
          try { window.AndroidBridge.setServerUrl(raw); } catch (_) {}
        }
        showToast('服务器地址已保存，正在尝试同步...', 'success', 2000);
        syncToCloud(false);
        flushEvents(false);
      });
    }

    if (els.btnCheckUpdate) {
      els.btnCheckUpdate.addEventListener('click', () => {
        sfxTap();
        if (hasAndroidBridge() && typeof window.AndroidBridge.checkHotUpdate === 'function') {
          try {
            showToast('正在连接后端检查资源更新...', 'success', 2000);
            window.AndroidBridge.checkHotUpdate();
            return;
          } catch (_) {}
        }
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.getRegistration().then(reg => {
            if (reg) reg.update();
          });
        }
        showToast('正在刷新最新资源...', 'success', 1500);
        setTimeout(() => window.location.reload(), 600);
      });
    }

    if (els.btnExportTelemetry) {
      els.btnExportTelemetry.addEventListener('click', () => {
        sfxTap();
        exportTelemetryData();
      });
    }

    if (els.btnDownloadCert) {
      els.btnDownloadCert.addEventListener('click', () => {
        sfxTap();
        const a = document.createElement('a');
        a.href = `${getApiBase()}/api/root-ca.crt`;
        a.download = 'chengyu-rootCA.crt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('正在下载根证书，请按下方步骤导入信任', 'success', 2600);
      });
    }

    if (els.btnDownloadApk) {
      els.btnDownloadApk.addEventListener('click', () => {
        sfxTap();
        const a = document.createElement('a');
        a.href = `${getApiBase()}/api/chengyu-dajiangshan.apk`;
        a.download = 'chengyu-dajiangshan.apk';
        document.body.appendChild(a);
        a.click();
        a.remove();
        showToast('正在下载安卓安装包...', 'success', 2200);
      });
    }

    if (els.btnOpenHttps) {
      els.btnOpenHttps.addEventListener('click', () => {
        sfxTap();
        if (location.protocol === 'https:') {
          showToast('当前已经是 HTTPS 安全连接啦', 'success', 1600);
          return;
        }
        window.location.href = `https://${location.hostname}/`;
      });
    }

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => {
        sfxTap();
        const id = btn.getAttribute('data-close');
        const m = document.getElementById(id);
        if (m) closeModal(m);
      });
    });

    [els.modalExplain, els.modalMenu, els.modalInstallGuide, els.modalWin].forEach(modal => {
      if (modal) {
        modal.addEventListener('click', e => {
          if (e.target === modal) closeModal(modal);
        });
      }
    });

    if (els.btnInstallPwa) {
      els.btnInstallPwa.addEventListener('click', onInstallPwaClick);
    }

    window.addEventListener('resize', layoutGrid);
    window.addEventListener('orientationchange', () => setTimeout(layoutGrid, 120));
  }

  // ==================== PWA 自动更新与添加到桌面 ====================
  let deferredInstallPrompt = null;
  let swRefreshing = false;

  function isStandaloneMode() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;
  }

  function updateInstallButtonUI() {
    if (!els.btnInstallPwa) return;
    if (isStandaloneMode()) {
      els.btnInstallPwa.textContent = '已添加';
      els.btnInstallPwa.disabled = true;
      els.btnInstallPwa.style.opacity = '0.65';
    } else {
      els.btnInstallPwa.textContent = '立即添加';
      els.btnInstallPwa.disabled = false;
      els.btnInstallPwa.style.opacity = '1';
    }
  }

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallButtonUI();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButtonUI();
    showToast('已成功添加到手机桌面！', 'success', 2200);
  });

  function showManualInstallGuide() {
    const ua = navigator.userAgent || '';
    const isIOS = /iPhone|iPad|iPod/i.test(ua);
    if (isIOS) {
      els.installGuideBody.innerHTML = `
        <div class="install-step-item">1. 点击 Safari 浏览器底部的 <strong>「分享 ⬆️」</strong> 图标</div>
        <div class="install-step-item">2. 向上滑动菜单，点击 <strong>「添加到主屏幕 ➕」</strong></div>
        <div class="install-step-item">3. 点击右上角 <strong>「添加」</strong>，桌面就会出现“成语接龙”图标啦！</div>
      `;
    } else {
      els.installGuideBody.innerHTML = `
        <div class="install-step-item">1. 点击浏览器右上角或底部的 <strong>「菜单 ⋮ / ≡」</strong> 按钮</div>
        <div class="install-step-item">2. 选择 <strong>「添加到主屏幕」</strong> 或 <strong>「安装应用」</strong></div>
        <div class="install-step-item">3. 点击确认后，即可像普通 App 一样从手机桌面一键打开！</div>
        <div class="install-step-note">提示：若使用 HTTPS 域名访问，部分安卓浏览器支持点击按钮直接弹出安装框。</div>
      `;
    }
    openModal(els.modalInstallGuide);
  }

  async function onInstallPwaClick() {
    sfxTap();
    if (isStandaloneMode()) {
      showToast('已经在桌面应用模式中运行啦', 'success', 1600);
      return;
    }
    if (deferredInstallPrompt) {
      try {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        if (choice && choice.outcome === 'accepted') {
          closeModal(els.modalMenu);
          showToast('正在添加到手机桌面...', 'success', 2000);
        }
        return;
      } catch (_) {
        deferredInstallPrompt = null;
      }
    }
    showManualInstallGuide();
  }

  function registerPwaServiceWorker() {
    if (hasAndroidBridge()) return;
    if (!(location.protocol === 'http:' || location.protocol === 'https:') || !('serviceWorker' in navigator)) return;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swRefreshing) return;
      swRefreshing = true;
      showToast('检测到新版本，正在自动更新...', 'success', 1800);
      setTimeout(() => window.location.reload(), 650);
    });

    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
      .then(reg => {
        // 首次打开立即检查更新
        reg.update().catch(() => {});

        // 若已有等待中的新版本，立即激活
        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              newWorker.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        });

        // 切回前台或每 5 分钟自动检测是否有新版本
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            reg.update().catch(() => {});
          }
        });
        setInterval(() => reg.update().catch(() => {}), 5 * 60 * 1000);
      })
      .catch(() => {
        // 非 HTTPS 局域网 IP 访问时，浏览器可能限制 SW 注册，不影响正常游玩
      });
  }

  // ==================== 初始化 ====================
  bindEvents();
  bindGlobalTapTelemetry();
  registerPwaServiceWorker();
  trackEvent('session_start', {
    ua: navigator.userAgent,
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    difficulty: saveData.difficulty,
    level: getCurrentLevel(),
    worldSeed: saveData.worldSeed
  });
  startLevel(getCurrentLevel(), saveData.difficulty);

  // 后台自动尝试与云端合并/恢复进度（如果手机清理过缓存则无缝恢复）
  restoreFromCloud(playerId, false).then(restored => {
    if (restored) {
      startLevel(getCurrentLevel(), saveData.difficulty);
      showToast('已从云端自动恢复您的闯关进度', 'success', 2200);
    }
  });
})();
