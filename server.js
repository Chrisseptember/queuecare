const express = require('express');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const app = express();

const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-in-prod';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'queuecare-db.json');

function loadDb() {
  if (DB_PATH === ':memory:') {
    return { nextUserId: 1, nextApptId: 1, users: [], appointments: [] };
  }
  if (!fs.existsSync(DB_PATH)) {
    const initial = { nextUserId: 1, nextApptId: 1, users: [], appointments: [] };
    fs.writeFileSync(DB_PATH, JSON.stringify(initial, null, 2));
    return initial;
  }
  return JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
}

function saveDb(data) {
  if (DB_PATH === ':memory:') return;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

const db = loadDb();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isValidDateString(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function isPastDate(dateStr) {
  return dateStr < getTodayDateString();
}

function normalizeRole(role) {
  if (!role || typeof role !== 'string') return 'patient';
  const r = role.trim().toLowerCase();
  if (r === 'patient' || r === 'staff' || r === 'admin') return r;
  return null;
}

function isStaffOrAdmin(role) {
  return role === 'staff' || role === 'admin';
}

function signToken(user) {
  return jwt.sign(
    { sub: user.id, name: user.name, email: user.email, role: user.role },
    JWT_SECRET,
    { expiresIn: '24h' }
  );
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = {
      id: Number(payload.sub),
      name: payload.name,
      email: payload.email,
      role: payload.role,
    };
    return next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireStaff(req, res, next) {
  if (!isStaffOrAdmin(req.user.role)) {
    return res.status(403).json({ error: 'Staff or admin role required' });
  }
  return next();
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok', today: getTodayDateString() });
});

app.post('/api/auth/register', (req, res) => {
  const { name, email, password, role } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'name, email, and password are required' });
  }
  const normalizedRole = normalizeRole(role);
  if (!normalizedRole) {
    return res.status(400).json({ error: 'role must be patient, staff, or admin' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  if (db.users.some((u) => u.email === normalizedEmail)) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const userRecord = {
    id: db.nextUserId++,
    name: String(name).trim(),
    email: normalizedEmail,
    password_hash: bcrypt.hashSync(String(password), 8),
    role: normalizedRole,
    created_at: new Date().toISOString(),
  };
  db.users.push(userRecord);
  saveDb(db);

  const user = {
    id: userRecord.id,
    name: userRecord.name,
    email: userRecord.email,
    role: userRecord.role,
  };
  return res.status(201).json({ user, token: signToken(user) });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const row = db.users.find((u) => u.email === normalizedEmail);
  if (!row || !bcrypt.compareSync(String(password), row.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const user = { id: row.id, name: row.name, email: row.email, role: row.role };
  return res.json({ user, token: signToken(user) });
});

app.use('/api/appointments', authMiddleware);
app.use('/api/queue', authMiddleware);

app.get('/api/queue/today', (req, res) => {
  const today = getTodayDateString();
  const userById = new Map(db.users.map((u) => [u.id, u]));

  const rows = db.appointments
    .filter((a) => a.date === today && a.status !== 'cancelled')
    .filter((a) => (isStaffOrAdmin(req.user.role) ? true : a.patient_id === req.user.id))
    .sort((a, b) => a.queue_number - b.queue_number)
    .map((a) => ({
      ...a,
      patient_name: userById.get(a.patient_id)?.name || 'Unknown',
    }));

  return res.json({ date: today, queue: rows });
});

app.post('/api/appointments', (req, res) => {
  const { date, doctor, reason, patient_id } = req.body || {};
  if (!date || !doctor || !reason) {
    return res.status(400).json({ error: 'date, doctor, and reason are required' });
  }
  if (!isValidDateString(date)) {
    return res.status(400).json({ error: 'Invalid date format; expected YYYY-MM-DD' });
  }
  if (isPastDate(date)) {
    return res.status(400).json({ error: 'Cannot book an appointment in the past' });
  }

  const targetPatientId =
    isStaffOrAdmin(req.user.role) && patient_id ? Number(patient_id) : req.user.id;

  if (!db.users.some((u) => u.id === targetPatientId)) {
    return res.status(404).json({ error: 'Patient not found' });
  }

  const duplicate = db.appointments.some(
    (a) => a.patient_id === targetPatientId && a.date === date && a.status !== 'cancelled'
  );
  if (duplicate) {
    return res
      .status(409)
      .json({ error: 'Duplicate active booking on the same day for this patient' });
  }

  const maxQueue = db.appointments
    .filter((a) => a.date === date)
    .reduce((max, a) => Math.max(max, a.queue_number), 0);

  const appointment = {
    id: db.nextApptId++,
    patient_id: targetPatientId,
    doctor: String(doctor).trim(),
    date,
    reason: String(reason).trim(),
    queue_number: maxQueue + 1,
    status: 'booked',
    created_at: new Date().toISOString(),
  };

  db.appointments.push(appointment);
  saveDb(db);
  return res.status(201).json({ appointment });
});

app.get('/api/appointments', (req, res) => {
  const userById = new Map(db.users.map((u) => [u.id, u]));
  const rows = db.appointments
    .filter((a) => (isStaffOrAdmin(req.user.role) ? true : a.patient_id === req.user.id))
    .sort((a, b) => (a.date === b.date ? a.queue_number - b.queue_number : a.date.localeCompare(b.date)))
    .map((a) => ({
      ...a,
      patient_name: userById.get(a.patient_id)?.name || 'Unknown',
    }));

  return res.json({ appointments: rows });
});

app.get('/api/appointments/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid appointment ID' });
  }

  const appt = db.appointments.find((a) => a.id === id);
  if (!appt) return res.status(404).json({ error: 'Appointment not found' });
  if (!isStaffOrAdmin(req.user.role) && appt.patient_id !== req.user.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return res.json({ appointment: appt });
});

function updateAppointmentHandler(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid appointment ID' });
  }

  const appt = db.appointments.find((a) => a.id === id);
  if (!appt) return res.status(404).json({ error: 'Appointment not found' });
  if (!isStaffOrAdmin(req.user.role) && appt.patient_id !== req.user.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  if (appt.status === 'cancelled') {
    return res.status(400).json({ error: 'Cannot update a cancelled appointment' });
  }

  const nextDate = req.body?.date ?? appt.date;
  const nextDoctor = req.body?.doctor ?? appt.doctor;
  const nextReason = req.body?.reason ?? appt.reason;

  if (!isValidDateString(nextDate)) {
    return res.status(400).json({ error: 'Invalid date format; expected YYYY-MM-DD' });
  }
  if (isPastDate(nextDate)) {
    return res.status(400).json({ error: 'Cannot reschedule to a past date' });
  }

  const duplicate = db.appointments.some(
    (a) =>
      a.id !== id &&
      a.patient_id === appt.patient_id &&
      a.date === nextDate &&
      a.status !== 'cancelled'
  );
  if (duplicate) {
    return res
      .status(409)
      .json({ error: 'Duplicate active booking on the same day for this patient' });
  }

  appt.date = nextDate;
  appt.doctor = String(nextDoctor).trim();
  appt.reason = String(nextReason).trim();
  saveDb(db);
  return res.json({ appointment: appt });
}

app.put('/api/appointments/:id', updateAppointmentHandler);
app.patch('/api/appointments/:id', updateAppointmentHandler);

app.delete('/api/appointments/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid appointment ID' });
  }

  const appt = db.appointments.find((a) => a.id === id);
  if (!appt) return res.status(404).json({ error: 'Appointment not found' });
  if (!isStaffOrAdmin(req.user.role) && appt.patient_id !== req.user.id) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  if (appt.status === 'cancelled') {
    return res.status(200).json({ message: 'Appointment is already cancelled', appointment: appt });
  }

  appt.status = 'cancelled';
  saveDb(db);
  return res.status(200).json({ message: 'Appointment cancelled', appointment: appt });
});

app.patch('/api/appointments/:id/serve', requireStaff, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid appointment ID' });
  }

  const appt = db.appointments.find((a) => a.id === id);
  if (!appt) return res.status(404).json({ error: 'Appointment not found' });
  if (appt.status === 'cancelled') {
    return res.status(400).json({ error: 'Cannot mark a cancelled appointment as served' });
  }
  if (appt.status === 'served') {
    return res.status(200).json({ message: 'Patient already marked as served', appointment: appt });
  }

  appt.status = 'served';
  saveDb(db);
  return res.status(200).json({ message: 'Patient marked as served', appointment: appt });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`QueueCare running on http://localhost:${PORT} (DB: ${DB_PATH})`);
  });
}

module.exports = { app, db };