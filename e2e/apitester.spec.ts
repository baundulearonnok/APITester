import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startMockAiProviderServer, type MockAiProviderServer } from './mock-ai-server';

const ARTIFACT_DIR =
  'C:/Users/1981/.gemini/antigravity/brain/f6b0cee8-e713-4532-ad62-11ee6807cb24';

function screenshotPath(name: string): string {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  return path.join(ARTIFACT_DIR, name);
}

function attachErrorListeners(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  return {
    assertNoErrors() {
      expect(pageErrors, `Unexpected uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
      expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
    },
  };
}

async function navigateTopTab(page: Page, label: 'API Tester' | 'Models' | 'Config') {
  await page.locator('nav[aria-label="Primary navigation"] button', { hasText: label }).click();
}

test.describe.serial('APITester 3-Page Warm-Light Full-Stack E2E Verification', () => {
  let aiServer: MockAiProviderServer;

  test.beforeAll(async () => {
    aiServer = await startMockAiProviderServer();
  });

  test.afterAll(async () => {
    await aiServer.close();
  });

  test('1. API Tester (Page 1): warm light theme, 3-tab nav, Quick Connect functional-only save & fixed [Save & Open Chat]', async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    await page.goto('/');

    // Default theme is warm light
    await expect(page.locator('html')).toHaveClass(/light/);

    // Verify streamlined 3-tab navigation
    const navButtons = page.locator('nav[aria-label="Primary navigation"] button');
    await expect(navButtons).toHaveCount(3);
    await expect(navButtons.nth(0)).toContainText('API Tester');
    await expect(navButtons.nth(1)).toContainText('Models');
    await expect(navButtons.nth(2)).toContainText('Config');

    await expect(page.getByRole('heading', { name: 'Test any AI endpoint in seconds' })).toBeVisible();

    // Fill Quick Connect form
    await page.getByLabel('Connection Name').fill('Local E2E OpenAI');
    await page.getByLabel('Base URL').fill(aiServer.baseUrl);
    await page.getByLabel('API Key', { exact: true }).fill(aiServer.apiKey);

    // Enable Allow Private Network for 127.0.0.1 test provider
    const privateSwitch = page.locator('#qc-private-net');
    await privateSwitch.click();
    await expect(privateSwitch).toHaveAttribute('aria-checked', 'true');

    // Detect protocol
    await page.getByRole('button', { name: 'Detect Protocol' }).click();
    await expect(page.getByText('Auth Verified')).toBeVisible();
    await expect(page.getByText('Confidence: high')).toBeVisible();

    // Test Connection (SSE stream -> discover & test 3 models: 2 pass, 1 fails 500)
    await page.getByRole('button', { name: 'Test Connection' }).click();
    await expect(page.getByText('Quick Connect completed.')).toBeVisible();

    const qcTable = page.locator('table');
    await expect(qcTable.getByText('gpt-4o-e2e', { exact: true })).toBeVisible();
    await expect(qcTable.getByText('gpt-4o-mini-e2e', { exact: true })).toBeVisible();
    await expect(qcTable.getByText('broken-model-500', { exact: true })).toBeVisible();

    // Verify "Save only functional models (2 verified)" is checked by default
    const functionalCheckbox = page.getByLabel(/Save only functional models/i);
    await expect(functionalCheckbox).toBeChecked();

    // Verify API key was NOT silently saved before confirmation
    const providersBeforeSave = await page.evaluate(async () => {
      const r = await fetch('/api/providers');
      return r.json() as Promise<{ providers: unknown[] }>;
    });
    expect(providersBeforeSave.providers).toHaveLength(0);

    // Click Chat directly on gpt-4o-e2e in Quick Connect results table
    const gpt4oRow = qcTable.locator('tbody tr', { hasText: 'gpt-4o-e2e' }).first();
    await gpt4oRow.getByRole('button', { name: 'Chat', exact: true }).click();

    // Overlay confirmation dialog opens right in view
    const confirmDialog = page.getByRole('dialog', { name: 'Save connection confirmation' });
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText('Save connection to chat with gpt-4o-e2e?');
    await expect(confirmDialog).not.toContainText(aiServer.apiKey);

    await page.screenshot({
      path: screenshotPath('e2e-3page-tester-save-chat.png'),
      fullPage: true,
    });

    // Click Save & Open Chat -> saves ONLY functional models, navigates to Models, selects card, opens Chat
    await confirmDialog.getByRole('button', { name: 'Save & Open Chat' }).click();

    await expect(page.getByRole('heading', { name: 'Models & Interactive Chat' })).toBeVisible();
    const selectedCard = page.getByRole('button', { name: 'Model card gpt-4o-e2e' });
    await expect(selectedCard).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Model card gpt-4o-mini-e2e' })).toBeVisible();
    // Dead broken-model-500 was excluded by functional-only save
    await expect(page.getByRole('button', { name: 'Model card broken-model-500' })).toHaveCount(0);

    const chatWorkspace = page.locator('section[aria-label="Integrated model chat workspace"]');
    await expect(chatWorkspace).toBeVisible();
    await expect(chatWorkspace.getByLabel('Chat prompt input')).toBeVisible();

    // Raw API key is never exposed anywhere in DOM
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain(aiServer.apiKey);

    errors.assertNoErrors();
  });

  test('2. Models (Page 2): Functional Only filter, Enter-to-send vs Shift+Enter, SSE chat/stop/regen/edit/recovery, Compare & Prune Dead', async ({
    page,
  }) => {
    const errors = attachErrorListeners(page);
    await page.goto('/');
    await navigateTopTab(page, 'Models');

    await expect(page.getByRole('heading', { name: 'Models & Interactive Chat' })).toBeVisible();

    const card4o = page.getByRole('button', { name: 'Model card gpt-4o-e2e' });
    const cardMini = page.getByRole('button', { name: 'Model card gpt-4o-mini-e2e' });
    await expect(card4o).toBeVisible();
    await expect(cardMini).toBeVisible();

    // Run Test All on the 2 saved functional models so both become Available
    await page.getByRole('button', { name: 'Test All' }).click();
    await expect(card4o).toContainText('Available');
    await expect(cardMini).toContainText('Available');

    // Add broken-model-500 manually to verify Functional Only | All toggle, error recovery, Compare & Prune Dead
    await page.getByRole('button', { name: 'Add Model ID' }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add Manual Model' });
    await expect(addDialog).toBeVisible();
    await addDialog.locator('#manual-model-key').fill('broken-model-500');
    await addDialog.getByRole('button', { name: 'Save Model' }).click();
    await expect(addDialog).toHaveCount(0);

    // Functional Only view defaults ON and hides the untested/dead model
    const availabilityGroup = page.getByRole('group', { name: 'Model availability view' });
    const functionalBtn = availabilityGroup.getByRole('button', { name: /Functional Only/i });
    const allBtn = availabilityGroup.getByRole('button', { name: /All \(/i });
    await expect(functionalBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(/2 functional · 1 dead\/untested hidden/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Model card broken-model-500' })).toHaveCount(0);

    // Switch to All view -> reveals broken-model-500
    await allBtn.click();
    await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
    const cardBroken = page.getByRole('button', { name: 'Model card broken-model-500' });
    await expect(cardBroken).toBeVisible();

    // Test broken-model-500 so it is marked Unavailable
    await cardBroken.getByRole('button', { name: 'Test', exact: true }).click();
    await expect(cardBroken).toContainText('Unavailable');

    // Toggle favorite on gpt-4o-e2e and verify Details drawer
    await page.getByRole('button', { name: 'Favorite gpt-4o-e2e' }).click();
    await card4o.getByRole('button', { name: 'Details' }).click();
    const drawer = page.getByRole('dialog', { name: 'Model Details Drawer' });
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('gpt-4o-e2e');
    await expect(drawer).toContainText(aiServer.baseUrl);
    await drawer.getByRole('button', { name: 'Close details drawer' }).click();
    await expect(drawer).toHaveCount(0);

    // Select gpt-4o-e2e card and open integrated Chat
    await card4o.getByRole('button', { name: 'Select & Chat' }).click();
    const chatWorkspace = page.locator('section[aria-label="Integrated model chat workspace"]');
    await expect(chatWorkspace).toBeVisible();

    // 2a. Shift+Enter inserts newline without sending; Enter sends immediately!
    const composer = chatWorkspace.getByLabel('Chat prompt input');
    await composer.fill('Hello line 1');
    await composer.press('Shift+Enter');
    await composer.type('Hello line 2');
    // Still in textarea, not sent yet
    await expect(composer).toHaveValue('Hello line 1\nHello line 2');
    await composer.press('Enter');
    await expect(composer).toHaveValue('');
    await expect(chatWorkspace.getByText(/Echo from gpt-4o-e2e: Hello line 1/)).toBeVisible();

    // 2b. Stop generation mid-stream
    await composer.fill('SLOW_STREAM test stop generation');
    await composer.press('Enter');
    const stopBtn = chatWorkspace.getByRole('button', { name: 'Stop Generation' });
    await expect(stopBtn).toBeVisible();
    await expect(chatWorkspace.getByText(/Slow chunk 0/)).toBeVisible();
    await stopBtn.click();
    await expect(chatWorkspace.getByRole('button', { name: 'Send Prompt' })).toBeVisible();

    // 2c. Regenerate first assistant message
    await chatWorkspace.getByRole('button', { name: 'Regenerate response' }).first().click();
    await expect(chatWorkspace.getByText(/Echo from gpt-4o-e2e: Hello line 1/)).toBeVisible();

    // 2d. Edit & resend first user message
    await chatWorkspace.getByRole('button', { name: 'Edit and resend message' }).first().click();
    await chatWorkspace.getByLabel('Edit message content').fill('Edited prompt for resend');
    await chatWorkspace.getByRole('button', { name: 'Save & Resend' }).click();
    await expect(
      chatWorkspace.getByText('Edited response from gpt-4o-e2e: Edited prompt for resend'),
    ).toBeVisible();

    // 2e. Select broken-model-500 card -> trigger 500 error -> recover via gpt-4o-mini-e2e preserving history
    await cardBroken.click();
    await expect(cardBroken).toHaveAttribute('aria-pressed', 'true');
    await composer.fill('Please recover this turn');
    await composer.press('Enter');

    const recoveryBanner = chatWorkspace.getByRole('alert', { name: 'Request failure recovery' });
    await expect(recoveryBanner).toBeVisible();
    await expect(recoveryBanner).toContainText('broken-model-500');
    await expect(recoveryBanner).toContainText('500');

    const recoverySelect = chatWorkspace.locator('#recovery-model-select');
    const miniOptionVal = await recoverySelect
      .locator('option', { hasText: 'gpt-4o-mini-e2e' })
      .getAttribute('value');
    expect(miniOptionVal).toBeTruthy();
    await recoverySelect.selectOption(miniOptionVal!);
    await chatWorkspace.getByRole('button', { name: 'Resend failed message to selected model' }).click();

    await expect(
      chatWorkspace.getByText(/Echo from gpt-4o-mini-e2e: Please recover this turn/),
    ).toBeVisible();
    await expect(
      chatWorkspace.getByText('Edited prompt for resend', { exact: true }),
    ).toBeVisible();

    await page.screenshot({
      path: screenshotPath('e2e-3page-models-chat.png'),
      fullPage: true,
    });

    // 2f. Multi-Model Compare (2-4) inside Models workspace
    await chatWorkspace.getByRole('tab', { name: /Compare/i }).click();
    const col1 = chatWorkspace.locator('section[aria-label="Compare column 1"]');
    const col2 = chatWorkspace.locator('section[aria-label="Compare column 2"]');
    await expect(col1).toBeVisible();
    await expect(col2).toBeVisible();

    await chatWorkspace.getByLabel('Target 1 model').selectOption('gpt-4o-e2e');
    await chatWorkspace.getByLabel('Target 2 model').selectOption('broken-model-500');

    await chatWorkspace
      .getByLabel('Comparison prompt')
      .fill('Compare streaming across healthy and broken targets');
    await chatWorkspace.getByRole('button', { name: 'Compare', exact: true }).click();

    await expect(col1).toContainText('completed');
    await expect(col1).toContainText(
      'Echo from gpt-4o-e2e: Compare streaming across healthy and broken targets',
    );
    await expect(col1).toContainText(/Total:\s+\d/);
    await expect(col1).toContainText(/Tokens:\s+\d+/);

    await expect(col2).toContainText('error');
    await expect(col2).toContainText(/broken-model-500|500/);

    const compareText = await chatWorkspace.innerText();
    expect(compareText).not.toMatch(/\bwinner\b|\bbest score\b|\bquality score\b/i);

    await page.screenshot({
      path: screenshotPath('e2e-3page-compare.png'),
      fullPage: true,
    });

    // 2g. Prune Dead removes broken-model-500; Test & Sync Functional keeps only functional models
    await page.getByRole('button', { name: 'Prune Dead' }).click();
    await expect(cardBroken).toHaveCount(0);
    await expect(allBtn).toContainText('All (2)');

    await page.getByRole('button', { name: 'Test & Sync Functional' }).click();
    await expect(page.getByText('Functional model sync complete')).toBeVisible();
    await expect(cardBroken).toHaveCount(0);
    await expect(card4o).toBeVisible();
    await expect(cardMini).toBeVisible();

    errors.assertNoErrors();
  });

  test('3. Config (Page 3): Hero card + Copy API Key (no reveal), Profiles Export/Import, Connections Copy, Diagnostics, Periodic Health Sync Preferences & Mobile Layout', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const errors = attachErrorListeners(page);
    await page.goto('/');
    await navigateTopTab(page, 'Config');

    await expect(
      page.getByRole('heading', { name: 'Configuration, Diagnostics & Preferences' }),
    ).toBeVisible();

    // Verify Hero card: Base URL, Masked API Key, Last Tested Model, OpenAI & Anthropic versions
    await expect(page.getByText('Active & Last Tested Configuration')).toBeVisible();
    await expect(page.getByText(aiServer.baseUrl).first()).toBeVisible();
    const maskedKeyEl = page.getByTestId('masked-api-key');
    await expect(maskedKeyEl).toContainText('••••');
    await expect(maskedKeyEl).not.toContainText(aiServer.apiKey);

    // Click Copy in Hero API KEY (MASKED) card -> copies to clipboard without revealing in DOM!
    await page.getByRole('button', { name: 'Copy active API key' }).click();
    await expect(page.getByRole('button', { name: 'Copy active API key' })).toContainText('Copied');
    const heroClipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(heroClipboard).toBe(aiServer.apiKey);
    await expect(maskedKeyEl).not.toContainText(aiServer.apiKey);
    expect(await page.locator('body').innerText()).not.toContain(aiServer.apiKey);

    await expect(page.getByText('Last Tested Model')).toBeVisible();
    await expect(page.getByText('OpenAI Protocol & Version')).toBeVisible();
    await expect(page.getByText('Anthropic Messages Version')).toBeVisible();

    // Overview & Profiles: create a configuration profile, activate, reload & verify persistence
    await page.getByPlaceholder('e.g. OpenAI Responses Production').fill('E2E Warm Profile');
    await page.getByRole('button', { name: 'Create Profile' }).click();
    await expect(page.getByText('E2E Warm Profile', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Activate' }).first().click();
    await expect(page.getByText('Active & Last Tested Configuration — E2E Warm Profile')).toBeVisible();
    await page.reload();
    await navigateTopTab(page, 'Config');
    await expect(page.getByText('Active & Last Tested Configuration — E2E Warm Profile')).toBeVisible();

    // Export JSON WITHOUT secrets (default)
    const [redactedDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export JSON' }).click(),
    ]);
    const redactedPath = await redactedDownload.path();
    expect(redactedPath).toBeTruthy();
    const redactedJsonText = fs.readFileSync(redactedPath!, 'utf8');
    const redactedBundle = JSON.parse(redactedJsonText) as {
      includesSecrets: boolean;
      providers: Array<{ credentials: Array<{ secret?: string }> }>;
    };
    expect(redactedBundle.includesSecrets).toBe(false);
    expect(redactedJsonText).not.toContain(aiServer.apiKey);
    for (const p of redactedBundle.providers) {
      for (const c of p.credentials) {
        expect(c.secret).toBeUndefined();
      }
    }

    // Export WITH secrets -> triggers confirmation guard
    await page.getByLabel('Include API secrets in export').check();
    await page.getByRole('button', { name: 'Export JSON' }).click();
    const secretDialog = page.getByRole('dialog', { name: 'Confirm secret export' });
    await expect(secretDialog).toBeVisible();

    const [secretDownload] = await Promise.all([
      page.waitForEvent('download'),
      secretDialog.getByRole('button', { name: 'Confirm Export With Secrets' }).click(),
    ]);
    const secretPath = await secretDownload.path();
    expect(secretPath).toBeTruthy();
    const secretJsonText = fs.readFileSync(secretPath!, 'utf8');
    const secretBundle = JSON.parse(secretJsonText) as { includesSecrets: boolean };
    expect(secretBundle.includesSecrets).toBe(true);
    expect(secretJsonText).toContain(aiServer.apiKey);

    // Import JSON bundle
    await page.getByRole('button', { name: 'Import JSON' }).click();
    const importPayload = {
      version: '1.0',
      providers: [],
      configurations: [
        {
          name: 'Imported E2E Profile',
          description: 'Imported during 3-page Playwright E2E',
          modelKey: 'gpt-4o-mini-e2e',
          parameters: { temperature: 0.3, maxTokens: 512, stream: true },
        },
      ],
    };
    await page.getByLabel('Import configuration JSON').fill(JSON.stringify(importPayload));
    await page.getByRole('button', { name: 'Validate & Import' }).click();
    await expect(page.getByText('Imported E2E Profile')).toBeVisible();

    await page.screenshot({
      path: screenshotPath('e2e-3page-config-overview.png'),
      fullPage: true,
    });

    // Sub-tab 2: Connections (Copy API key without reveal, edit, duplicate, delete)
    await page.getByRole('tab', { name: /Connections/i }).click();
    const copyCredBtn = page.getByRole('button', { name: 'Copy API key Default' });
    await expect(copyCredBtn).toBeVisible();
    await copyCredBtn.click();
    await expect(copyCredBtn).toContainText('Copied');
    const connClipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(connClipboard).toBe(aiServer.apiKey);
    expect(await page.locator('body').innerText()).not.toContain(aiServer.apiKey);

    await page.getByPlaceholder('OpenAI Production').fill('Local E2E OpenAI Updated');
    await page.getByRole('button', { name: 'Save Connection' }).click();
    await expect(page.getByRole('button', { name: /Local E2E OpenAI Updated/ })).toBeVisible();

    await page.getByRole('button', { name: 'Duplicate provider' }).click();
    const copyBtn = page.getByRole('button', { name: /Local E2E OpenAI Updated \(Copy\)/ });
    await expect(copyBtn).toBeVisible();
    await copyBtn.click();
    await page.getByRole('button', { name: 'Delete provider' }).click();
    await expect(copyBtn).toHaveCount(0);

    // Sub-tab 3: Diagnostics (Request Inspector + masked API key)
    await page.getByRole('tab', { name: /Diagnostics/i }).click();
    await expect(page.getByRole('heading', { name: 'Request Inspector', exact: true })).toBeVisible();
    const logButtons = page.locator('button', { hasText: /127\.0\.0\.1/ });
    await expect(logButtons.first()).toBeVisible();

    await page.getByLabel('Filter by outcome').selectOption('error');
    const errorLogRow = logButtons.filter({ hasText: '500' }).first();
    await expect(errorLogRow).toBeVisible();
    await errorLogRow.click();
    await expect(page.getByText('Request Headers (Masked)')).toBeVisible();

    await page.getByLabel('Filter by outcome').selectOption('all');
    const okLogRow = logButtons.filter({ hasText: '200' }).first();
    await expect(okLogRow).toBeVisible();
    await okLogRow.click();

    const diagText = await page.locator('body').innerText();
    const diagHtml = await page.content();
    expect(diagText).not.toContain(aiServer.apiKey);
    expect(diagHtml).not.toContain(aiServer.apiKey);

    await page.screenshot({
      path: screenshotPath('e2e-3page-diagnostics.png'),
      fullPage: true,
    });

    // Sub-tab 4: Preferences (Periodic Model Health Sync + Theme toggle persistence)
    await page.getByRole('tab', { name: /Preferences/i }).click();
    await expect(page.locator('html')).toHaveClass(/light/);

    // Configure Periodic Model Health Sync & Auto-remove dead models
    await page.locator('#pref-sync-interval').selectOption('15');
    const autoPruneSwitch = page.getByRole('switch', {
      name: 'Auto-remove dead models on health check',
    });
    await autoPruneSwitch.click();
    await expect(autoPruneSwitch).toHaveAttribute('aria-checked', 'true');

    // Also toggle theme to dark and save both
    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect(page.getByText('Preferences saved')).toBeVisible();

    // Reload and verify periodic sync settings + dark theme persisted
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await navigateTopTab(page, 'Config');
    await page.getByRole('tab', { name: /Preferences/i }).click();
    await expect(page.locator('#pref-sync-interval')).toHaveValue('15');
    await expect(
      page.getByRole('switch', { name: 'Auto-remove dead models on health check' }),
    ).toHaveAttribute('aria-checked', 'true');

    // Trigger manual "Sync Functional Models Now" button
    await page.getByRole('button', { name: 'Sync Functional Models Now' }).click();
    await expect(page.getByText('Functional model sync complete')).toBeVisible();

    // Switch back to warm light theme & manual interval and save
    await page.locator('#pref-sync-interval').selectOption('0');
    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await expect(page.locator('html')).toHaveClass(/light/);
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect(page.getByText('Preferences saved')).toBeVisible();

    // Mobile responsive layout verification (390x844)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Toggle navigation menu' }).click();
    const mobileNav = page.locator('nav[aria-label="Mobile navigation"]');
    await expect(mobileNav).toBeVisible();
    await expect(mobileNav.locator('button')).toHaveCount(3);
    await page.getByRole('button', { name: 'Toggle navigation menu' }).click();

    const mobileMetrics = await page.evaluate(() => {
      const main = document.querySelector('main');
      const header = document.querySelector('header');
      const slowInput = document.getElementById('pref-slow-threshold')?.getBoundingClientRect();
      const timeoutInput = document.getElementById('pref-timeout')?.getBoundingClientRect();
      return {
        hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 2,
        mainWidth: main ? main.clientWidth : 0,
        headerScrollWidth: header ? header.scrollWidth : 0,
        stackedVertically:
          Boolean(slowInput && timeoutInput) && timeoutInput!.top >= slowInput!.bottom,
      };
    });

    expect(mobileMetrics.hasHorizontalOverflow).toBe(false);
    expect(mobileMetrics.mainWidth).toBeGreaterThanOrEqual(350);
    expect(mobileMetrics.headerScrollWidth).toBeLessThanOrEqual(390);
    expect(mobileMetrics.stackedVertically).toBe(true);

    await page.screenshot({
      path: screenshotPath('e2e-3page-mobile-light.png'),
      fullPage: true,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    errors.assertNoErrors();
  });
});
