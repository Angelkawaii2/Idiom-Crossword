// 成语打江山 - 轻量级静态资源 + 免登录云端存档 + 详尽游玩埋点服务（零外部依赖）

'use strict';

const http = require('http');
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const BUNDLE_VERSION = '1.1.0';
const BUNDLE_FILES = ['index.html', 'style.css', 'app.js', 'generator.js', 'idioms-data.js', 'icon-192.png'];

const PORT = parseInt(process.env.PORT || '3000', 10);
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT || '3443', 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const CERT_DIR = process.env.CERT_DIR || path.join(__dirname, 'certs');
const PLAYERS_DIR = path.join(DATA_DIR, 'players');
const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

fs.mkdirSync(PLAYERS_DIR, { recursive: true });
fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8', cache: 'no-cache' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8', cache: 'no-cache' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
  '/generator.js': { file: 'generator.js', type: 'application/javascript; charset=utf-8', cache: 'no-cache' },
  '/idioms-data.js': { file: 'idioms-data.js', type: 'application/javascript; charset=utf-8', cache: 'public, max-age=604800' },
  '/manifest.json': { file: 'manifest.json', type: 'application/manifest+json; charset=utf-8', cache: 'no-cache' },
  '/sw.js': { file: 'sw.js', type: 'application/javascript; charset=utf-8', cache: 'no-cache, no-store, must-revalidate' },
  '/icon-192.png': { file: 'icon-192.png', type: 'image/png', cache: 'public, max-age=604800' },
  '/icon-512.png': { file: 'icon-512.png', type: 'image/png', cache: 'public, max-age=604800' },
  '/icon.svg': { file: 'icon.svg', type: 'image/svg+xml', cache: 'public, max-age=604800' }
};

function sanitizeId(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
}

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : '';
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > (maxBytes || 512 * 1024)) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function getTodayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computeStats() {
  const playerFiles = fs.readdirSync(PLAYERS_DIR).filter(f => f.endsWith('.json'));
  const players = [];
  for (const f of playerFiles) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(PLAYERS_DIR, f), 'utf8'));
      players.push({
        playerId: p.playerId,
        difficulty: p.saveData && p.saveData.difficulty,
        levelByDiff: p.saveData && p.saveData.levelByDiff,
        clearedCount: p.saveData && p.saveData.clearedCount,
        solvedIdiomsCount: p.saveData && p.saveData.solvedIdiomsCount,
        serverUpdatedAt: p.serverUpdatedAt
      });
    } catch (_) {}
  }

  const sessionFiles = fs.readdirSync(SESSIONS_DIR).filter(f => f.endsWith('.jsonl')).sort().slice(-7);
  let totalEvents = 0;
  let charInputs = 0;
  let wrongInputs = 0;
  let thinkSum = 0;
  let thinkCount = 0;
  const wrongIdioms = {};
  const sessionsSet = new Set();

  for (const sf of sessionFiles) {
    const lines = fs.readFileSync(path.join(SESSIONS_DIR, sf), 'utf8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const ev = JSON.parse(line);
        totalEvents++;
        if (ev.sessionId) sessionsSet.add(ev.sessionId);
        if (ev.type === 'char_input') {
          charInputs++;
          if (!ev.isCorrectChar) wrongInputs++;
          if (typeof ev.thinkMs === 'number' && ev.thinkMs > 0 && ev.thinkMs < 120000) {
            thinkSum += ev.thinkMs;
            thinkCount++;
          }
        } else if (ev.type === 'idiom_error' && ev.word) {
          wrongIdioms[ev.word] = (wrongIdioms[ev.word] || 0) + 1;
        }
      } catch (_) {}
    }
  }

  const topWrongIdioms = Object.entries(wrongIdioms)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20)
    .map(([word, count]) => ({ word, count }));

  return {
    playerCount: players.length,
    recent7DaysSessions: sessionsSet.size,
    recent7DaysEvents: totalEvents,
    charInputs,
    wrongInputs,
    accuracyPct: charInputs > 0 ? Number((((charInputs - wrongInputs) / charInputs) * 100).toFixed(1)) : 0,
    avgThinkMs: thinkCount > 0 ? Math.round(thinkSum / thinkCount) : 0,
    topWrongIdioms,
    players: players.sort((a, b) => (b.serverUpdatedAt || 0) - (a.serverUpdatedAt || 0)).slice(0, 30)
  };
}

const requestHandler = async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  // APK 热更新清单（返回每个核心前端文件的 sha256，供 APK 自动拉取增量更新）
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/bundle-manifest') {
    const files = {};
    for (const f of BUNDLE_FILES) {
      const fp = path.join(__dirname, f);
      if (fs.existsSync(fp)) {
        const buf = fs.readFileSync(fp);
        files[f] = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
      }
    }
    return sendJson(res, 200, { version: BUNDLE_VERSION, files });
  }

  // 下载安卓 APK 安装包
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/chengyu-dajiangshan.apk') {
    const apkPath = path.join(DATA_DIR, 'chengyu-dajiangshan.apk');
    if (!fs.existsSync(apkPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('APK not uploaded yet');
      return;
    }
    const stat = fs.statSync(apkPath);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="chengyu-dajiangshan.apk"',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') {
      res.end();
    } else {
      fs.createReadStream(apkPath).pipe(res);
    }
    return;
  }

  // 下载本地根证书（用于局域网设备导入信任以启用 HTTPS / PWA）
  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/root-ca.crt') {
    const caPath = path.join(CERT_DIR, 'chengyu-rootCA.crt');
    if (!fs.existsSync(caPath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Root CA certificate not found');
      return;
    }
    const certBuf = fs.readFileSync(caPath);
    res.writeHead(200, {
      'Content-Type': 'application/x-x509-ca-cert',
      'Content-Disposition': 'attachment; filename="chengyu-rootCA.crt"',
      'Content-Length': certBuf.length,
      'Cache-Control': 'no-cache'
    });
    res.end(req.method === 'HEAD' ? undefined : certBuf);
    return;
  }

  // 健康检查
  if (req.method === 'GET' && pathname === '/health') {
    return sendJson(res, 200, { ok: true, uptime: Math.round(process.uptime()) });
  }

  // 统计概览（便于后续分析老人游玩数据与易错成语）
  if (req.method === 'GET' && pathname === '/api/stats') {
    try {
      return sendJson(res, 200, computeStats());
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  }

  // 读取云端玩家存档
  if (req.method === 'GET' && pathname.startsWith('/api/player/')) {
    const pid = sanitizeId(pathname.slice('/api/player/'.length));
    if (!pid) return sendJson(res, 400, { found: false, error: 'Invalid playerId' });
    const filePath = path.join(PLAYERS_DIR, `${pid}.json`);
    if (!fs.existsSync(filePath)) {
      return sendJson(res, 200, { found: false, playerId: pid });
    }
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return sendJson(res, 200, { found: true, ...data });
    } catch (_) {
      return sendJson(res, 200, { found: false, playerId: pid });
    }
  }

  // 写入云端玩家存档
  if (req.method === 'POST' && pathname === '/api/sync') {
    try {
      const body = await readJsonBody(req, 256 * 1024);
      const pid = sanitizeId(body.playerId);
      if (!pid || !body.saveData) {
        return sendJson(res, 400, { ok: false, error: 'Missing playerId or saveData' });
      }
      const record = {
        playerId: pid,
        saveData: body.saveData,
        meta: body.meta || {},
        ip: getClientIp(req),
        serverUpdatedAt: Date.now()
      };
      const filePath = path.join(PLAYERS_DIR, `${pid}.json`);
      const tmpPath = filePath + '.tmp';
      fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
      return sendJson(res, 200, { ok: true, playerId: pid, serverUpdatedAt: record.serverUpdatedAt });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // 上报游玩埋点事件（按天追加写入 JSONL）
  if (req.method === 'POST' && pathname === '/api/events') {
    try {
      const body = await readJsonBody(req, 512 * 1024);
      const events = Array.isArray(body.events) ? body.events : [];
      if (events.length === 0) return sendJson(res, 200, { ok: true, count: 0 });

      const ip = getClientIp(req);
      const serverTs = Date.now();
      const logPath = path.join(SESSIONS_DIR, `${getTodayStr()}.jsonl`);
      const lines = events.map(ev => JSON.stringify({ ...ev, serverTs, ip })).join('\n') + '\n';
      fs.appendFileSync(logPath, lines, 'utf8');
      return sendJson(res, 200, { ok: true, count: events.length });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // 静态文件服务
  const staticEntry = STATIC_FILES[pathname];
  if ((req.method === 'GET' || req.method === 'HEAD') && staticEntry) {
    const fullPath = path.join(__dirname, staticEntry.file);
    try {
      const content = fs.readFileSync(fullPath);
      res.writeHead(200, {
        'Content-Type': staticEntry.type,
        'Content-Length': content.length,
        'Cache-Control': staticEntry.cache
      });
      res.end(req.method === 'HEAD' ? undefined : content);
      return;
    } catch (_) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
};

const httpServer = http.createServer(requestHandler);
httpServer.listen(PORT, () => {
  console.log(`[chengyu-dajiangshan] HTTP listening on port ${PORT}, data dir: ${DATA_DIR}`);
});

// 若存在本地 TLS 证书则同时启动 HTTPS 服务（支持局域网 PWA 离线与一键安装）
const certFile = path.join(CERT_DIR, 'server.crt');
const keyFile = path.join(CERT_DIR, 'server.key');
if (fs.existsSync(certFile) && fs.existsSync(keyFile)) {
  const httpsServer = https.createServer({
    cert: fs.readFileSync(certFile),
    key: fs.readFileSync(keyFile)
  }, requestHandler);
  httpsServer.listen(HTTPS_PORT, () => {
    console.log(`[chengyu-dajiangshan] HTTPS listening on port ${HTTPS_PORT}, cert dir: ${CERT_DIR}`);
  });
} else {
  console.log(`[chengyu-dajiangshan] No TLS cert in ${CERT_DIR}, running HTTP only.`);
}
