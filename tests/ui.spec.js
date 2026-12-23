const { test, expect } = require('@playwright/test');

function todayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

test.describe('QueueCare UI Flow', () => {
  test('registers a patient, books today appointment, and sees it in list', async ({ page }) => {
    const uniqueEmail = `ui.patient.${Date.now()}@example.com`;
    const today = todayStr();

    await page.goto('http://localhost:3000');

    await page.getByTestId('auth-name').fill('UI Patient');
    await page.getByTestId('login-email').fill(uniqueEmail);
    await page.getByTestId('login-password').fill('Password123!');
    await page.getByTestId('auth-role').selectOption('patient');
    await page.getByTestId('register-submit').click();

    await expect(page.getByTestId('auth-status')).toContainText(uniqueEmail);

    await page.getByTestId('book-date').fill(today);
    await page.getByTestId('book-doctor').fill('Dr. Smith');
    await page.getByTestId('book-reason').fill('UI Checkup');
    await page.getByTestId('book-submit').click();

    await expect(page.getByTestId('book-message')).toContainText('Queue #');
    await expect(page.getByTestId('appointments-list')).toContainText('Dr. Smith');
    await expect(page.getByTestId('appointments-list')).toContainText('UI Checkup');
  });
});