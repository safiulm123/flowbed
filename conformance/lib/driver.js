// Drives any implementation through the UI contract only: URLs, labels, button texts and table rows.
const PASSWORD = 'Flowbed!2026';
const CONFIRMS = ['Approve', 'Reject', 'Cancel', 'Pay'];

// Next.js marks the body once it is interactive; the other stacks are ready on load.
async function ready(page, impl) {
  await page.waitForLoadState('load');
  if (impl === 'nextjs') await page.locator('body[data-ready]').waitFor({ state: 'attached' });
}

export class Driver {
  constructor(browser, server) {
    this.browser = browser;
    this.server = server;
    this.sessions = new Map();
    this.problems = []; // console errors, page errors, 5xx, overflow
  }

  async close() {
    for (const s of this.sessions.values()) await s.context.close();
    this.sessions.clear();
  }

  watch(page) {
    page.on('pageerror', (e) => this.problems.push(`page error: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      // A 404 page requested on purpose also logs a resource error.
      if (/status of 404/.test(m.text()) && this.expect404) return;
      this.problems.push(`console: ${m.text()} @ ${page.url()}`);
    });
    page.on('response', (r) => { if (r.status() >= 500) this.problems.push(`HTTP ${r.status()} ${r.url()}`); });
  }

  async session(who, { login = true } = {}) {
    if (!this.sessions.has(who)) {
      const context = await this.browser.newContext({ baseURL: this.server.base, viewport: { width: 1280, height: 900 } });
      context.setDefaultTimeout(8000);
      const page = await context.newPage();
      this.watch(page);
      this.sessions.set(who, { context, page });
      if (login) await this.login(who);
    }
    return this.sessions.get(who);
  }

  async login(who, email = `${who}@flowbed.test`) {
    const { page } = await this.session(who, { login: false });
    await page.goto('/login');
    await ready(page, this.server.impl);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await page.waitForFunction(() => location.pathname === '/' || document.querySelector('[role=alert]'));
    await ready(page, this.server.impl);
    return new URL(page.url()).pathname === '/';
  }

  async open(who, path) {
    const { page } = await this.session(who);
    await page.goto(path);
    await ready(page, this.server.impl);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (overflow > 1) this.problems.push(`horizontal overflow ${overflow}px on ${path}`);
    return page;
  }

  // Rows as { id: {Column: text} } from the table with this caption, or from all tables.
  async rows(who, path, caption) {
    const page = await this.open(who, path);
    return page.evaluate((caption) => {
      const out = {};
      for (const table of document.querySelectorAll('table')) {
        if (caption && table.caption?.textContent.trim() !== caption) continue;
        const columns = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim());
        for (const tr of table.querySelectorAll('tbody tr')) {
          const cells = [...tr.children].map((td) => td.textContent.trim());
          if (cells.length === columns.length) out[cells[0]] = Object.fromEntries(columns.map((c, i) => [c, cells[i]]));
        }
      }
      return out;
    }, caption);
  }

  async count(who, path, caption) {
    const page = await this.open(who, path);
    const rows = page.locator('table').filter({ has: page.locator('caption', { hasText: caption }) }).locator('tbody tr');
    return (await rows.filter({ has: page.locator('td:nth-child(2)') })).count();
  }

  async details(who, path) {
    const page = await this.open(who, path);
    return page.evaluate(() => Object.fromEntries(
      [...document.querySelectorAll('dl dt')].map((dt) => [dt.textContent.trim(), dt.nextElementSibling.textContent.trim()])));
  }

  async options(who, path, label) {
    const page = await this.open(who, path);
    return page.getByLabel(label, { exact: true }).locator('option').allTextContents();
  }

  async stat(who, path, label) {
    const page = await this.open(who, path);
    const text = await page.locator('p', { hasText: `${label}:` }).first().textContent();
    return Number(text.split(':')[1].trim());
  }

  async message(page) {
    const box = page.locator('main [role=status], main [role=alert]').first();
    await box.waitFor();
    const ok = (await box.getAttribute('role')) === 'status';
    const text = (await box.textContent()).trim();
    await page.waitForLoadState('load');
    return { offered: true, ok, text };
  }

  async press(page, button, label) {
    if ((await button.count()) === 0) return { offered: false, ok: false, text: '' };
    await button.first().click();
    if (CONFIRMS.includes(label) && this.server.impl !== 'php') {
      await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    }
    return this.message(page);
  }

  // Click a button inside the table row whose ID column is `id`.
  async act(who, path, id, label, caption) {
    const page = await this.open(who, path);
    let scope = page.locator('table');
    if (caption) scope = scope.filter({ has: page.locator('caption', { hasText: caption }) });
    const row = scope.locator('tbody tr').filter({ has: page.locator('td:first-child', { hasText: new RegExp(`^\\s*${id}\\s*$`) }) });
    return this.press(page, row.getByRole('button', { name: label, exact: true }), label);
  }

  // Click a button that is not in a table (detail pages).
  async detailAct(who, path, label) {
    const page = await this.open(who, path);
    return this.press(page, page.locator('main').getByRole('button', { name: label, exact: true }), label);
  }

  // Fill a form found by its submit button; `values` maps field label -> value.
  async submit(who, path, submit, values) {
    const page = await this.open(who, path);
    const form = page.locator('form').filter({ has: page.getByRole('button', { name: submit, exact: true }) });
    if ((await form.count()) === 0) return { offered: false, ok: false, text: '' };
    for (const [label, value] of Object.entries(values)) {
      const control = form.getByLabel(label, { exact: true });
      if ((await control.evaluate((el) => el.tagName)) === 'SELECT') await control.selectOption({ label: value });
      else await control.fill(value);
    }
    await form.getByRole('button', { name: submit, exact: true }).click();
    return this.message(page);
  }

  // Raw HTTP with the user's cookie and no UI headers.
  async post(who, path, form = {}) {
    const { context } = await this.session(who);
    const res = await context.request.post(path, { form, maxRedirects: 0 });
    if (res.status() >= 500) this.problems.push(`HTTP ${res.status()} POST ${path}`);
    return res.status();
  }

  async get(who, path) {
    const { context } = await this.session(who);
    const res = await context.request.get(path, { maxRedirects: 0 });
    if (res.status() >= 500) this.problems.push(`HTTP ${res.status()} GET ${path}`);
    return { status: res.status(), body: await res.text() };
  }
}
