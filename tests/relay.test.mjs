import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const code = fs.readFileSync(path.join(root, 'apps-script/Code.gs'), 'utf8');

const SECRET = 'test-secret-value';
const world = {};

function makeTab(name) {
  const tab = {
    name: name,
    rows: [],
    getLastRow: function () { return tab.rows.length; },
    appendRow: function (row) { tab.rows.push(row.slice()); }
  };
  return tab;
}

const sandbox = {
  console: {
    log: function (message) { world.logs.push(['log', String(message)]); },
    error: function (message) { world.logs.push(['error', String(message)]); }
  },
  ContentService: {
    createTextOutput: function (text) { return { text: text }; }
  },
  PropertiesService: {
    getScriptProperties: function () {
      return {
        getProperty: function (key) {
          return Object.prototype.hasOwnProperty.call(world.props, key) ? world.props[key] : null;
        }
      };
    }
  },
  UrlFetchApp: {
    fetch: function (url, options) {
      world.fetches.push({ url: url, options: options });
      if (world.fetchThrow) throw new Error('network down');
      return {
        getResponseCode: function () { return world.fetchStatus; },
        getContentText: function () {
          return typeof world.fetchResponse === 'string' ? world.fetchResponse : JSON.stringify(world.fetchResponse);
        }
      };
    }
  },
  LockService: {
    getScriptLock: function () {
      return {
        waitLock: function () {
          if (world.lockFails) throw new Error('lock timeout');
        },
        releaseLock: function () { world.releases += 1; }
      };
    }
  },
  MailApp: {
    sendEmail: function (message) {
      world.emails.push(message);
      if (world.emailThrows) throw new Error('mail failed');
    }
  },
  SpreadsheetApp: {
    openById: function (id) {
      world.opened.push(id);
      return {
        getSheetByName: function (name) { return world.tabs[name] || null; },
        getSheets: function () { return world.tabOrder.map(function (name) { return world.tabs[name]; }); },
        insertSheet: function (name) {
          world.tabs[name] = makeTab(name);
          world.tabOrder.push(name);
          world.inserted.push(name);
          return world.tabs[name];
        }
      };
    }
  },
  Utilities: {
    formatDate: function () { return '2026-12-10 08:00:00'; }
  }
};

vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'Code.gs' });

function reset() {
  world.props = {
    TURNSTILE_SECRET: SECRET,
    TURNSTILE_HOSTNAMES: 'lightical.com',
    SHEET_ID: 'sheet-123',
    NOTIFY_EMAIL: 'owner@example.com'
  };
  world.logs = [];
  world.fetches = [];
  world.emails = [];
  world.opened = [];
  world.inserted = [];
  world.releases = 0;
  world.fetchStatus = 200;
  world.fetchThrow = false;
  world.fetchResponse = {
    success: true,
    action: 'contact',
    hostname: 'lightical.com',
    'error-codes': []
  };
  world.lockFails = false;
  world.emailThrows = false;
  world.tabs = { First: makeTab('First') };
  world.tabOrder = ['First'];
}

function body(extra) {
  return JSON.stringify(Object.assign({
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    organization: 'Analytical Engines',
    message: 'Hello from the contact form.',
    website: '',
    'cf-turnstile-response': 'token-ok'
  }, extra || {}));
}

function post(contents) {
  const result = sandbox.doPost({ postData: { type: 'text/plain', contents: contents } });
  const parsed = JSON.parse(result.text);
  return parsed;
}

function rows() {
  return world.tabs[world.tabOrder[world.tabOrder.length - 1]].rows;
}

test.beforeEach(reset);

test('doGet tells a browser this URL only accepts form posts', function () {
  const parsed = JSON.parse(sandbox.doGet().text);
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /only accepts contact form/);
});

test('a valid submission is saved to the sheet and emailed', function () {
  const parsed = post(body());
  assert.equal(parsed.ok, true);
  assert.equal(world.fetches.length, 1);
  assert.equal(world.fetches[0].url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(world.fetches[0].options.method, 'post');
  assert.equal(world.fetches[0].options.muteHttpExceptions, true);
  assert.deepEqual(Object.keys(world.fetches[0].options.payload).sort(), ['response', 'secret']);
  assert.equal(world.fetches[0].options.payload.secret, SECRET);
  assert.equal(world.fetches[0].options.payload.response, 'token-ok');
  assert.equal(world.releases, 1);
  assert.deepEqual(world.opened, ['sheet-123']);
  assert.equal(JSON.stringify(rows()[0]), JSON.stringify(['Timestamp', 'Name', 'Email', 'Organization', 'Message', 'Hostname']));
  assert.equal(JSON.stringify(rows()[1]), JSON.stringify([
    '2026-12-10 08:00:00',
    'Ada Lovelace',
    'ada@example.com',
    'Analytical Engines',
    'Hello from the contact form.',
    'lightical.com'
  ]));
  assert.equal(world.emails.length, 1);
  assert.equal(world.emails[0].to, 'owner@example.com');
  assert.equal(world.emails[0].replyTo, 'ada@example.com');
  assert.equal(world.emails[0].subject, 'Lightical contact: Ada Lovelace');
  assert.match(world.emails[0].body, /Analytical Engines/);
  assert.match(world.emails[0].body, /Hello from the contact form\./);
  assert.equal(JSON.stringify(parsed).includes(SECRET), false);
  assert.equal(world.logs.map(function (entry) { return entry[1]; }).join('\n').includes(SECRET), false);
});

test('a second submission appends under the existing header', function () {
  post(body());
  post(body({ name: 'Grace Hopper', email: 'grace@example.com' }));
  assert.equal(rows().length, 3);
  assert.equal(rows()[2][1], 'Grace Hopper');
});

test('SHEET_NAME creates that tab when it is missing', function () {
  world.props.SHEET_NAME = 'Messages';
  const parsed = post(body());
  assert.equal(parsed.ok, true);
  assert.deepEqual(world.inserted, ['Messages']);
  assert.equal(world.tabs.Messages.rows[1][1], 'Ada Lovelace');
  assert.equal(world.tabs.First.rows.length, 0);
});

test('email alone is enough when no sheet is configured', function () {
  world.props.SHEET_ID = '';
  const parsed = post(body());
  assert.equal(parsed.ok, true);
  assert.equal(world.opened.length, 0);
  assert.equal(world.emails.length, 1);
});

test('a sheet alone is enough when no email is configured', function () {
  delete world.props.NOTIFY_EMAIL;
  const parsed = post(body());
  assert.equal(parsed.ok, true);
  assert.equal(world.emails.length, 0);
  assert.equal(rows().length, 2);
});

test('missing destinations are rejected before siteverify', function () {
  world.props.SHEET_ID = '  ';
  world.props.NOTIFY_EMAIL = '';
  const parsed = post(body());
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /could not be sent/);
  assert.equal(world.fetches.length, 0);
});

test('a bad notify address is rejected before siteverify', function () {
  world.props.NOTIFY_EMAIL = 'not-an-email';
  const parsed = post(body());
  assert.equal(parsed.ok, false);
  assert.equal(world.fetches.length, 0);
  assert.equal(world.emails.length, 0);
});

test('missing secret is a configuration error and does not call siteverify', function () {
  world.props.TURNSTILE_SECRET = '   ';
  const parsed = post(body());
  assert.match(parsed.error, /could not be sent/);
  assert.equal(world.fetches.length, 0);
  assert.equal(rows().length, 0);
});

test('localhost is never an accepted hostname', function () {
  world.props.TURNSTILE_HOSTNAMES = 'localhost, 127.0.0.1';
  const parsed = post(body());
  assert.match(parsed.error, /could not be sent/);
  assert.equal(world.fetches.length, 0);
  assert.match(world.logs.map(function (entry) { return entry[1]; }).join('\n'), /local hostname/i);
});

test('a mixed hostname list keeps the public host and drops localhost', function () {
  world.props.TURNSTILE_HOSTNAMES = ' localhost , lightical.com ';
  const parsed = post(body());
  assert.equal(parsed.ok, true);
});

test('hostname and action must match exactly, ignoring hostname case', function () {
  world.fetchResponse.hostname = 'Lightical.COM';
  assert.equal(post(body()).ok, true);

  reset();
  world.fetchResponse.hostname = 'evil.example';
  const mismatch = post(body());
  assert.match(mismatch.error, /spam check/);
  assert.equal(rows().length, 0);

  reset();
  world.fetchResponse.action = 'signup';
  assert.match(post(body()).error, /spam check/);
  assert.equal(world.emails.length, 0);
});

test('a non-boolean success value is rejected', function () {
  world.fetchResponse.success = 'true';
  assert.match(post(body()).error, /spam check/);
  assert.equal(rows().length, 0);
});

test('invalid-input-secret is reported as a configuration failure', function () {
  world.fetchResponse = { success: false, 'error-codes': ['invalid-input-secret'] };
  const parsed = post(body());
  assert.match(parsed.error, /could not be sent/);
  assert.equal(parsed.error.includes('spam check'), false);
  assert.match(world.logs.map(function (entry) { return entry[1]; }).join('\n'), /invalid-input-secret/);
  assert.equal(rows().length, 0);
});

test('an invalid token is a spam-check failure', function () {
  world.fetchResponse = { success: false, 'error-codes': ['invalid-input-response'] };
  assert.match(post(body()).error, /spam check/);
  assert.equal(rows().length, 0);
});

test('siteverify network and HTTP failures do not save the message', function () {
  world.fetchStatus = 503;
  assert.match(post(body()).error, /could not be sent/);
  reset();
  world.fetchThrow = true;
  assert.match(post(body()).error, /could not be sent/);
  reset();
  world.fetchResponse = 'not-json';
  assert.match(post(body()).error, /could not be sent/);
  assert.equal(world.emails.length, 0);
});

test('honeypot fields are rejected before siteverify', function () {
  assert.match(post(body({ website: 'https://spam.example' })).error, /check the form/);
  assert.match(post(body({ company: 'Bots Inc' })).error, /check the form/);
  assert.match(post(body({ website: ['https://spam.example'] })).error, /check the form/);
  assert.equal(world.fetches.length, 0);
  assert.equal(rows().length, 0);
});

test('invalid or oversized fields are rejected before siteverify', function () {
  assert.match(post(body({ name: '   ' })).error, /check the form/);
  assert.match(post(body({ email: 'ada@example' })).error, /check the form/);
  assert.match(post(body({ message: 'too short' })).error, /check the form/);
  assert.match(post(body({ name: 'A'.repeat(121) })).error, /check the form/);
  assert.match(post(body({ message: 'm'.repeat(4001) })).error, /check the form/);
  assert.match(post(body({ organization: 'o'.repeat(161) })).error, /check the form/);
  assert.match(post(body({ name: 12 })).error, /check the form/);
  assert.match(post(body({ name: 'Ada\nLovelace' })).error, /check the form/);
  assert.equal(post(body({ message: '1234567890' })).ok, true);
  assert.equal(world.fetches.length, 1);
});

test('a missing, huge, or non-string token is rejected before siteverify', function () {
  assert.match(post(body({ 'cf-turnstile-response': '' })).error, /spam check/);
  assert.match(post(body({ 'cf-turnstile-response': 't'.repeat(2049) })).error, /spam check/);
  assert.match(post(body({ 'cf-turnstile-response': ['token'] })).error, /spam check/);
  assert.equal(world.fetches.length, 0);
});

test('malformed, empty, and oversized bodies are rejected', function () {
  assert.match(post('not json').error, /check the form/);
  assert.match(post('').error, /check the form/);
  assert.match(JSON.parse(sandbox.doPost(null).text).error, /check the form/);
  assert.match(post('[]').error, /check the form/);
  assert.match(post('{"name":"Ada"}' + ' '.repeat(20000)).error, /check the form/);
  assert.equal(world.fetches.length, 0);
});

test('formula-like values are stored as text and newlines stay in the message', function () {
  const parsed = post(body({
    name: '=HYPERLINK("http://evil.test","click")',
    email: '=a@b.co',
    organization: '+1',
    message: '@hello there\nsecond line of the note'
  }));
  assert.equal(parsed.ok, true);
  const row = rows()[1];
  assert.equal(row[1].startsWith("'="), true);
  assert.equal(row[2].startsWith("'="), true);
  assert.equal(row[3].startsWith("'+"), true);
  assert.equal(row[4].startsWith("'@"), true);
  assert.match(row[4], /second line/);
  assert.match(world.emails[0].subject, /Lightical contact:/);
  assert.equal(world.emails[0].subject.includes('\n'), false);
});

test('an organization can be omitted', function () {
  const raw = JSON.parse(body());
  delete raw.organization;
  const parsed = post(JSON.stringify(raw));
  assert.equal(parsed.ok, true);
  assert.equal(rows()[1][3], '');
  assert.match(world.emails[0].body, /not given/);
});

test('a lock or mail failure does not report success', function () {
  world.lockFails = true;
  assert.match(post(body()).error, /could not be sent/);
  assert.equal(rows().length, 0);

  reset();
  world.emailThrows = true;
  assert.match(post(body()).error, /could not be sent/);
  assert.equal(rows().length, 2);
  assert.equal(world.releases, 1);
});

test('checkConfiguration reports what is set without printing the secret', function () {
  world.props.TURNSTILE_HOSTNAMES = 'localhost, lightical.com';
  world.props.SHEET_NAME = 'Messages';
  const report = sandbox.checkConfiguration();
  assert.match(report, /TURNSTILE_SECRET: set \(17 characters\)/);
  assert.match(report, /TURNSTILE_HOSTNAMES: lightical.com/);
  assert.match(report, /SHEET_ID: set/);
  assert.match(report, /SHEET_NAME: Messages/);
  assert.match(report, /NOTIFY_EMAIL: owner@example.com/);
  assert.match(report, /Destination: ok/);
  assert.equal(report.includes(SECRET), false);

  world.props.TURNSTILE_SECRET = '';
  world.props.SHEET_ID = '';
  world.props.NOTIFY_EMAIL = '';
  world.props.TURNSTILE_HOSTNAMES = '';
  const missing = sandbox.checkConfiguration();
  assert.match(missing, /TURNSTILE_SECRET: MISSING/);
  assert.match(missing, /TURNSTILE_HOSTNAMES: MISSING/);
  assert.match(missing, /Destination: MISSING/);
});

test('the public site no longer contains the Google Form', function () {
  const files = ['index.html', '404.html', 'assets/js/main.js', 'assets/css/style.css'];
  const banned = [
    'formResponse',
    '1FAIpQLS',
    'entry.2005620554',
    'entry.1045781291',
    'entry.839337160',
    'entry.1166974658',
    'docs.google.com/forms',
    'viewform'
  ];
  files.forEach(function (file) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    banned.forEach(function (needle) {
      assert.equal(text.includes(needle), false, file + ' still contains ' + needle);
    });
  });
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'assets/js/main.js'), 'utf8');
  assert.match(html, /challenges\.cloudflare\.com\/turnstile\/v0\/api\.js\?render=explicit/);
  assert.match(html, /id="cf-turnstile"/);
  assert.match(html, /Turnstile/);
  assert.match(html, /cf-website/);
  assert.match(js, /var CONTACT_ENDPOINT = 'https:\/\/script\.google\.com\/macros\/s\/AKfycbwNQqcgFCwtIq-4nMSi5i65AytQ-qCj9Fyt8yMiskyYjlL4HldB-aKbbMCYQqWGAqHO-Q\/exec';/);
  assert.match(js, /0x4AAAAAAGoiskPKNBIJ1FwT/);
  assert.match(js, /action: TURNSTILE_ACTION/);
  assert.match(js, /text\/plain;charset=utf-8/);
  assert.match(js, /cf-turnstile-response/);
  assert.match(js, /turnstile\.reset/);
  assert.match(js, /isn\\u2019t ready to send messages yet/);
  assert.equal(js.includes('no-cors'), false);
});
