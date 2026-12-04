const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const express = require('express');

test('upgrades existing punch issues and persists optional codes', async (t) => {
  let hasCodeColumn = false;
  let migrations = 0;
  const issues = [{ id: 1, navlight_set: 'Set1', punch: '101', code: '', issue: 'Old issue', resolution: '', status: 'open', date_opened: '2026-01-01', date_resolved: null }];
  const pool = {
    async getConnection() {
      return { async ping() {}, release() {} };
    },
    async execute(sql, params) {
      if (sql.includes('CREATE TABLE')) return [[]];
      if (sql.includes('INSERT INTO nz24_competitions')) return [{}];
      if (sql.includes('ALTER TABLE punch_issues')) {
        assert.match(sql, /ADD COLUMN code VARCHAR\(64\)/);
        hasCodeColumn = true;
        migrations += 1;
        return [[]];
      }
      if (sql.includes('INSERT INTO punch_issues')) {
        assert.match(sql, /\(navlight_set, punch, code, issue/);
        const [navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved] = params;
        const id = issues.length + 1;
        issues.push({ id, navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved });
        return [{ insertId: id }];
      }
      if (sql.includes('UPDATE punch_issues')) {
        assert.match(sql, /punch = \?, code = \?/);
        const [navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved, id] = params;
        const index = issues.findIndex((entry) => entry.id === id);
        issues[index] = { id, navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved };
        return [{}];
      }
      throw new Error(`Unexpected execute: ${sql}`);
    },
    async query(sql, params) {
      if (sql.includes('SHOW COLUMNS FROM punch_issues')) return [hasCodeColumn ? [{ Field: 'code' }] : []];
      if (sql.includes('SHOW COLUMNS FROM nz24_trophy_holders')) return [[{ Field: 'competition_year' }]];
      if (sql.includes('FROM information_schema.tables')) return [[]];
      if (sql.includes('FROM nz24_trophy_history h')) return [[]];
      if (sql.includes('FROM punch_issues')) {
        assert.match(sql, /punch, code, issue/);
        return [params ? issues.filter((entry) => entry.id === params[0]) : issues];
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

  const server = await startServer();
  assert.equal(migrations, 1);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, method, body, token) => fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-admin-token': token } : {}) },
    body: JSON.stringify(body),
  });
  const { token } = await (await request('/admin/login', 'POST', { password: 'test' })).json();
  let result = await request('/punch-issues', 'GET', undefined, token);
  assert.equal((await result.json())[0].code, '');
  result = await request('/punch-issues', 'POST', { set: 'Set1', punch: '102', issue: 'Broken', code: ' A12 ' }, token);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).code, 'A12');
  result = await request('/punch-issues/2', 'PATCH', { issue: 'Updated' }, token);
  assert.equal((await result.json()).code, 'A12');
  result = await request('/punch-issues/2', 'PATCH', { code: '' }, token);
  assert.equal((await result.json()).code, '');
  result = await request('/punch-issues/2', 'PATCH', { code: 'x'.repeat(65) }, token);
  assert.equal(result.status, 400);
  assert.equal(issues[1].code, '');
  result = await request('/punch-issues', 'POST', { set: 'Set1', punch: '103', issue: 'Optional' }, token);
  assert.equal(result.status, 201);
  assert.equal((await result.json()).code, '');

  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await startServer();
  assert.equal(migrations, 1);
});
