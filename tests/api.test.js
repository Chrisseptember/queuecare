const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

// Use an isolated temp DB file so tests don't touch queuecare-db.json
const tempDbPath = path.join(os.tmpdir(), `queuecare-test-${Date.now()}.json`);
process.env.DB_PATH = tempDbPath;

const { app } = require('../server');

function todayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function futureDateStr(daysAhead = 2) {
  const dt = new Date(Date.now() + daysAhead * 86400000);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

describe('QueueCare API Suite', () => {
  let patientToken = '';
  let staffToken = '';
  let patientId = 0;
  let apptId = 0;

  afterAll(() => {
    if (fs.existsSync(tempDbPath)) {
      fs.unlinkSync(tempDbPath);
    }
  });

  test('GET /health returns ok', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
  });

  test('Rejects unauthenticated access to /api/appointments', async () => {
    const res = await request(app).get('/api/appointments');
    expect(res.status).toBe(401);
  });

  test('Registers patient and staff accounts', async () => {
    const pRes = await request(app).post('/api/auth/register').send({
      name: 'Alice Patient',
      email: 'alice.test@example.com',
      password: 'Password123!',
      role: 'patient',
    });
    expect(pRes.status).toBe(201);
    expect(pRes.body.token).toBeTruthy();
    patientToken = pRes.body.token;
    patientId = pRes.body.user.id;

    const sRes = await request(app).post('/api/auth/register').send({
      name: 'Bob Staff',
      email: 'bob.test@example.com',
      password: 'Password123!',
      role: 'staff',
    });
    expect(sRes.status).toBe(201);
    expect(sRes.body.token).toBeTruthy();
    staffToken = sRes.body.token;
  });

  test('Rejects duplicate email registration', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Alice Duplicate',
      email: 'alice.test@example.com',
      password: 'Password123!',
      role: 'patient',
    });
    expect(res.status).toBe(409);
  });

  test('Logs in with valid credentials and rejects bad password', async () => {
    const okRes = await request(app).post('/api/auth/login').send({
      email: 'alice.test@example.com',
      password: 'Password123!',
    });
    expect(okRes.status).toBe(200);
    expect(okRes.body.token).toBeTruthy();

    const badRes = await request(app).post('/api/auth/login').send({
      email: 'alice.test@example.com',
      password: 'WrongPassword!',
    });
    expect(badRes.status).toBe(401);
  });

  test('Books today appointment with queue_number 1 and blocks duplicate same-day booking', async () => {
    const today = todayStr();

    const first = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ date: today, doctor: 'Dr. Smith', reason: 'Checkup' });

    expect(first.status).toBe(201);
    expect(first.body.appointment.queue_number).toBe(1);
    expect(first.body.appointment.status).toBe('booked');
    apptId = first.body.appointment.id;

    const duplicate = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ date: today, doctor: 'Dr. Jones', reason: 'Follow-up' });

    expect(duplicate.status).toBe(409);
  });

  test('Rejects booking in the past and invalid date format', async () => {
    const past = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ date: '2020-01-01', doctor: 'Dr. Smith', reason: 'Old' });
    expect(past.status).toBe(400);

    const badDate = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ date: '12-23-2026', doctor: 'Dr. Smith', reason: 'Format' });
    expect(badDate.status).toBe(400);
  });

  test('Enforces RBAC on /serve and allows staff to serve', async () => {
    const forbidden = await request(app)
      .patch(`/api/appointments/${apptId}/serve`)
      .set('Authorization', `Bearer ${patientToken}`);
    expect(forbidden.status).toBe(403);

    const served = await request(app)
      .patch(`/api/appointments/${apptId}/serve`)
      .set('Authorization', `Bearer ${staffToken}`);
    expect(served.status).toBe(200);
    expect(served.body.appointment.status).toBe('served');
  });

  test('Reschedules a future appointment and cancels it', async () => {
    const future = futureDateStr(3);
    const created = await request(app)
      .post('/api/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ date: future, doctor: 'Dr. Lee', reason: 'Consultation' });
    expect(created.status).toBe(201);

    const id = created.body.appointment.id;
    const nextDate = futureDateStr(5);

    const updated = await request(app)
      .patch(`/api/appointments/${id}`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ date: nextDate, reason: 'Updated reason' });
    expect(updated.status).toBe(200);
    expect(updated.body.appointment.date).toBe(nextDate);

    const cancelled = await request(app)
      .delete(`/api/appointments/${id}`)
      .set('Authorization', `Bearer ${patientToken}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.appointment.status).toBe('cancelled');
  });

  test('Returns 404 for non-existent appointment ID', async () => {
    const res = await request(app)
      .get('/api/appointments/999999')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(res.status).toBe(404);
  });
});