/* Free consultation pop-up (markup: snippets/pm-consult-popup.liquid).
   Counts, per visit (sessionStorage: survives page changes and reloads in
   the tab, starts fresh when the tab is closed and the shopper comes back):
     - different product pages opened  -> 3rd one shows the "models" version
     - color switches on a product page -> 3rd one shows the "colors" version
   Shows at most once per visit; once shown it never comes back in that
   visit, whether it was closed or submitted. Someone who submitted the
   form never sees it again on that browser. Hardware/chain (gold/silver)
   switches do not count as color switches. Only listens to theme.js's
   "variant:change" event, it never touches the variant picker itself. */
(function () {
  var KEY_SUBMITTED = 'pm_consult_submitted';

  /* Shared by the pop-up form and the "Talk to a stylist" page form. */
  function validate(form, scope) {
    var email = form.elements.email.value.trim();
    var phone = form.elements.phone.value.trim();
    var consent = form.elements.consent.checked;
    var errors = {
      email: !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email),
      phone: phone.replace(/[^\d]/g, '').length < 6,
      consent: !consent
    };
    var ok = true;
    Object.keys(errors).forEach(function (k) {
      var el = scope.querySelector('[data-pm-consult-error="' + k + '"]');
      if (el) el.hidden = !errors[k];
      if (errors[k]) ok = false;
    });
    return ok ? { email: email, phone: phone, consent: consent } : null;
  }

  /* Not connected to Klaviyo yet: nothing is sent anywhere. Hook the list
     subscription in here (or listen for this event) when it's time. */
  function submitted(data, scope, extra) {
    var text = scope.querySelector('[data-pm-consult-consent-text]');
    var detail = {
      email: data.email,
      phone: data.phone,
      consent: data.consent,
      /* GDPR proof of consent: exact wording shown and when it was given */
      consentText: text ? text.textContent : '',
      consentAt: new Date().toISOString(),
      locale: document.documentElement.lang || null
    };
    Object.keys(extra || {}).forEach(function (k) { detail[k] = extra[k]; });
    document.dispatchEvent(new CustomEvent('pm:consult:submit', { detail: detail }));
    try { window.localStorage.setItem(KEY_SUBMITTED, String(Date.now())); } catch (e) {}
  }

  /* "Talk to a stylist" page (sections/pm-stylist.liquid) */
  var pageForm = document.querySelector('[data-pm-stylist-form]');
  if (pageForm) {
    var pageScope = pageForm.closest('.pm-stylist') || document;
    pageForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = validate(pageForm, pageScope);
      if (!data) return;
      submitted(data, pageScope, { reason: 'page', product: null });
      pageForm.hidden = true;
      var thanks = pageScope.querySelector('[data-pm-stylist-thanks]');
      if (thanks) thanks.hidden = false;
    });
    return; /* no pop-up on the stylist page itself */
  }

  var root = document.querySelector('[data-pm-consult]');
  if (!root) return;
  var backdrop = document.querySelector('[data-pm-consult-backdrop]');
  if (backdrop) {
    backdrop.addEventListener('click', function () { hide(); });
  }

  var KEY_DONE = 'pm_consult_done';
  var KEY_PRODUCTS = 'pm_consult_products';
  var KEY_COLORS = 'pm_consult_colors';
  var THRESHOLD = 3;
  var METALS = ['gold', 'silver', 'oro', 'argento', 'rose gold', 'oro rosa', 'gunmetal', 'canna di fucile', 'bronze', 'bronzo', 'black', 'nero'];

  var STORE = 'pm_consult_visit';
  var visit = {};
  function load() {
    try { visit = JSON.parse(window.sessionStorage.getItem(STORE) || '{}') || {}; } catch (e) { visit = {}; }
  }
  function save() {
    try { window.sessionStorage.setItem(STORE, JSON.stringify(visit)); } catch (e) {}
  }
  function get(key) {
    if (key === KEY_DONE) {
      try { if (window.localStorage.getItem(KEY_SUBMITTED)) return '1'; } catch (e) {}
    }
    return visit[key] == null ? null : visit[key];
  }
  function set(key, val) { load(); visit[key] = val; save(); }
  load();

  var forced = (window.location.search.match(/[?&]pm-consult=(models|colors)/) || [])[1];
  var scheduled = false;

  function show(reason) {
    if (scheduled || (!forced && get(KEY_DONE))) return;
    scheduled = true;
    if (!forced) set(KEY_DONE, '1');
    root.querySelectorAll('[data-pm-consult-reason]').forEach(function (el) {
      el.hidden = el.getAttribute('data-pm-consult-reason') !== reason;
    });
    root.setAttribute('data-reason', reason);
    window.setTimeout(function () {
      root.hidden = false;
      if (backdrop) backdrop.hidden = false;
      placeOverColors();
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          root.classList.add('is-visible');
          if (backdrop) backdrop.classList.add('is-visible');
        });
      });
    }, reason === 'colors' ? 900 : 2500);
  }

  /* Desktop product pages: sit right over the color picker (the main Color
     option, not the gold/silver hardware row). Phones, and pages without a
     color picker, keep the fixed bottom position from the CSS. */
  var desktop = window.matchMedia('(min-width: 769px)');
  function colorGroup() {
    var groups = document.querySelectorAll('.variant-wrapper .variant-input-wrap');
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g.closest('[data-pm-consult]') || g.closest('.modal') || !g.offsetParent) continue;
      if (!isHardwareGroup(g)) return g.closest('.variant-wrapper');
    }
    return null;
  }
  function placeOverColors() {
    var anchor = desktop.matches && colorGroup();
    if (!anchor) {
      root.classList.remove('pm-consult--anchored');
      root.style.top = root.style.left = root.style.width = '';
      return;
    }
    var r = anchor.getBoundingClientRect();
    var width = Math.max(320, Math.min(520, r.width));
    var left = Math.min(r.left + window.pageXOffset, document.documentElement.clientWidth - width - 16);
    root.classList.add('pm-consult--anchored');
    root.style.top = Math.max(0, r.top + window.pageYOffset - 8) + 'px';
    root.style.left = Math.max(16, left) + 'px';
    root.style.width = width + 'px';
  }
  window.addEventListener('resize', function () { if (!root.hidden) placeOverColors(); });

  function hide() {
    root.classList.remove('is-visible');
    if (backdrop) backdrop.classList.remove('is-visible');
    window.setTimeout(function () {
      root.hidden = true;
      if (backdrop) backdrop.hidden = true;
    }, 400);
  }

  function step(name) {
    root.querySelectorAll('[data-pm-consult-step]').forEach(function (el) {
      el.hidden = el.getAttribute('data-pm-consult-step') !== name;
    });
  }

  root.addEventListener('click', function (e) {
    if (e.target.closest('[data-pm-consult-close]')) { hide(); return; }
    if (e.target.closest('[data-pm-consult-open-form]')) {
      step('form');
      var email = root.querySelector('input[name="email"]');
      if (email && window.matchMedia('(min-width: 769px)').matches) email.focus();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && root.classList.contains('is-visible')) hide();
  });

  var form = root.querySelector('form');
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = validate(form, root);
    if (!data) return;
    submitted(data, root, {
      reason: root.getAttribute('data-reason'),
      product: root.getAttribute('data-product-title') || null,
      listId: root.getAttribute('data-klaviyo-list-id') || null
    });
    step('thanks');
    window.setTimeout(hide, 5000);
  });

  if (forced) { show(forced); return; }
  if (get(KEY_DONE)) return;

  /* Product pages opened */
  var productId = root.getAttribute('data-product-id');
  if (productId) {
    var seen = [];
    try { seen = JSON.parse(get(KEY_PRODUCTS) || '[]') || []; } catch (e) { seen = []; }
    if (seen.indexOf(productId) === -1) {
      seen.push(productId);
      set(KEY_PRODUCTS, JSON.stringify(seen));
    }
    if (seen.length >= THRESHOLD) show('models');
  }

  /* Color switches. A Gold/Silver-only option is the hardware, not a color. */
  function isHardwareGroup(group) {
    var inputs = group ? group.querySelectorAll('input[type="radio"]') : [];
    if (!inputs.length) return false;
    var allMetal = true, hasGoldSilver = false;
    inputs.forEach(function (input) {
      var v = (input.value || '').toLowerCase().trim();
      if (METALS.indexOf(v) === -1) allMetal = false;
      if (v === 'gold' || v === 'silver' || v === 'oro' || v === 'argento') hasGoldSilver = true;
    });
    return allMetal && hasGoldSilver;
  }

  var lastColor = {};
  document.addEventListener('variant:change', function (e) {
    if (get(KEY_DONE)) return;
    var d = e.detail || {};
    if (!d.index || d.value == null) return;
    var group = document.querySelector('.variant-input-wrap[data-index="' + d.index + '"]');
    if (isHardwareGroup(group)) return;
    if (lastColor[d.index] === d.value) return;
    lastColor[d.index] = d.value;
    var count = (parseInt(get(KEY_COLORS), 10) || 0) + 1;
    set(KEY_COLORS, String(count));
    if (count >= THRESHOLD) show('colors');
  });
})();
