/**
 * Lightical contact form relay.
 *
 * The public website (GitHub Pages) cannot hide a secret or call
 * Cloudflare siteverify itself. Visitors post the form here. This script
 * checks the Turnstile token, then appends the message to a spreadsheet
 * and/or emails it. It runs as the Google account that deploys it.
 *
 * Deploy as a web app: Execute as "Me", Who has access "Anyone".
 * See apps-script/README.md for the click-by-click steps.
 *
 * Script properties (Project Settings → Script properties). Never paste
 * these into the website or into this file:
 *
 *   TURNSTILE_SECRET     Secret key from the Cloudflare Turnstile widget.
 *   TURNSTILE_HOSTNAMES  Comma-separated site hostnames, e.g. lightical.com
 *                        Do not list localhost. Local testing is rejected.
 *   SHEET_ID             Optional. ID from the spreadsheet URL.
 *   SHEET_NAME           Optional. Tab name. The first tab is used if empty.
 *   NOTIFY_EMAIL         Optional. Address that receives a copy.
 *
 * Set at least one of SHEET_ID or NOTIFY_EMAIL.
 *
 * The browser posts JSON with Content-Type text/plain so the request stays
 * a "simple" CORS request. Apps Script does not answer preflight OPTIONS.
 */

var EXPECTED_ACTION = 'contact';
var SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
var MAX_BODY = 20000;
var LIMITS = { name: 120, email: 200, organization: 160, message: 4000, token: 2048 };
var MIN_MESSAGE = 10;
var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
var TRAP_FIELDS = ['website', 'company', 'url', 'honeypot'];
var LOCAL_HOSTS = { localhost: true, '127.0.0.1': true, '::1': true, '[::1]': true };

var VALIDATION_ERROR = 'Please check the form and try again.';
var SPAM_ERROR = 'The spam check didn’t succeed. Please try again.';
var PUBLIC_ERROR = 'Sorry, your message could not be sent. Please try again later.';
var GET_ERROR = 'This address only accepts contact form submissions.';

function doGet() {
  return json_({ ok: false, error: GET_ERROR });
}

function doPost(e) {
  try {
    return json_(handleSubmission_(parseRequest_(e), liveDeps_()));
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    return json_({ ok: false, error: PUBLIC_ERROR });
  }
}

/**
 * Run this from the editor (Run → checkConfiguration) before deploying.
 * It reports whether properties are set. It does not print the secret.
 */
function checkConfiguration() {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('TURNSTILE_SECRET') || '';
  var hosts = String(props.getProperty('TURNSTILE_HOSTNAMES') || '').trim();
  var sheetId = String(props.getProperty('SHEET_ID') || '').trim();
  var sheetName = String(props.getProperty('SHEET_NAME') || '').trim();
  var email = String(props.getProperty('NOTIFY_EMAIL') || '').trim();
  var allowed = allowedHosts_(hosts);
  var hostList = [];
  for (var host in allowed) {
    if (Object.prototype.hasOwnProperty.call(allowed, host)) hostList.push(host);
  }
  var report = [
    'TURNSTILE_SECRET: ' + (secret ? 'set (' + secret.length + ' characters)' : 'MISSING'),
    'TURNSTILE_HOSTNAMES: ' + (hostList.length ? hostList.join(', ') : 'MISSING'),
    'SHEET_ID: ' + (sheetId ? 'set' : 'not set'),
    'SHEET_NAME: ' + (sheetName || '(first tab)'),
    'NOTIFY_EMAIL: ' + (email || 'not set'),
    'Destination: ' + ((sheetId || email) ? 'ok' : 'MISSING — set SHEET_ID and/or NOTIFY_EMAIL')
  ].join('\n');
  console.log(report);
  return report;
}

function liveDeps_() {
  var props = PropertiesService.getScriptProperties();
  return {
    getProperty: function (name) {
      return props.getProperty(name);
    },
    fetch: function (url, options) {
      return UrlFetchApp.fetch(url, options);
    },
    commit: function (fn) {
      var lock = LockService.getScriptLock();
      var acquired = false;
      try {
        lock.waitLock(20000);
        acquired = true;
        fn();
      } finally {
        if (acquired) {
          try { lock.releaseLock(); } catch (ignore) {}
        }
      }
    },
    appendRow: appendRow_,
    sendEmail: function (message) {
      MailApp.sendEmail(message);
    },
    now: new Date()
  };
}

function handleSubmission_(data, deps) {
  if (!data || data._tooLarge) {
    console.error('Rejected a malformed or oversized contact submission');
    return { ok: false, error: VALIDATION_ERROR };
  }
  if (honeypotFilled_(data)) {
    console.error('Rejected a contact submission that filled the honeypot');
    return { ok: false, error: VALIDATION_ERROR };
  }

  var fields = normalizeFields_(data);
  if (fields.error) return { ok: false, error: fields.error };

  var secret = prop_(deps, 'TURNSTILE_SECRET');
  var allowed = allowedHosts_(prop_(deps, 'TURNSTILE_HOSTNAMES'));
  var sheetId = prop_(deps, 'SHEET_ID');
  var sheetName = prop_(deps, 'SHEET_NAME');
  var notify = prop_(deps, 'NOTIFY_EMAIL');
  var allowedCount = 0;
  for (var host in allowed) {
    if (Object.prototype.hasOwnProperty.call(allowed, host)) allowedCount++;
  }

  if (!secret || allowedCount === 0) {
    console.error('Contact form is missing TURNSTILE_SECRET or TURNSTILE_HOSTNAMES');
    return { ok: false, error: PUBLIC_ERROR };
  }
  if (!sheetId && !notify) {
    console.error('Contact form has neither SHEET_ID nor NOTIFY_EMAIL');
    return { ok: false, error: PUBLIC_ERROR };
  }
  if (notify && !EMAIL_RE.test(notify)) {
    console.error('NOTIFY_EMAIL is not a valid email address');
    return { ok: false, error: PUBLIC_ERROR };
  }

  var token = data['cf-turnstile-response'];
  if (typeof token !== 'string' || token.length === 0 || token.length > LIMITS.token) {
    console.error('Rejected a contact submission with a missing or oversized Turnstile token');
    return { ok: false, error: SPAM_ERROR };
  }

  var verdict = verifyTurnstile_(deps.fetch, secret, token);
  if (!verdict) return { ok: false, error: PUBLIC_ERROR };
  if (verdict.success !== true) {
    var codes = verdict['error-codes'] || [];
    if (codes.indexOf('invalid-input-secret') !== -1) {
      console.error('Turnstile rejected TURNSTILE_SECRET (invalid-input-secret)');
      return { ok: false, error: PUBLIC_ERROR };
    }
    console.error('Turnstile rejected the token: ' + codes.join(','));
    return { ok: false, error: SPAM_ERROR };
  }

  var action = typeof verdict.action === 'string' ? verdict.action : '';
  var hostname = typeof verdict.hostname === 'string' ? verdict.hostname.trim().toLowerCase().replace(/\.+$/, '') : '';
  if (action !== EXPECTED_ACTION || !allowed[hostname]) {
    console.error('Turnstile action or hostname was not allowed (action=' + action + ', hostname=' + hostname + ')');
    return { ok: false, error: SPAM_ERROR };
  }

  var when = formatTimestamp_(deps.now ? deps.now : new Date());
  var row = [
    safeCell_(when),
    safeCell_(fields.name),
    safeCell_(fields.email),
    safeCell_(fields.organization),
    safeCell_(fields.message),
    safeCell_(hostname)
  ];

  try {
    deps.commit(function () {
      if (sheetId) deps.appendRow(sheetId, sheetName, row);
      if (notify) {
        deps.sendEmail({
          to: notify,
          replyTo: fields.email,
          subject: 'Lightical contact: ' + oneLine_(fields.name).slice(0, 80),
          body: buildEmail_(fields, when, hostname)
        });
      }
    });
  } catch (err) {
    console.error(err && err.message ? err.message : err);
    return { ok: false, error: PUBLIC_ERROR };
  }

  return { ok: true };
}

function parseRequest_(e) {
  var contents = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (!contents) return null;
  if (contents.length > MAX_BODY) return { _tooLarge: true };
  try {
    var data = JSON.parse(contents);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return data;
  } catch (err) {
    return null;
  }
}

function normalizeFields_(data) {
  var name = readText_(data.name, LIMITS.name);
  var email = readText_(data.email, LIMITS.email);
  var organization = readText_(data.organization, LIMITS.organization);
  var message = readText_(data.message, LIMITS.message);
  if (name === null || email === null || organization === null || message === null) {
    return { error: VALIDATION_ERROR };
  }
  name = name.trim();
  email = email.trim();
  organization = organization.trim();
  message = message.trim();
  if (!name || hasBadControls_(name, false)) return { error: VALIDATION_ERROR };
  if (!email || !EMAIL_RE.test(email) || hasBadControls_(email, false)) return { error: VALIDATION_ERROR };
  if (hasBadControls_(organization, false)) return { error: VALIDATION_ERROR };
  if (message.length < MIN_MESSAGE || hasBadControls_(message, true)) return { error: VALIDATION_ERROR };
  return { name: name, email: email, organization: organization, message: message };
}

function readText_(value, max) {
  if (value == null) return '';
  if (typeof value !== 'string') return null;
  if (value.length > max) return null;
  return value;
}

function honeypotFilled_(data) {
  for (var i = 0; i < TRAP_FIELDS.length; i++) {
    var value = data[TRAP_FIELDS[i]];
    if (value == null || value === '') continue;
    if (typeof value !== 'string') return true;
    if (value.trim() !== '') return true;
  }
  return false;
}

function hasBadControls_(text, allowBreaks) {
  for (var i = 0; i < text.length; i++) {
    var code = text.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13) {
      if (!allowBreaks) return true;
      continue;
    }
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function allowedHosts_(raw) {
  var allowed = {};
  var parts = String(raw || '').split(',');
  for (var i = 0; i < parts.length; i++) {
    var host = parts[i].trim().toLowerCase().replace(/\.+$/, '');
    if (!host) continue;
    if (LOCAL_HOSTS[host]) {
      console.error('Ignoring local hostname in TURNSTILE_HOSTNAMES');
      continue;
    }
    allowed[host] = true;
  }
  return allowed;
}

function verifyTurnstile_(fetchFn, secret, token) {
  var response;
  try {
    response = fetchFn(SITEVERIFY_URL, {
      method: 'post',
      payload: { secret: secret, response: token },
      contentType: 'application/x-www-form-urlencoded',
      muteHttpExceptions: true
    });
  } catch (err) {
    console.error('siteverify request failed');
    return null;
  }
  var code = response.getResponseCode();
  if (code !== 200) {
    console.error('siteverify status ' + code);
    return null;
  }
  try {
    var parsed = JSON.parse(response.getContentText() || '');
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch (err) {
    console.error('siteverify returned invalid JSON');
    return null;
  }
}

function appendRow_(sheetId, sheetName, row) {
  var ss = SpreadsheetApp.openById(sheetId);
  var sheet = null;
  if (sheetName) {
    sheet = ss.getSheetByName(sheetName);
    if (!sheet) sheet = ss.insertSheet(sheetName);
  } else {
    var sheets = ss.getSheets();
    sheet = sheets.length ? sheets[0] : null;
  }
  if (!sheet) throw new Error('Could not open a sheet tab');
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['Timestamp', 'Name', 'Email', 'Organization', 'Message', 'Hostname']);
  }
  sheet.appendRow(row);
}

function buildEmail_(fields, when, hostname) {
  return [
    'A message was sent from the Lightical website contact form.',
    '',
    'When: ' + when,
    'Name: ' + fields.name,
    'Email: ' + fields.email,
    'Organization: ' + (fields.organization || '(not given)'),
    'Checked from: ' + hostname,
    '',
    'Message:',
    fields.message
  ].join('\n');
}

function formatTimestamp_(date) {
  if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
    return Utilities.formatDate(date, 'America/New_York', 'yyyy-MM-dd HH:mm:ss');
  }
  return date.toISOString();
}

function prop_(deps, name) {
  var value = deps.getProperty(name);
  if (value == null) return '';
  return String(value).trim();
}

function oneLine_(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ');
}

/** Stop a cell from being interpreted as a formula. */
function safeCell_(value) {
  var text = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(text)) return "'" + text;
  return text;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj));
}
