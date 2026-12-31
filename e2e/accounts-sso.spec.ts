/**
 * Masuk lewat Accounts di peramban sungguhan: tab baru, penutupan otomatis, dan jalan keluar
 * saat peramban menahannya. Aturan servernya diuji di test/integration/web-accounts-sso.test.ts.
 */
import path from 'node:path';
import { expect, test as base, type BrowserContext, type Page } from '@playwright/test';
import { TEST_PASSWORD } from '../prisma/test-accounts';

type GoogleAccount = 'google-pegawai' | 'google-tanpa-akses';
const NO_ACCESS = 'Akun Anda tidak terdaftar sebagai pengelola New Reminders. Hubungi administrator sistem.';
const DIR = path.join(__dirname, '..', 'test-results', 'ui-screenshots');

const test = base.extend({
  baseURL: `http://localhost:${process.env.E2E_SSO_PORT}`,
  // Google memutus `window.opener` lewat COOP; halaman tiruannya harus melakukan hal yang sama.
  context: async ({ context }, use) => {
    await context.route('https://accounts.google.com/**', (route) => {
      const query = new URL(route.request().url()).searchParams;
      const links = (['google-pegawai', 'google-tanpa-akses'] satisfies GoogleAccount[]).map((account) => {
        const back = new URL(query.get('redirect_uri')!);
        back.searchParams.set('code', account);
        back.searchParams.set('state', query.get('state')!);
        return `<p><a href="${back.href.replaceAll('&', '&amp;')}">${account}</a></p>`;
      });
      return route.fulfill({
        contentType: 'text/html',
        headers: { 'cross-origin-opener-policy': 'same-origin' },
        body: links.join(''),
      });
    });
    await use(context);
  },
});

const ssoButton = (page: Page) => page.getByRole('button', { name: 'Masuk dengan SSO BPS Kaltara' });
const accountMenu = (page: Page) => page.locator('[data-slot="sidebar-account"]').getByRole('button');
const at = (pathname: string) => (url: URL) => url.pathname === pathname;
const sessionCookies = async (context: BrowserContext) =>
  (await context.cookies()).filter(({ name }) => name === 'web_refresh');

async function openAccountsTab(page: Page): Promise<Page> {
  const tab = page.waitForEvent('popup');
  await ssoButton(page).click();
  return tab;
}
async function toGoogle(tab: Page): Promise<void> {
  await tab.getByRole('button', { name: 'Masuk dengan Google' }).click();
  await tab.getByRole('link', { name: 'google-pegawai' }).waitFor();
}
const choose = (tab: Page, account: GoogleAccount) =>
  tab.getByRole('link', { name: account }).click({ noWaitAfter: true });

/** Masuk di tab yang sama, tanpa tab baru. */
async function signIn(page: Page, next: string): Promise<void> {
  await page.goto(`/auth/sso/start?mode=redirect&next=${encodeURIComponent(next)}`);
  await toGoogle(page);
  await choose(page, 'google-pegawai');
  await expect(page).toHaveURL(at(next));
}

test('tab baru menutup diri dan tab awal membuka alamat yang diminta', async ({ page, context }) => {
  await page.goto('/schedule');
  await expect(page).toHaveURL((url) => url.pathname === '/login' && url.searchParams.get('next') === '/schedule');
  await expect(page.getByLabel('Password')).toHaveCount(0);

  const tab = await openAccountsTab(page);
  await expect(page.getByRole('status')).toContainText('Selesaikan proses masuk di tab baru.');
  await toGoogle(tab);
  expect(await tab.evaluate(() => window.opener === null)).toBe(true);
  const closed = tab.waitForEvent('close');
  await choose(tab, 'google-pegawai');
  await closed;
  await expect(page).toHaveURL(at('/schedule'));
  await expect(accountMenu(page)).toBeVisible();
  expect(context.pages()).toEqual([page]);
  expect(await sessionCookies(context)).toHaveLength(1);
});

test('sesi Accounts yang masih ada langsung membuka aplikasi tanpa klik', async ({ page, context }) => {
  await signIn(page, '/schedule');
  await context.clearCookies({ name: /^web_/ });
  await page.goto('/users');
  // Shell SPA sudah beralamat /users sebelum pemeriksaan senyap; menu baru ada setelah sesinya jadi.
  await expect(accountMenu(page)).toBeVisible();
  await expect(page).toHaveURL(at('/users'));
  expect(await sessionCookies(context)).toHaveLength(1);

  await context.clearCookies({ name: /^web_/ });
  await page.goto('/');
  await page.getByRole('main').getByRole('link', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(at('/dashboard'));
});

test('tab baru yang diblokir diganti perpindahan di tab yang sama', async ({ page, context }) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.goto('/login?next=%2Fschedule');
  await ssoButton(page).click();
  await toGoogle(page);
  await choose(page, 'google-pegawai');
  await expect(page).toHaveURL(at('/schedule'));
  expect(context.pages()).toHaveLength(1);
});

test('tab awal yang sudah ditutup digantikan tab baru', async ({ page }) => {
  await page.goto('/login?next=%2Fschedule');
  const tab = await openAccountsTab(page);
  await toGoogle(tab);
  await page.close();
  await choose(tab, 'google-pegawai');
  await expect(tab).toHaveURL(at('/schedule'));
});

test('tab yang tidak bisa menutup diri memberi tahu, tanpa aplikasi kembar', async ({ page, context }) => {
  await context.addInitScript(() => {
    window.close = () => {};
  });
  await page.goto('/login?next=%2Fschedule');
  const tab = await openAccountsTab(page);
  await toGoogle(tab);
  await choose(tab, 'google-pegawai');
  await expect(page).toHaveURL(at('/schedule'));
  await expect(tab.getByRole('heading', { name: 'Berhasil masuk' })).toBeVisible();
  await expect(tab).toHaveURL(at('/auth/sso/complete'));
  await tab.screenshot({ path: path.join(DIR, 'sso-tab-tertahan.png') });
});

test('akun tanpa akses dijelaskan hanya di tab yang memulai', async ({ page, context }) => {
  await page.goto('/login?next=%2Fschedule');
  const other = await context.newPage();
  await other.goto('/login');
  const tab = await openAccountsTab(page);
  await toGoogle(tab);
  const closed = tab.waitForEvent('close');
  await choose(tab, 'google-tanpa-akses');
  await closed;
  await expect(page.getByRole('alert')).toHaveText(NO_ACCESS);
  await expect(ssoButton(page)).toBeEnabled();
  await page.screenshot({ path: path.join(DIR, 'sso-tanpa-akses.png') });
  await expect(ssoButton(other)).toBeVisible();
  await expect(other.getByText(NO_ACCESS)).toHaveCount(0);
  expect(await sessionCookies(context)).toHaveLength(0);
});

test('dua halaman masuk ikut terbuka setelah satu login', async ({ page, context }) => {
  await page.goto('/login?next=%2Fschedule');
  const second = await context.newPage();
  await second.goto('/login?next=%2Fusers');
  await expect(ssoButton(page)).toBeVisible();
  const tab = await openAccountsTab(second);
  await toGoogle(tab);
  await choose(tab, 'google-pegawai');
  await expect(page).toHaveURL(at('/schedule'));
  await expect(second).toHaveURL(at('/users'));
});

test('keluar mengakhiri sesi Accounts juga', async ({ page, context }) => {
  await signIn(page, '/schedule');
  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Keluar' }).click();
  await expect(page).toHaveURL(/\/login\?logged_out=1$/);
  await expect(ssoButton(page)).toBeVisible();
  expect(await sessionCookies(context)).toHaveLength(0);
  await page.goto('/schedule');
  await expect(page).toHaveURL(at('/login'));
  const tab = await openAccountsTab(page);
  await expect(tab.getByRole('button', { name: 'Masuk dengan Google' })).toBeVisible();
});

test('akses admin darurat membuka formulir kata sandi', async ({ page }) => {
  await page.goto('/login?next=%2Fschedule');
  await page.getByRole('link', { name: 'Akses admin darurat' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/local=1/);
  await page.getByLabel('Email').fill('admin@test.local');
  await page.getByLabel('Password').fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Masuk' }).click();
  await expect(page).toHaveURL(at('/schedule'));
});

for (const [name, viewport] of [
  ['ponsel', { width: 390, height: 844 }],
  ['desktop', { width: 1440, height: 900 }],
] as const) {
  test(`tampilan halaman masuk di ${name}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/login');
    await expect(ssoButton(page)).toBeInViewport();
    await expect(page.getByRole('link', { name: 'Akses admin darurat' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(DIR, `sso-login-${name}.png`) });
  });
}
