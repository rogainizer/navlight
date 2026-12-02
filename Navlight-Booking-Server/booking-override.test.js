const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const express = require('express');

test('admin set conflict override is explicit and does not prevent later updates', async (t) => {
  const bookings = [
    { id: 1, navlightSet: 'Set1', pickupDate: '2026-01-01', eventDate: '2026-01-02', returnDate: '2026-01-03', name: 'One', email: 'one@example.test', eventName: 'One', status: 'booked' },
    { id: 2, navlightSet: 'Set2', pickupDate: '2026-01-01', eventDate: '2026-01-02', returnDate: '2026-01-03', name: 'Two', email: 'two@example.test', eventName: 'Two', status: 'booked' },
  ];
  const pool = {
    async getConnection() {
      return { async ping() {}, release() {} };
    },
    async execute(sql, params) {
      if (sql.includes('CREATE TABLE')) return [[]];
      if (sql.includes('UPDATE bookings')) {
        const index = bookings.findIndex((booking) => booking.id === params[6]);
        bookings[index] = JSON.parse(params[5]);
        return [[]];
      }
      throw new Error(`Unexpected execute: ${sql}`);
    },
    async query(sql, params) {
      if (sql.includes('WHERE id = ?')) {
        const booking = bookings.find((item) => item.id === params[0]);
        return [booking ? [{ data: JSON.stringify(booking) }] : []];
      }
      if (sql.includes('SELECT 1 FROM bookings')) {
        const [set, end, start, excludeId] = params;
        const overlap = bookings.some((item) => item.id !== excludeId && item.navlightSet === set && end >= item.pickupDate && start <= item.returnDate);
        return [overlap ? [{}] : []];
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
  const originalCreatePool = mysql.createPool;
  const originalListen = express.application.listen;
  let server;
  let resolveListening;
  const listening = new Promise((resolve) => { resolveListening = resolve; });
  mysql.createPool = () => pool;
  express.application.listen = function (...args) {
    server = originalListen.apply(this, args);
    server.on('listening', resolveListening);
    return server;
  };
  t.after(() => new Promise((resolve, reject) => {
    mysql.createPool = originalCreatePool;
    express.application.listen = originalListen;
    if (!server) return resolve();
    server.close((error) => error ? reject(error) : resolve());
  }));
  require('./server.js');
  try {
    await listening;
  } finally {
    mysql.createPool = originalCreatePool;
    express.application.listen = originalListen;
  }
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const request = (path, method, body, token) => fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { 'x-admin-token': token } : {}) },
    body: JSON.stringify(body),
  });
  const login = await request('/admin/login', 'POST', { password: 'test' });
  const { token } = await login.json();

  const changeSet = { navlightSet: 'Set2' };
  assert.equal((await request('/bookings/1', 'PATCH', { ...changeSet, overrideSetConflict: true })).status, 401);
  assert.equal((await request('/bookings/1', 'PATCH', changeSet, token)).status, 409);
  assert.equal((await request('/bookings/1', 'PATCH', { ...changeSet, overrideSetConflict: 'true' }, token)).status, 409);
  const overridden = await request('/bookings/1', 'PATCH', { ...changeSet, overrideSetConflict: true }, token);
  assert.equal(overridden.status, 200);
  const saved = await overridden.json();
  assert.equal(saved.navlightSet, 'Set2');
  assert.equal(Object.hasOwn(saved, 'overrideSetConflict'), false);
  assert.equal(Object.hasOwn(bookings[0], 'overrideSetConflict'), false);

  assert.equal((await request('/bookings/1', 'PATCH', { status: 'pickedup' }, token)).status, 200);
  assert.equal((await request('/bookings/1', 'PATCH', { status: 'returned' }, token)).status, 200);
  assert.equal((await request('/bookings/1', 'PATCH', { pickupDate: '2025-12-31', overrideSetConflict: true }, token)).status, 409);
  assert.equal((await request('/bookings', 'POST', { ...bookings[0], id: 3, overrideSetConflict: true })).status, 409);
});
