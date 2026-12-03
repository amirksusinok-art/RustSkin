import express from 'express';
import { createHash, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { chanceTenths } from '../docs/rules.js';

const staticPath = fileURLToPath(new URL('../docs/', import.meta.url));
const catalog = JSON.parse(await readFile(new URL('../docs/catalog.json', import.meta.url)));
const skins = new Map(catalog.map(skin => [skin.id, skin]));
const starterItems = ['blue-hoodie', 'snowcamo-jacket'];
const schema = `
  CREATE TABLE IF NOT EXISTS players (id text PRIMARY KEY, state jsonb NOT NULL);
  CREATE TABLE IF NOT EXISTS operations (
    player_id text NOT NULL REFERENCES players(id),
    id uuid NOT NULL,
    request jsonb NOT NULL,
    result jsonb NOT NULL,
    PRIMARY KEY (player_id, id)
  );
  CREATE TABLE IF NOT EXISTS promo_claims (code text PRIMARY KEY, uses integer NOT NULL);
`;
const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
const local = pool ? null : new (await import('@electric-sql/pglite')).PGlite('./.rustskin-db');
if (pool) await pool.query(schema);
else await local.exec(schema);

async function transaction(work) {
  if (local) return local.transaction(work);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const app = express();
app.disable('x-powered-by');
const allowedOrigin = process.env.WEB_ORIGIN || 'https://amirksusinok-art.github.io';
app.use('/api', (req, res, next) => {
  if (req.get('Origin') === allowedOrigin) {
    res.set('Access-Control-Allow-Origin', allowedOrigin);
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  res.vary('Origin');
  res.set('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use('/api', express.json({ limit: '8kb' }));
app.get('/api/health', async (_, res) => {
  await (pool || local).query('SELECT 1');
  res.json({ ok: true });
});

class GameError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const dailyKey = () => new Date().toISOString().slice(0, 10);
const weekKey = () => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  return date.toISOString().slice(0, 10);
};

function record(state, type, label, amount = 0, timestamp = new Date().toISOString()) {
  state.balance += amount;
  state.history.unshift({ type, label, amount, balance: state.balance, timestamp });
  state.history.length = Math.min(state.history.length, 100);
}

function starter() {
  const state = {
    balance: 0, inventory: Object.fromEntries(starterItems.map(id => [id, 1])),
    history: [], count: 0, wins: 0, streak: 0, best: null, daily: null,
    weekly: null, week: null, weekAttempts: 0, promo: false, tutorial: false,
    favorites: [], nickname: 'Странник', avatar: 'RS', badges: [], popularity: {},
  };
  record(state, 'start', 'Стартовый бонус', 1000);
  return state;
}

function publicState(state) {
  return { ...state, today: dailyKey(), currentWeek: weekKey() };
}

function playerId(req) {
  const token = req.get('Authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
  if (!token) throw new GameError('Сессия недоступна', 401);
  return createHash('sha256').update(token).digest('hex');
}

function skinFor(id) {
  const skin = skins.get(id);
  if (!skin) throw new GameError('Предмет отсутствует в каталоге');
  return skin;
}

function resolveStake(state, body, training = false) {
  if (training) return { stake: 150, scrap: 0, items: {}, target: skinFor('snowcamo-jacket'), chance: 600 };
  const { scrap, items } = body;
  const target = skinFor(body.target);
  if (!Number.isSafeInteger(scrap) || scrap < 0 || scrap > state.balance) {
    throw new GameError('Проверьте сумму Scrap в ставке');
  }
  if (!items || typeof items !== 'object' || Array.isArray(items)) throw new GameError('Проверьте состав ставки');
  let stake = scrap;
  for (const [id, quantity] of Object.entries(items)) {
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > (state.inventory[id] || 0)) {
      throw new GameError('В инвентаре недостаточно выбранных предметов');
    }
    stake += skinFor(id).price * quantity;
  }
  const chance = chanceTenths(stake, target.price);
  if (!chance) throw new GameError('Выберите ставку и цель дороже ставки');
  return { stake, scrap, items, target, chance };
}

function play(state, body, training) {
  if (training && state.tutorial) throw new GameError('Учебная попытка уже использована');
  const { target, items, scrap, stake, chance } = resolveStake(state, body, training);
  if (!training && chance !== body.chance) throw new GameError('Шанс изменился. Проверьте ставку.', 409);
  const roll = randomInt(1000);
  const won = roll < chance;
  const timestamp = new Date().toISOString();
  if (training) {
    state.tutorial = true;
    record(state, 'training', 'Учебная попытка · +150 Scrap', 150, timestamp);
  } else {
    for (const [id, quantity] of Object.entries(items)) {
      state.inventory[id] -= quantity;
      if (!state.inventory[id]) delete state.inventory[id];
    }
    if (won) {
      state.inventory[target.id] = (state.inventory[target.id] || 0) + 1;
      state.wins += 1;
      if (!state.best || target.price > skinFor(state.best).price) state.best = target.id;
    }
    state.count += 1;
    countInterest(state, target.id);
    state.streak = won ? state.streak + 1 : 0;
    const week = weekKey();
    state.weekAttempts = state.week === week ? state.weekAttempts + 1 : 1;
    state.week = week;
    record(state, 'upgrade', won ? `Получен ${target.name}` : `Апгрейд не удался · ${target.name}`, -scrap, timestamp);
    state.history[0].items = items;
    state.history[0].target = target.id;
  }
  return { target: target.id, items, scrap, stake, chance, roll, won, timestamp, training };
}

function countInterest(state, id) {
  state.popularity ??= {};
  state.popularity[id] = (state.popularity[id] || 0) + 1;
}

async function applyAction(db, state, body) {
  switch (body.action) {
    case 'buy': {
      const skin = skinFor(body.target);
      if (state.balance < skin.price) throw new GameError('Недостаточно Scrap');
      state.inventory[skin.id] = (state.inventory[skin.id] || 0) + 1;
      countInterest(state, skin.id);
      record(state, 'buy', `Покупка · ${skin.name}`, -skin.price);
      state.history[0].target = skin.id;
      break;
    }
    case 'daily':
      if (state.daily === dailyKey()) throw new GameError('Награда уже получена сегодня');
      state.daily = dailyKey();
      record(state, 'reward', 'Ежедневная награда', 250);
      break;
    case 'weekly':
      if (state.weekly === weekKey() || state.week !== weekKey() || state.weekAttempts < 3) {
        throw new GameError('Еженедельная награда пока недоступна');
      }
      state.weekly = weekKey();
      record(state, 'reward', 'Еженедельное задание', 400);
      break;
    case 'promo': {
      if (body.code !== 'WORKSHOP' || state.promo || Date.now() >= Date.parse('2027-01-03T00:00:00Z')) {
        throw new GameError('Промокод недействителен или уже использован');
      }
      const claim = await db.query(`INSERT INTO promo_claims VALUES ('WORKSHOP', 1)
        ON CONFLICT (code) DO UPDATE SET uses = promo_claims.uses + 1
        WHERE promo_claims.uses < 5000 RETURNING uses`);
      if (!claim.rows.length) throw new GameError('Лимит использований промокода исчерпан');
      state.promo = true;
      record(state, 'reward', 'Промокод WORKSHOP', 200);
      break;
    }
    case 'favorite': {
      const { id } = skinFor(body.target);
      state.favorites = state.favorites.includes(id) ? state.favorites.filter(item => item !== id) : [...state.favorites, id];
      break;
    }
    case 'profile': {
      const nickname = typeof body.nickname === 'string' ? body.nickname.trim() : '';
      if (!nickname || [...nickname].length > 24) throw new GameError('Введите ник от 1 до 24 символов');
      state.nickname = nickname;
      state.avatar = ['RS', '⚙', '◆', '▲'].includes(body.avatar) ? body.avatar : 'RS';
      break;
    }
    case 'upgrade':
    case 'training':
      return play(state, body, body.action === 'training');
    default:
      throw new GameError('Неизвестное действие');
  }
  return null;
}

function updateBadges(state) {
  const unlocks = [
    ['first', state.wins >= 1, 'Первая победа'],
    ['streak', state.streak >= 3, 'Три победы подряд'],
    ['collector', Object.keys(state.inventory).length >= 10, 'Коллекционер'],
    ['legend', Object.keys(state.inventory).some(id => skinFor(id).price >= 8000), 'Легендарный предмет'],
  ];
  for (const [id, earned, label] of unlocks) {
    if (!earned || state.badges.includes(id)) continue;
    state.badges.push(id);
    record(state, 'reward', `Достижение · ${label}`, 100);
  }
}

app.get('/api/state', async (req, res) => {
  const id = playerId(req);
  const state = await transaction(async db => {
    await db.query('INSERT INTO players VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, JSON.stringify(starter())]);
    const entry = await db.query('SELECT state FROM players WHERE id = $1', [id]);
    return publicState(entry.rows[0].state);
  });
  res.json({ state });
});

app.post('/api/quote', async (req, res) => {
  const id = playerId(req);
  const { rows } = await (pool || local).query('SELECT state FROM players WHERE id = $1', [id]);
  if (!rows.length) throw new GameError('Откройте гостевой профиль', 401);
  const { chance, stake } = resolveStake(rows[0].state, req.body || {});
  res.json({ chance, stake });
});

app.post('/api/action', async (req, res) => {
  const id = playerId(req);
  const body = req.body;
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body?.id || '')) throw new GameError('Неверный ID операции');
  const payload = JSON.stringify(body);
  const response = await transaction(async db => {
    const player = await db.query('SELECT state FROM players WHERE id = $1 FOR UPDATE', [id]);
    if (!player.rows.length) throw new GameError('Откройте гостевой профиль', 401);
    const { state } = player.rows[0];
    const previous = await db.query(
      'SELECT request = $3::jsonb AS same, result FROM operations WHERE player_id = $1 AND id = $2',
      [id, body.id, payload],
    );
    if (previous.rows.length) {
      if (!previous.rows[0].same) throw new GameError('Этот ID уже использован для другой операции', 409);
      return { result: previous.rows[0].result, state: publicState(state) };
    }
    const result = await applyAction(db, state, body);
    updateBadges(state);
    await db.query('UPDATE players SET state = $2 WHERE id = $1', [id, JSON.stringify(state)]);
    await db.query('INSERT INTO operations VALUES ($1, $2, $3, $4)', [id, body.id, payload, JSON.stringify(result)]);
    return { result, state: publicState(state) };
  });
  res.json(response);
});

app.use(express.static(staticPath));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof GameError) return res.status(error.status).json({ error: error.message });
  if (error.status === 400 || error.status === 413) return res.status(error.status).json({ error: 'Ошибка формата запроса' });
  console.error(error.message);
  res.status(500).json({ error: 'Сервер временно недоступен. Повторите попытку.' });
});
app.listen(Number(process.env.PORT) || 3000, '0.0.0.0', () => console.log('RustSkin API ready'));
