import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITEKEY = '0x4AAAAAAGoiskPKNBIJ1FwT';
const RELAY = 'https://example.test/exec';
const chromePath = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const artifacts = '/opt/cursor/artifacts';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

const TURNSTILE_STUB = `
window.__turnstile = { resets: 0, options: null, token: 'test-token' };
window.turnstile = {
  ready: function (cb) { cb(); },
  render: function (el, opts) {
    window.__turnstile.options = opts;
    var node = typeof el === 'string' ? document.querySelector(el) : el;
    var iframe = document.createElement('iframe');
    iframe.title = 'Cloudflare Turnstile';
    iframe.setAttribute('src', 'about:blank#turnstile-' + opts.sitekey);
    iframe.setAttribute('data-sitekey', opts.sitekey);
    iframe.style.width = '100%';
    iframe.style.height = '65px';
    iframe.style.border = '0';
    node.appendChild(iframe);
    if (typeof opts.callback === 'function') opts.callback('test-token');
    return 'widget-1';
  },
  getResponse: function () { return window.__turnstile.token; },
  reset: function () {
    window.__turnstile.resets += 1;
    window.__turnstile.token = 'test-token-2';
  }
};
`;

function startServer() {
  const server = http.createServer(function (req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const file = path.resolve(root, '.' + pathname);
    if (file !== root && !file.startsWith(root + path.sep)) {
      res.writeHead(403);
      res.end();
      return;
    }
    fs.readFile(file, function (err, data) {
      if (err) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      let body = data;
      if (pathname === '/index.html') {
        const relay = url.searchParams.get('relay');
        const unset = url.searchParams.get('unset');
        if (relay || unset) {
          body = Buffer.from(data.toString('utf8').replace(
            'src="/assets/js/main.js"',
            'src="/assets/js/main.js?endpoint=' + encodeURIComponent(relay || '') + '"'
          ));
        }
      }
      if (pathname === '/assets/js/main.js' && url.searchParams.has('endpoint')) {
        body = Buffer.from(data.toString('utf8').replace(
          /var CONTACT_ENDPOINT = '[^']*';/,
          'var CONTACT_ENDPOINT = ' + JSON.stringify(url.searchParams.get('endpoint')) + ';'
        ));
      }
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(body);
    });
  });
  return new Promise(function (resolve) {
    server.listen(0, '127.0.0.1', function () {
      resolve({ server: server, port: server.address().port });
    });
  });
}

async function fillValid(page) {
  await page.locator('#cf-name').fill('Ada Lovelace');
  await page.locator('#cf-email').fill('ada@example.com');
  await page.locator('#cf-org').fill('Analytical Engines');
  await page.locator('#cf-message').fill('Hello from the contact form test.');
}

describe('contact form in the browser', { concurrency: 1 }, function () {
  let server;
  let port;
  let browser;

  before(async function () {
    fs.mkdirSync(artifacts, { recursive: true });
    const started = await startServer();
    server = started.server;
    port = started.port;
    browser = await chromium.launch({
      headless: true,
      executablePath: chromePath,
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']
    });
  });

  after(async function () {
    if (browser) await browser.close();
    if (server) await new Promise(function (resolve) { server.close(resolve); });
  });

  async function newPage(options) {
    const page = await browser.newPage({ viewport: (options && options.viewport) || { width: 1280, height: 900 } });
    const pageErrors = [];
    page.on('pageerror', function (err) { pageErrors.push(String(err)); });
    page.pageErrors = pageErrors;
    return page;
  }

  test('the real Turnstile widget renders with the site key', { timeout: 40000 }, async function () {
    const page = await newPage();
    const cloudflare = [];
    page.on('request', function (req) {
      if (/cloudflare|turnstile/i.test(req.url())) cloudflare.push(req.url());
    });
    async function waitForWidget() {
      // The checkbox iframe lives in a closed shadow root, so wait for the
      // response field Turnstile inserts and for the challenge request.
      await page.waitForFunction(function () {
        const el = document.querySelector('#cf-turnstile');
        const input = el && el.querySelector('input');
        return !!(input && el.getBoundingClientRect().height > 60);
      }, null, { timeout: 20000 });
    }
    try {
      await page.goto('http://127.0.0.1:' + port + '/#contact', { waitUntil: 'domcontentloaded' });
      await page.locator('#hero-title').waitFor();
      assert.match(await page.locator('#hero-title').innerText(), /Technology should make life easier/);
      await waitForWidget();
      const haystack = cloudflare.join('\n');
      assert.match(haystack, new RegExp(SITEKEY));
      assert.match(haystack, /\/flexible/);
      assert.match(haystack, /\/light\//);
      const within = await page.evaluate(function () {
        const card = document.querySelector('.form-card').getBoundingClientRect();
        const widget = document.querySelector('#cf-turnstile').getBoundingClientRect();
        return widget.left >= card.left - 1 && widget.right <= card.right + 1 && widget.width > 100 && widget.height > 60;
      });
      assert.equal(within, true);
      await page.locator('#contact').screenshot({ path: path.join(artifacts, 'contact-turnstile-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto('http://127.0.0.1:' + port + '/#contact', { waitUntil: 'domcontentloaded' });
      await waitForWidget();
      const withinMobile = await page.evaluate(function () {
        const card = document.querySelector('.form-card').getBoundingClientRect();
        const widget = document.querySelector('#cf-turnstile').getBoundingClientRect();
        return widget.width > 100 && widget.height > 60 && widget.left >= card.left - 1 && widget.right <= card.right + 1;
      });
      assert.equal(withinMobile, true, 'Turnstile widget overflows the form card on a phone');
      await page.locator('#contact').screenshot({ path: path.join(artifacts, 'contact-turnstile-mobile.png') });
      assert.deepEqual(page.pageErrors, []);
    } finally {
      await page.close();
    }
  });

  test('validation, the unset endpoint, and the rest of the page', { timeout: 30000 }, async function () {
    const page = await newPage();
    const leaked = [];
    page.on('request', function (req) {
      if (/script\.google\.com|docs\.google\.com|formResponse|example\.test/.test(req.url())) leaked.push(req.url());
    });
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', function (route) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: TURNSTILE_STUB });
    });
    try {
      await page.goto('http://127.0.0.1:' + port + '/?unset=1#contact', { waitUntil: 'domcontentloaded' });
      await page.locator('#cf-turnstile iframe').waitFor();
      const sitekey = await page.evaluate(function () { return window.__turnstile.options.sitekey; });
      assert.equal(sitekey, SITEKEY);
      assert.equal(await page.evaluate(function () { return window.__turnstile.options.action; }), 'contact');

      await page.locator('.btn-submit').click();
      await page.locator('#cf-name-err').waitFor();
      assert.match(await page.locator('#cf-name-err').innerText(), /name/i);
      assert.equal(await page.locator('#form-status').isHidden(), true);

      await page.locator('#cf-name').fill('Ada Lovelace');
      await page.locator('#cf-email').fill('not-an-email');
      await page.locator('#cf-message').fill('Hello from the contact form test.');
      await page.locator('.btn-submit').click();
      assert.match(await page.locator('#cf-email-err').innerText(), /email/i);

      await page.locator('#cf-email').fill('ada@example.com');
      await page.locator('#cf-message').fill('short');
      await page.locator('.btn-submit').click();
      assert.match(await page.locator('#cf-message-err').innerText(), /10 characters/);

      await fillValid(page);
      await page.locator('.btn-submit').click();
      await page.locator('#form-status').waitFor();
      assert.match(await page.locator('#form-status').innerText(), /isn.t ready to send messages yet/);
      assert.match(await page.locator('#form-status').getAttribute('class'), /is-error/);
      assert.deepEqual(leaked, []);
      await page.locator('.form-card').screenshot({ path: path.join(artifacts, 'contact-form-not-ready.png') });

      await page.setViewportSize({ width: 390, height: 844 });
      const toggle = page.locator('.nav-toggle');
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await page.locator('#nav-menu a[href="#guzelboard"]').click();
      assert.equal(await toggle.getAttribute('aria-expanded'), 'false');

      const missing = await newPage();
      const missingErrors = missing.pageErrors;
      await missing.goto('http://127.0.0.1:' + port + '/404.html', { waitUntil: 'domcontentloaded' });
      assert.match(await missing.locator('h1').innerText(), /couldn.t find that page/i);
      assert.equal(await missing.locator('#contact-form').count(), 0);
      assert.deepEqual(missingErrors, []);
      await missing.close();
      assert.deepEqual(page.pageErrors, []);
    } finally {
      await page.close();
    }
  });

  test('submissions post the token to the relay and honor its JSON', { timeout: 30000 }, async function () {
    const page = await newPage();
    const seen = [];
    const gate = { pending: null };
    let mode = 'ok';
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', function (route) {
      return route.fulfill({ status: 200, contentType: 'application/javascript', body: TURNSTILE_STUB });
    });
    await page.route('https://example.test/**', async function (route) {
      const request = route.request();
      seen.push({
        method: request.method(),
        contentType: request.headers()['content-type'] || '',
        body: request.postData()
      });
      if (gate.pending) {
        const waiting = gate.pending;
        gate.pending = null;
        await waiting;
      }
      if (mode === 'abort') {
        await route.abort('failed');
        return;
      }
      const bodies = {
        ok: JSON.stringify({ ok: true }),
        spam: JSON.stringify({ ok: false, error: 'The spam check didn\u2019t succeed. Please try again.' }),
        xss: JSON.stringify({ ok: false, error: '<img src=x onerror=alert(1)>' }),
        junk: 'not-json'
      };
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: bodies[mode]
      });
    });

    async function send() {
      await fillValid(page);
      await page.locator('#form-status').evaluate(function (el) {
        el.hidden = true;
        el.className = 'form-status';
        el.textContent = '';
      });
      await page.locator('.btn-submit').click();
      await page.locator('#form-status:not(.is-pending):not([hidden])').waitFor();
    }

    let release = function () {};
    try {
      await page.goto('http://127.0.0.1:' + port + '/?relay=' + encodeURIComponent(RELAY) + '#contact', { waitUntil: 'domcontentloaded' });
      await page.locator('#cf-turnstile iframe').waitFor();

      gate.pending = new Promise(function (resolve) { release = resolve; });
      await fillValid(page);
      await page.locator('.btn-submit').click();
      await page.locator('#form-status.is-pending').waitFor();
      assert.equal(await page.locator('.btn-submit').isDisabled(), true);
      assert.match(await page.locator('#form-status').innerText(), /Sending your message/);
      const started = Date.now();
      while (seen.length < 1 && Date.now() - started < 5000) {
        await new Promise(function (resolve) { setTimeout(resolve, 20); });
      }
      assert.equal(seen.length, 1);
      release();
      await page.locator('#form-status.is-success').waitFor();
      assert.match(await page.locator('#form-status').innerText(), /Thanks, your message was sent/);
      assert.equal(await page.locator('.btn-submit').isEnabled(), true);

      const posted = seen[0];
      assert.equal(posted.method, 'POST');
      assert.match(posted.contentType, /^text\/plain/i);
      const payload = JSON.parse(posted.body);
      assert.equal(payload.name, 'Ada Lovelace');
      assert.equal(payload.email, 'ada@example.com');
      assert.equal(payload.organization, 'Analytical Engines');
      assert.equal(payload.message, 'Hello from the contact form test.');
      assert.equal(payload.website, '');
      assert.equal(payload['cf-turnstile-response'], 'test-token');
      assert.equal(payload.message.includes('Organization:'), false);
      assert.equal(seen.filter(function (item) { return item.method === 'OPTIONS'; }).length, 0);
      assert.equal(await page.evaluate(function () { return window.__turnstile.resets; }), 1);
      assert.equal(await page.locator('#cf-name').inputValue(), '');

      mode = 'spam';
      await send();
      assert.match(await page.locator('#form-status').innerText(), /spam check/);
      assert.equal(await page.locator('.btn-submit').isEnabled(), true);
      assert.equal(await page.evaluate(function () { return window.__turnstile.resets; }), 2);

      let dialog = false;
      page.once('dialog', function (popup) { dialog = true; popup.dismiss(); });
      mode = 'xss';
      await send();
      assert.match(await page.locator('#form-status').innerText(), /couldn.t be sent/);
      assert.equal(await page.locator('#form-status img').count(), 0);
      assert.equal(dialog, false);

      mode = 'junk';
      await send();
      assert.match(await page.locator('#form-status').innerText(), /couldn.t be sent/);

      mode = 'abort';
      await send();
      assert.match(await page.locator('#form-status').innerText(), /check your connection/);
      assert.equal(await page.evaluate(function () { return window.__turnstile.resets; }) >= 5, true);

      const beforeHoneypot = seen.length;
      await fillValid(page);
      await page.locator('#cf-website').evaluate(function (el) { el.value = 'https://spam.example'; });
      await page.locator('.btn-submit').click();
      await page.locator('#form-status.is-success').waitFor();
      assert.match(await page.locator('#form-status').innerText(), /Thanks, your message was sent/);
      assert.equal(seen.length, beforeHoneypot);
      assert.deepEqual(page.pageErrors, []);
    } finally {
      release();
      await page.close();
    }
  });
});
