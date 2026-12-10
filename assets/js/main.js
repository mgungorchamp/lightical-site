/* Lightical: mobile menu, contact form, and the screen lightbox. No other JavaScript on the site. */
(function () {
  'use strict';

  /* ---------- Mobile menu ---------- */
  var toggle = document.querySelector('.nav-toggle');
  var menu = document.getElementById('nav-menu');
  if (toggle && menu) {
    var setOpen = function (open) {
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      menu.classList.toggle('is-open', open);
    };
    toggle.addEventListener('click', function () {
      setOpen(toggle.getAttribute('aria-expanded') !== 'true');
    });
    menu.addEventListener('click', function (e) {
      if (e.target.closest('a')) setOpen(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
        setOpen(false);
        toggle.focus();
      }
    });
    document.addEventListener('click', function (e) {
      if (toggle.getAttribute('aria-expanded') === 'true' && !e.target.closest('.nav')) setOpen(false);
    });
    window.matchMedia('(min-width: 861px)').addEventListener('change', function (mq) {
      if (mq.matches) setOpen(false);
    });
  }

  /* ========== Contact form configuration ==========
     CONTACT_ENDPOINT
       After you deploy apps-script/Code.gs, paste the web app URL here.
       It ends in /exec. Leave the quotes empty until then: the form tells
       the visitor it cannot send, instead of dropping the message.
       Steps: apps-script/README.md
     TURNSTILE_SITEKEY
       Public site key for the existing Cloudflare Turnstile widget.
       The secret key stays in the Apps Script properties, not in this file.
     ================================================ */
  var CONTACT_ENDPOINT = 'https://script.google.com/macros/s/AKfycbwNQqcgFCwtIq-4nMSi5i65AytQ-qCj9Fyt8yMiskyYjlL4HldB-aKbbMCYQqWGAqHO-Q/exec';
  var TURNSTILE_SITEKEY = '0x4AAAAAAGoiskPKNBIJ1FwT';
  var TURNSTILE_ACTION = 'contact';

  try {
    initContactForm();
  } catch (err) {
    // A failure here must not stop the lightbox script below.
  }

  function initContactForm() {
    var form = document.getElementById('contact-form');
    if (!form) return;
    form.noValidate = true; // our own friendly messages replace the browser bubbles when JS runs

    var endpoint = String(CONTACT_ENDPOINT || '').replace(/^\s+|\s+$/g, '');
    var nameEl = document.getElementById('cf-name');
    var emailEl = document.getElementById('cf-email');
    var orgEl = document.getElementById('cf-org');
    var msgEl = document.getElementById('cf-message');
    var hpEl = document.getElementById('cf-website');
    var status = document.getElementById('form-status');
    var submitBtn = form.querySelector('.btn-submit');
    var widgetId = null;
    var widgetRendered = false;
    var turnstileFailures = 0;
    var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

    var rules = [
      { el: nameEl, check: function (v) { return v ? '' : 'Please tell us your name.'; } },
      { el: emailEl, check: function (v) {
          if (!v) return 'Please enter your email so we can reply.';
          return EMAIL_RE.test(v) ? '' : 'That email address doesn\u2019t look quite right. Please check it.';
        } },
      { el: msgEl, check: function (v) {
          if (!v) return 'Please write a short message.';
          return v.length < 10 ? 'Could you add a little more detail? (at least 10 characters)' : '';
        } }
    ];

    function showError(el, msg) {
      var err = document.getElementById(el.id + '-err');
      if (!err) return;
      if (msg) {
        el.setAttribute('aria-invalid', 'true');
        err.textContent = msg;
        err.hidden = false;
      } else {
        el.removeAttribute('aria-invalid');
        err.textContent = '';
        err.hidden = true;
      }
    }

    function showTurnstileProblem(msg) {
      var err = document.getElementById('cf-turnstile-err');
      var box = document.getElementById('cf-turnstile');
      if (!err) return;
      if (msg) {
        err.textContent = msg;
        err.hidden = false;
        if (box) box.setAttribute('aria-invalid', 'true');
      } else {
        err.textContent = '';
        err.hidden = true;
        if (box) box.removeAttribute('aria-invalid');
      }
    }

    function validate() {
      var firstBad = null;
      rules.forEach(function (r) {
        var msg = r.check(r.el.value.trim());
        showError(r.el, msg);
        if (msg && !firstBad) firstBad = r.el;
      });
      return firstBad;
    }

    // Re-check a field once the user has been told about it.
    rules.forEach(function (r) {
      r.el.addEventListener('input', function () {
        if (r.el.getAttribute('aria-invalid') === 'true') showError(r.el, r.check(r.el.value.trim()));
      });
    });

    function setStatus(kind, html) {
      status.className = 'form-status is-' + kind;
      status.innerHTML = html;
      status.hidden = false;
      if (kind !== 'pending') status.focus();
    }

    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, function (ch) {
        return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch];
      });
    }

    function serverMessage(data) {
      if (!data || typeof data.error !== 'string') return '';
      if (!data.error || data.error.length > 240 || /[<>]/.test(data.error)) return '';
      return data.error;
    }

    function parseJson(text) {
      var cleaned = String(text || '').replace(/^\uFEFF/, '').replace(/^\s+|\s+$/g, '');
      if (cleaned.slice(0, 4) === ')]}\'') cleaned = cleaned.replace(/^\)\]\}',?\s*/, '');
      return JSON.parse(cleaned);
    }

    function currentToken() {
      if (widgetId == null || !window.turnstile || typeof window.turnstile.getResponse !== 'function') return '';
      try {
        return window.turnstile.getResponse(widgetId) || '';
      } catch (err) {
        return '';
      }
    }

    function resetTurnstile() {
      if (widgetId == null || !window.turnstile || typeof window.turnstile.reset !== 'function') return;
      try { window.turnstile.reset(widgetId); }
      catch (err) { /* The widget can already be gone after a failed load. */ }
    }

    function renderWidget() {
      if (widgetRendered) return;
      var container = document.getElementById('cf-turnstile');
      if (!container || !window.turnstile || typeof window.turnstile.render !== 'function') return;
      widgetRendered = true;
      try {
        widgetId = window.turnstile.render(container, {
          sitekey: TURNSTILE_SITEKEY,
          action: TURNSTILE_ACTION,
          theme: 'light',
          size: 'flexible',
          callback: function () {
            showTurnstileProblem('');
          },
          'expired-callback': function () {
            showTurnstileProblem('The spam check expired. Please confirm it again, then send your message.');
          },
          'timeout-callback': function () {
            showTurnstileProblem('The spam check timed out. Please confirm it again, then send your message.');
          },
          'error-callback': function (errorCode) {
            var family = Math.floor(Number(errorCode) / 1000);
            if (family === 110) {
              showTurnstileProblem('The spam check isn\u2019t available on this page. Please refresh, or try again later.');
              return true;
            }
            turnstileFailures += 1;
            if (turnstileFailures <= 2) return false;
            showTurnstileProblem('The spam check couldn\u2019t load. Please refresh the page and try again.');
            return true;
          }
        });
      } catch (err) {
        widgetRendered = false;
        showTurnstileProblem('The spam check couldn\u2019t load. Please refresh the page and try again.');
      }
    }

    function bootTurnstile() {
      // turnstile.ready() throws if api.js is loaded with async or defer.
      // Poll until render() exists, then draw the widget.
      var tries = 0;
      (function tick() {
        if (window.turnstile && typeof window.turnstile.render === 'function') {
          renderWidget();
          return;
        }
        tries += 1;
        if (tries > 80) {
          showTurnstileProblem('The spam check couldn\u2019t load. Please refresh the page and try again.');
          return;
        }
        setTimeout(tick, 100);
      })();
    }

    bootTurnstile();

    function finishSending(timer) {
      if (timer) clearTimeout(timer);
      submitBtn.disabled = false;
      form.removeAttribute('aria-busy');
      resetTurnstile();
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var bad = validate();
      if (bad) { bad.focus(); return; }

      // Honeypot: pretend the message was sent and do not call the relay.
      if (hpEl && hpEl.value) {
        setStatus('success', '<p><strong>Thanks, your message was sent.</strong></p>');
        form.reset();
        return;
      }

      // The Apps Script URL is empty until it is deployed. Say so. Do not drop the message quietly.
      if (!endpoint) {
        setStatus('error', '<p><strong>Sorry, this form isn\u2019t ready to send messages yet.</strong></p><p>Please try again later.</p>');
        return;
      }

      var token = currentToken();
      if (!token) {
        var waiting = widgetId == null;
        var turnstileMsg = waiting
          ? 'The spam check is still loading. Please wait a moment and try again.'
          : 'Please complete the spam check, then send your message again.';
        showTurnstileProblem(turnstileMsg);
        setStatus('error', '<p><strong>' + escapeHtml(turnstileMsg) + '</strong></p>');
        return;
      }

      var payload = {
        name: nameEl.value.trim(),
        email: emailEl.value.trim(),
        organization: orgEl.value.trim(),
        message: msgEl.value.trim(),
        website: hpEl ? hpEl.value : '',
        'cf-turnstile-response': token
      };

      submitBtn.disabled = true;
      form.setAttribute('aria-busy', 'true');
      setStatus('pending', '<p>Sending your message\u2026</p>');

      // text/plain keeps this a simple CORS request. Apps Script does not answer a preflight.
      var controller = 'AbortController' in window ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { controller.abort(); }, 25000) : null;

      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        signal: controller ? controller.signal : undefined
      }).then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = parseJson(text); } catch (err) { data = null; }
          if (!res.ok || !data || data.ok !== true) {
            var detail = serverMessage(data);
            if (detail) setStatus('error', '<p><strong>' + escapeHtml(detail) + '</strong></p>');
            else setStatus('error', '<p><strong>Sorry, your message couldn\u2019t be sent.</strong></p><p>Please try again in a moment.</p>');
            return;
          }
          setStatus('success', '<p><strong>Thanks, your message was sent.</strong></p><p>We\u2019ll get back to you by email.</p>');
          showTurnstileProblem('');
          rules.forEach(function (r) { showError(r.el, ''); });
          form.reset();
        });
      }).catch(function (err) {
        var timedOut = err && err.name === 'AbortError';
        if (timedOut) {
          setStatus('error', '<p><strong>Sorry, the form took too long to respond.</strong></p><p>Please try again in a moment.</p>');
        } else {
          setStatus('error', '<p><strong>Sorry, your message couldn\u2019t be sent.</strong></p><p>Please check your connection and try again.</p>');
        }
      }).then(function () {
        finishSending(timer);
      });
    });
  }
})();

/* Screen example lightbox (native <dialog>; without JS the links simply open the image) */
(function () {
  var dialog = document.getElementById('ex-dialog');
  var links = document.querySelectorAll('.ex-link');
  if (!dialog || !links.length || typeof dialog.showModal !== 'function') return;
  var img = document.getElementById('ex-dialog-img');
  var cap = document.getElementById('ex-dialog-caption');
  var opener = null;

  function supportsWebp() {
    try { return document.createElement('canvas').toDataURL('image/webp').indexOf('data:image/webp') === 0; }
    catch (e) { return false; }
  }
  var webp = supportsWebp();

  Array.prototype.forEach.call(links, function (link) {
    link.addEventListener('click', function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
      e.preventDefault();
      opener = link;
      img.src = (webp && link.getAttribute('data-webp')) || link.getAttribute('href');
      img.width = +link.getAttribute('data-w') || 1600;
      img.height = +link.getAttribute('data-h') || 900;
      img.alt = link.getAttribute('data-alt') || '';
      cap.textContent = link.getAttribute('data-caption') || '';
      dialog.showModal();
      document.body.classList.add('lightbox-open');
      var btn = dialog.querySelector('.lightbox-close');
      if (btn) btn.focus();
    });
  });

  // Click on the backdrop (outside the figure and close button) closes the dialog
  dialog.addEventListener('click', function (e) {
    if (e.target === dialog) dialog.close();
  });

  // Keep Tab focus inside the dialog (only one focusable control: the close button)
  dialog.addEventListener('keydown', function (e) {
    if (e.key === 'Tab') {
      e.preventDefault();
      var btn = dialog.querySelector('.lightbox-close');
      if (btn) btn.focus();
    }
  });

  dialog.addEventListener('close', function () {
    document.body.classList.remove('lightbox-open');
    if (opener) opener.focus();
  });
})();
