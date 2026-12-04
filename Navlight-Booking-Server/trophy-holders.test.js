const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const express = require('express');

test('competitions preserve trophy history and enforce admin access', async (t) => {
  const competitions = new Map();
  const history = new Map([
    ['WJ-2025', { trophy: 'WJ', year: 2025, competitionName: 'Old event', name: 'Old holder', email: '', phone: '' }],
  ]);
  const holders = new Map();
  let historyExists = true;
  let archiveExists = false;
  let undatedLegacy = false;
  const statusColumns = new Set();
  let columnMigrations = 0;
  let transactionSnapshot;
  let failCompetitionDelete = false;
  const duplicate = () => Object.assign(new Error('Duplicate'), { code: 'ER_DUP_ENTRY' });
  const pool = {
    async getConnection() {
      return {
        async ping() {},
        async beginTransaction() {
          transactionSnapshot = { competitions: new Map(competitions), holders: new Map(holders) };
        },
        async commit() { transactionSnapshot = null; },
        async rollback() {
          if (!transactionSnapshot) return;
          competitions.clear();
          holders.clear();
          for (const [key, value] of transactionSnapshot.competitions) competitions.set(key, value);
          for (const [key, value] of transactionSnapshot.holders) holders.set(key, value);
          transactionSnapshot = null;
        },
        execute: (...args) => pool.execute(...args),
        query: (...args) => pool.query(...args),
        release() {},
      };
    },
    async execute(sql, params) {
      if (sql.includes('CREATE TABLE')) return [[]];
      if (sql.includes('ALTER TABLE nz24_trophy_holders ADD COLUMN')) {
        const field = sql.match(/ADD COLUMN `(engraved|returned)`/)[1];
        statusColumns.add(field);
        columnMigrations += 1;
        return [{}];
      }
      if (sql.includes('INSERT INTO nz24_competitions') && sql.includes('SELECT competition_year')) {
        for (const holder of history.values()) {
          if (!competitions.has(holder.year)) competitions.set(holder.year, holder.competitionName);
        }
        return [{}];
      }
      if (sql.includes('INSERT INTO nz24_competitions')) {
        const [year, name] = params;
        if (competitions.has(year)) throw duplicate();
        competitions.set(year, name);
        return [{}];
      }
      if (sql.includes('UPDATE nz24_competitions')) {
        const [year, name, oldYear] = params;
        if (!competitions.has(oldYear)) return [{ affectedRows: 0 }];
        if (year !== oldYear && competitions.has(year)) throw duplicate();
        competitions.delete(oldYear);
        competitions.set(year, name);
        for (const [key, holder] of [...holders]) {
          if (holder.year === oldYear) {
            holders.delete(key);
            holders.set(`${holder.trophy}-${year}`, { ...holder, year });
          }
        }
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('DELETE FROM nz24_trophy_holders')) {
        for (const [key, holder] of holders) {
          if (holder.year === params[0]) holders.delete(key);
        }
        return [{}];
      }
      if (sql.includes('DELETE FROM nz24_competitions')) {
        if (failCompetitionDelete) throw new Error('Simulated delete failure');
        competitions.delete(params[0]);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO nz24_trophy_holders') && sql.includes('SELECT h.trophy')) {
        for (const [key, holder] of history) {
          if (!holders.has(key)) {
            const { trophy, year, name, email, phone } = holder;
            holders.set(key, { trophy, year, name, email, phone, engraved: false, returned: false });
          }
        }
        return [{}];
      }
      if (sql.includes('INSERT INTO nz24_trophy_holders')) {
        const [trophy, year] = params;
        if (!competitions.has(year)) throw Object.assign(new Error('Missing competition'), { code: 'ER_NO_REFERENCED_ROW_2' });
        const key = `${trophy}-${year}`;
        const current = holders.get(key) || { trophy, year, name: '', email: '', phone: '', engraved: false, returned: false };
        const status = sql.match(/`(engraved|returned)`/);
        if (status) {
          holders.set(key, { ...current, [status[1]]: params[2] });
        } else {
          const [, , name, email, phone] = params;
          holders.set(key, { ...current, name, email, phone });
        }
        return [{}];
      }
      if (sql.includes('RENAME TABLE nz24_trophy_history')) {
        historyExists = false;
        archiveExists = true;
        return [{}];
      }
      throw new Error(`Unexpected execute: ${sql}`);
    },
    async query(sql, params) {
      if (sql.includes('SHOW COLUMNS FROM punch_issues')) return [[{ Field: 'code' }]];
      if (sql.includes('SHOW COLUMNS FROM nz24_trophy_holders')) {
        const field = sql.match(/LIKE '([^']+)'/)[1];
        if (field === 'competition_year') return [undatedLegacy ? [] : [{ Field: field }]];
        return [statusColumns.has(field) ? [{ Field: field }] : []];
      }
      if (sql.includes('SELECT COUNT(*) AS count FROM nz24_trophy_holders')) return [[{ count: 1 }]];
      if (sql.includes('FROM information_schema.tables')) {
        return [[...(historyExists ? [{ tableName: 'nz24_trophy_history' }] : []), ...(archiveExists ? [{ tableName: 'nz24_trophy_history_legacy' }] : [])]];
      }
      if (sql.includes('HAVING COUNT(DISTINCT BINARY')) {
        const names = new Map();
        for (const holder of history.values()) {
          if (!competitions.has(holder.year)) {
            if (!names.has(holder.year)) names.set(holder.year, new Set());
            names.get(holder.year).add(holder.competitionName);
          }
        }
        return [[...names].filter(([, values]) => values.size > 1).map(([competition_year]) => ({ competition_year }))];
      }
      if (sql.includes('JOIN nz24_trophy_holders n')) {
        return [[...history].filter(([key, old]) => {
          const current = holders.get(key);
          return current && ['name', 'email', 'phone'].some((field) => current[field] !== old[field]);
        }).map(([, holder]) => ({ trophy: holder.trophy, competition_year: holder.year }))];
      }
      if (sql.includes('FROM nz24_competitions') && sql.includes('FOR UPDATE')) {
        return [competitions.has(params[0]) ? [{ competition_year: params[0] }] : []];
      }
      if (sql.includes('LEFT JOIN nz24_trophy_holders')) {
        const year = params[0];
        if (!competitions.has(year)) return [[]];
        const rows = [...holders.values()].filter((holder) => holder.year === year)
          .map(({ trophy, name, email, phone, engraved, returned }) => ({ trophy, name, email, phone, engraved, returned }));
        return [rows.length ? rows : [{ trophy: null }]];
      }
      if (sql.includes('FROM nz24_competitions')) {
        return [[...competitions].map(([year, competitionName]) => ({ year, competitionName })).sort((a, b) => b.year - a.year)];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  process.env.PORT = '0';
  process.env.DB_PASSWORD = 'test';
  process.env.ADMIN_PASSWORD = 'test';
  process.env.SMTP_HOST = '';
  process.env.RESEND_API_KEY = '';
  process.env.EMAIL_FROM = '';

  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
  async function startServer() {
    const originalCreatePool = mysql.createPool;
    const originalListen = express.application.listen;
    let resolveListening;
    const listening = new Promise((resolve) => { resolveListening = resolve; });
    mysql.createPool = () => pool;
    express.application.listen = function (...args) {
      const server = originalListen.apply(this, args);
      servers.push(server);
      server.on('listening', resolveListening);
      return server;
    };
    delete require.cache[require.resolve('./server.js')];
    try {
      require('./server.js');
      await listening;
    } finally {
      mysql.createPool = originalCreatePool;
      express.application.listen = originalListen;
    }
    return servers.at(-1);
  }
  let server = await startServer();
  assert.equal(columnMigrations, 2);
  const request = (path, method, body, token) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-admin-token': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async () => (await (await request('/admin/login', 'POST', { password: 'test' })).json()).token;
  let token = await login();
  assert.equal((await request('/nz24-competitions', 'GET')).status, 401);
  assert.equal((await request('/nz24-competitions/2025', 'DELETE')).status, 401);
  assert.equal((await request('/nz24-competitions/2025/trophies/WJ', 'PUT', {})).status, 401);
  assert.equal((await request('/nz24-competitions/2025/trophies/WJ', 'PATCH', { engraved: true })).status, 401);
  let response = await request('/nz24-competitions', 'GET', undefined, token);
  assert.deepEqual(await response.json(), [{ year: 2025, competitionName: 'Old event' }]);
  response = await request('/nz24-competitions/2025/trophies', 'GET', undefined, token);
  const initial = await response.json();
  assert.deepEqual(initial.map((entry) => entry.trophy), ['WJ', 'MJ', 'XJ', 'WO', 'MO', 'XO', 'WV', 'MV', 'XV', 'WSV', 'MSV', 'XSV', 'WUV', 'MUV', 'XUV', 'OV']);
  assert.equal(initial[0].name, 'Old holder');
  assert.equal(initial[0].engraved, false);
  assert.equal(initial[0].returned, false);
  assert.equal(initial[1].engraved, false);
  assert.equal((await request('/nz24-competitions', 'POST', { year: 2026, competitionName: ' ' }, token)).status, 400);
  assert.equal((await request('/nz24-competitions', 'POST', { year: 2026, competitionName: 'New event' }, token)).status, 201);
  assert.equal((await request('/nz24-competitions', 'POST', { year: 2026, competitionName: 'Duplicate' }, token)).status, 409);
  assert.equal((await request('/nz24-competitions/2026/trophies/NO', 'PUT', { name: '', email: '', phone: '' }, token)).status, 400);
  assert.equal((await request('/nz24-competitions/2026/trophies/WJ', 'PUT', { name: '', email: '', phone: 123 }, token)).status, 400);
  assert.equal((await request('/nz24-competitions/2024/trophies/WJ', 'PUT', { name: '', email: '', phone: '' }, token)).status, 404);
  response = await request('/nz24-competitions/2026/trophies/WJ', 'PUT', { name: ' New holder ', email: '', phone: ' 01234 ' }, token);
  assert.deepEqual(await response.json(), { trophy: 'WJ', name: 'New holder', email: '', phone: '01234' });
  assert.equal((await request('/nz24-competitions/2026/trophies/WJ', 'PATCH', { engraved: 'true' }, token)).status, 400);
  assert.equal((await request('/nz24-competitions/2026/trophies/WJ', 'PATCH', { engraved: true, returned: true }, token)).status, 400);
  assert.equal((await request('/nz24-competitions/2023/trophies/WJ', 'PATCH', { engraved: true }, token)).status, 404);
  response = await request('/nz24-competitions/2026/trophies/WJ', 'PATCH', { engraved: true }, token);
  assert.deepEqual(await response.json(), { trophy: 'WJ', engraved: true });
  assert.equal((await request('/nz24-competitions/2026/trophies/WJ', 'PATCH', { returned: true }, token)).status, 200);
  assert.equal((await request('/nz24-competitions/2026/trophies/MJ', 'PATCH', { returned: true }, token)).status, 200);
  assert.equal((await request('/nz24-competitions/2026/trophies/WJ', 'PUT', { name: 'Updated holder', email: '', phone: '01234' }, token)).status, 200);
  response = await request('/nz24-competitions/2026/trophies', 'GET', undefined, token);
  const updatedHolders = await response.json();
  assert.deepEqual(updatedHolders[0], { trophy: 'WJ', name: 'Updated holder', email: '', phone: '01234', engraved: true, returned: true });
  assert.equal(updatedHolders[1].returned, true);
  assert.equal(updatedHolders[1].name, '');
  assert.equal((await request('/nz24-competitions/2026/trophies/WJ', 'PATCH', { engraved: false }, token)).status, 200);
  assert.equal((await request('/nz24-competitions/2025', 'PATCH', { year: 2026, competitionName: 'Duplicate' }, token)).status, 409);
  assert.equal((await request('/nz24-competitions/2025', 'PATCH', { year: 2024, competitionName: 'Corrected event' }, token)).status, 200);
  assert.equal((await request('/nz24-competitions/2025/trophies', 'GET', undefined, token)).status, 404);
  response = await request('/nz24-competitions/2024/trophies', 'GET', undefined, token);
  assert.equal((await response.json())[0].name, 'Old holder');
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  server = await startServer();
  assert.equal(columnMigrations, 2);
  token = await login();
  response = await request('/nz24-competitions', 'GET', undefined, token);
  assert.deepEqual(await response.json(), [{ year: 2026, competitionName: 'New event' }, { year: 2024, competitionName: 'Corrected event' }]);
  response = await request('/nz24-competitions/2026/trophies', 'GET', undefined, token);
  assert.deepEqual((await response.json())[0], { trophy: 'WJ', name: 'Updated holder', email: '', phone: '01234', engraved: false, returned: true });
  assert.equal((await request('/nz24-competitions/99', 'DELETE', undefined, token)).status, 400);
  assert.equal((await request('/nz24-competitions/2023', 'DELETE', undefined, token)).status, 404);
  failCompetitionDelete = true;
  assert.equal((await request('/nz24-competitions/2026', 'DELETE', undefined, token)).status, 500);
  assert.equal(competitions.has(2026), true);
  assert.equal(holders.get('WJ-2026').name, 'Updated holder');
  assert.equal(holders.get('MJ-2026').returned, true);
  failCompetitionDelete = false;
  assert.equal((await request('/nz24-competitions/2026', 'DELETE', undefined, token)).status, 204);
  assert.equal(holders.has('WJ-2026'), false);
  assert.equal(holders.has('MJ-2026'), false);
  assert.equal(holders.get('WJ-2024').name, 'Old holder');
  assert.equal((await request('/nz24-competitions/2026/trophies', 'GET', undefined, token)).status, 404);
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  server = await startServer();
  token = await login();
  response = await request('/nz24-competitions', 'GET', undefined, token);
  assert.deepEqual(await response.json(), [{ year: 2024, competitionName: 'Corrected event' }]);

  history.clear();
  history.set('WJ-2024', { trophy: 'WJ', year: 2024, competitionName: 'Corrected event', name: 'Conflicting holder', email: '', phone: '' });
  historyExists = true;
  archiveExists = false;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  server = await startServer();
  token = await login();
  response = await request('/nz24-competitions', 'GET', undefined, token);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /holder records conflict/);
  assert.equal(holders.get('WJ-2024').name, 'Old holder');

  history.clear();
  history.set('WJ-2023', { trophy: 'WJ', year: 2023, competitionName: 'First name' });
  history.set('MJ-2023', { trophy: 'MJ', year: 2023, competitionName: 'Second name' });
  historyExists = true;
  archiveExists = false;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  server = await startServer();
  token = await login();
  response = await request('/nz24-competitions', 'GET', undefined, token);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /conflicting competition names.*2023/);
  assert.equal(history.get('MJ-2023').competitionName, 'Second name');

  undatedLegacy = true;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  server = await startServer();
  token = await login();
  response = await request('/nz24-competitions', 'GET', undefined, token);
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Undated trophy holders/);
});
