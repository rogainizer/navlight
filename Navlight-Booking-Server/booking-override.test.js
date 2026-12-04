const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const express = require('express');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');

test('booking updates and insurance invoices', async (t) => {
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
      if (sql.includes('INSERT INTO nz24_competitions')) return [{}];
      if (sql.includes('INSERT INTO bookings')) {
        bookings.push(JSON.parse(params[6]));
        return [[]];
      }
      if (sql.includes('UPDATE bookings')) {
        const index = bookings.findIndex((booking) => booking.id === params[6]);
        bookings[index] = JSON.parse(params[5]);
        return [[]];
      }
      throw new Error(`Unexpected execute: ${sql}`);
    },
    async query(sql, params) {
      if (sql.includes('SHOW COLUMNS FROM punch_issues')) return [[{ Field: 'code' }]];
      if (sql.includes('SHOW COLUMNS FROM nz24_trophy_holders')) return [[{ Field: 'competition_year' }]];
      if (sql.includes('FROM information_schema.tables')) return [[]];
      if (sql.includes('FROM nz24_trophy_history h')) return [[]];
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
  process.env.SMTP_HOST = 'test';
  process.env.SMTP_USER = 'test';
  process.env.SMTP_PASS = 'test';
  process.env.RESEND_API_KEY = '';
  process.env.EMAIL_FROM = 'test@example.test';
  process.env.EMAIL_CC = '';
  process.env.NAVLIGHT_FINANCIAL_CONTROLLER_EMAIL = '';
  process.env.BANK_ACCOUNT_NUMBER = 'test-account';
  process.env.INVOICE_UNIT_CHARGE = '2';
  process.env.MISSING_PUNCH_CHARGE = '200';
  const originalCreatePool = mysql.createPool;
  const originalListen = express.application.listen;
  const originalCreateTransport = nodemailer.createTransport;
  const originalPdfText = PDFDocument.prototype.text;
  const emails = [];
  const pdfLines = [];
  nodemailer.createTransport = () => ({ sendMail: async (message) => { emails.push(message); } });
  PDFDocument.prototype.text = function (text, ...args) {
    pdfLines.push(String(text));
    return originalPdfText.call(this, text, ...args);
  };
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
    nodemailer.createTransport = originalCreateTransport;
    PDFDocument.prototype.text = originalPdfText;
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
  assert.equal((await request('/bookings/1', 'PATCH', { competitorsEntered: 10 }, token)).status, 200);
  const legacyInvoice = await request('/bookings/1/invoice-preview', 'GET', undefined, token);
  assert.equal(legacyInvoice.status, 200);
  assert.equal((await legacyInvoice.json()).invoice.insurance, null);

  const newBooking = { navlightSet: 'Set1', pickupDate: '2027-01-01', eventDate: '2027-01-02', returnDate: '2027-01-03', name: 'Test', email: 'test@example.test', eventName: 'Insurance event' };
  assert.equal((await request('/bookings', 'POST', { ...newBooking, insuranceOption: 'invalid' })).status, 400);
  const created = await request('/bookings', 'POST', { ...newBooking, insuranceOption: 'series' });
  assert.equal(created.status, 201);
  const insuredBooking = await created.json();
  assert.equal(insuredBooking.insuranceOption, 'series');
  assert.match(emails.at(-1).text, /Insurance: Series event up to 3 hours: \$2\.00 per adult, capped at \$250\.00/);
  assert.match(emails.at(-1).text, /number of competitors entered/);
  const longBooking = await request('/bookings', 'POST', { ...newBooking, pickupDate: '2028-01-01', eventDate: '2028-01-02', returnDate: '2028-01-03', insuranceOption: 'long' });
  assert.equal(longBooking.status, 201);
  assert.match(emails.at(-1).text, /Insurance: Longer or one-off event: \$2\.00 per adult, capped at \$500\.00/);
  const uninsuredBooking = await request('/bookings', 'POST', { ...newBooking, pickupDate: '2029-01-01', eventDate: '2029-01-02', returnDate: '2029-01-03' });
  assert.equal(uninsuredBooking.status, 201);
  assert.equal((await uninsuredBooking.json()).insuranceOption, 'none');
  assert.doesNotMatch(emails.at(-1).text, /Insurance:/);
  const path = `/bookings/${insuredBooking.id}`;
  assert.equal((await request(path, 'PATCH', { status: 'returned', competitorsEntered: 125, courierCost: 10, returnMissingPunches: ['10'] }, token)).status, 200);
  const preview = async () => {
    const response = await request(`${path}/invoice-preview`, 'GET', undefined, token);
    assert.equal(response.status, 200);
    return (await response.json()).invoice;
  };
  let invoice = await preview();
  assert.equal(invoice.insurance.charge, 250);
  assert.equal(invoice.totalCharge, 710);
  for (const [option, count, charge] of [
    ['series', 0, 0], ['series', 124, 248], ['series', 126, 250],
    ['long', 249, 498], ['long', 250, 500], ['long', 251, 500],
  ]) {
    assert.equal((await request(path, 'PATCH', { insuranceOption: option, competitorsEntered: count }, token)).status, 200);
    invoice = await preview();
    assert.equal(invoice.insurance.charge, charge);
    assert.equal(invoice.totalCharge, count * 2 + charge + 210);
  }
  const pdf = await request(`${path}/invoice-pdf`, 'GET', undefined, token);
  assert.equal(pdf.status, 200);
  assert.match(pdfLines.join('\n'), /Insurance \(Longer or one-off event\): 251 competitors × \$2\.00, capped at \$500\.00 = \$500\.00/);
  const sent = await request(`${path}/send-invoice`, 'POST', undefined, token);
  assert.equal(sent.status, 200);
  assert.match(emails.at(-1).text, /Insurance \(Longer or one-off event\): 251 competitors × \$2\.00, capped at \$500\.00 = \$500\.00/);
  assert.match(emails.at(-1).text, /Total charge: \$1212\.00/);
  assert.equal((await request(path, 'PATCH', { insuranceOption: 'invalid' }, token)).status, 400);
  assert.equal((await request(path, 'PATCH', { competitorsEntered: -1 }, token)).status, 200);
  for (const [endpoint, method] of [['invoice-preview', 'GET'], ['invoice-pdf', 'GET'], ['send-invoice', 'POST']]) {
    assert.equal((await request(`${path}/${endpoint}`, method, undefined, token)).status, 400);
  }
  assert.equal((await request(path, 'PATCH', { insuranceOption: 'none', competitorsEntered: 10 }, token)).status, 200);
  invoice = await preview();
  assert.equal(invoice.insurance, null);
  assert.equal(invoice.totalCharge, 230);
});
