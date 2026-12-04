const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const express = require('express');
const nodemailer = require('nodemailer');

test('trophy emails preview recipients and report individual send results', async (t) => {
  const rows = [
    { competitionName: 'NZ24 Test', trophy: 'MJ', name: 'Holder', email: 'same@example.test', phone: '' },
    { competitionName: 'NZ24 Test', trophy: 'MO', name: 'Missing', email: '', phone: '' },
    { competitionName: 'NZ24 Test', trophy: 'MV', name: 'Invalid', email: 'bad,address@example.test', phone: '' },
    { competitionName: 'NZ24 Test', trophy: 'OV', name: 'Other', email: 'fail@example.test', phone: '', returned: 1 },
    { competitionName: 'NZ24 Test', trophy: 'WJ', name: 'Holder', email: 'SAME@example.test', phone: '', returned: 1 },
    { competitionName: 'NZ24 Test', trophy: 'WO', name: 'Rejected', email: 'rejected@example.test', phone: '' },
    { competitionName: 'NZ24 Test', trophy: 'WV', name: '', email: '', phone: '' },
    { competitionName: 'NZ24 Test', trophy: 'XJ', name: 'Unconfirmed', email: 'unknown@example.test', phone: '' },
    { competitionName: 'NZ24 Test', trophy: 'XO', name: 'Invalid', email: 'bad\u0000@example.test', phone: '' },
  ];
  const pool = {
    async getConnection() { return { async ping() {}, release() {} }; },
    async execute(sql) {
      if (sql.includes('CREATE TABLE')) return [[]];
      throw new Error(`Unexpected execute: ${sql}`);
    },
    async query(sql, params) {
      if (sql.includes('SHOW COLUMNS FROM nz24_trophy_holders')) return [[{ Field: 'existing' }]];
      if (sql.includes('SHOW COLUMNS FROM punch_issues')) return [[{ Field: 'code' }]];
      if (sql.includes('FROM information_schema.tables')) return [[]];
      if (sql.includes('LEFT JOIN nz24_trophy_holders')) return [params[0] === 2025 ? rows : []];
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  process.env.PORT = '0';
  process.env.DB_PASSWORD = 'test';
  process.env.ADMIN_PASSWORD = 'test';
  process.env.SMTP_HOST = 'smtp.test';
  process.env.SMTP_USER = 'user';
  process.env.SMTP_PASS = 'test';
  process.env.RESEND_API_KEY = '';
  process.env.EMAIL_FROM = 'sender@example.test';
  process.env.EMAIL_CC = '';
  const messages = [];
  const originalCreatePool = mysql.createPool;
  const originalListen = express.application.listen;
  const originalTransport = nodemailer.createTransport;
  let server;
  let ready;
  const listening = new Promise((resolve) => { ready = resolve; });
  mysql.createPool = () => pool;
  nodemailer.createTransport = () => ({
    async sendMail(message) {
      messages.push(message);
      if (message.to === 'fail@example.test') throw new Error('Temporary service error');
      if (message.to === 'rejected@example.test') return { rejected: [message.to] };
      if (message.to === 'unknown@example.test') return {};
      return { accepted: [message.to], rejected: [] };
    },
  });
  express.application.listen = function (...args) {
    server = originalListen.apply(this, args);
    server.on('listening', ready);
    return server;
  };
  t.after(async () => {
    mysql.createPool = originalCreatePool;
    nodemailer.createTransport = originalTransport;
    express.application.listen = originalListen;
    if (server?.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  delete require.cache[require.resolve('./server.js')];
  try {
    require('./server.js');
    await listening;
  } finally {
    mysql.createPool = originalCreatePool;
    nodemailer.createTransport = originalTransport;
    express.application.listen = originalListen;
  }
  const request = (path, method, body, token) => fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-admin-token': token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const { token } = await (await request('/admin/login', 'POST', { password: 'test' })).json();
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'GET')).status, 401);
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', {})).status, 401);
  assert.equal((await request('/nz24-competitions/2024/trophy-email', 'GET', undefined, token)).status, 404);
  assert.equal((await request('/nz24-competitions/2025/trophy-email?excludeReturned=1', 'GET', undefined, token)).status, 400);
  let response = await request('/nz24-competitions/2025/trophy-email', 'GET', undefined, token);
  const preview = await response.json();
  assert.deepEqual(preview, {
    competitionName: 'NZ24 Test',
    recipients: [
      { email: 'same@example.test', trophies: ['MJ', 'WJ'] },
      { email: 'fail@example.test', trophies: ['OV'] },
      { email: 'rejected@example.test', trophies: ['WO'] },
      { email: 'unknown@example.test', trophies: ['XJ'] },
    ],
    skipped: [
      { trophy: 'MO', reason: 'Missing email address' },
      { trophy: 'MV', reason: 'Invalid email address' },
      { trophy: 'XO', reason: 'Invalid email address' },
    ],
  });
  assert.equal(messages.length, 0);
  const body = { message: 'Edited engraving request', recipients: preview.recipients, competitionName: preview.competitionName };
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', { ...body, message: ' ' }, token)).status, 400);
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', { ...body, competitionName: 'Old name' }, token)).status, 409);
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', { ...body, recipients: preview.recipients.slice(1) }, token)).status, 409);
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', { ...body, excludeReturned: 'true' }, token)).status, 400);
  assert.equal(messages.length, 0);
  response = await request('/nz24-competitions/2025/trophy-email', 'POST', body, token);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result.results.map((entry) => entry.status), ['accepted', 'unconfirmed', 'unconfirmed', 'unconfirmed']);
  assert.match(result.results[1].error, /Temporary service error/);
  assert.match(result.results[2].error, /rejected/);
  assert.match(result.results[3].error, /did not confirm/);
  assert.deepEqual(result.skipped, preview.skipped);
  assert.deepEqual(messages.map((message) => message.to), ['same@example.test', 'fail@example.test', 'rejected@example.test', 'unknown@example.test']);
  assert.ok(messages.every((message) => message.text === body.message && message.subject === 'NZ24 trophy engraving: 2025 NZ24 Test'));
  response = await request('/nz24-competitions/2025/trophy-email?excludeReturned=true', 'GET', undefined, token);
  const filtered = await response.json();
  assert.deepEqual(filtered.recipients, [
    { email: 'same@example.test', trophies: ['MJ'] },
    { email: 'rejected@example.test', trophies: ['WO'] },
    { email: 'unknown@example.test', trophies: ['XJ'] },
  ]);
  assert.ok(filtered.skipped.some((entry) => entry.trophy === 'OV' && entry.reason === 'Trophy returned'));
  assert.ok(filtered.skipped.some((entry) => entry.trophy === 'WJ' && entry.reason === 'Trophy returned'));
  const filteredBody = { ...body, recipients: filtered.recipients, excludeReturned: true };
  rows[0].returned = 1;
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', filteredBody, token)).status, 409);
  assert.equal(messages.length, 4);
  rows[0].returned = 0;
  response = await request('/nz24-competitions/2025/trophy-email', 'POST', filteredBody, token);
  const filteredResult = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(filteredResult.results.map((entry) => entry.email), filtered.recipients.map((entry) => entry.email));
  assert.deepEqual(filteredResult.skipped, filtered.skipped);
  assert.deepEqual(messages.slice(4).map((message) => message.to), ['same@example.test', 'rejected@example.test', 'unknown@example.test']);
  rows.forEach((row) => { row.returned = 1; });
  const none = await (await request('/nz24-competitions/2025/trophy-email?excludeReturned=true', 'GET', undefined, token)).json();
  assert.deepEqual(none.recipients, []);
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', { ...body, recipients: [], excludeReturned: true }, token)).status, 400);
  assert.equal(messages.length, 7);
  rows[0].email = 'changed@example.test';
  assert.equal((await request('/nz24-competitions/2025/trophy-email', 'POST', body, token)).status, 409);
  assert.equal(messages.length, 7);
});
