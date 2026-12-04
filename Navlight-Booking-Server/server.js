
const express = require('express');
const cors = require('cors');
const nodemailer = require('nodemailer');
const { Resend } = require('resend');
const PDFDocument = require('pdfkit');
const mysql = require('mysql2/promise');
require('dotenv').config();

const app = express();
const api = express.Router();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json());

const DB_HOST = process.env.DB_HOST || 'localhost';
const DB_PORT = process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306;
const DB_USER = process.env.DB_USER || 'root';
const DB_PASSWORD = process.env.DB_PASSWORD;
const DB_NAME = process.env.DB_NAME || 'navlight';

if (!DB_USER || !DB_PASSWORD || !DB_NAME) {
  throw new Error('Database credentials (DB_USER, DB_PASSWORD, DB_NAME) must be provided via environment variables.');
}

console.log(`Connecting to database at ${DB_HOST}:${DB_PORT} as ${DB_USER} for ${DB_NAME} with password ${DB_PASSWORD}`);
const pool = mysql.createPool({
  host: DB_HOST,
  port: DB_PORT,
  user: DB_USER,
  password: DB_PASSWORD,
  database: DB_NAME,
  waitForConnections: true,
  connectionLimit: 10,
});

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const trophyCodes = ['WJ', 'MJ', 'XJ', 'WO', 'MO', 'XO', 'WV', 'MV', 'XV', 'WSV', 'MSV', 'XSV', 'WUV', 'MUV', 'XUV', 'OV'];
let trophyMigrationError = '';

const smtpHost = process.env.SMTP_HOST;
const smtpPort = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 587;
const smtpSecure = process.env.SMTP_SECURE === 'true';
const smtpUser = process.env.SMTP_USER;
const smtpPass = process.env.SMTP_PASS;
const emailFrom = process.env.EMAIL_FROM || smtpUser;
const configuredCcEmail = process.env.EMAIL_CC || '';
const resendApiKey = process.env.RESEND_API_KEY || '';
const invoiceUnitCharge = process.env.INVOICE_UNIT_CHARGE
  ? Number(process.env.INVOICE_UNIT_CHARGE)
  : 2;
const missingPunchUnitCharge = process.env.MISSING_PUNCH_CHARGE
  ? Number(process.env.MISSING_PUNCH_CHARGE)
  : 200;
const insuranceUnitCharge = 2;
const insuranceOptions = {
  none: null,
  series: { label: 'Series event up to 3 hours', cap: 250 },
  long: { label: 'Longer or one-off event', cap: 500 },
};
const isValidInsuranceOption = (value) => typeof value === 'string' && Object.hasOwn(insuranceOptions, value);
const bankAccountName = process.env.BANK_ACCOUNT_NAME || '';
const bankAccountNumber = process.env.BANK_ACCOUNT_NUMBER || '';
const financialControllerEmail = process.env.NAVLIGHT_FINANCIAL_CONTROLLER_EMAIL || '';
const auditBccEmail = 'rogainizer.nz@gmail.com';

function buildBcc(...emails) {
  const list = emails.map((email) => String(email || '').trim()).filter(Boolean);
  return [...new Set(list)].join(', ');
}

const emailTransporter = smtpHost && smtpUser && smtpPass
  ? nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    })
  : null;
const resendClient = resendApiKey ? new Resend(resendApiKey) : null;
const hasEmailSender = Boolean(emailFrom && (resendClient || emailTransporter));

function parseRecipients(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function mergeRecipients(...values) {
  return [...new Set(values.flatMap(parseRecipients))];
}

async function sendEmail({ to, cc, bcc, subject, text }) {
  if (!emailFrom) {
    throw new Error('Email is not configured: EMAIL_FROM is missing.');
  }

  const toRecipients = parseRecipients(to);
  const ccRecipients = mergeRecipients(configuredCcEmail, cc);
  const bccRecipients = parseRecipients(bcc);

  if (resendClient) {
    const result = await resendClient.emails.send({
      from: emailFrom,
      to: toRecipients,
      ...(ccRecipients.length ? { cc: ccRecipients } : {}),
      ...(bccRecipients.length ? { bcc: bccRecipients } : {}),
      subject,
      text,
    });

    if (result?.error) {
      const resendMessage =
        typeof result.error === 'string'
          ? result.error
          : result.error.message || JSON.stringify(result.error);
      throw new Error(`Resend email send failed: ${resendMessage}`);
    }

    if (result?.data?.id) {
      console.log(`Resend email queued with id ${result.data.id} for ${toRecipients.join(', ')}`);
    }

    return result;
  }

  if (emailTransporter) {
    return emailTransporter.sendMail({
      from: emailFrom,
      to: toRecipients.join(', '),
      ...(ccRecipients.length ? { cc: ccRecipients.join(', ') } : {}),
      ...(bccRecipients.length ? { bcc: bccRecipients.join(', ') } : {}),
      subject,
      text,
    });
  }

  throw new Error('Email is not configured: set RESEND_API_KEY or SMTP settings.');
}

// Simple admin password (in production, use env var and HTTPS)
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
if (!ADMIN_PASSWORD) {
  throw new Error('ADMIN_PASSWORD must be set to secure admin endpoints.');
}

// In-memory token store (for demo; use sessions/DB for production)
const adminTokens = new Set();

// POST /admin/login
api.post('/admin/login', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    // Issue a simple token
    const token = Math.random().toString(36).slice(2) + Date.now();
    adminTokens.add(token);
    res.json({ token });
  } else {
    res.status(401).json({ error: 'Invalid password' });
  }
});

// Middleware to check admin token
function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'];
  if (adminTokens.has(token)) return next();
  res.status(401).json({ error: 'Unauthorized' });
}

function parseBookingRow(row) {
  if (!row) return null;
  const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
  if (!data.id) {
    data.id = row.id;
  }
  return data;
}

async function getAllBookings() {
  const [rows] = await pool.query('SELECT data FROM bookings ORDER BY pickup_date');
  return rows.map(parseBookingRow);
}

async function findBookingById(id) {
  const [rows] = await pool.query('SELECT data FROM bookings WHERE id = ? LIMIT 1', [id]);
  return parseBookingRow(rows[0]);
}

async function insertBookingRecord(booking) {
  await pool.execute(
    `INSERT INTO bookings (id, navlight_set, pickup_date, event_date, return_date, status, data)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      booking.id,
      booking.navlightSet,
      booking.pickupDate,
      booking.eventDate,
      booking.returnDate,
      booking.status,
      JSON.stringify(booking),
    ],
  );
}

async function updateBookingRecord(booking) {
  await pool.execute(
    `UPDATE bookings
     SET navlight_set = ?, pickup_date = ?, event_date = ?, return_date = ?, status = ?, data = ?, updated_at = NOW()
     WHERE id = ?`,
    [
      booking.navlightSet,
      booking.pickupDate,
      booking.eventDate,
      booking.returnDate,
      booking.status,
      JSON.stringify(booking),
      booking.id,
    ],
  );
}

async function deleteBookingRecord(id) {
  await pool.execute('DELETE FROM bookings WHERE id = ?', [id]);
}

function parsePunchIssueRow(row) {
  if (!row) return null;

  return {
    id: row.id,
    set: row.navlight_set,
    punch: row.punch,
    code: row.code || '',
    issue: row.issue,
    resolution: row.resolution || '',
    status: row.status,
    dateOpened: row.date_opened,
    dateResolved: row.date_resolved,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function currentDateString() {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function normalizeOptionalDate(value) {
  if (value == null) return null;

  const trimmed = String(value).trim();
  if (!trimmed) return null;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { error: 'Dates must use YYYY-MM-DD format.' };
  }

  return trimmed;
}

async function getAllPunchIssues() {
  const [rows] = await pool.query(`
    SELECT id, navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved, created_at, updated_at
    FROM punch_issues
    ORDER BY status = 'resolved', date_opened DESC, updated_at DESC, id DESC
  `);
  return rows.map(parsePunchIssueRow);
}

async function createPunchIssueRecord(issue) {
  const [result] = await pool.execute(
    `INSERT INTO punch_issues (navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [issue.set, issue.punch, issue.code, issue.issue, issue.resolution || '', issue.status, issue.dateOpened, issue.dateResolved],
  );

  const [rows] = await pool.query(
    `SELECT id, navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved, created_at, updated_at
     FROM punch_issues
     WHERE id = ?
     LIMIT 1`,
    [result.insertId],
  );

  return parsePunchIssueRow(rows[0]);
}

async function updatePunchIssueRecord(id, issue) {
  await pool.execute(
    `UPDATE punch_issues
     SET navlight_set = ?, punch = ?, code = ?, issue = ?, resolution = ?, status = ?, date_opened = ?, date_resolved = ?, updated_at = NOW()
     WHERE id = ?`,
    [issue.set, issue.punch, issue.code, issue.issue, issue.resolution || '', issue.status, issue.dateOpened, issue.dateResolved, id],
  );

  const [rows] = await pool.query(
    `SELECT id, navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved, created_at, updated_at
     FROM punch_issues
     WHERE id = ?
     LIMIT 1`,
    [id],
  );

  return parsePunchIssueRow(rows[0]);
}

async function findPunchIssueById(id) {
  const [rows] = await pool.query(
    `SELECT id, navlight_set, punch, code, issue, resolution, status, date_opened, date_resolved, created_at, updated_at
     FROM punch_issues
     WHERE id = ?
     LIMIT 1`,
    [id],
  );

  return parsePunchIssueRow(rows[0]);
}

async function deletePunchIssueRecord(id) {
  await pool.execute('DELETE FROM punch_issues WHERE id = ?', [id]);
}

function normalizePunchIssuePayload(payload, currentIssue) {
  const normalizedOpenedDate = normalizeOptionalDate(payload?.dateOpened ?? currentIssue?.dateOpened ?? null);
  if (normalizedOpenedDate && typeof normalizedOpenedDate === 'object' && normalizedOpenedDate.error) {
    return normalizedOpenedDate;
  }

  const normalizedResolvedDate = normalizeOptionalDate(payload?.dateResolved ?? currentIssue?.dateResolved ?? null);
  if (normalizedResolvedDate && typeof normalizedResolvedDate === 'object' && normalizedResolvedDate.error) {
    return normalizedResolvedDate;
  }

  const normalized = {
    set: String(payload?.set ?? currentIssue?.set ?? '').trim(),
    punch: String(payload?.punch ?? currentIssue?.punch ?? '').trim(),
    code: String(payload?.code ?? currentIssue?.code ?? '').trim(),
    issue: String(payload?.issue ?? currentIssue?.issue ?? '').trim(),
    resolution: String(payload?.resolution ?? currentIssue?.resolution ?? '').trim(),
    status: String(payload?.status ?? currentIssue?.status ?? 'open').trim().toLowerCase(),
    dateOpened: normalizedOpenedDate || currentDateString(),
    dateResolved: normalizedResolvedDate,
  };

  if (!normalized.set || !normalized.punch || !normalized.issue) {
    return { error: 'Set, punch, and issue are required.' };
  }

  if ([...normalized.code].length > 64) {
    return { error: 'Code must be at most 64 characters.' };
  }

  if (!['open', 'resolved'].includes(normalized.status)) {
    return { error: 'Status must be either open or resolved.' };
  }

  if (normalized.status === 'resolved') {
    normalized.dateResolved = normalized.dateResolved || currentDateString();
  } else {
    normalized.dateResolved = null;
  }

  return { value: normalized };
}

async function hasDateConflict(navlightSet, pickupDate, returnDate, excludeId) {
  const params = [navlightSet, returnDate, pickupDate];
  let query =
    'SELECT 1 FROM bookings WHERE navlight_set = ? AND NOT (? < pickup_date OR ? > return_date)';
  if (excludeId) {
    query += ' AND id <> ?';
    params.push(excludeId);
  }
  query += ' LIMIT 1';
  const [rows] = await pool.query(query, params);
  return rows.length > 0;
}

async function ensureDatabaseConnection(retries = 10) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const connection = await pool.getConnection();
      await connection.ping();
      connection.release();
      return;
    } catch (error) {
      if (attempt === retries) {
        throw error;
      }
      await sleep(attempt * 500);
    }
  }
}

async function initializeDatabase() {
  await ensureDatabaseConnection();
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS bookings (
      id BIGINT NOT NULL,
      navlight_set VARCHAR(64) NOT NULL,
      pickup_date DATE NOT NULL,
      event_date DATE NOT NULL,
      return_date DATE NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'booked',
      data JSON NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_navlight_dates (navlight_set, pickup_date, return_date)
    )
  `);

  await pool.execute(`
    CREATE TABLE IF NOT EXISTS punch_issues (
      id BIGINT NOT NULL AUTO_INCREMENT,
      navlight_set VARCHAR(64) NOT NULL,
      punch VARCHAR(64) NOT NULL,
      code VARCHAR(64) NOT NULL DEFAULT '',
      issue TEXT NOT NULL,
      resolution TEXT NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'open',
      date_opened DATE NOT NULL DEFAULT (CURRENT_DATE),
      date_resolved DATE NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_punch_issues_status (status, updated_at),
      KEY idx_punch_issues_set_punch (navlight_set, punch)
    )
  `);
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS nz24_competitions (
      competition_year SMALLINT UNSIGNED NOT NULL PRIMARY KEY,
      competition_name VARCHAR(255) NOT NULL
    )
  `);
  await initializeTrophyHolders();
  const [codeColumns] = await pool.query("SHOW COLUMNS FROM punch_issues LIKE 'code'");
  if (codeColumns.length === 0) {
    try {
      await pool.execute("ALTER TABLE punch_issues ADD COLUMN code VARCHAR(64) NOT NULL DEFAULT ''");
    } catch (error) {
      if (error.code !== 'ER_DUP_FIELDNAME') throw error;
    }
  }
}

async function initializeTrophyHolders() {
  trophyMigrationError = '';
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS nz24_trophy_holders (
      trophy VARCHAR(3) NOT NULL,
      competition_year SMALLINT UNSIGNED NOT NULL,
      name VARCHAR(255) NOT NULL DEFAULT '',
      email VARCHAR(255) NOT NULL DEFAULT '',
      phone VARCHAR(64) NOT NULL DEFAULT '',
      engraved BOOLEAN NOT NULL DEFAULT FALSE,
      returned BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (trophy, competition_year),
      CONSTRAINT fk_nz24_holder_competition FOREIGN KEY (competition_year)
        REFERENCES nz24_competitions (competition_year) ON UPDATE CASCADE
    )
  `);
  const [yearColumns] = await pool.query("SHOW COLUMNS FROM nz24_trophy_holders LIKE 'competition_year'");
  if (!yearColumns.length) {
    const [legacyRows] = await pool.query('SELECT COUNT(*) AS count FROM nz24_trophy_holders');
    if (legacyRows[0].count) {
      trophyMigrationError = 'Undated trophy holders require a competition year before migration. Preserve and resolve the records in nz24_trophy_holders before restarting.';
      console.error(trophyMigrationError);
      return;
    }
    await pool.execute(`
      ALTER TABLE nz24_trophy_holders
      ADD COLUMN competition_year SMALLINT UNSIGNED NOT NULL,
      DROP PRIMARY KEY,
      ADD PRIMARY KEY (trophy, competition_year),
      ADD CONSTRAINT fk_nz24_holder_competition FOREIGN KEY (competition_year)
        REFERENCES nz24_competitions (competition_year) ON UPDATE CASCADE
    `);
  }
  for (const column of ['engraved', 'returned']) {
    const [columns] = await pool.query(`SHOW COLUMNS FROM nz24_trophy_holders LIKE '${column}'`);
    if (!columns.length) {
      try {
        await pool.execute(`ALTER TABLE nz24_trophy_holders ADD COLUMN \`${column}\` BOOLEAN NOT NULL DEFAULT FALSE`);
      } catch (error) {
        if (error.code !== 'ER_DUP_FIELDNAME') throw error;
      }
    }
  }
  const [tables] = await pool.query(`
    SELECT table_name AS tableName FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_name IN ('nz24_trophy_history', 'nz24_trophy_history_legacy')
  `);
  if (!tables.some((table) => table.tableName === 'nz24_trophy_history')) return;
  if (tables.some((table) => table.tableName === 'nz24_trophy_history_legacy')) {
    trophyMigrationError = 'Both trophy history and its migration archive exist. Resolve them before restarting.';
    console.error(trophyMigrationError);
    return;
  }
  const [conflictingYears] = await pool.query(`
    SELECT h.competition_year FROM nz24_trophy_history h
    LEFT JOIN nz24_competitions c ON c.competition_year = h.competition_year
    WHERE c.competition_year IS NULL
    GROUP BY h.competition_year
    HAVING COUNT(DISTINCT BINARY h.competition_name) > 1
  `);
  if (conflictingYears.length) {
    trophyMigrationError = `Trophy history has conflicting competition names for year(s): ${conflictingYears.map((row) => row.competition_year).join(', ')}. Resolve the names in nz24_trophy_history before restarting.`;
    console.error(trophyMigrationError);
    return;
  }
  const [conflictingHolders] = await pool.query(`
    SELECT h.trophy, h.competition_year FROM nz24_trophy_history h
    JOIN nz24_trophy_holders n ON n.trophy = h.trophy AND n.competition_year = h.competition_year
    WHERE NOT (BINARY n.name <=> BINARY h.name)
       OR NOT (BINARY n.email <=> BINARY h.email)
       OR NOT (BINARY n.phone <=> BINARY h.phone)
  `);
  if (conflictingHolders.length) {
    trophyMigrationError = 'Trophy holder records conflict with existing history. Resolve the records before restarting.';
    console.error(trophyMigrationError);
    return;
  }
  await pool.execute(`
    INSERT INTO nz24_competitions (competition_year, competition_name)
    SELECT competition_year, MIN(competition_name) FROM nz24_trophy_history
    GROUP BY competition_year
    ON DUPLICATE KEY UPDATE competition_year = nz24_competitions.competition_year
  `);
  await pool.execute(`
    INSERT INTO nz24_trophy_holders (trophy, competition_year, name, email, phone)
    SELECT h.trophy, h.competition_year, h.name, h.email, h.phone FROM nz24_trophy_history h
    WHERE NOT EXISTS (
      SELECT 1 FROM nz24_trophy_holders n WHERE n.trophy = h.trophy AND n.competition_year = h.competition_year
    )
  `);
  await pool.execute('RENAME TABLE nz24_trophy_history TO nz24_trophy_history_legacy');
}

async function sendBookingConfirmationEmail(booking) {
  if (!hasEmailSender || !booking?.email) return;

  const subject = `Navlight booking confirmed: ${booking.eventName}`;
  const text = [
    `Hi ${booking.name},`,
    '',
    'Your Navlight booking has been confirmed.',
    '',
    `Event: ${booking.eventName}`,
    `Navlight set: ${booking.navlightSet}`,
    `Pickup date: ${formatDisplayDate(booking.pickupDate)}`,
    `Event date: ${formatDisplayDate(booking.eventDate)}`,
    `Return date: ${formatDisplayDate(booking.returnDate)}`,
    ...(booking.insuranceOption && booking.insuranceOption !== 'none'
      ? [`Insurance: ${insuranceOptions[booking.insuranceOption].label}: $${insuranceUnitCharge.toFixed(2)} per adult, capped at $${insuranceOptions[booking.insuranceOption].cap.toFixed(2)}. The final charge uses the number of competitors entered.`]
      : []),
    '',
    'The charges will be calculated based on the number of competitors entered and any missing punches after the event.',
    `The charge per competitor is $${invoiceUnitCharge.toFixed(2)}, and any missing punch will incur a $${missingPunchUnitCharge.toFixed(2)} charge.`,
    'The cost of couriering the set to/from the event is paid by the event organizer.',
    'You will receive an invoice after the return date.',
    'Thank you.',
  ].join('\n');

  await sendEmail({
    to: booking.email,
    bcc: buildBcc(auditBccEmail),
    subject,
    text,
  });
}

async function sendPickupConfirmationEmail(booking) {
  if (!hasEmailSender || !booking?.email) return;

  const missingPunches = Array.isArray(booking.pickupMissingPunches)
    ? booking.pickupMissingPunches.map(String).filter(Boolean)
    : [];

  const subject = `Navlight picked up: ${booking.eventName}`;
  const text = [
    `Hi ${booking.name},`,
    '',
    'Your Navlight pickup has been recorded.',
    '',
    `Event: ${booking.eventName}`,
    `Navlight set: ${booking.navlightSet}`,
    `Pickup date: ${formatDisplayDate(booking.pickupDate)}`,
    `Event date: ${formatDisplayDate(booking.eventDate)}`,
    `Return date: ${formatDisplayDate(booking.returnDate)}`,
    `Actual pickup date: ${formatDisplayDate(booking.actualPickupDate)}`,
    `Missing punches at pickup: ${missingPunches.join(', ') || 'None'}`,
    '',
    'The charges will be calculated based on the number of competitors entered and any missing punches after the event.',
    `The charge per competitor is $${invoiceUnitCharge.toFixed(2)}, and any missing punch will incur a $${missingPunchUnitCharge.toFixed(2)} charge.`,
    'You will receive an invoice after the return date.',
    'Thank you.',
  ].join('\n');

  await sendEmail({
    to: booking.email,
    bcc: buildBcc(auditBccEmail),
    subject,
    text,
  });
}

function formatDisplayDate(value) {
  if (!value) return '';

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    const day = String(value.getDate()).padStart(2, '0');
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const year = String(value.getFullYear());
    return `${day}/${month}/${year}`;
  }

  if (typeof value === 'string') {
    const datePart = value.includes('T') ? value.split('T')[0] : value;
    const [year, month, day] = datePart.split('-');
    if (year && month && day) {
      return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
    }
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '';
  return formatDisplayDate(parsed);
}

function calculateNewMissingReturnedPunches(booking) {
  const pickupMissing = Array.isArray(booking.pickupMissingPunches)
    ? booking.pickupMissingPunches.map(String)
    : [];
  const returnMissing = Array.isArray(booking.returnMissingPunches)
    ? booking.returnMissingPunches.map(String)
    : [];

  return returnMissing.filter((punch) => !pickupMissing.includes(punch));
}

function buildInvoiceData(booking) {
  const competitors = Number(booking.competitorsEntered || 0);
  const usageCharge = competitors * invoiceUnitCharge;
  const selectedInsurance = insuranceOptions[booking.insuranceOption || 'none'];
  const insurance = selectedInsurance ? {
    ...selectedInsurance,
    unitCharge: insuranceUnitCharge,
    charge: Math.min(competitors * insuranceUnitCharge, selectedInsurance.cap),
  } : null;
  const courierCost = Number(booking.courierCost || 0);
  const newMissingPunches = calculateNewMissingReturnedPunches(booking);
  const returnedLostPunches = Array.isArray(booking.returnedLostPunches)
    ? booking.returnedLostPunches.map(String).filter(Boolean)
    : [];
  const missingPunchCharge = newMissingPunches.length * missingPunchUnitCharge;
  const totalCharge = usageCharge + missingPunchCharge + courierCost + (insurance?.charge ?? 0);

  return {
    eventName: booking.eventName,
    eventDate: booking.eventDate,
    eventDateDisplay: formatDisplayDate(booking.eventDate),
    competitorsEntered: competitors,
    unitCharge: invoiceUnitCharge,
    usageCharge,
    courierCost,
    newMissingPunches,
    returnedLostPunches,
    missingPunchUnitCharge,
    missingPunchCharge,
    insurance,
    totalCharge,
    bankAccountName,
    bankAccountNumber,
    paymentReference: booking.eventName,
  };
}

function formatInsuranceCharge(invoice) {
  const { label, unitCharge, cap, charge } = invoice.insurance;
  return `Insurance (${label}): ${invoice.competitorsEntered} competitors × $${unitCharge.toFixed(2)}, capped at $${cap.toFixed(2)} = $${charge.toFixed(2)}`;
}

function createInvoiceEmailText(booking, invoice) {
  return [
    `Hi ${booking.name},`,
    '',
    'Please find your Navlight booking invoice details below:',
    '',
    `Event name: ${invoice.eventName}`,
    `Event date: ${invoice.eventDateDisplay}`,
    `Usage charge: ${invoice.competitorsEntered} competitors × $${invoice.unitCharge.toFixed(2)} = $${invoice.usageCharge.toFixed(2)}`,
    `Missing returned punches charge: ${invoice.newMissingPunches.length} × $${invoice.missingPunchUnitCharge.toFixed(2)} = $${invoice.missingPunchCharge.toFixed(2)}`,
    `Courier cost: $${invoice.courierCost.toFixed(2)}`,
    ...(invoice.insurance ? [formatInsuranceCharge(invoice)] : []),
    `Missing punches: ${invoice.newMissingPunches.join(', ') || 'None'}`,
    `Lost punches (not charged): ${invoice.returnedLostPunches.join(', ') || 'None'}`,
    `Total charge: $${invoice.totalCharge.toFixed(2)}`,
    `Please pay the total amount to account ${invoice.bankAccountName || 'Not configured'} (${invoice.bankAccountNumber || 'Not configured'}) with reference \"${invoice.paymentReference}\".`,
    '',
    'Thank you.',
  ].join('\n');
}

function buildInvoicePdfBuffer(booking, invoice) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50 });
    const chunks = [];

    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(20).text('Navlight Booking Invoice', { align: 'left' });
    doc.moveDown(0.5);
    doc.fontSize(11).text(`Issued: ${formatDisplayDate(new Date())}`);
    doc.moveDown(1);

    doc.fontSize(12).text(`Name: ${booking.name}`);
    doc.text(`Email: ${booking.email}`);
    doc.moveDown(0.7);

    doc.text(`Event name: ${invoice.eventName}`);
    doc.text(`Event date: ${invoice.eventDateDisplay}`);
    doc.text(`Usage charge: ${invoice.competitorsEntered} competitors × $${invoice.unitCharge.toFixed(2)} = $${invoice.usageCharge.toFixed(2)}`);
    doc.text(`Missing punches charge: ${invoice.newMissingPunches.length} × $${invoice.missingPunchUnitCharge.toFixed(2)} = $${invoice.missingPunchCharge.toFixed(2)}`);
    doc.text(`Courier cost: $${invoice.courierCost.toFixed(2)}`);
    if (invoice.insurance) doc.text(formatInsuranceCharge(invoice));
    doc.text(`   Missing punches: ${invoice.newMissingPunches.join(', ') || 'None'}`);
    doc.text(`   Lost punches (not charged): ${invoice.returnedLostPunches.join(', ') || 'None'}`);
    doc.text(`Total charge: $${invoice.totalCharge.toFixed(2)}`);
    doc.text(`Please pay to account ${invoice.bankAccountName || 'Not configured'} (${invoice.bankAccountNumber || 'Not configured'}) with reference "${invoice.paymentReference}".`);

    doc.moveDown(1);
    doc.text('Thank you.');

    doc.end();
  });
}

async function sendInvoiceEmail(booking) {
  if (!hasEmailSender || !booking?.email) {
    throw new Error('Email is not configured or recipient email is missing.');
  }

  if (!bankAccountNumber) {
    throw new Error('BANK_ACCOUNT_NUMBER environment variable is not set.');
  }

  const invoice = buildInvoiceData(booking);

  const subject = `Invoice for Navlight booking: ${booking.eventName}`;
  const text = createInvoiceEmailText(booking, invoice);

  await sendEmail({
    to: booking.email,
    bcc: buildBcc(auditBccEmail, financialControllerEmail),
    subject,
    text,
  });

  return invoice;
}

// GET /bookings
api.get(
  '/bookings',
  asyncHandler(async (req, res) => {
    const bookings = await getAllBookings();
    res.json(bookings);
  }),
);

// POST /bookings
api.post('/bookings', asyncHandler(async (req, res) => {
  const { navlightSet, pickupDate, eventDate, returnDate, name, email, eventName, comment, estimatedNumberOfTags } = req.body;
  const insuranceOption = req.body.insuranceOption ?? 'none';
  // Basic validation
  if (!navlightSet || !pickupDate || !eventDate || !returnDate || !name || !email || !eventName) {
    return res.status(400).json({ error: 'All fields are required.' });
  }
  if (!(pickupDate <= eventDate && eventDate <= returnDate)) {
    return res.status(400).json({ error: 'Dates must be in order: Pickup ≤ Event ≤ Return.' });
  }
  if (!isValidInsuranceOption(insuranceOption)) {
    return res.status(400).json({ error: 'Invalid insurance option.' });
  }
  const overlap = await hasDateConflict(navlightSet, pickupDate, returnDate);
  if (overlap) {
    return res.status(409).json({ error: 'Navlight set is already booked for these dates.' });
  }
  const newBooking = {
    id: Date.now(),
    navlightSet,
    pickupDate,
    eventDate,
    returnDate,
    name,
    email,
    eventName,
    status: 'booked',
    comment: comment || '',
    estimatedNumberOfTags: estimatedNumberOfTags || '',
    insuranceOption,
    returnedLostPunches: [],
  };
  await insertBookingRecord(newBooking);

  try {
    await sendBookingConfirmationEmail(newBooking);
  } catch (error) {
    console.error('Failed to send booking confirmation email:', error.message);
  }

  res.status(201).json(newBooking);
}));


// PATCH /bookings/:id (update pickup/return info)
api.patch('/bookings/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const currentBooking = await findBookingById(id);
  if (!currentBooking) return res.status(404).json({ error: 'Booking not found.' });

  const { overrideSetConflict, ...bookingUpdates } = req.body;
  const updatedBooking = {
    ...currentBooking,
    ...bookingUpdates,
  };

  updatedBooking.comment = req.body.comment ?? currentBooking.comment ?? '';
  updatedBooking.estimatedNumberOfTags = req.body.estimatedNumberOfTags ?? currentBooking.estimatedNumberOfTags ?? '';
  updatedBooking.insuranceOption = req.body.insuranceOption ?? currentBooking.insuranceOption ?? 'none';
  updatedBooking.courierCost = req.body.courierCost == null ? Number(currentBooking.courierCost || 0) : Number(req.body.courierCost);
  delete updatedBooking.bookingComment;
  delete updatedBooking.pickupComment;
  delete updatedBooking.returnComment;

  if (!Number.isFinite(updatedBooking.courierCost) || updatedBooking.courierCost < 0) {
    return res.status(400).json({ error: 'Courier cost must be a non-negative number.' });
  }
  if (!isValidInsuranceOption(updatedBooking.insuranceOption)) {
    return res.status(400).json({ error: 'Invalid insurance option.' });
  }

  const { navlightSet, pickupDate, eventDate, returnDate, name, email, eventName } = updatedBooking;

  if (!navlightSet || !pickupDate || !eventDate || !returnDate || !name || !email || !eventName) {
    return res.status(400).json({ error: 'All core booking fields are required.' });
  }

  if (!(pickupDate <= eventDate && eventDate <= returnDate)) {
    return res.status(400).json({ error: 'Dates must be in order: Pickup ≤ Event ≤ Return.' });
  }

  const setChanged = navlightSet !== currentBooking.navlightSet;
  const datesChanged = pickupDate !== currentBooking.pickupDate || returnDate !== currentBooking.returnDate;
  if (setChanged || datesChanged) {
    const overlap = await hasDateConflict(navlightSet, pickupDate, returnDate, id);
    if (overlap && !(setChanged && overrideSetConflict === true)) {
      return res.status(409).json({ error: 'Navlight set is already booked for these dates.' });
    }
  }

  const shouldSendPickupEmail = currentBooking.status !== 'pickedup' && updatedBooking.status === 'pickedup';

  await updateBookingRecord(updatedBooking);

  if (shouldSendPickupEmail) {
    try {
      await sendPickupConfirmationEmail(updatedBooking);
    } catch (error) {
      console.error('Failed to send pickup confirmation email:', error.message);
    }
  }

  res.json(updatedBooking);
}));

// DELETE /bookings/:id
api.delete('/bookings/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const booking = await findBookingById(id);
  if (!booking) return res.status(404).json({ error: 'Booking not found.' });
  await deleteBookingRecord(id);
  res.status(204).end();
}));

function invoiceValidationError(booking) {
  if (booking.status !== 'returned') return 'Invoice can only be created for returned bookings.';
  if (booking.competitorsEntered == null || booking.competitorsEntered === '') {
    return 'Competitors entered is required before creating an invoice.';
  }
  const option = booking.insuranceOption ?? 'none';
  if (!isValidInsuranceOption(option)) return 'Invalid insurance option.';
  if (option !== 'none') {
    const competitors = Number(booking.competitorsEntered);
    if (!['number', 'string'].includes(typeof booking.competitorsEntered) ||
        !Number.isSafeInteger(competitors) || competitors < 0 ||
        (typeof booking.competitorsEntered === 'string' && !booking.competitorsEntered.trim())) {
      return 'Competitors entered must be a non-negative whole number for insurance.';
    }
  }
  return null;
}

// GET /bookings/:id/invoice-preview
api.get('/bookings/:id/invoice-preview', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const booking = await findBookingById(id);

  if (!booking) {
    return res.status(404).json({ error: 'Booking not found.' });
  }

  const validationError = invoiceValidationError(booking);
  if (validationError) return res.status(400).json({ error: validationError });

  const invoice = buildInvoiceData(booking);
  return res.json({ invoice });
}));

// GET /bookings/:id/invoice-pdf
api.get('/bookings/:id/invoice-pdf', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const booking = await findBookingById(id);

  if (!booking) {
    return res.status(404).json({ error: 'Booking not found.' });
  }

  const validationError = invoiceValidationError(booking);
  if (validationError) return res.status(400).json({ error: validationError });

  if (!bankAccountNumber) {
    return res.status(400).json({ error: 'BANK_ACCOUNT_NUMBER environment variable is not set.' });
  }

  try {
    const invoice = buildInvoiceData(booking);
    const pdfBuffer = await buildInvoicePdfBuffer(booking, invoice);
    const safeEventName = String(booking.eventName || 'invoice').replace(/[^a-zA-Z0-9-_]/g, '_');
    const filename = `invoice-${safeEventName}.pdf`;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(pdfBuffer);
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Failed to generate invoice PDF.' });
  }
}));

// POST /bookings/:id/send-invoice
api.post('/bookings/:id/send-invoice', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const booking = await findBookingById(id);

  if (!booking) {
    return res.status(404).json({ error: 'Booking not found.' });
  }

  const validationError = invoiceValidationError(booking);
  if (validationError) return res.status(400).json({ error: validationError });

  try {
    const invoice = await sendInvoiceEmail(booking);
    booking.invoiceSentAt = new Date().toISOString();
    await updateBookingRecord(booking);
    return res.json({ success: true, invoice });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'Failed to send invoice email.' });
  }
}));

function normalizeCompetition(body) {
  if (!body || !Number.isInteger(body.year) || body.year < 1000 || body.year > 9999) {
    return { error: 'Enter a four-digit competition year.' };
  }
  if (typeof body.competitionName !== 'string' || !body.competitionName.trim()) return { error: 'Competition name is required.' };
  if (body.competitionName.trim().length > 255) return { error: 'Competition name is too long.' };
  return { value: { year: body.year, competitionName: body.competitionName.trim() } };
}

function requireTrophyMigration(req, res, next) {
  if (trophyMigrationError) return res.status(409).json({ error: trophyMigrationError });
  next();
}

function isCompetitionYear(year) {
  return /^\d{4}$/.test(year) && Number(year) >= 1000;
}

api.get('/nz24-competitions', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const [rows] = await pool.query('SELECT competition_year AS year, competition_name AS competitionName FROM nz24_competitions ORDER BY competition_year DESC');
  res.json(rows);
}));

api.post('/nz24-competitions', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { value, error } = normalizeCompetition(req.body);
  if (error) return res.status(400).json({ error });
  try {
    await pool.execute(
      'INSERT INTO nz24_competitions (competition_year, competition_name) VALUES (?, ?)',
      [value.year, value.competitionName],
    );
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A competition already exists for this year.' });
    throw error;
  }
  res.status(201).json(value);
}));

api.patch('/nz24-competitions/:year', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  const { value, error } = normalizeCompetition(req.body);
  if (error) return res.status(400).json({ error });
  try {
    const [result] = await pool.execute(
      'UPDATE nz24_competitions SET competition_year = ?, competition_name = ? WHERE competition_year = ?',
      [value.year, value.competitionName, Number(year)],
    );
    if (!result.affectedRows) return res.status(404).json({ error: 'Competition not found.' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A competition already exists for this year.' });
    throw error;
  }
  res.json(value);
}));

api.delete('/nz24-competitions/:year', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [competitions] = await connection.query(
      'SELECT competition_year FROM nz24_competitions WHERE competition_year = ? FOR UPDATE',
      [Number(year)],
    );
    if (!competitions.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'Competition not found.' });
    }
    await connection.execute('DELETE FROM nz24_trophy_holders WHERE competition_year = ?', [Number(year)]);
    await connection.execute('DELETE FROM nz24_competitions WHERE competition_year = ?', [Number(year)]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  res.status(204).end();
}));

api.get('/nz24-competitions/:year/trophies', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  const [rows] = await pool.query(
    `SELECT h.trophy, h.name, h.email, h.phone, h.engraved, h.\`returned\` FROM nz24_competitions c
     LEFT JOIN nz24_trophy_holders h ON h.competition_year = c.competition_year
     WHERE c.competition_year = ?`,
    [Number(year)],
  );
  if (!rows.length) return res.status(404).json({ error: 'Competition not found.' });
  const holders = new Map(rows.filter((row) => row.trophy).map((row) => [row.trophy, {
    ...row, engraved: Boolean(row.engraved), returned: Boolean(row.returned),
  }]));
  res.json(trophyCodes.map((trophy) => holders.get(trophy) || { trophy, name: '', email: '', phone: '', engraved: false, returned: false }));
}));

api.put('/nz24-competitions/:year/trophies/:trophy', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year, trophy } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  if (!trophyCodes.includes(trophy)) return res.status(400).json({ error: 'Invalid trophy.' });
  const body = req.body;
  if (!body || ['name', 'email', 'phone'].some((field) => typeof body[field] !== 'string')) {
    return res.status(400).json({ error: 'Name, email and phone must be strings.' });
  }
  const name = body.name.trim();
  const email = body.email.trim();
  const phone = body.phone.trim();
  if (name.length > 255 || email.length > 255 || phone.length > 64) {
    return res.status(400).json({ error: 'Contact details are too long.' });
  }
  try {
    await pool.execute(
      `INSERT INTO nz24_trophy_holders (trophy, competition_year, name, email, phone) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), email = VALUES(email), phone = VALUES(phone)`,
      [trophy, Number(year), name, email, phone],
    );
  } catch (error) {
    if (error.code === 'ER_NO_REFERENCED_ROW_2') return res.status(404).json({ error: 'Competition not found.' });
    throw error;
  }
  res.json({ trophy, name, email, phone });
}));

api.patch('/nz24-competitions/:year/trophies/:trophy', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year, trophy } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  if (!trophyCodes.includes(trophy)) return res.status(400).json({ error: 'Invalid trophy.' });
  const body = req.body;
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
  if (fields.length !== 1 || !['engraved', 'returned'].includes(fields[0]) || typeof body[fields[0]] !== 'boolean') {
    return res.status(400).json({ error: 'Provide one boolean field: engraved or returned.' });
  }
  const field = fields[0];
  try {
    await pool.execute(
      `INSERT INTO nz24_trophy_holders (trophy, competition_year, \`${field}\`) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE \`${field}\` = VALUES(\`${field}\`)`,
      [trophy, Number(year), body[field]],
    );
  } catch (error) {
    if (error.code === 'ER_NO_REFERENCED_ROW_2') return res.status(404).json({ error: 'Competition not found.' });
    throw error;
  }
  res.json({ trophy, [field]: body[field] });
}));

async function getTrophyEmailRecipients(year, excludeReturned) {
  const [rows] = await pool.query(
    `SELECT c.competition_name AS competitionName, h.trophy, h.name, h.email, h.phone, h.\`returned\`
     FROM nz24_competitions c LEFT JOIN nz24_trophy_holders h ON h.competition_year = c.competition_year
     WHERE c.competition_year = ? ORDER BY h.trophy`,
    [year],
  );
  if (!rows.length) return null;
  const recipients = new Map();
  const skipped = [];
  for (const row of rows) {
    if (!row.trophy) continue;
    if (excludeReturned && row.returned) {
      skipped.push({ trophy: row.trophy, reason: 'Trophy returned' });
      continue;
    }
    const email = row.email.trim();
    if (!email) {
      if (row.name.trim() || row.phone.trim()) skipped.push({ trophy: row.trophy, reason: 'Missing email address' });
      continue;
    }
    if (!/^[^\s@,;<>\x00-\x1f\x7f]+@[^\s@,;<>\x00-\x1f\x7f]+$/.test(email)) {
      skipped.push({ trophy: row.trophy, reason: 'Invalid email address' });
      continue;
    }
    const key = email.toLowerCase();
    if (!recipients.has(key)) recipients.set(key, { email, trophies: [] });
    recipients.get(key).trophies.push(row.trophy);
  }
  return { competitionName: rows[0].competitionName, recipients: [...recipients.values()], skipped };
}

api.get('/nz24-competitions/:year/trophy-email', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  if (req.query.excludeReturned !== undefined && !['true', 'false'].includes(req.query.excludeReturned)) {
    return res.status(400).json({ error: 'Invalid returned-trophy option.' });
  }
  const preview = await getTrophyEmailRecipients(Number(year), req.query.excludeReturned === 'true');
  if (!preview) return res.status(404).json({ error: 'Competition not found.' });
  res.json(preview);
}));

api.post('/nz24-competitions/:year/trophy-email', requireAdmin, requireTrophyMigration, asyncHandler(async (req, res) => {
  const { year } = req.params;
  if (!isCompetitionYear(year)) return res.status(400).json({ error: 'Invalid competition year.' });
  const { message, recipients: expected, competitionName, excludeReturned = false } = req.body || {};
  if (typeof message !== 'string' || !message.trim() || message.length > 20000) {
    return res.status(400).json({ error: 'Enter an email message of up to 20,000 characters.' });
  }
  if (!Array.isArray(expected) || expected.length > trophyCodes.length || expected.some((entry) =>
    !entry || typeof entry.email !== 'string' || !Array.isArray(entry.trophies) || entry.trophies.some((trophy) => typeof trophy !== 'string'))) {
    return res.status(400).json({ error: 'Invalid recipient preview.' });
  }
  if (typeof excludeReturned !== 'boolean') return res.status(400).json({ error: 'Invalid returned-trophy option.' });
  const preview = await getTrophyEmailRecipients(Number(year), excludeReturned);
  if (!preview) return res.status(404).json({ error: 'Competition not found.' });
  const normalizeRecipients = (list) => list.map(({ email, trophies }) => ({ email: email.toLowerCase(), trophies }));
  if (competitionName !== preview.competitionName || JSON.stringify(normalizeRecipients(expected)) !== JSON.stringify(normalizeRecipients(preview.recipients))) {
    return res.status(409).json({ error: 'Competition or recipients changed. Close this message and review the updated details before sending.' });
  }
  if (!preview.recipients.length) return res.status(400).json({ error: 'There are no eligible trophy holders with a valid email address.' });
  if (!hasEmailSender) return res.status(503).json({ error: 'Email is not configured.' });

  const results = [];
  for (const [index, recipient] of preview.recipients.entries()) {
    if (index && resendClient) await sleep(600);
    try {
      const delivery = await sendEmail({
        to: recipient.email,
        subject: `NZ24 trophy engraving: ${year} ${preview.competitionName.replace(/[\r\n]/g, ' ')}`,
        text: message,
      });
      if (delivery?.rejected?.some((address) => String(address).toLowerCase() === recipient.email.toLowerCase())) {
        throw new Error('The email service rejected the recipient.');
      }
      if (resendClient && !delivery?.data?.id) {
        throw new Error('The email service did not confirm the message was queued.');
      }
      if (emailTransporter && !resendClient && !delivery?.accepted?.some((address) => String(address).toLowerCase() === recipient.email.toLowerCase())) {
        throw new Error('The email service did not confirm the recipient was accepted.');
      }
      results.push({ ...recipient, status: 'accepted' });
    } catch (error) {
      console.error(`Trophy email could not be confirmed for ${recipient.email}:`, error);
      results.push({ ...recipient, status: 'unconfirmed', error: error.message || 'Email service error.' });
    }
  }
  res.json({ results, skipped: preview.skipped });
}));

// GET /punch-issues
api.get('/punch-issues', requireAdmin, asyncHandler(async (req, res) => {
  const issues = await getAllPunchIssues();
  res.json(issues);
}));

// POST /punch-issues
api.post('/punch-issues', requireAdmin, asyncHandler(async (req, res) => {
  const { value, error } = normalizePunchIssuePayload(req.body);

  if (error) {
    return res.status(400).json({ error });
  }

  const issue = await createPunchIssueRecord(value);
  return res.status(201).json(issue);
}));

// PATCH /punch-issues/:id
api.patch('/punch-issues/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const currentIssue = await findPunchIssueById(id);

  if (!currentIssue) {
    return res.status(404).json({ error: 'Punch issue not found.' });
  }

  const { value, error } = normalizePunchIssuePayload(req.body, currentIssue);

  if (error) {
    return res.status(400).json({ error });
  }

  const issue = await updatePunchIssueRecord(id, value);
  return res.json(issue);
}));

// DELETE /punch-issues/:id
api.delete('/punch-issues/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const currentIssue = await findPunchIssueById(id);

  if (!currentIssue) {
    return res.status(404).json({ error: 'Punch issue not found.' });
  }

  await deletePunchIssueRecord(id);
  return res.status(204).end();
}));

app.use('/api', api);

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error.' });
});

initializeDatabase()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Navlight Booking backend running on port ${PORT}`);
    });
  })
  .catch((error) => {
    console.error('Failed to initialize database:', error);
    process.exit(1);
  });
