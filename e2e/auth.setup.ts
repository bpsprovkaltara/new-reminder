/** Setup project: login UI sekali per akun uji, simpan storageState. */
import { expect, test as setup } from '@playwright/test';
import { TEST_ADMIN_ACCOUNTS, TEST_PASSWORD } from '../prisma/test-accounts';
import { logIn, storageStatePath } from './steps';

for (const { email } of TEST_ADMIN_ACCOUNTS) {
  setup(`login ${email}`, async ({ page }) => {
    await logIn(page, email, TEST_PASSWORD);
    await expect(page).toHaveURL((url) => url.pathname === '/dashboard');
    await page.context().storageState({ path: storageStatePath(email) });
  });
}
