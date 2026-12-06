// ===== CONFIG =====
// 🔁 Replaced Google Apps Script URL with Cloudflare Worker
const WORKER_URL = 'https://api.lightandshadow.media';

const EVENTS_SOURCE  = 'https://api.lightandshadow.media/events';
const SEATMAP_SOURCE = 'data/seatmap.json'; // fallback
const SEATMAP_WORKER = 'https://api.lightandshadow.media/seatmap';

let seatmap       = {};
let bookedSeats   = new Set();
let selectedSeats = new Set();
let selectedSessionDate = '';   // chosen show date for multi-date events ('' = single-date)
let allSessions = [];           // every show of a multi-show event
let showAvail   = {};           // show -> { left, total } (seats still free)
let userPickedShow = false;     // true once the customer chooses a show themselves

// Wires up the "Download QR" button — saves the rendered QR canvas/img as a PNG.
function setupQRDownload(buttonId, qrContainerId, filename) {
  const btn = document.getElementById(buttonId);
  if (!btn) return;
  btn.addEventListener('click', () => {
    const container = document.getElementById(qrContainerId);
    if (!container) return;
    const canvas = container.querySelector('canvas');
    const img    = container.querySelector('img');
    let dataUrl = '';
    try {
      if (canvas) {
        dataUrl = canvas.toDataURL('image/png');
      } else if (img) {
        dataUrl = img.src;
      }
    } catch (e) {
      if (img) { window.open(img.src, '_blank'); return; }
    }
    if (!dataUrl) return;
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `PayNow-${(filename || 'QR')}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    btn.innerHTML = '✓ Download ပြီးပါပြီ';
    setTimeout(() => {
      btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> QR ပုံ Download လုပ်ရန်';
    }, 2500);
  });
}

// Live countdown showing time left to pay. Updates every second.
function startPaymentCountdown(containerId, expiryTime) {
  const el = document.getElementById(containerId);
  if (!el) return;
  let timer;
  const tick = () => {
    const remaining = expiryTime - Date.now();
    if (remaining <= 0) {
      el.innerHTML = '⏱️ ဤ Booking သက်တမ်းကုန်သွားပါပြီ။ ပြန်လည် Booking ပြုလုပ်ပါ။';
      el.style.color = '#e05656';
      el.style.background = 'rgba(224,86,86,0.1)';
      clearInterval(timer);
      return;
    }
    const h = Math.floor(remaining / 3600000);
    const m = Math.floor((remaining % 3600000) / 60000);
    const s = Math.floor((remaining % 60000) / 1000);
    el.innerHTML = `⏱️ Payment ပြုလုပ်ရန် ကျန်ချိန်: <b>${h}နာရီ ${String(m).padStart(2,'0')}မိနစ် ${String(s).padStart(2,'0')}စက္ကန့်</b>`;
  };
  tick();
  timer = setInterval(tick, 1000);
}

// Renders a PayNow QR string into the given container element using QRCode lib.
// Falls back to a Google Charts QR image if the library isn't loaded.
function renderPayNowQR(containerId, qrString) {
  const el = document.getElementById(containerId);
  if (!el || !qrString) return;
  el.innerHTML = '';
  try {
    if (typeof QRCode !== 'undefined') {
      new QRCode(el, {
        text: qrString,
        width: 200,
        height: 200,
        colorDark: '#000000',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.M
      });
    } else {
      // Fallback — render via image API
      const img = document.createElement('img');
      img.src = 'https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=' + encodeURIComponent(qrString);
      img.alt = 'PayNow QR';
      img.style.width = '200px';
      img.style.height = '200px';
      el.appendChild(img);
    }
  } catch (e) {
    console.error('QR render failed:', e);
  }
}

function setBookingStatus(message, type = 'info', title = null) {
  const modal   = document.getElementById('statusModal');
  const card    = modal?.querySelector('.status-card');
  const msgEl   = document.getElementById('statusMessage');
  const titleEl = document.getElementById('statusTitle');
  const iconEl  = document.getElementById('statusIcon');

  const closeBtn = modal?.querySelector('.status-close');
  const okBtn    = document.getElementById('statusOkBtn');
  const backdrop = modal?.querySelector('.status-backdrop');

  if (!modal || !card || !msgEl || !titleEl || !iconEl) return;

  msgEl.innerHTML = message;

  const map = {
    info:    { t: 'Please wait',          i: '⏳' },
    success: { t: 'Booking sent',         i: '✅' },
    error:   { t: 'Something went wrong', i: '⚠️' }
  };
  const meta = map[type] || map.info;

  titleEl.textContent = title || meta.t;
  iconEl.textContent  = meta.i;

  card.classList.remove('info', 'success', 'error');
  card.classList.add(type);

  const isBlocking = (type === 'info');
  if (closeBtn)  closeBtn.style.display       = isBlocking ? 'none' : '';
  if (okBtn)     okBtn.style.display          = isBlocking ? 'none' : '';
  if (backdrop)  backdrop.style.pointerEvents = isBlocking ? 'none' : '';

  modal.dataset.blockClose = isBlocking ? '1' : '0';
  modal.classList.add('is-open');
  modal.setAttribute('aria-hidden', 'false');
}


// ===== HELPERS =====

function closeStatusModal() {
  const modal = document.getElementById('statusModal');
  if (!modal) return;
  modal.classList.remove('is-open');
  modal.setAttribute('aria-hidden', 'true');
}

document.addEventListener('click', (e) => {
  const modal = document.getElementById('statusModal');
  if (!modal) return;
  if (modal.dataset.blockClose === '1') return;
  if (e.target && e.target.matches('[data-close]')) closeStatusModal();
});

document.addEventListener('keydown', (e) => {
  const modal = document.getElementById('statusModal');
  if (!modal) return;
  if (modal.dataset.blockClose === '1') return;
  if (e.key === 'Escape') closeStatusModal();
});


function getQueryParam(name) {
  const params = new URLSearchParams(window.location.search);
  return params.get(name);
}

function formatDateLabel(dateStr) {
  if (!dateStr) return '';
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-SG', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

// Session = "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"
function splitSession(s) {
  const m = String(s || '').match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/);
  return m ? { date: m[1], time: m[2] || '' } : { date: String(s || ''), time: '' };
}
function formatTimeLabel(t) {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
  if (!m) return t || '';
  const h = +m[1];
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}
function formatShortDate(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return formatDateLabel(dateStr);
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short' });
}
function formatSessionLabel(s) {
  const { date, time } = splitSession(s);
  return formatDateLabel(date) + (time ? `, ${formatTimeLabel(time)}` : '');
}


// ===== MAIN =====
document.addEventListener('DOMContentLoaded', () => {

  const eventId            = getQueryParam('eventId');
  const titleEl            = document.getElementById('eventTitle');
  const metaEl             = document.getElementById('eventMeta');
  const eventIdInput       = document.getElementById('eventId');
  const eventDateInput     = document.getElementById('eventDate');
  const eventVenueInput    = document.getElementById('eventVenue');
  const eventTitleHidden   = document.getElementById('eventTitleHidden');
  const seatGrid           = document.getElementById('seatGrid');
  const selectedSeatsLabel = document.getElementById('selectedSeatsLabel');
  const selectedSeatsInput = document.getElementById('selectedSeats');
  const bookingForm        = document.getElementById('bookingForm');
  const submitBtn          = document.getElementById('submitBooking');

  let currentEvent = null;

  if (!eventId) {
    titleEl.textContent = 'Event not found';
    metaEl.textContent  = 'Missing event ID.';
    seatGrid.innerHTML  = '<tr><td colspan="100"><p style="color:#a0a0a8;">No event selected.</p></td></tr>';
    return;
  }

  // ---------------------------
  // Load event details
  // ---------------------------
  fetch(EVENTS_SOURCE)
    .then(res => res.json())
    .then(data => {
      const events = data.events || [];
      currentEvent = events.find(e => e.id === eventId);

      if (!currentEvent) {
        titleEl.textContent = 'Event not found';
        metaEl.textContent  = 'Please go back and choose an event again.';
        return;
      }

      const plainTitle = currentEvent.title.split('|').map(s => s.trim()).join(' ');
      titleEl.innerHTML  = currentEvent.title.split('|').map(s => s.trim()).join('<br>');
      eventIdInput.value     = currentEvent.id;
      eventVenueInput.value  = currentEvent.venue;
      eventTitleHidden.value = plainTitle;

      // Multi-date support: if the event has >1 date, let the customer pick one.
      const eventDates = Array.isArray(currentEvent.dates) ? currentEvent.dates.filter(Boolean) : [];
      const multiDate  = eventDates.length > 1;
      // Single-date events: no session date at all (identical to previous behaviour)
      const firstShow = multiDate ? [...eventDates].sort()[0] : '';
      selectedSessionDate  = firstShow;
      eventDateInput.value = multiDate ? firstShow : (currentEvent.date || '');

      if (multiDate) {
        allSessions = [...eventDates].sort();
        const uniqDates = [...new Set(eventDates.map(x => splitSession(x).date))];
        metaEl.textContent = `${currentEvent.venue} • ${uniqDates.map(formatDateLabel).join('  /  ')}`;
        buildDateSelector(eventDates);
      } else {
        metaEl.textContent = `${currentEvent.venue} • ${formatDateLabel(currentEvent.date)}`;
      }

      // Show announcement banner if event has one
      const banner = document.getElementById('announcementBanner');
      const bannerText = document.getElementById('announcementText');
      if (banner && bannerText && currentEvent.announcement) {
        bannerText.textContent = currentEvent.announcement;
        banner.style.display = 'block';
      } else if (banner) {
        banner.style.display = 'none';
      }

      loadSeatMap();

      // Refresh booked seats every 60s so the map stays live
      setInterval(() => {
        if (!document.hidden) loadBookedSeats();
      }, 60000);
    })
    .catch(err => {
      console.error('Failed to load events.json:', err);
      titleEl.textContent = 'Error loading event';
      metaEl.textContent  = 'Please try again later.';
    });


  // ==========================================================
  // DATE SELECTOR (multi-date events)
  // ==========================================================
  // Loading feedback while switching dates
  (function injectLoadingStyles(){
    if (document.getElementById('dateLoadingStyles')) return;
    const st = document.createElement('style');
    st.id = 'dateLoadingStyles';
    st.textContent = `
      @keyframes lsmSpin{to{transform:rotate(360deg)}}
      .seat-map-container.is-date-loading{position:relative}
      .seat-loading-overlay{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;padding-top:60px;gap:14px;background:rgba(8,8,10,.78);backdrop-filter:blur(2px);border-radius:inherit;color:#e6c45a;font-weight:600;letter-spacing:.03em;font-size:.95rem;text-align:center}
      .seat-loading-overlay .spin{width:42px;height:42px;border:3px solid rgba(201,162,39,.25);border-top-color:#c9a227;border-radius:50%;animation:lsmSpin .8s linear infinite}
      .date-pick-btn.is-loading{opacity:.85;pointer-events:none}
      .date-pick-btn.is-loading::before{content:'';display:inline-block;width:11px;height:11px;margin-right:7px;vertical-align:-1px;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:lsmSpin .7s linear infinite}
      #dateSelector.is-busy .date-pick-btn{pointer-events:none}
    `;
    document.head.appendChild(st);
  })();

  function showDateToast(text) {
    let t = document.getElementById('dateToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'dateToast';
      const small = window.innerWidth < 600;
      t.style.cssText = 'position:fixed;left:50%;bottom:' + (small ? '16px' : '28px') + ';transform:translateX(-50%) translateY(20px);z-index:9999;background:#c9a227;color:#111;font-weight:700;font-size:' + (small ? '.8rem' : '.9rem') + ';padding:' + (small ? '8px 14px' : '11px 20px') + ';border-radius:999px;box-shadow:0 8px 28px rgba(0,0,0,.5);opacity:0;transition:opacity .25s,transform .25s;pointer-events:none;white-space:nowrap;max-width:94vw;overflow:hidden;text-overflow:ellipsis;text-align:center';
      document.body.appendChild(t);
    }
    t.textContent = text;
    requestAnimationFrame(() => { t.style.opacity = '1'; t.style.transform = 'translateX(-50%) translateY(0)'; });
    clearTimeout(t._h);
    t._h = setTimeout(() => { t.style.opacity = '0'; t.style.transform = 'translateX(-50%) translateY(20px)'; }, 2600);
  }

  function setSeatLoading(on, label) {
    const box = seatGrid.closest('.seat-map-container') || seatGrid.parentNode;
    let ov = box.querySelector('.seat-loading-overlay');
    if (on) {
      box.classList.add('is-date-loading');
      if (!ov) { ov = document.createElement('div'); ov.className = 'seat-loading-overlay'; box.appendChild(ov); }
      ov.innerHTML = `<div class="spin"></div><div>Loading seats for ${label}…</div>`;
    } else {
      if (ov) ov.remove();
      box.classList.remove('is-date-loading');
    }
  }

  function clearSelectionUI() {
    selectedSeats = new Set();
    if (selectedSeatsInput) selectedSeatsInput.value = '';
    if (selectedSeatsLabel) selectedSeatsLabel.innerHTML = '<span style="color:#888;">No seats selected</span>';
    const totalEl = document.getElementById('totalPriceLabel');
    if (totalEl) totalEl.textContent = '$0';
  }

  // ---------- Show picker (multi-show events) ----------
  let rerenderPicker = () => {};
  let pickerSwitchTo = () => {};

  function idleSubmitLabel() {
    if (!allSessions.length || !selectedSessionDate) return 'Confirm Booking';
    return `Confirm Booking · ${formatSessionLabel(selectedSessionDate)}`;
  }

  // Seats that can actually be sold (excludes seats marked unavailable)
  function getSellableSeatCodes() {
    const codes = new Set();
    const plan = seatmap?.SEATPLAN; if (!plan) return codes;
    Object.keys(plan).forEach(rowKey => {
      if (!/^[A-Z]{1,2}$/.test(rowKey) || !Array.isArray(plan[rowKey])) return;
      plan[rowKey].forEach(c => {
        if (c && typeof c === 'object' && !c.type && c.seat != null &&
            String(c.state || 'AVAILABLE').toUpperCase() !== 'UNAVAILABLE') codes.add(`${rowKey}${String(c.seat).trim()}`);
      });
    });
    return codes;
  }

  let availReq = 0;
  function refreshShowAvailability() {
    if (allSessions.length < 2) return;
    const my = ++availReq;
    const url = `${WORKER_URL}?eventId=${encodeURIComponent(eventId)}&sessions=${encodeURIComponent(allSessions.join('|'))}&_=${Date.now()}`;
    fetch(url, { cache: 'no-store' }).then(r => r.json()).then(data => {
      if (my !== availReq || !data || !data.bySession) return;
      const sellable = getSellableSeatCodes();
      const total = sellable.size;
      showAvail = {};
      allSessions.forEach(k => {
        const booked = new Set((data.bySession[k] || []).filter(c => sellable.has(c)));
        showAvail[k] = { left: Math.max(0, total - booked.size), total };
      });
      // First visit: if the default show is sold out, move to the first one with seats
      if (!userPickedShow && showAvail[selectedSessionDate] && showAvail[selectedSessionDate].left === 0) {
        const next = allSessions.find(k => showAvail[k] && showAvail[k].left > 0);
        if (next) { pickerSwitchTo(next); return; }
      }
      rerenderPicker();
    }).catch(() => {});
  }

  // Small availability hint for a pill: '' | 'few' | 'out'
  function availHint(keys) {
    const known = keys.filter(k => showAvail[k]);
    if (!known.length) return { kind: '', text: '' };
    const left  = known.reduce((n, k) => n + showAvail[k].left, 0);
    const total = known.reduce((n, k) => n + showAvail[k].total, 0);
    if (left === 0) return { kind: 'out', text: 'Sold out · ကုန်ပြီ' };
    const few = Math.max(10, Math.ceil(total * 0.1));
    if (left <= few) return { kind: 'few', text: `${left} left · ${left} ခုံကျန်` };
    return { kind: '', text: '' };
  }

  (function injectPickerStyles(){
    if (document.getElementById('showPickerStyles')) return;
    const st = document.createElement('style');
    st.id = 'showPickerStyles';
    st.textContent = `
      #dateSelector{display:flex;flex-direction:column;gap:12px;align-items:center;margin:16px auto 4px;max-width:760px;padding:0 12px}
      .sp-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:center}
      .sp-label{width:100%;text-align:center;color:#c9a227;font-weight:700;letter-spacing:.06em;font-size:.8rem}
      .sp-label small{display:block;color:#a0a0a8;font-weight:500;letter-spacing:0;font-size:.78rem;margin-top:2px}
      .date-pick-btn{display:flex;flex-direction:column;align-items:center;gap:2px;min-width:118px;padding:9px 16px;border-radius:10px;cursor:pointer;font-weight:700;font-size:.92rem;border:1px solid #444;background:transparent;color:#ddd;transition:background .15s,border-color .15s}
      .date-pick-btn:hover{border-color:#c9a227}
      .date-pick-btn.on{background:#c9a227;border-color:#c9a227;color:#111}
      .date-pick-btn .sp-sub{font-size:.7rem;font-weight:600;opacity:.9;white-space:nowrap}
      .date-pick-btn.few .sp-sub{color:#f5b041}
      .date-pick-btn.on.few .sp-sub{color:#5a3d00}
      .date-pick-btn.out{opacity:.5;cursor:not-allowed}
      .date-pick-btn.out > span:first-child{text-decoration:line-through}
      .date-pick-btn.out .sp-sub{color:#f87171}
      .show-summary{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:8px 12px;margin:14px auto;max-width:640px;padding:10px 16px;border:1px solid rgba(201,162,39,.45);background:rgba(201,162,39,.08);border-radius:12px;color:#eee;font-size:.92rem;text-align:center}
      .show-summary b{color:#e6c45a}
      #showSummaryFloat{position:fixed;left:50%;top:var(--lsm-head,84px);transform:translate(-50%,-12px);z-index:900;margin:0;width:max-content;max-width:calc(100vw - 24px);background:rgba(18,16,10,.95);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-shadow:0 6px 18px rgba(0,0,0,.5);opacity:0;pointer-events:none;transition:opacity .2s,transform .2s}
      #showSummaryFloat.show{opacity:1;transform:translate(-50%,0);pointer-events:auto}
      #showSummaryFloat{flex-wrap:nowrap;white-space:nowrap;padding:7px 8px 7px 14px;font-size:.88rem;border-radius:999px;gap:10px}
      #showSummaryFloat button{padding:3px 10px;font-size:.74rem}
      .show-summary button{background:transparent;border:1px solid #c9a227;color:#c9a227;border-radius:999px;padding:4px 12px;font-size:.78rem;font-weight:700;cursor:pointer}
      .form-show-summary{margin:0 0 14px;padding:10px 14px;border-left:3px solid #c9a227;background:rgba(201,162,39,.08);border-radius:6px;color:#eee;font-size:.9rem}
      .form-show-summary b{color:#e6c45a}
      @media (max-width:480px){
        .date-pick-btn{min-width:calc(50% - 6px);flex:1 1 calc(50% - 6px);padding:9px 8px;font-size:.85rem}
        .show-summary{margin:12px 12px;font-size:.86rem}
      }`;
    document.head.appendChild(st);
  })();

  function scrollToPicker() {
    const el = document.getElementById('dateSelector');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // "You're booking: Sat, 19 Dec 2026 · 3:00 PM" — above the seat map and in the form
  function updateShowSummary() {
    if (!allSessions.length) return;
    const label = formatSessionLabel(selectedSessionDate);
    let bar = document.getElementById('showSummary');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'showSummary';
      bar.className = 'show-summary';
      const anchor = document.getElementById('seatCounts');
      if (anchor) anchor.parentNode.insertBefore(bar, anchor);
      // Floating copy that stays visible while choosing seats / filling the form
      const flt = document.createElement('div');
      flt.id = 'showSummaryFloat';
      flt.className = 'show-summary';
      document.body.appendChild(flt);
      let headPx = 8;
      const setHead = () => {
        const h = document.querySelector('header, .navbar, .site-header, nav');
        const pos = h ? getComputedStyle(h).position : '';
        headPx = h && (pos === 'fixed' || pos === 'sticky') ? Math.round(h.getBoundingClientRect().height) + 8 : 8;
        document.documentElement.style.setProperty('--lsm-head', headPx + 'px');
      };
      let ticking = false;
      const onScroll = () => {
        if (ticking) return; ticking = true;
        requestAnimationFrame(() => {
          ticking = false;
          const b = bar.getBoundingClientRect();
          const area = (document.querySelector('.booking-layout') || bar).getBoundingClientRect();
          const fs = document.getElementById('formShowSummary');
          const fr = fs ? fs.getBoundingClientRect() : null;
          const formLineVisible = fr && fr.top < innerHeight && fr.bottom > headPx;
          flt.classList.toggle('show', b.bottom < headPx && area.bottom > headPx + 80 && !formLineVisible);
        });
      };
      setHead(); onScroll();
      window.addEventListener('resize', () => { setHead(); onScroll(); });
      window.addEventListener('scroll', onScroll, { passive: true });
    }
    bar.innerHTML = `<span>&#128197; You're booking · ပွဲချိန်: <b>${label}</b></span><button type="button">Change show</button>`;
    bar.querySelector('button').onclick = scrollToPicker;
    const flt = document.getElementById('showSummaryFloat');
    if (flt) {
      const { date, time } = splitSession(selectedSessionDate);
      const short = formatShortDate(date) + (time ? ` · ${formatTimeLabel(time)}` : '');
      flt.innerHTML = `<span>&#128197; <b>${short}</b></span><button type="button">Change</button>`;
      flt.querySelector('button').onclick = scrollToPicker;
    }

    let fs = document.getElementById('formShowSummary');
    const form = document.getElementById('bookingForm');
    if (!fs && form) {
      fs = document.createElement('div');
      fs.id = 'formShowSummary';
      fs.className = 'form-show-summary';
      form.insertBefore(fs, form.firstChild);
    }
    if (fs) fs.innerHTML = `&#128197; Show / ပွဲချိန်: <b>${label}</b>`;
    if (!submitBtn.disabled) submitBtn.textContent = idleSubmitLabel();
  }

  function buildDateSelector(sessions) {
    const sorted = [...sessions].sort();
    const byDate = {};
    sorted.forEach(k => { const { date } = splitSession(k); (byDate[date] = byDate[date] || []).push(k); });
    const dates = Object.keys(byDate);

    let wrap = document.getElementById('dateSelector');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'dateSelector';
      metaEl.parentNode.insertBefore(wrap, metaEl.nextSibling);
    }

    function switchTo(sessionKey) {
      if (selectedSessionDate === sessionKey) return;
      selectedSessionDate  = sessionKey;
      eventDateInput.value = sessionKey;
      render();
      clearSelectionUI();
      const label = formatSessionLabel(sessionKey);
      const activeBtn = wrap.querySelector(`[data-session="${CSS.escape(sessionKey)}"]`)
                     || wrap.querySelector(`[data-date="${CSS.escape(splitSession(sessionKey).date)}"]`);
      if (activeBtn) activeBtn.classList.add('is-loading');
      wrap.classList.add('is-busy');
      setSeatLoading(true, label);
      const minShow = new Promise(r => setTimeout(r, 500));
      Promise.all([loadBookedSeats(), minShow])   // reloads seats for this show
        .catch(() => {})
        .finally(() => {
          wrap.querySelectorAll('.is-loading').forEach(x => x.classList.remove('is-loading'));
          wrap.classList.remove('is-busy');
          setSeatLoading(false);
          showDateToast(`✓ Showing seats · ${label}`);
        });
    }

    function pill({ main, keys, on, dataDate, dataSession, onClick }) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'date-pick-btn' + (on ? ' on' : '');
      if (dataDate) b.dataset.date = dataDate;
      if (dataSession) b.dataset.session = dataSession;
      const h = availHint(keys);
      if (h.kind) b.classList.add(h.kind);
      b.innerHTML = `<span>${main}</span>` + (h.text ? `<span class="sp-sub">${h.text}</span>` : '');
      if (h.kind === 'out' && !on) { b.disabled = true; b.title = 'Sold out'; }
      else b.addEventListener('click', () => { userPickedShow = true; onClick(); });
      return b;
    }

    function render() {
      const cur = splitSession(selectedSessionDate);
      wrap.innerHTML = '';

      if (dates.length > 1) {
        const lbl = document.createElement('div');
        lbl.className = 'sp-label';
        lbl.innerHTML = 'SELECT DATE<small>ရက်စွဲ ရွေးပါ</small>';
        const row = document.createElement('div');
        row.className = 'sp-row';
        dates.forEach(d => {
          const one = byDate[d].length === 1 ? splitSession(byDate[d][0]).time : '';
          row.appendChild(pill({
            main: formatShortDate(d) + (one ? ` · ${formatTimeLabel(one)}` : ''),
            keys: byDate[d], on: d === cur.date, dataDate: d,
            dataSession: byDate[d].length === 1 ? byDate[d][0] : '',
            onClick: () => { if (d !== cur.date) switchTo(byDate[d].find(k => !showAvail[k] || showAvail[k].left > 0) || byDate[d][0]); }
          }));
        });
        wrap.appendChild(lbl); wrap.appendChild(row);
      }

      const todays = byDate[cur.date] || [];
      if (todays.length > 1) {
        const lbl = document.createElement('div');
        lbl.className = 'sp-label';
        lbl.innerHTML = (dates.length > 1 ? 'SELECT TIME' : `${formatShortDate(cur.date).toUpperCase()} — SELECT TIME`) + '<small>အချိန် ရွေးပါ</small>';
        const row = document.createElement('div');
        row.className = 'sp-row';
        todays.forEach(k => row.appendChild(pill({
          main: formatTimeLabel(splitSession(k).time) || 'Show',
          keys: [k], on: k === selectedSessionDate, dataSession: k,
          onClick: () => switchTo(k)
        })));
        wrap.appendChild(lbl); wrap.appendChild(row);
      }
      updateShowSummary();
    }

    rerenderPicker = render;
    pickerSwitchTo = switchTo;
    render();
  }

  // ==========================================================
  // LOAD SEATMAP
  // ==========================================================
  // Loads the base layout. Priority:
  //  1. event's named layout  → data/seatmap-<name>.json  (Seatmap column, e.g. "kreta")
  //  2. per-event file        → data/seatmap-<eventId>.json
  //  3. shared default        → data/seatmap.json
  function fetchBaseSeatmap() {
    const candidates = [];
    const named = currentEvent && currentEvent.seatmap
      ? String(currentEvent.seatmap).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')
      : '';
    if (named)   candidates.push(`data/seatmap-${named}.json`);
    candidates.push(`data/seatmap-${eventId}.json`);

    const tryNext = (i) => {
      if (i >= candidates.length) return fetch(SEATMAP_SOURCE).then(r => r.json());
      return fetch(candidates[i])
        .then(r => { if (!r.ok) throw new Error('miss'); return r.json(); })
        .catch(() => tryNext(i + 1));
    };
    return tryNext(0);
  }

  function loadSeatMap() {
    fetch(`${SEATMAP_WORKER}?eventId=${encodeURIComponent(eventId)}`)
      .then(res => res.json())
      .then(workerData => {
        if (workerData.useDefault) {
          return fetchBaseSeatmap().then(data => {
            seatmap = data;
            loadBookedSeats();
          });
        }
        return fetchBaseSeatmap().then(baseData => {
          seatmap = applySeatmapOverrides(baseData, workerData);
          loadBookedSeats();
        });
      })
      .catch(err => {
        console.error('Seatmap load failed, using default:', err);
        fetchBaseSeatmap()
          .then(data => { seatmap = data; loadBookedSeats(); })
          .catch(() => {
            seatGrid.innerHTML = '<tr><td colspan="100"><p style="color:#a0a0a8;">Unable to load seating layout.</p></td></tr>';
          });
      });
  }

  function applySeatmapOverrides(base, config) {
    const result = JSON.parse(JSON.stringify(base));
    if (config.zones && Object.keys(config.zones).length) {
      result.zones = config.zones;
    }
    if (config.overrides && Object.keys(config.overrides).length) {
      Object.keys(result.SEATPLAN).forEach(rowKey => {
        if (!/^[A-Z]{1,2}$/.test(rowKey.trim())) return;
        result.SEATPLAN[rowKey] = result.SEATPLAN[rowKey].map(cell => {
          if (!cell || cell === 'AISLE') return cell;
          if (typeof cell === 'object' && cell.type)  return cell;
          if (typeof cell === 'object' && cell.seat != null) {
            const code = `${rowKey.trim()}${cell.seat}`;
            const ov   = config.overrides[code];
            if (ov) return { ...cell, zone: ov.zone || cell.zone, state: ov.state || cell.state || 'AVAILABLE' };
          }
          return cell;
        });
      });
    }
    return result;
  }

  function getAllSeatCodesFromSeatmap() {
    const codes = new Set();
    const plan  = seatmap?.SEATPLAN;
    if (!plan) return codes;
    Object.keys(plan).forEach(rowKey => {
      if (!/^[A-Z]{1,2}$/.test(rowKey)) return;
      const layout = plan[rowKey];
      if (!Array.isArray(layout)) return;
      layout.forEach(cell => {
        if (cell === null || cell === undefined || cell === '' || cell === 'AISLE') return;
        if (typeof cell === 'object' && cell && cell.type) return;
        if (typeof cell === 'object' && cell && cell.seat != null) {
          const seatNum = String(cell.seat).trim();
          if (seatNum) codes.add(`${rowKey}${seatNum}`);
          return;
        }
        if (typeof cell === 'number') {
          codes.add(`${rowKey}${String(cell).trim()}`);
        }
      });
    });
    return codes;
  }

  function updateSeatCountsUI() {
    const allSeats   = getAllSeatCodesFromSeatmap();
    let bookedCount  = 0;
    bookedSeats.forEach(code => { if (allSeats.has(code)) bookedCount++; });
    const available  = Math.max(0, allSeats.size - bookedCount);
    const bookedEl    = document.getElementById('bookedCount');
    const availableEl = document.getElementById('availableCount');
    if (bookedEl)    bookedEl.textContent    = String(bookedCount);
    if (availableEl) availableEl.textContent = String(available);
  }


  // ==========================================================
  // LOAD BOOKED SEATS
  // ==========================================================
  function loadBookedSeats() {
    const dateParam = selectedSessionDate ? `&date=${encodeURIComponent(selectedSessionDate)}` : '';
    const url = `${WORKER_URL}?eventId=${encodeURIComponent(eventId)}${dateParam}&_=${Date.now()}`;
    return fetch(url, { cache: 'no-store' })
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data.bookedSeats)) {
          bookedSeats = new Set(data.bookedSeats);
        }
        updateSeatCountsUI();
        buildSeatMap();
        refreshShowAvailability();
      })
      .catch(err => {
        console.error('Failed to load booked seats:', err);
        updateSeatCountsUI();
        buildSeatMap();
      });
  }


  // ==========================================================
  // BUILD SEAT MAP
  // ==========================================================
  function buildSeatMap() {
    seatGrid.innerHTML = '';
    const sections = [];
    if (seatmap.SEATPLAN) sections.push({ name: ' ', rows: seatmap.SEATPLAN });

    sections.forEach((section, sectionIndex) => {
      if (sectionIndex > 0) {
        ['', ''].forEach(() => {
          const s = document.createElement('tr');
          s.innerHTML = '<td>&nbsp;</td>';
          seatGrid.appendChild(s);
        });
      }

      const headerRow      = document.createElement('tr');
      headerRow.align      = 'center';
      const headerCell     = document.createElement('td');
      headerCell.className = 'MovieClass';
      headerCell.colSpan   = 250;
      headerCell.textContent = section.name;
      headerRow.appendChild(headerCell);
      seatGrid.appendChild(headerRow);
      seatGrid.appendChild(document.createElement('tr'));

      const rowKeys    = Object.keys(section.rows);
      let rowLetters;
      if (seatmap.format === 'tiered') {
        // Tiered maps (e.g. Kreta Ayer): keep JSON insertion order, allow
        // multi-letter row keys (BB-NN), render all-null rows (SP1/SP2) as gaps.
        rowLetters = rowKeys.slice();
      } else {
        const letterRows = rowKeys.filter(k => /^[A-Z]$/.test(k)).sort((a, b) => a.localeCompare(b));
        const specialRows= rowKeys.filter(k => !/^[A-Z]$/.test(k));
        rowLetters = [];
        letterRows.forEach(r => {
          rowLetters.push(r);
          if (r === 'I' && specialRows.includes(' '))  rowLetters.push(' ');
          if (r === 'S' && specialRows.includes('  ')) rowLetters.push('  ');
        });
        specialRows.forEach(k => { if (!rowLetters.includes(k)) rowLetters.push(k); });
      }

      function isLayoutEmpty(layout) {
        if (!Array.isArray(layout) || layout.length === 0) return true;
        return layout.every(c => c === null || c === undefined || c === '' || c === 'AISLE');
      }

      rowLetters.forEach(rowLetter => {
        const layout = section.rows[rowLetter];

        if (isLayoutEmpty(layout)) {
          const spacer = document.createElement('tr');
          spacer.innerHTML = `<td colspan="250">&nbsp;</td>`;
          seatGrid.appendChild(spacer);
          return;
        }

        const tr    = document.createElement('tr');
        tr.align    = 'center';
        const lTd   = document.createElement('td');
        lTd.className   = 'row-label';
        lTd.textContent = rowLetter;
        tr.appendChild(lTd);

        layout.forEach(cell => {
          const td = document.createElement('td');

          if (cell === null || cell === undefined || cell === '') {
            td.innerHTML = '&nbsp;'; tr.appendChild(td); return;
          }
          if (cell === 'AISLE') {
            td.innerHTML = '&nbsp;'; td.style.width = '18px'; tr.appendChild(td); return;
          }
          if (typeof cell === 'object' && cell && cell.type) {
            const itd    = document.createElement('td');
            itd.className = 'seat-icon-cell';
            const label   = (cell.label || cell.type).toUpperCase();
            if (cell.type === 'TOILET') {
              itd.innerHTML = `<div class="seat-sign seat-sign--toilet" title="${cell.label||'Toilet'}"><span class="seat-sign__icon">🚻</span><span class="seat-sign__text">${label==='TOILET'?'WC':label}</span></div>`;
            } else if (cell.type === 'EXIT') {
              itd.innerHTML = `<div class="seat-sign seat-sign--exit" title="${cell.label||'Exit'}"><span class="seat-sign__icon">⛔</span><span class="seat-sign__text">${label}</span></div>`;
            } else {
              itd.innerHTML = `<div class="seat-sign" title="${label}"><span class="seat-sign__text">${label}</span></div>`;
            }
            tr.appendChild(itd); return;
          }

          let seatNum, zoneKey, isUnavailable = false;
          if (typeof cell === 'number' || typeof cell === 'string') {
            seatNum = String(cell); zoneKey = null;
          } else if (typeof cell === 'object' && cell && cell.seat != null) {
            seatNum       = String(cell.seat);
            zoneKey       = cell.zone || null;
            isUnavailable = String(cell.state || '').toUpperCase() === 'UNAVAILABLE';
          } else {
            td.innerHTML = '&nbsp;'; tr.appendChild(td); return;
          }

          const seatCode = `${rowLetter}${seatNum}`;
          const wrapper  = document.createElement('div');
          wrapper.className = 'squaredCheckBoxStyle' + (isUnavailable ? ' is-unavailable' : '');
          if (zoneKey) wrapper.dataset.zone = zoneKey;

          const cb    = document.createElement('input');
          cb.type     = 'checkbox';
          cb.name     = 'SelectSeatCheckBoxGroup';
          cb.value    = seatCode;
          cb.id       = seatCode;
          if (zoneKey) cb.dataset.zone = zoneKey;
          cb.disabled = isUnavailable || bookedSeats.has(seatCode);

          const lbl    = document.createElement('label');
          lbl.htmlFor  = seatCode;
          lbl.title    = isUnavailable ? 'Unavailable' : '';
          lbl.innerHTML = `<span class="seat-num">${seatNum}</span>`;

          wrapper.appendChild(cb);
          wrapper.appendChild(lbl);
          td.appendChild(wrapper);
          tr.appendChild(td);
        });

        seatGrid.appendChild(tr);
      });
    });

    attachCheckboxListeners();
    applyZoneColors();
  }


  function attachCheckboxListeners() {
    document.querySelectorAll('.squaredCheckBoxStyle input[type="checkbox"]').forEach(cb => {
      cb.addEventListener('change', updateSelectedSeats);
    });
  }

  function updateSelectedSeats() {
    const checked     = document.querySelectorAll('.squaredCheckBoxStyle input[type="checkbox"]:checked');
    selectedSeats     = new Set(Array.from(checked).map(cb => cb.value));
    const sorted      = Array.from(selectedSeats).sort();
    selectedSeatsInput.value = sorted.join(', ');

    selectedSeatsLabel.innerHTML = sorted.length === 0
      ? '<span style="color:#888;">No seats selected</span>'
      : sorted.map(s => `<span class="seat-tag">${s}</span>`).join('');

    const zones = seatmap.zones || {};
    let total   = 0;
    checked.forEach(cb => {
      const zk = cb.dataset.zone;
      if (zk && zones[zk] && typeof zones[zk].price === 'number') total += zones[zk].price;
    });
    const totalEl = document.getElementById('totalPriceLabel');
    if (totalEl) totalEl.textContent = `$${total}`;
  }


  // ==========================================================
  // FORM SUBMIT — POST to Cloudflare Worker
  // ==========================================================
  bookingForm.addEventListener('submit', e => {
    e.preventDefault();

    const name         = bookingForm.name.value.trim();
    const email        = bookingForm.email.value.trim();
    const emailConfirmEl = document.getElementById('emailConfirm');
    const emailConfirm = emailConfirmEl ? emailConfirmEl.value.trim() : '';
    const phone        = bookingForm.phone.value.trim();
    const seats        = selectedSeatsInput.value.trim();

    if (!seats) { setBookingStatus('Please select at least one seat.', 'error'); return; }
    if (!name || !email || !phone) { setBookingStatus('Please fill in all details.', 'error'); return; }
    if (!emailConfirm) { setBookingStatus('❌ Please confirm your email address.', 'error'); return; }
    if (email !== emailConfirm) { setBookingStatus('❌ Emails do not match. Please check and try again.', 'error'); return; }
    if (!/^[^\s@]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email)) { setBookingStatus('❌ Please enter a valid email address.', 'error'); return; }
    if (!eventIdInput.value) { setBookingStatus('Event not loaded yet. Please wait and try again.', 'error'); return; }

    submitBtn.disabled    = true;
    submitBtn.textContent = 'Submitting...';
    setBookingStatus('Submitting your booking… please wait.', 'info');

    const zones        = seatmap.zones || {};
    const checkedBoxes = document.querySelectorAll('.squaredCheckBoxStyle input[type="checkbox"]:checked');

    const seatDetails = Array.from(checkedBoxes).map(cb => {
      const zone  = cb.dataset.zone || null;
      const price = zone && zones[zone] && typeof zones[zone].price === 'number' ? zones[zone].price : 0;
      return { seat: cb.value, zone, price };
    });

    const totalPrice = seatDetails.reduce((sum, s) => sum + (s.price || 0), 0);

    const payload = {
      eventId:    eventIdInput.value,
      eventTitle: eventTitleHidden.value,
      eventDate:  eventDateInput.value,
      sessionDate: selectedSessionDate,
      venue:      eventVenueInput.value,
      seats:      seatDetails.map(s => s.seat).join(', '),
      seatDetails,
      totalPrice,
      name,
      email,
      phone
    };

    const formData = new FormData();
    formData.append('data', JSON.stringify(payload));

    fetch(WORKER_URL, { method: 'POST', body: formData })
      .then(res => res.json().catch(() => null))
      .then(data => {
        if (!data) {
          setBookingStatus('❌ Something went wrong. Please try again.', 'error');
          submitBtn.disabled    = false;
          submitBtn.textContent = idleSubmitLabel();
          return;
        }

        if (data.conflict) {
          const taken = (data.conflictSeats || []).join(', ');
          setBookingStatus(`❌ These seats were just booked: ${taken}. Please choose others.`, 'error');
          submitBtn.disabled    = false;
          submitBtn.textContent = idleSubmitLabel();
          selectedSeats.clear();
          selectedSeatsInput.value = '';
          bookingForm.reset();
          loadSeatMap();
          return;
        }

        if (data.success && data.paynow) {
          const ref     = data.bookingRef || '';
          const seatRef = data.paynowRef || seatDetails.map(s => s.seat).join('').replace(/[^A-Za-z0-9]/g, '');
          const refId   = 'paynow-ref-' + Date.now();
          const qrId    = 'paynow-qr-' + Date.now();
          const dlId    = 'paynow-dl-' + Date.now();
          const cdId    = 'paynow-cd-' + Date.now();
          const payAmount = data.amount || totalPrice.toFixed(2);
          const qrString  = data.paynowQR || '';
          // Payment window: 24 hours from now
          const expiryTime = Date.now() + 24 * 60 * 60 * 1000;

          setBookingStatus(
            `<div style="margin-bottom:10px;"><b>ဤစာကိုပြီးဆုံးအောင်အရင်ဖတ်ပေးပါ။ </b><br>` +
            `Booking လက်ခံရှိပါသည်။ Email စစ်ဆေးပါ။<br>` +
            (selectedSessionDate ? `<div style="text-align:center;margin:6px 0 12px;"><span style="display:inline-block;background:rgba(201,162,39,0.12);color:#c9a227;border:1px solid #c9a227;border-radius:6px;padding:5px 14px;font-size:0.85rem;font-weight:600;">&#128197; ${formatSessionLabel(selectedSessionDate)}</span></div>` : '') +
            `<div style="text-align:center;margin-bottom:12px;">` +
            `<div style="display:inline-block;position:relative;">` +
            `<div id="${qrId}" style="width:220px;height:220px;margin:0 auto;background:#fff;border-radius:8px;padding:10px;display:flex;align-items:center;justify-content:center;"></div>` +
            `<div style="margin-top:8px;font-size:0.72rem;color:#c9a227;letter-spacing:0.04em;text-align:center;">&#128247; iPhone: QR ပုံကို ဖိထားပြီး <b>Add to Photos</b> နှိပ်ပါ</div>` +
            `<div style="font-size:0.72rem;color:#aaa;text-align:center;">Android: QR ပုံကို ဖိထားပြီး Save Image နှိပ်ပါ</div>` +
            `</div>` +
            `</div>` +
            // Download QR button
            `<div style="text-align:center;margin-bottom:14px;">` +
            `<button id="${dlId}" style="display:inline-flex;align-items:center;gap:7px;padding:9px 18px;background:#1a1a1f;color:#c9a227;border:1px solid #c9a227;border-radius:7px;font-size:0.82rem;font-weight:600;cursor:pointer;">` +
            `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>` +
            `QR ပုံ Download လုပ်ရန်</button>` +
            `</div>` +
            // Countdown timer
            `<div id="${cdId}" style="text-align:center;margin-bottom:14px;font-size:0.82rem;color:#c9a227;background:rgba(201,162,39,0.08);border-radius:6px;padding:8px;"></div>` +
            `<div style="margin-bottom:10px;"><b>အပေါ်က Paynow QR ကို Scan ၍ Payment ပြုလုပ်ပေးပါ</b><br>` +
            `<b>Amount: SGD $${payAmount}</b> <span style="font-size:0.78rem;color:#1a7a3a;">(✓ ပမာဏ Lock ထားပြီးပါပြီ)</span></div>` +
            `<div style="font-size:0.82rem;margin-bottom:6px;"><b>အောက်ပါ Reference ကို Copy လုပ်ပြီး Payment Refrence တွင် ထည့်ပေးပါ။</b></div>` +
            `<div style="display:flex;align-items:center;gap:8px;background:#f0f0f0;border-radius:6px;padding:8px 12px;margin-bottom:12px;">` +
            `<span style="flex:1;font-family:monospace;font-size:0.85rem;color:#111;word-break:break-all;" id="${refId}">${seatRef}</span>` +
            `<button onclick="(function(){navigator.clipboard.writeText('${seatRef}').then(function(){var b=document.getElementById('copy-btn-${refId}');b.textContent='Copied!';b.style.color='#1a7a3a';setTimeout(function(){b.textContent='Copy';b.style.color='';},2000);})})()" ` +
            `id="copy-btn-${refId}" style="flex-shrink:0;padding:5px 12px;background:#c9a227;color:#000;border:none;border-radius:5px;font-size:0.78rem;font-weight:700;cursor:pointer;">Copy</button>` +
            `</div>` +
            `Payment Screenshot ကို <b>Email သို့ Reply</b> ပြန်ပို့ပေးပါ။<br>` +
            `<span style="font-size:0.85rem;color:#888;">၂၄ နာရီအတွင်း E-ticket ပို့မည်။</span>`,
            'success',
            'Pay via PayNow'
          );

          // Render the dynamic PayNow QR from the string
          renderPayNowQR(qrId, qrString);

          // Wire up download button
          setupQRDownload(dlId, qrId, seatRef);

          // Start countdown timer
          startPaymentCountdown(cdId, expiryTime);

          selectedSeats.clear();
          selectedSeatsInput.value = '';
          selectedSeatsLabel.innerHTML = '<span style="color:#888;">No seats selected</span>';
          document.getElementById('totalPriceLabel').textContent = '$0';
          bookingForm.reset();
          submitBtn.disabled    = false;
          submitBtn.textContent = idleSubmitLabel();
          loadSeatMap();
          return;
        }

        setBookingStatus(data.error || '❌ Booking failed. Please try again.', 'error');
        submitBtn.disabled    = false;
        submitBtn.textContent = idleSubmitLabel();
      })
      .catch(err => {
        console.error('Booking error:', err);
        setBookingStatus('Network error. Please try again.', 'error');
        submitBtn.disabled    = false;
        submitBtn.textContent = idleSubmitLabel();
      });
  });

  function applyZoneColors() {
    const zones = seatmap.zones || {};
    document.querySelectorAll('.squaredCheckBoxStyle[data-zone]').forEach(el => {
      const z = zones[el.dataset.zone];
      if (z?.color) el.style.setProperty('--zone-color', z.color);
    });
    buildLegend(zones);
  }

  function buildLegend(zones) {
    const legend = document.querySelector('.legend');
    if (!legend) return;
    const zoneEntries = Object.entries(zones);
    if (!zoneEntries.length) return;

    let html = zoneEntries.map(([key, z]) => {
      const price = z.price != null ? ` - ${z.price} SGD` : '';
      const label = key.charAt(0) + key.slice(1).toLowerCase();
      return `<span class="legend-item">
        <span class="legend-box" style="background-color:${z.color};border-color:${z.color};"></span>
        ${label}${price}
      </span>`;
    }).join('');

    html += `<span class="legend-item">
      <span class="legend-box legend-booked"></span> Booked
    </span>
    <span class="legend-item">
      <span class="legend-box legend-unavailable"></span> Unavailable
    </span>`;

    legend.innerHTML = html;
  }

});