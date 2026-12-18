import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { spawn } from 'node:child_process';
const port = process.env.PORT || '8899';
const secret = crypto.randomUUID();
const server = spawn(process.execPath, ['scripts/dev.mjs', '--demo'], {
  cwd: '..',
  env: { ...process.env, PORT: port, LOCAL_WCC_KEY: secret },
  stdio: ['ignore', 'pipe', 'inherit'],
});
process.on('exit', () => server.kill());
await new Promise((resolve, reject) => {
  server.once('exit', () => reject(Error('Preview server stopped.')));
  server.stdout.once('data', resolve);
});
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const base = 'http://127.0.0.1:' + port,
  key = secret;
const errors = [];
try {
  for (const width of [1440, 390, 768, 320]) {
    const context = await browser.newContext({
      viewport: { width, height: width > 900 ? 1024 : 880 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().includes('401')) {
        errors.push(m.text());
        console.error(m.text());
      }
    });
    await page.goto(base);
    await page.locator('#key').fill(key);

    await page.locator('#auth button').click();
    await page.locator('#shell').waitFor();
    const click = async (selector) => page.locator(selector).first().click();
    const nav = async (hash) => {
      if (await page.locator('#menu').isVisible()) await click('#menu');
      await click('#nav [href="#' + hash + '"]');
      await page.locator('#nav [href="#' + hash + '"].active').waitFor();
    };
    const accessible = async (label) => {
      if (width !== 1440) return;
      const a = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      if (a.violations.length)
        errors.push([
          label,
          a.violations.map((v) => [v.id, v.nodes.length, v.nodes[0].target, v.nodes[0].failureSummary]),
        ]);
    };
    const fit = async (label) => {
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (over > 1) errors.push(width + ' ' + label + ' overflow:' + over);
    };
    // A signed session survives a reload: no key is asked again on this device.
    await page.reload();
    await page.locator('#shell').waitFor();
    assert.ok(await page.locator('#login').isHidden());
    assert.ok(await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('wcc-sources-v1') || '{}')).length > 0));
    await page.screenshot({ path: 'dashboard-' + width + '.png', fullPage: true });
    await fit('overview');
    await page.locator('.callout').getByText('Failing on main').waitFor();
    // Hands-off setup reads the synthetic AEO report: locks in observe (collecting evidence), claims on 7 of 9 sites.
    const handsOff = page.locator('.hands-off');
    await handsOff.getByText('Collecting evidence').waitFor();
    await handsOff.getByText('7 of 9 sites published', { exact: false }).waitFor();
    await accessible('overview');
    await click('[data-act="metric"][data-value=impressions]');
    await click('[data-act="span"][data-value="7"]');
    await click('[data-act="coverage"]');
    await fit('dialog');
    await page.keyboard.press('Escape');
    await click('[data-act="inspect-idea"]');
    await click('[data-act="save-idea"]');
    await page.locator('#drawer').waitFor({ state: 'hidden' });
    await nav('inbox');
    await fit('inbox');
    await page.locator('#drafts').getByText('AEO drafts').waitFor();
    await page.locator('.notice').getByText('did worse after an edit').waitFor();
    await accessible('inbox');
    // Demo has actions off: a decision opens the guide to turn them on, and nothing is sent.
    await click('#drafts [data-act="ask"]');
    await page.locator('#detail').getByText('WCC_ACTIONS_TOKEN').waitFor();
    await page.keyboard.press('Escape');
    await click('[data-act="task"]');
    await page.locator('#state').selectOption('dismissed');
    await page.locator('#note').fill('Rehearsal complete');
    await click('[data-form="task"] button');
    await page.locator('#drawer').waitFor({ state: 'hidden' });
    await nav('sites');
    await fit('sites');
    await page.locator('#filter').fill('gearuptofit');
    assert.equal(await page.locator('.site-link').count(), 1);
    await click('.site-link');
    await fit('site details');
    await click('#drawer [data-act="gate"]');
    await page.locator('#memo').fill('Synthetic hold');
    await click('[data-form="gate"] button');
    await page.locator('#drawer').waitFor({ state: 'hidden' });
    await nav('safety');
    await fit('safety');
    await page.locator('#radar').getByText('Running now').waitFor();
    await accessible('coordination');
    await click('[data-act="gate"][data-value="site:gearuptofit.com"]');
    await click('[data-form="gate"] button');
    await page.locator('#drawer').waitFor({ state: 'hidden' });
    await nav('engines');
    await fit('engines');
    await click('[data-act="engine"]');
    await page.locator('#drawer .reason').getByText('DASHBOARD_URL').waitFor();
    await fit('engine details');
    await accessible('engine details');
    await click('[data-act="close"]');
    await nav('log');
    await fit('activity');
    await page.keyboard.press('/');
    await page.locator('#find').fill('Hermes');
    await click('#results [data-act="engine"]');
    assert.equal(await page.locator('#drawer-title').textContent(), 'Hermes');
    await page.keyboard.press('Escape');
    if (await page.locator('#menu').isVisible()) await click('#menu');
    await click('#theme');
    await page.screenshot({ path: 'dark-' + width + '.png' });
    await accessible('dark');
    await click('#logout');
    await page.locator('#key').waitFor();
    await page.reload();
    await page.locator('#key').waitFor();
    await context.close();
    console.log('PASS ' + width + 'px flows.');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.kill();
}
