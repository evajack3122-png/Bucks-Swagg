const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.VERCEL ? '/tmp/db.json' : path.join(__dirname, 'db.json');
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '';
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '';
const REDIS_KEY = 'bucksswagg_db_v1';

const REF_BONUS = 500;
const DEPOSIT_FEE = 1000;
const MIN_WD = 500;
const TASKS = { video: 5, quiz: 5, share: 5, rate: 5 };
const NETS = { mtn: 'MTN MoMo', tel: 'Telecel Cash', at: 'AirtelTigo' };

const DEFAULT_CFG = {
  momoNumber: '',
  momoName: '',
  momoNetwork: 'MTN MoMo',
  depositAmount: DEPOSIT_FEE,
  adminPass: 'admin123',
  telegramUrl: 'https://t.me/',
  socialUrl: 'https://instagram.com/',
  supportUrl: 'https://t.me/'
};

function normalizeDB(d) {
  const obj = d && typeof d === 'object' ? d : {};
  return {
    config: { ...DEFAULT_CFG, ...(obj.config || {}) },
    users: Array.isArray(obj.users) ? obj.users : [],
    deposits: Array.isArray(obj.deposits) ? obj.deposits : [],
    withdrawals: Array.isArray(obj.withdrawals) ? obj.withdrawals : []
  };
}

async function loadDB() {
  if (REDIS_URL && REDIS_TOKEN) {
    try {
      const r = await fetch(`${REDIS_URL}/get/${REDIS_KEY}`, {
        headers: { Authorization: `Bearer ${REDIS_TOKEN}` }
      });
      const data = await r.json();
      if (data && data.result) {
        let parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
        if (typeof parsed === 'string') parsed = JSON.parse(parsed);
        return normalizeDB(parsed);
      }
    } catch (e) {}
    return normalizeDB({});
  }
  try {
    if (fs.existsSync(DB_PATH)) {
      return normalizeDB(JSON.parse(fs.readFileSync(DB_PATH, 'utf8')));
    }
  } catch (e) {}
  return normalizeDB({});
}

async function saveDB(DB) {
  if (REDIS_URL && REDIS_TOKEN) {
    const r = await fetch(REDIS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${REDIS_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(['SET', REDIS_KEY, JSON.stringify(DB)])
    });
    if (!r.ok) throw new Error('Failed to save to Redis');
    return;
  }
  fs.writeFileSync(DB_PATH, JSON.stringify(DB, null, 2));
}

const key = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => key(new Date());
const dayOff = n => { const d = new Date(); d.setDate(d.getDate() + n); return key(d); };
const normPhone = p => String(p || '').replace(/\D/g, '');
const reward = n => 5 + 2 * (n - 1);
const genCode = name => ((name.replace(/[^a-zA-Z]/g, '').toUpperCase() || 'USER').slice(0, 4) + Math.floor(100 + Math.random() * 900));

function publicConfig(DB) {
  const { adminPass, ...rest } = DB.config;
  return rest;
}

function getTickers(DB) {
  return DB.withdrawals
    .filter(w => w.status === 'Confirmed')
    .slice(0, 10)
    .map(w => {
      const p = normPhone(w.phone);
      const mask = p.length >= 5 ? p.slice(0, 3) + '*****' + p.slice(-2) : w.phone;
      return `${mask} withdrew GH₵ ${(w.p / 100).toFixed(2)} · recently`;
    });
}

function safeUser(u) {
  if (!u) return null;
  const { pin, ...rest } = u;
  return rest;
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', chunk => {
      data += chunk;
      if (data.length > 5 * 1024 * 1024) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch (e) { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function isAdmin(req, DB) {
  return req.headers['x-admin-pass'] === (DB.config.adminPass || 'admin123');
}

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  if (req.method === 'GET' && p === '/cb-panel-9x4k2m.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'cb-panel-9x4k2m.html')).pipe(res);
  }

  try {
    const DB = await loadDB();

    if (req.method === 'GET' && p === '/api/public') {
      return send(res, 200, { config: publicConfig(DB), tickers: getTickers(DB) });
    }

    if (req.method === 'GET' && p === '/api/me') {
      const id = url.searchParams.get('id');
      const u = DB.users.find(x => x.id === id) || null;
      const dep = u ? (DB.deposits.find(d => d.userId === u.id) || null) : null;
      return send(res, 200, { user: safeUser(u), deposit: dep, config: publicConfig(DB), tickers: getTickers(DB) });
    }

    if (req.method === 'POST' && p === '/api/register') {
      const b = await readBody(req);
      const name = String(b.name || '').trim();
      const phone = String(b.phone || '').trim();
      const net = b.net || 'mtn';
      const password = String(b.password || '').trim();
      const refCode = String(b.refCode || '').trim().toUpperCase();
      if (!name) return send(res, 400, { error: 'Enter your full name.' });
      if (normPhone(phone).length < 10) return send(res, 400, { error: 'Enter a valid 10-digit MoMo number.' });
      if (password.length < 6) return send(res, 400, { error: 'Password must be at least 6 characters.' });
      if (DB.users.some(u => normPhone(u.phone) === normPhone(phone))) {
        return send(res, 400, { error: 'This phone number is already registered. Please log in.' });
      }
      const newUser = {
        id: 'u_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
        name, phone, net, pin: password,
        code: genCode(name),
        referredBy: refCode || '',
        activated: false,
        bal: 0, streak: 0, last: '', tasks: {}, hist: [], refs: [], wds: []
      };
      if (refCode) {
        const inviter = DB.users.find(u => u.code === refCode);
        if (inviter) inviter.refs.push({ userId: newUser.id, n: name, k: today(), s: 'joined' });
      }
      DB.users.push(newUser);
      await saveDB(DB);
      return send(res, 200, { user: safeUser(newUser), deposit: null, config: publicConfig(DB), tickers: getTickers(DB) });
    }

    if (req.method === 'POST' && p === '/api/login') {
      const b = await readBody(req);
      const phone = normPhone(b.phone);
      const password = String(b.password || '').trim();
      const u = DB.users.find(x => normPhone(x.phone) === phone && x.pin === password);
      if (!u) return send(res, 401, { error: 'Invalid phone number or password.' });
      const dep = DB.deposits.find(d => d.userId === u.id) || null;
      return send(res, 200, { user: safeUser(u), deposit: dep, config: publicConfig(DB), tickers: getTickers(DB) });
    }

    if (req.method === 'POST' && p === '/api/forgot') {
      const b = await readBody(req);
      const phone = normPhone(b.phone);
      const name = String(b.name || '').trim().toLowerCase();
      const password = String(b.password || '').trim();
      const u = DB.users.find(x => normPhone(x.phone) === phone && x.name.trim().toLowerCase() === name);
      if (!u) return send(res, 404, { error: 'No matching account found.' });
      if (password.length < 6) return send(res, 400, { error: 'Password must be at least 6 characters.' });
      u.pin = password;
      await saveDB(DB);
      return send(res, 200, { ok: true });
    }

    if (req.method === 'POST' && p === '/api/user/deposit') {
      const b = await readBody(req);
      const u = DB.users.find(x => x.id === b.userId);
      if (!u) return send(res, 404, { error: 'User not found.' });
      if (!b.screenshot) return send(res, 400, { error: 'Please upload a screenshot of your payment.' });
      DB.deposits = DB.deposits.filter(d => d.userId !== u.id);
      const dep = {
        id: 'dep_' + Date.now(),
        userId: u.id, name: u.name, phone: u.phone,
        amount: DB.config.depositAmount || DEPOSIT_FEE,
        ref: String(b.ref || '').trim(),
        screenshot: b.screenshot,
        status: 'pending',
        k: today()
      };
      DB.deposits.unshift(dep);
      await saveDB(DB);
      return send(res, 200, { deposit: dep });
    }

    if (req.method === 'POST' && p === '/api/user/checkin') {
      const b = await readBody(req);
      const u = DB.users.find(x => x.id === b.userId);
      if (!u) return send(res, 404, { error: 'User not found.' });
      if (!u.activated) return send(res, 403, { error: 'Activate your account first to start earning.' });
      if (u.last === today()) return send(res, 400, { error: 'Already checked in today.' });
      u.streak = u.last === dayOff(-1) ? u.streak + 1 : 1;
      u.last = today();
      const pts = reward(u.streak);
      u.hist.unshift({ k: today(), t: `Daily check-in, day ${u.streak}`, p: pts });
      u.bal += pts;
      await saveDB(DB);
      return send(res, 200, { user: safeUser(u), added: pts });
    }

    if (req.method === 'POST' && p === '/api/user/task') {
      const b = await readBody(req);
      const u = DB.users.find(x => x.id === b.userId);
      if (!u) return send(res, 404, { error: 'User not found.' });
      if (!u.activated) return send(res, 403, { error: 'Activate your account first to start earning.' });
      const pts = TASKS[b.taskId];
      if (!pts) return send(res, 400, { error: 'Unknown task.' });
      u.tasks[today()] = u.tasks[today()] || [];
      if (!u.tasks[today()].includes(b.taskId)) {
        u.tasks[today()].push(b.taskId);
        u.hist.unshift({ k: today(), t: b.taskTitle || 'Daily task', p: pts });
        u.bal += pts;
        await saveDB(DB);
      }
      return send(res, 200, { user: safeUser(u), added: pts });
    }

    if (req.method === 'POST' && p === '/api/user/profile') {
      const b = await readBody(req);
      const u = DB.users.find(x => x.id === b.userId);
      if (!u) return send(res, 404, { error: 'User not found.' });
      if (b.net && NETS[b.net]) u.net = b.net;
      if (b.name && String(b.name).trim()) u.name = String(b.name).trim();
      if (b.phone && normPhone(b.phone).length >= 10) u.phone = String(b.phone).trim();
      await saveDB(DB);
      return send(res, 200, { user: safeUser(u) });
    }

    if (req.method === 'POST' && p === '/api/user/withdraw') {
      const b = await readBody(req);
      const u = DB.users.find(x => x.id === b.userId);
      if (!u) return send(res, 404, { error: 'User not found.' });
      const amt = Math.round(Number(b.amount) * 100);
      const phone = String(b.phone || '').trim();
      if (normPhone(phone).length !== 10) return send(res, 400, { error: 'Enter a 10-digit MoMo number.' });
      if (!amt || amt < MIN_WD) return send(res, 400, { error: `The minimum withdrawal is GH₵ ${(MIN_WD / 100).toFixed(2)}.` });
      if (amt > u.bal) return send(res, 400, { error: 'That is more than your balance.' });
      const netName = NETS[u.net] || 'MTN MoMo';
      const wObj = { id: 'wd_' + Date.now(), userId: u.id, userName: u.name, k: today(), p: amt, phone, net: netName, status: 'Pending' };
      u.wds.unshift(wObj);
      DB.withdrawals.unshift(wObj);
      u.bal -= amt;
      u.hist.unshift({ k: today(), t: 'Withdrawal to ' + netName, p: -amt });
      await saveDB(DB);
      return send(res, 200, { user: safeUser(u) });
    }

    if (req.method === 'POST' && p === '/api/admin/login') {
      const b = await readBody(req);
      if (b.pass !== (DB.config.adminPass || 'admin123')) return send(res, 401, { error: 'Incorrect passcode.' });
      return send(res, 200, { ok: true });
    }

    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req, DB)) return send(res, 401, { error: 'Unauthorized' });

      if (req.method === 'GET' && p === '/api/admin/data') {
        return send(res, 200, {
          config: DB.config,
          users: DB.users.map(safeUser),
          deposits: DB.deposits,
          withdrawals: DB.withdrawals
        });
      }

      if (req.method === 'POST' && p === '/api/admin/config') {
        const b = await readBody(req);
        const amt = Math.round(Number(b.depositAmount) * 100);
        if (!amt || amt < 100) return send(res, 400, { error: 'Enter a valid deposit amount' });
        if (!b.adminPass || String(b.adminPass).length < 4) return send(res, 400, { error: 'Passcode must be at least 4 characters' });
        DB.config = {
          momoNumber: String(b.momoNumber || '').trim(),
          momoName: String(b.momoName || '').trim(),
          momoNetwork: String(b.momoNetwork || 'MTN MoMo').trim(),
          depositAmount: amt,
          telegramUrl: String(b.telegramUrl || '').trim(),
          socialUrl: String(b.socialUrl || '').trim(),
          supportUrl: String(b.supportUrl || '').trim(),
          adminPass: String(b.adminPass).trim()
        };
        await saveDB(DB);
        return send(res, 200, { config: DB.config });
      }

      if (req.method === 'POST' && p === '/api/admin/deposit/approve') {
        const b = await readBody(req);
        const dep = DB.deposits.find(d => d.id === b.id);
        if (dep && dep.status === 'pending') {
          dep.status = 'approved';
          const u = DB.users.find(x => x.id === dep.userId);
          if (u) {
            u.activated = true;
            u.hist.unshift({ k: today(), t: `Account activated (GH₵ ${((dep.amount || DEPOSIT_FEE) / 100).toFixed(2)} deposit)`, p: 0 });
            if (u.referredBy) {
              const inv = DB.users.find(x => x.code === u.referredBy);
              if (inv) {
                const refItem = inv.refs.find(r => r.userId === u.id || r.n === u.name);
                if (!refItem || refItem.s !== 'paid') {
                  if (refItem) refItem.s = 'paid';
                  else inv.refs.push({ userId: u.id, n: u.name, k: today(), s: 'paid' });
                  inv.bal += REF_BONUS;
                  inv.hist.unshift({ k: today(), t: 'Referral bonus: ' + u.name, p: REF_BONUS });
                }
              }
            }
          }
          await saveDB(DB);
        }
        return send(res, 200, { ok: true });
      }

      if (req.method === 'POST' && p === '/api/admin/deposit/reject') {
        const b = await readBody(req);
        const dep = DB.deposits.find(d => d.id === b.id);
        if (dep) { dep.status = 'rejected'; await saveDB(DB); }
        return send(res, 200, { ok: true });
      }

      if (req.method === 'POST' && p === '/api/admin/withdraw/confirm') {
        const b = await readBody(req);
        const w = DB.withdrawals.find(x => x.id === b.id);
        if (w && w.status === 'Pending') {
          w.status = 'Confirmed';
          const u = DB.users.find(x => x.id === w.userId);
          const uw = u?.wds.find(x => x.id === w.id);
          if (uw) uw.status = 'Confirmed';
          await saveDB(DB);
        }
        return send(res, 200, { ok: true });
      }

      if (req.method === 'POST' && p === '/api/admin/withdraw/reject') {
        const b = await readBody(req);
        const w = DB.withdrawals.find(x => x.id === b.id);
        if (w && w.status === 'Pending') {
          w.status = 'Rejected';
          const u = DB.users.find(x => x.id === w.userId);
          if (u) {
            const uw = u.wds.find(x => x.id === w.id);
            if (uw) uw.status = 'Rejected';
            u.bal += w.p;
            u.hist.unshift({ k: today(), t: 'Withdrawal refunded', p: w.p });
          }
          await saveDB(DB);
        }
        return send(res, 200, { ok: true });
      }
    }

    send(res, 404, { error: 'Not found' });
  } catch (err) {
    send(res, 500, { error: err.message || 'Server error' });
  }
}

module.exports = handler;

if (require.main === module) {
  http.createServer(handler).listen(PORT, () => {
    console.log(`Bucks Swagg running at http://localhost:${PORT}`);
  });
}
