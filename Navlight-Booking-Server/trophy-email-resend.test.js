const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const express = require('express');
const resendPath = require.resolve('resend');
const originalResend = require('resend');

test('Resend must confirm a queued message', async (t) => {
  const sent = [];
  let response = { data: null, error: null };
  class FakeResend {
    constructor() {
      this.emails = { send: async (message) => { sent.push(message); return response; } };
    }
  }
  const pool = {
    async getConnection() { return { async ping() {}, release() {} }; },
    async execute(sql) {
      if (sql.includes('CREATE TABLE')) return [[]];
      throw new Error(`Unexpected execute: ${sql}`);
    },
    async query(sql) {
      if (sql.includes('SHOW COLUMNS FROM nz24_trophy_holders')) return [[{ Field: 'existing' }]];
      if (sql.includes('SHOW COLUMNS FROM punch_issues')) return [[{ Field: 'code' }]];
      if (sql.includes('FROM information_schema.tables')) return [[]];
      if (sql.includes('LEFT JOIN nz24_trophy_holders')) {
        return [[{ competitionName: 'Event', trophy: 'WJ', name: 'Holder', email: 'holder@example.test', phone: '' }]];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  process.env.PORT = '0';
  process.env.DB_PASSWORD = 'test';
  process.env.ADMIN_PASSWORD = 'test';
  process.env.RESEND_API_KEY = 'test';
  process.env.EMAIL_FROM = 'sender@example.test';
  process.env.EMAIL_CC = '';
  process.env.SMTP_HOST = '';
  const originalCreatePool = mysql.createPool;
  const originalListen = express.application.listen;
  let server;
  let ready;
  const listening = new Promise((resolve) => { ready = resolve; });
  mysql.createPool = () => pool;
  require.cache[resendPath].exports = { ...originalResend, Resend: FakeResend };
  express.application.listen = function (...args) {
    server = originalListen.apply(this, args);
    server.on('listening', ready);
    return server;
  };
  t.after(async () => {
    mysql.createPool = originalCreatePool;
    require.cache[resendPath].exports = originalResend;
    express.application.listen = originalListen;
    if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  delete require.cache[require.resolve('./server.js')];
  try {
    require('./server.js');
    await listening;
  } finally {
    mysql.createPool = originalCreatePool;
    require.cache[resendPath].exports = originalResend;
    express.application.listen = originalListen;
  }
  const request = (path, method, body, token) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-admin-token': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const { token } = await (await request('/admin/login', 'POST', { password: 'test' })).json();
  const preview = await (await request('/nz24-competitions/2025/trophy-email', 'GET', undefined, token)).json();
  const body = { message: 'Test message', competitionName: preview.competitionName, recipients: preview.recipients };
  let result = await (await request('/nz24-competitions/2025/trophy-email', 'POST', body, token)).json();
  assert.equal(result.results[0].status, 'unconfirmed');
  response = { data: { id: 'queued' }, error: null };
  result = await (await request('/nz24-competitions/2025/trophy-email', 'POST', body, token)).json();
  assert.equal(result.results[0].status, 'accepted');
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].to, ['holder@example.test']);
  assert.equal(sent[0].text, 'Test message');
});
