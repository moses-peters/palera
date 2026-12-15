/* "Talk to a stylist": pop-up (snippets/pm-consult-popup.liquid) and page
   form (sections/pm-stylist.liquid).

   Pop-up: counts, per visit (sessionStorage: survives page changes and
   reloads in the tab, starts fresh when the tab is closed and the shopper
   comes back):
     - different product pages opened  -> 3rd one shows the "models" version
     - color switches on a product page -> 3rd one shows the "colors" version
   Shows at most once per visit; once shown it never comes back in that
   visit, whether it was closed or submitted. Someone who submitted a request
   never sees it again on that browser. Hardware/chain (gold/silver) switches
   do not count as color switches. Only listens to theme.js's
   "variant:change" event, it never touches the variant picker itself.

   Two consent lines (Moses, Dec 4 2026): "contact me about my styling
   request" (required) and "send me news by email" (optional).

   Sending (Klaviyo client API, public key only):
     1. always: a "Personal Styling Request" event with the name, email, phone,
        the preferred date + time (CET, Italy), the
        bags viewed and colors tried in this visit, and both consent choices
        with their exact wording + time. The profile gets matching
        "Personal Styling ..." properties.
     2. only if the marketing line is ticked: the email is subscribed to the
        "Personal Styling" list (LIST_ID) with email marketing consent.
        No SMS subscription. */
(function () {
  var KEY_SUBMITTED = 'pm_consult_submitted';
  var LIST_ID = 'X8yxST'; /* Klaviyo list "Personal Styling" */
  var STORE = 'pm_consult_visit';
  var THRESHOLD = 3;
  var HISTORY_MAX = 20;
  var METALS = ['gold', 'silver', 'oro', 'argento', 'rose gold', 'oro rosa', 'gunmetal', 'canna di fucile', 'bronze', 'bronzo', 'black', 'nero'];

  /* ---------- per-visit storage ---------- */
  var visit = {};
  function load() {
    try { visit = JSON.parse(window.sessionStorage.getItem(STORE) || '{}') || {}; } catch (e) { visit = {}; }
    visit.products = visit.products || [];   /* product ids opened (for the trigger) */
    visit.viewed = visit.viewed || [];       /* [{ title, url }] for the request */
    visit.tried = visit.tried || [];         /* ["Bag: Color"] for the request */
    visit.colors = visit.colors || 0;        /* color switches (for the trigger) */
  }
  function save() {
    try { window.sessionStorage.setItem(STORE, JSON.stringify(visit)); } catch (e) {}
  }
  function hasSubmitted() {
    try { return !!window.localStorage.getItem(KEY_SUBMITTED); } catch (e) { return false; }
  }
  load();

  /* ---------- form: validate + send to Klaviyo ---------- */
  function validate(form, scope) {
    var firstName = form.elements.first_name ? form.elements.first_name.value.trim() : '';
    var lastName = form.elements.last_name ? form.elements.last_name.value.trim() : '';
    var email = form.elements.email.value.trim();
    /* The pop-up only asks for name + email (Moses, Dec 15 2026); the
       stylist page also asks for the phone and a date + time. */
    var hasPhone = !!form.elements.phone;
    var phone = hasPhone ? form.elements.phone.value.trim() : '';
    var e164 = hasPhone ? toE164(phone) : null;
    var slotDate = form.elements.slot_date ? form.elements.slot_date.value : '';
    var slotTime = form.elements.slot_time ? form.elements.slot_time.value : '';
    var consent = form.elements.consent.checked;
    var marketing = !!(form.elements.marketing && form.elements.marketing.checked);
    var errors = {
      name: !firstName || !lastName,
      email: !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email),
      phone: hasPhone && !e164, /* must start with + and the country code */
      slot: !!form.elements.slot_date && (!slotDate || !slotTime),
      consent: !consent
    };
    var ok = true;
    Object.keys(errors).forEach(function (k) {
      var el = scope.querySelector('[data-pm-consult-error="' + k + '"]');
      if (el) el.hidden = !errors[k];
      if (errors[k]) ok = false;
    });
    ['send', 'taken'].forEach(function (k) {
      var el = scope.querySelector('[data-pm-consult-error="' + k + '"]');
      if (el) el.hidden = true;
    });
    return ok ? {
      firstName: firstName, lastName: lastName, email: email,
      phone: e164, slotDate: slotDate, slotTime: slotTime, marketing: marketing
    } : null;
  }

  /* The phone must be typed in international format: "+", country code,
     number (spaces, dots, dashes and brackets are fine). Klaviyo stores it
     as +393331234567. Returns null if there is no "+" country code. */
  function toE164(phone) {
    var p = phone.replace(/[\s().\-\/]/g, '').replace(/^\++/, '+');
    return /^\+[1-9]\d{6,14}$/.test(p) ? p : null;
  }

  /* Put the "+" in for them when they tap an empty phone field. */
  document.addEventListener('focusin', function (e) {
    var el = e.target;
    if (el && el.name === 'phone' && el.closest && el.closest('[data-pm-consult], [data-pm-stylist-form]') && !el.value) {
      el.value = '+';
      try { el.setSelectionRange(1, 1); } catch (err) {}
    }
  });
  /* They may still type or paste their own "+": never end up with "++". */
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (el && el.name === 'phone' && /^\s*\+\s*\+/.test(el.value) && el.closest && el.closest('[data-pm-consult], [data-pm-stylist-form]')) {
      el.value = el.value.replace(/^\s*\+\s*\+/, '+');
    }
  });
  document.addEventListener('focusout', function (e) {
    var el = e.target;
    if (el && el.name === 'phone' && el.closest && el.closest('[data-pm-consult], [data-pm-stylist-form]') && el.value.trim() === '+') {
      el.value = '';
    }
  });

  /* ---------- preferred date + time (CET, Italy) ----------
     Moses, Dec 9 2026: the client picks a preferred date and time.
     Dec 10 2026: a time someone has booked is no longer offered (see
     "booked times" below). To change the days or hours, edit these lines
     AND the same numbers in the Supabase function stylist_book_slot. */
  var SLOT_TZ = 'Europe/Rome';
  var SLOT_WEEKDAYS = [1, 2, 3, 4, 5];            /* 0 = Sunday ... 6 = Saturday */
  var SLOT_FROM = 10 * 60, SLOT_TO = 18 * 60;     /* 10:00 to 18:00, last slot 17:30 */
  var SLOT_STEP = 30;                             /* minutes between slots */
  var SLOT_DAYS_AHEAD = 30;                       /* from tomorrow, this many days */

  function dateLocale(lang) { return lang === 'en' ? 'en-GB' : lang; }
  function romeTodayNoonUTC() {
    try {
      var p = {};
      new Intl.DateTimeFormat('en-US', { timeZone: SLOT_TZ, year: 'numeric', month: 'numeric', day: 'numeric' })
        .formatToParts(new Date()).forEach(function (x) { p[x.type] = +x.value; });
      return Date.UTC(p.year, p.month - 1, p.day, 12);
    } catch (e) {
      var n = new Date();
      return Date.UTC(n.getFullYear(), n.getMonth(), n.getDate(), 12);
    }
  }
  function formatDate(iso, lang, long) {
    var d = new Date(iso + 'T12:00:00Z');
    var opts = long ?
      { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' } :
      { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
    try {
      var s = new Intl.DateTimeFormat(dateLocale(lang), opts).format(d).replace(',', '');
      return s.charAt(0).toUpperCase() + s.slice(1);
    } catch (e) { return iso; }
  }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function allTimes() {
    var list = [];
    for (var m = SLOT_FROM; m < SLOT_TO; m += SLOT_STEP) {
      list.push(two(Math.floor(m / 60)) + ':' + two(m % 60));
    }
    return list;
  }

  /* ---------- booked times (Supabase) ----------
     Bookings are kept in the Supabase table stylist_bookings: date, time
     and the client's name, email and phone (visitors can only ever read
     back the booked dates and times, never the client details). To free
     a time (cancellation) or block one yourselves (day off, meeting),
     delete or add a row there. If Supabase can't be reached, every time is
     offered and the request still goes through. */
  var BOOK_API = 'https://mkqimajehqxaybykuqgw.supabase.co/rest/v1/rpc/';
  var BOOK_KEY = 'sb_publishable_-ihEogaItIO5JF-O6vFrWA_IpidyNsn';
  var bookedReq = null;
  var reserved = {};            /* times this visitor already booked */
  function bookingApi(fn, body) {
    if (!window.fetch || BOOK_KEY.indexOf('__') === 0) return Promise.reject(new Error('off'));
    return fetch(BOOK_API + fn, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': BOOK_KEY },
      body: JSON.stringify(body || {})
    }).then(function (res) {
      if (!res.ok) throw new Error(res.status);
      return res.json();
    });
  }
  function loadBooked(fresh) {
    if (!bookedReq || fresh) {
      bookedReq = bookingApi('stylist_booked_slots').then(function (rows) {
        var map = {};
        (rows || []).forEach(function (r) {
          var d = r.slot_date, t = String(r.slot_time).slice(0, 5);
          if (reserved[d + ' ' + t]) return;   /* their own booking stays selectable */
          (map[d] = map[d] || {})[t] = 1;
        });
        return map;
      }).catch(function () { return {}; });
    }
    return bookedReq;
  }
  /* Book the time before the request is sent. Resolves true if the time
     is theirs (or Supabase is down), false if someone else just took it. */
  function reserveSlot(data) {
    if (!data.slotDate || !data.slotTime) return Promise.resolve(true);
    var key = data.slotDate + ' ' + data.slotTime;
    if (reserved[key]) return Promise.resolve(true);
    return bookingApi('stylist_book_slot', {
      p_date: data.slotDate, p_time: data.slotTime,
      p_first_name: data.firstName, p_last_name: data.lastName,
      p_email: data.email, p_phone: data.phone
    })
      .then(function (ok) {
        if (ok === true) reserved[key] = 1;
        return ok === true;
      })
      .catch(function () { return true; });
  }

  /* ---------- "Add to Outlook calendar" link (team email) ---------- */
  var OUTLOOK_COMPOSE = 'https://outlook.office.com/calendar/0/deeplink/compose';
  var CALL_MINUTES = 30;
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  /* Italy's UTC offset on that date (+01:00 in winter, +02:00 in summer) */
  function romeOffset(iso) {
    var p = iso.split('-');
    var noon = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12));
    var h = +new Intl.DateTimeFormat('en-GB', { timeZone: SLOT_TZ, hour: '2-digit', hourCycle: 'h23' }).format(noon);
    var off = h - 12;
    return (off < 0 ? '-' : '+') + pad(Math.abs(off)) + ':00';
  }
  function outlookLink(data, extra, language) {
    if (!data.slotDate || !data.slotTime) return null;
    try {
      var off = romeOffset(data.slotDate);
      var t = data.slotTime.split(':');
      var endMin = (+t[0]) * 60 + (+t[1]) + CALL_MINUTES;
      var start = data.slotDate + 'T' + data.slotTime + ':00' + off;
      var end = data.slotDate + 'T' + pad(Math.floor(endMin / 60)) + ':' + pad(endMin % 60) + ':00' + off;
      var name = (data.firstName + ' ' + data.lastName).trim();
      var lines = [
        'Talk to a stylist: video call',
        'Client: ' + name,
        'Email: ' + data.email,
        'Phone: ' + data.phone,
        'Language: ' + (language || 'en').toUpperCase()
      ];
      if (extra.product) lines.push('Product: ' + extra.product);
      if (visit.viewed.length) lines.push('Viewed: ' + visit.viewed.map(function (p) { return p.title; }).join(', '));
      lines.push('', 'Send the client the Teams link.');
      var q = {
        path: '/calendar/action/compose',
        rru: 'addevent',
        subject: 'Styling call: ' + name,
        startdt: start,
        enddt: end,
        location: 'Teams video call',
        body: lines.join('\n')
      };
      return OUTLOOK_COMPOSE + '?' + Object.keys(q).map(function (k) {
        return k + '=' + encodeURIComponent(q[k]);
      }).join('&');
    } catch (e) { return null; }
  }

  function fillTimes(form, booked) {
    var dateSel = form.querySelector('[data-pm-slot="date"]');
    var timeSel = form.querySelector('[data-pm-slot="time"]');
    if (!dateSel || !timeSel) return;
    var taken = (booked || {})[dateSel.value] || {};
    var keep = timeSel.value;
    while (timeSel.options.length > 1) timeSel.remove(1);
    allTimes().forEach(function (t) {
      if (!taken[t]) timeSel.add(new Option(t, t));
    });
    timeSel.value = keep && !taken[keep] ? keep : '';
    if (!timeSel.value) timeSel.selectedIndex = 0;
  }
  function fillSlots(form) {
    var dateSel = form.querySelector('[data-pm-slot="date"]');
    var timeSel = form.querySelector('[data-pm-slot="time"]');
    if (!dateSel || !timeSel || dateSel.options.length > 1) return;
    var lang = (document.documentElement.lang || 'en').slice(0, 2);
    var start = romeTodayNoonUTC();
    for (var i = 1; i <= SLOT_DAYS_AHEAD; i++) {
      var d = new Date(start + i * 864e5);
      if (SLOT_WEEKDAYS.indexOf(d.getUTCDay()) === -1) continue;
      var iso = d.toISOString().slice(0, 10);
      dateSel.add(new Option(formatDate(iso, lang, false), iso));
    }
    fillTimes(form, {});
    dateSel.addEventListener('change', function () {
      loadBooked().then(function (b) { fillTimes(form, b); });
    });
    /* the pop-up asks Supabase only when it opens (see show) */
    if (form.matches('[data-pm-stylist-form]')) refreshSlots(form);
  }
  /* Grey out fully booked days and drop booked times. */
  function refreshSlots(form, fresh) {
    return loadBooked(fresh).then(function (booked) {
      var dateSel = form.querySelector('[data-pm-slot="date"]');
      var total = allTimes().length;
      Array.prototype.forEach.call(dateSel.options, function (o) {
        if (!o.value) return;
        o.disabled = Object.keys(booked[o.value] || {}).length >= total;
      });
      if (dateSel.selectedOptions && dateSel.selectedOptions[0] && dateSel.selectedOptions[0].disabled) dateSel.selectedIndex = 0;
      fillTimes(form, booked);
    });
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-pm-consult] form, [data-pm-stylist-form]'), fillSlots);

  function companyId(scope) {
    return (window.theme && theme.settings && theme.settings.klaviyoCompanyId) ||
      scope.getAttribute('data-klaviyo-company') ||
      (scope.querySelector('[data-klaviyo-company]') || { getAttribute: function () { return null; } }).getAttribute('data-klaviyo-company');
  }

  function subscribe(id, email, source) {
    return fetch('https://a.klaviyo.com/client/subscriptions/?company_id=' + encodeURIComponent(id), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/vnd.api+json',
        'revision': '2024-10-15'
      },
      body: JSON.stringify({
        data: {
          type: 'subscription',
          attributes: {
            custom_source: source,
            profile: {
              data: {
                type: 'profile',
                /* Joining the list via this endpoint records email
                   marketing consent (revision 2024-10-15 takes no
                   "subscriptions" field here: Klaviyo rejects it). */
                attributes: { email: email }
              }
            }
          },
          relationships: { list: { data: { type: 'list', id: LIST_ID } } }
        }
      })
    }).then(function (res) { return res.ok; });
  }

  function postEvent(id, profile, properties) {
    return fetch('https://a.klaviyo.com/client/events/?company_id=' + encodeURIComponent(id), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/vnd.api+json',
        'revision': '2024-10-15'
      },
      body: JSON.stringify({
        data: {
          type: 'event',
          attributes: {
            properties: properties,
            metric: { data: { type: 'metric', attributes: { name: 'Personal Styling Request' } } },
            profile: { data: { type: 'profile', attributes: profile } }
          }
        }
      })
    }).then(function (res) { return res.ok; });
  }

  function send(data, scope, extra) {
    load();
    var id = companyId(scope);
    if (!id || !window.fetch) return Promise.resolve(false);
    function consentText(kind) {
      var el = scope.querySelector('[data-pm-consult-consent-text="' + kind + '"]');
      return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    }
    var now = new Date().toISOString();
    var language = (document.documentElement.lang || '').slice(0, 2);
    var slotEn = null, slotLocal = null;
    if (data.slotDate && data.slotTime) {
      var tzEl = scope.querySelector('[data-pm-slot="time"]');
      var tz = (tzEl && tzEl.getAttribute('data-pm-tz')) || 'CET';
      slotEn = formatDate(data.slotDate, 'en', true) + ', ' + data.slotTime + ' (CET)';
      slotLocal = formatDate(data.slotDate, language || 'en', true) + ', ' + data.slotTime + ' (' + tz + ')';
    }
    var outlook = outlookLink(data, extra, language);
    var properties = {
      Source: extra.source,
      Reason: extra.reason || null,
      Product: extra.product || null,
      ProductURL: extra.productUrl || null,
      ViewedProducts: visit.viewed.map(function (p) { return p.title; }),
      ViewedProductURLs: visit.viewed.map(function (p) { return p.url; }),
      ColorsTried: visit.tried.slice(),
      FirstName: data.firstName,
      LastName: data.lastName,
      Phone: data.phone,
      /* preferred call time, CET (Italy): for the team (English) and for the
         client's own confirmation email (their language) */
      PreferredDate: data.slotDate || null,
      PreferredTime: data.slotTime || null,
      PreferredSlot: slotEn,
      PreferredSlotLocal: slotLocal,
      /* "Add to Outlook calendar" link for the team email: opens a filled-in
         30-minute event in Outlook (work account); Save blocks the time. */
      OutlookLink: outlook,
      Language: language,
      PageURL: window.location.href.split('#')[0],
      /* GDPR proof of consent: exact wording shown, the choice, and when */
      ContactConsent: true,
      ContactConsentText: consentText('contact'),
      MarketingConsent: data.marketing,
      MarketingConsentText: data.marketing ? consentText('marketing') : null,
      ConsentGivenAt: now
    };
    var profileProps = {
      'Personal Styling Request': now,
      'Personal Styling Phone': data.phone,
      'Personal Styling Language': language,
      'Personal Styling Contact Consent': now,
      'Personal Styling Marketing Consent': data.marketing,
      'Personal Styling Preferred Slot': slotEn
    };
    var profile = {
      email: data.email,
      first_name: data.firstName,
      last_name: data.lastName,
      properties: profileProps
    };
    var e164 = data.phone;
    if (e164) profile.phone_number = e164;

    var eventSent = postEvent(id, profile, properties).then(function (ok) {
      if (ok || !e164) return ok;
      /* Klaviyo rejected the phone number: send again without it. */
      delete profile.phone_number;
      return postEvent(id, profile, properties);
    });
    var listJoined = data.marketing ?
      subscribe(id, data.email, 'Talk to a stylist (' + extra.source + ')') :
      Promise.resolve(true);
    return Promise.all([eventSent, listJoined]).then(function (r) {
      return r[0] && r[1];
    }).catch(function () { return false; }).then(function (ok) {
      if (ok) {
        try { window.localStorage.setItem(KEY_SUBMITTED, now); } catch (e) {}
        document.dispatchEvent(new CustomEvent('pm:consult:submit', { detail: { source: extra.source } }));
      }
      return ok;
    });
  }

  function handleSubmit(form, scope, extraFn, onDone) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var data = validate(form, scope);
      if (!data) return;
      var button = form.querySelector('[type="submit"]');
      if (button) button.disabled = true;
      reserveSlot(data).then(function (mine) {
        if (!mine) {
          /* someone booked this time a moment ago: show the free times */
          if (button) button.disabled = false;
          var taken = scope.querySelector('[data-pm-consult-error="taken"]');
          if (taken) taken.hidden = false;
          refreshSlots(form, true);
          return;
        }
        send(data, scope, extraFn()).then(function (ok) {
          if (button) button.disabled = false;
          if (ok) { onDone(); return; }
          var err = scope.querySelector('[data-pm-consult-error="send"]');
          if (err) err.hidden = false;
        });
      });
    });
  }

  /* ---------- "Talk to a stylist" page ---------- */
  var pageForm = document.querySelector('[data-pm-stylist-form]');
  if (pageForm) {
    var pageScope = pageForm.closest('.pm-stylist') || document.body;
    handleSubmit(pageForm, pageScope, function () {
      return { source: 'Talk to a stylist page', reason: 'Page' };
    }, function () {
      pageForm.hidden = true;
      var thanks = pageScope.querySelector('[data-pm-stylist-thanks]');
      if (thanks) thanks.hidden = false;
    });
    return; /* no pop-up on the stylist page itself */
  }

  /* ---------- pop-up ---------- */
  var root = document.querySelector('[data-pm-consult]');
  if (!root) return;
  var backdrop = document.querySelector('[data-pm-consult-backdrop]');
  if (backdrop) {
    backdrop.addEventListener('click', function () { hide(); });
  }

  var forced = (window.location.search.match(/[?&]pm-consult=(models|colors)/) || [])[1];
  var scheduled = false;

  function show(reason) {
    if (scheduled) return;
    if (!forced) {
      load();
      if (visit.done || hasSubmitted()) return;
      visit.done = 1;
      save();
    }
    scheduled = true;
    root.querySelectorAll('[data-pm-consult-reason]').forEach(function (el) {
      el.hidden = el.getAttribute('data-pm-consult-reason') !== reason;
    });
    root.setAttribute('data-reason', reason);
    try { visit.reason = reason; save(); } catch (e) {}
    var slotForm = root.querySelector('form');
    if (slotForm && slotForm.querySelector('[data-pm-slot="date"]')) refreshSlots(slotForm);
    window.setTimeout(reveal, reason === 'colors' ? 900 : 2500);
  }
  var revealed = false;
  function reveal() {
    revealed = true;
    if (tab) tab.hidden = true;
    root.hidden = false;
    if (backdrop) backdrop.hidden = false;
    placeOverColors();
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        root.classList.add('is-visible');
        if (backdrop) backdrop.classList.add('is-visible');
      });
    });
  }

  /* "Talk to a stylist" button (Moses, Dec 15 2026): once the pop-up has
     appeared in this visit, a small button stays at the bottom left of
     product pages (also after a refresh or on the next bag) so the shopper
     can open the form again. Gone once they have sent a request. */
  var tab = document.querySelector('[data-pm-consult-tab]');
  function updateTab() {
    if (!tab) return;
    load();
    var waiting = scheduled && !revealed; /* pop-up about to appear on this page */
    tab.hidden = !(root.getAttribute('data-product-id') && visit.done && !hasSubmitted() && root.hidden && !waiting);
  }
  if (tab) {
    tab.addEventListener('click', function () {
      load();
      var reason = visit.reason === 'colors' ? 'colors' : 'models';
      root.querySelectorAll('[data-pm-consult-reason]').forEach(function (el) {
        el.hidden = el.getAttribute('data-pm-consult-reason') !== reason;
      });
      root.setAttribute('data-reason', reason);
      step('form');
      reveal();
      var first = root.querySelector('input[name="first_name"]');
      if (first && desktop.matches) first.focus();
    });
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
      updateTab();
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
      var first = root.querySelector('input[name="first_name"]');
      if (first && desktop.matches) first.focus();
    }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && root.classList.contains('is-visible')) hide();
  });

  var productTitle = root.getAttribute('data-product-title') || '';
  var productUrl = root.getAttribute('data-product-url') || '';

  handleSubmit(root.querySelector('form'), root, function () {
    var reason = root.getAttribute('data-reason');
    return {
      source: 'Pop-up',
      reason: reason === 'colors' ? 'Colors' : 'Models',
      product: productTitle || null,
      productUrl: productUrl ? window.location.origin + productUrl : null
    };
  }, function () {
    step('thanks');
    window.setTimeout(hide, 5000);
  });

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

  /* ---------- this product page: remember it, maybe trigger ---------- */
  var productId = root.getAttribute('data-product-id');
  if (productId) {
    load();
    if (visit.products.indexOf(productId) === -1) visit.products.push(productId);
    var already = visit.viewed.some(function (p) { return p.title === productTitle; });
    if (productTitle && !already && visit.viewed.length < HISTORY_MAX) {
      visit.viewed.push({ title: productTitle, url: productUrl ? window.location.origin + productUrl : '' });
    }
    save();
  }

  if (forced) {
    show(forced);
  } else if (productId && visit.products.length >= THRESHOLD) {
    show('models');
  }
  updateTab();

  /* ---------- color switches. A Gold/Silver-only option is the hardware ---------- */
  var lastColor = {};
  document.addEventListener('variant:change', function (e) {
    var d = e.detail || {};
    if (!d.index || d.value == null) return;
    var group = document.querySelector('.variant-input-wrap[data-index="' + d.index + '"]');
    if (isHardwareGroup(group)) return;
    if (lastColor[d.index] === d.value) return;
    lastColor[d.index] = d.value;
    load();
    var label = (productTitle ? productTitle + ': ' : '') + d.value;
    if (visit.tried.indexOf(label) === -1 && visit.tried.length < HISTORY_MAX) visit.tried.push(label);
    visit.colors += 1;
    save();
    if (visit.colors >= THRESHOLD) show('colors');
  });
})();
