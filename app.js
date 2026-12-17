(() => {
  'use strict';

  /* ================================================================ config */

  const API_URL = window.ENVIDAS_API || '';
  // Cloudflare Worker ที่แคชคำตอบของ Apps Script ไว้ (ตอบใน ~0.2 วินาที) ใช้เป็นทางหลัก
  // ถ้า Worker มีปัญหา ถอยกลับไปเรียก Apps Script ตรง ๆ
  const CACHE_API = (window.ENVIDAS_CACHE_API || '').replace(/\/+$/, '');
  const params = new URLSearchParams(location.search);
  const MOCK = params.has('mock'); // ?mock=1 ใช้ไฟล์ dev/sample-*.json แทน API (ไว้พัฒนาบนเครื่อง)
  const REFRESH_MS = 60_000;

  const CH = {
    'PM2.5': { th: 'ฝุ่น PM2.5', dp: 1 },
    PM10: { th: 'ฝุ่น PM10', dp: 1 },
    SO2: { th: 'ซัลเฟอร์ไดออกไซด์', short: 'SO₂', dp: 1 },
    NO2: { th: 'ไนโตรเจนไดออกไซด์', short: 'NO₂', dp: 1 },
    CO: { th: 'คาร์บอนมอนอกไซด์', short: 'CO', dp: 2 },
    O3: { th: 'โอโซน', short: 'O₃', dp: 1 },
    VOC: { th: 'สารอินทรีย์ระเหยง่าย', short: 'VOC', dp: 3 },
    WS: { th: 'ความเร็วลม', dp: 1 },
    WD: { th: 'ทิศทางลม', dp: 0 },
    TEMP: { th: 'อุณหภูมิ', dp: 1 },
    RH: { th: 'ความชื้นสัมพัทธ์', dp: 0 },
    // เครื่องวัดส่งมาเป็น hPa แสดงผลเป็น mmHg (1 hPa = 0.750062 mmHg)
    BP: { th: 'ความกดอากาศ', dp: 1, unit: 'mmHg', factor: 0.750062 },
  };
  const TILE_ORDER = ['PM2.5', 'PM10', 'O3', 'NO2', 'SO2', 'CO', 'VOC', 'TEMP', 'RH', 'WS', 'WD', 'BP'];
  const GAS = ['SO2', 'NO2', 'O3', 'CO', 'VOC'];
  const ZERO_BASED = new Set(['PM2.5', 'PM10', 'SO2', 'NO2', 'CO', 'O3', 'VOC', 'WS']);

  // ค่ามาตรฐานในบรรยากาศทั่วไป เฉลี่ย 24 ชม. (ประกาศคณะกรรมการสิ่งแวดล้อมแห่งชาติ)
  const STANDARD_24H = { 'PM2.5': 37.5, PM10: 120 };

  /* ------------------------------------------------------------------ AQI */
  // ยึดตาม https://pm2_5.nrct.go.th/definition ตาราง "เกณฑ์ของดัชนีคุณภาพอากาศตาม
  // มาตรฐานของประเทศไทย (TH AQI)" ทั้งช่วงค่า ชื่อระดับ คำแนะนำ และสี (สีดึงจากไอคอน
  // สัญลักษณ์ในเว็บ) ระดับบนสุดเว็บเขียน "200 ขึ้นไป" ไม่มีสูตรต่อ จึงแสดงเป็น ">200"
  const AQI_BANDS = [
    { max: 25, label: 'คุณภาพอากาศดีมาก', color: '#05a7de',
      general: 'คุณภาพอากาศดีมาก เหมาะสำหรับกิจกรรมกลางแจ้งและการท่องเที่ยว' },
    { max: 50, label: 'คุณภาพอากาศดี', color: '#00af4f',
      general: 'คุณภาพอากาศดี สามารถทำกิจกรรมกลางแจ้งและท่องเที่ยวได้ตามปกติ' },
    { max: 100, label: 'คุณภาพอากาศปานกลาง', color: '#ffe600',
      general: 'สามารถทำกิจกรรมกลางแจ้งได้ตามปกติ',
      risk: 'หากมีอาการเบื้องต้น เช่น ไอ หายใจลำบาก ระคายเคืองตา ควรลดระยะเวลาการทำกิจกรรมกลางแจ้ง' },
    { max: 200, label: 'คุณภาพอากาศมีผลกระทบต่อสุขภาพ', color: '#f79838',
      general: 'ควรเฝ้าระวังสุขภาพ ถ้ามีอาการเบื้องต้น เช่น ไอ หายใจลำบาก ระคายเคืองตา ควรลดระยะเวลาการทำกิจกรรมกลางแจ้ง หรือใช้อุปกรณ์ป้องกันตนเองหากมีความจำเป็น',
      risk: 'ควรลดระยะเวลาการทำกิจกรรมกลางแจ้ง หรือใช้อุปกรณ์ป้องกันตนเองหากมีความจำเป็น ถ้ามีอาการทางสุขภาพ เช่น ไอ หายใจลำบาก ตาอักเสบ แน่นหน้าอก ปวดศีรษะ หัวใจเต้นไม่เป็นปกติ คลื่นไส้ อ่อนเพลีย ควรพบแพทย์' },
    { max: Infinity, label: 'คุณภาพอากาศมีผลกระทบต่อสุขภาพมาก', color: '#ec2224',
      general: 'ประชาชนทุกคนควรหลีกเลี่ยงกิจกรรมกลางแจ้ง หลีกเลี่ยงพื้นที่ที่มีมลพิษทางอากาศสูง หรือใช้อุปกรณ์ป้องกันตนเองหากมีความจำเป็น หากมีอาการทางสุขภาพควรพบแพทย์' },
  ];
  const AQI_INDEX = [[0, 25], [26, 50], [51, 100], [101, 200]];
  // แถวรายชั่วโมงล่าสุดช้าได้ไม่เกินนี้ (รอชั่วโมงปิด + รอบซิงก์ + แคช) เกินกว่านี้ถือว่าไม่มีข้อมูลปัจจุบัน
  const AQI_MAX_LAG_MS = 3 * 3_600_000;
  const AQI_RULES = {
    'PM2.5': { hours: 24, minHours: 12, bp: [[0, 15.0], [15.1, 25.0], [25.1, 37.5], [37.6, 75.0]], label: 'PM2.5 เฉลี่ย 24 ชม.' },
    PM10: { hours: 24, minHours: 12, bp: [[0, 50], [51, 80], [81, 120], [121, 180]], label: 'PM10 เฉลี่ย 24 ชม.' },
    O3: { hours: 8, minHours: 6, bp: [[0, 35], [36, 50], [51, 70], [71, 120]], label: 'O₃ เฉลี่ย 8 ชม.' },
    CO: { hours: 8, minHours: 6, bp: [[0, 4.4], [4.5, 6.4], [6.5, 9], [9.1, 30]], label: 'CO เฉลี่ย 8 ชม.' },
    NO2: { hours: 1, minHours: 1, bp: [[0, 60], [61, 106], [107, 170], [171, 340]], label: 'NO₂ เฉลี่ย 1 ชม.' },
    SO2: { hours: 1, minHours: 1, bp: [[0, 100], [101, 200], [201, 300], [301, 400]], label: 'SO₂ เฉลี่ย 1 ชม.' },
  };

  /* ============================================================== helpers */

  const $ = (id) => document.getElementById(id);
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const isDark = () => css('color-scheme') === 'dark';

  function unitText(u) {
    return String(u || '')
      .replace(/^ug\/m3$/i, 'µg/m³')
      .replace(/^DegC$/i, '°C')
      .replace(/^Deg$/i, '°');
  }

  /** แปลงค่าตามหน่วยที่ใช้แสดง (เช่น hPa -> mmHg) */
  function conv(name, v) {
    const m = CH[name];
    if (v === null || v === undefined || !m || !m.factor) return v;
    return v * m.factor;
  }
  const unitFor = (name, rawUnit) => (CH[name] && CH[name].unit) || unitText(rawUnit);

  function fmt(v, dp) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '–';
    return Number(v).toLocaleString('th-TH', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }

  const COMPASS = ['เหนือ', 'ตะวันออกเฉียงเหนือ', 'ตะวันออก', 'ตะวันออกเฉียงใต้', 'ใต้', 'ตะวันตกเฉียงใต้', 'ตะวันตก', 'ตะวันตกเฉียงเหนือ'];
  const COMPASS_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const compassIndex = (deg) => Math.round(((deg % 360) + 360) % 360 / 45) % 8;

  // เครื่องวัดให้ทิศที่ลม "พัดมาจาก" แต่ลูกศรชี้ไปทางที่ลมพัดไป จึงหมุนเพิ่ม 180° (ด้านบน = ทิศเหนือ)
  function windArrow(deg) {
    const ok = Number.isFinite(deg);
    return `<svg class="wind-arrow" viewBox="0 0 64 64" aria-hidden="true">
      <circle class="wind-ring" cx="32" cy="36" r="26"/>
      <text class="wind-n" x="32" y="8" text-anchor="middle">N</text>
      ${ok ? `<path class="wind-needle" d="M32 15 L43 34 H35.5 V57 H28.5 V34 H21 Z" transform="rotate(${(deg + 180) % 360} 32 36)"/>` : ''}
    </svg>`;
  }

  function ago(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return `${s} วินาที`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m} นาที`;
    const h = Math.round(m / 60);
    if (h < 48) return `${h} ชั่วโมง`;
    return `${Math.round(h / 24)} วัน`;
  }

  const thaiDateTime = (t) =>
    new Date(t).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  const ICON_WARN =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#fab219" d="M12 2 1 21h22z"/><path d="M12 9v5M12 17.5v.01" stroke="#0b0b0b" stroke-width="2.2" stroke-linecap="round"/></svg>';

  /* ================================================================ state */

  const state = { days: 7, data: null, charts: {}, map: null, marker: null, ring: null, windArrow: null, timer: null, loading: false, failures: 0, retryTimer: null };

  /* ------------------------------------------------------------ snapshot */
  // เก็บข้อมูลชุดล่าสุดที่โหลดสำเร็จไว้ในเบราว์เซอร์ของผู้ชม เปิดหน้าครั้งต่อไป
  // จะเห็นข้อมูลทันทีระหว่างรอ API และยังดูได้ถ้า API ล่ม (เวลาอัปเดตบอกความเก่าตามจริง)
  const snapKey = (days) => `envidas.snapshot.${days}`;
  function saveSnapshot(days, data) {
    try { localStorage.setItem(snapKey(days), JSON.stringify(data)); } catch (e) { /* storage เต็มหรือถูกปิด ไม่เป็นไร */ }
  }
  function loadSnapshot(days) {
    try {
      const raw = localStorage.getItem(snapKey(days));
      const d = raw ? JSON.parse(raw) : null;
      return d && d.status === 'ok' && d.live ? d : null;
    } catch (e) { return null; }
  }

  function setNotice(text) {
    const box = $('noticeBox');
    box.textContent = text || '';
    box.hidden = !text;
  }

  /* ================================================================ fetch */

  /**
   * วิธีหลัก: fetch แบบไม่แนบ cookie (credentials: 'omit')
   * Apps Script ส่ง Access-Control-Allow-Origin: * จึงเรียกข้ามโดเมนได้ตรง ๆ
   * ต่างจาก <script> (JSONP) ที่เบราว์เซอร์แนบ cookie ของ Google ไปด้วย ถ้าผู้ชม
   * ล็อกอิน Google ไว้ (โดยเฉพาะหลายบัญชีบนมือถือ) Apps Script อาจตอบเป็นหน้า HTML
   * แทนข้อมูล ทำให้หน้าเว็บขึ้นแต่ไม่มีข้อมูล (เจอจริงบนมือถือ 17/09/2026)
   */
  async function fetchApi(query, outerSignal, timeoutMs = 25_000) {
    const url = new URL(API_URL);
    Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
    url.searchParams.set('_', `${Date.now()}${Math.random().toString(36).slice(2, 6)}`);
    return fetchJsonUrl(url.toString(), outerSignal, timeoutMs);
  }

  /** ทางหลัก: อ่านจาก Cloudflare Worker ลอง 2 ครั้ง ครั้งละไม่เกิน 10 วินาที */
  async function fetchWorker(days) {
    let last;
    for (let i = 0; i < 2; i++) {
      try {
        const d = await fetchJsonUrl(`${CACHE_API}/api?days=${days}`, undefined, 10_000);
        if (d && d.status === 'ok') return d;
        throw new Error((d && d.message) || 'Worker ตอบกลับผิดรูปแบบ');
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  async function fetchJsonUrl(href, outerSignal, timeoutMs) {
    const url = { toString: () => href };
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    if (outerSignal && ctrl) outerSignal.addEventListener('abort', () => ctrl.abort(), { once: true });
    const timer = setTimeout(() => ctrl && ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url.toString(), {
        method: 'GET',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'follow',
        signal: ctrl ? ctrl.signal : undefined,
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const text = await r.text();
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error('ได้หน้าเว็บแทนข้อมูล');
      }
    } catch (err) {
      throw new Error(err && err.name === 'AbortError' ? 'หมดเวลารอ' : (err && err.message) || String(err));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * ยิงคำขอแบบสำรองซ้อน (hedged request)
   *
   * วัดจริง 17/09/2026: Web App ของ Apps Script ตอบครึ่งหนึ่งภายใน 7 วินาที แต่บางครั้ง
   * นาน 30+ วินาที หรือตอบ 404 เป็นหน้า HTML ราว 15% ทั้งที่โค้ดในสคริปต์ใช้แค่ ~1 วินาที
   * ความช้าอยู่ที่ชั้นของ Google เอง และคำขอใหม่มักผ่านทันที
   * จึงยิงคำขอแรก ถ้า 5 วินาทียังไม่ตอบให้ยิงสำรองเพิ่ม (สูงสุด 3 คำขอ) ถ้าพลาดยิงใหม่ทันที
   * ใช้ผลของคำขอที่ตอบถูกก่อน แล้วยกเลิกที่เหลือ ฝั่งเซิร์ฟเวอร์มีแคชจึงแทบไม่เพิ่มภาระ
   */
  function fetchHedged(query) {
    const MAX = 3;
    const HEDGE_MS = [0, 5_000, 12_000];
    const master = typeof AbortController === 'function' ? new AbortController() : null;
    return new Promise((resolve, reject) => {
      let started = 0;
      let failed = 0;
      let settled = false;
      const errors = [];
      const timers = [];
      const launch = () => {
        if (settled || started >= MAX) return;
        started += 1;
        fetchApi(query, master && master.signal)
          .then((data) => {
            if (settled) return;
            if (!data || data.status !== 'ok') throw new Error((data && data.message) || 'API ตอบกลับผิดรูปแบบ');
            settled = true;
            timers.forEach(clearTimeout);
            if (master) master.abort();
            resolve(data);
          })
          .catch((err) => {
            if (settled) return;
            failed += 1;
            errors.push(err.message);
            if (failed >= MAX) {
              settled = true;
              timers.forEach(clearTimeout);
              reject(new Error(errors.join(' / ')));
            } else {
              launch(); // พลาดแล้วยิงใหม่ทันที ไม่ต้องรอรอบสำรอง
            }
          });
      };
      HEDGE_MS.forEach((ms) => timers.push(setTimeout(launch, ms)));
    });
  }

  function fetchJsonp(query) {
    return new Promise((resolve, reject) => {
      const cb = `envidas_${Date.now()}_${Math.random().toString(36).slice(2)}`;
      const url = new URL(API_URL);
      Object.entries(query).forEach(([k, v]) => url.searchParams.set(k, v));
      url.searchParams.set('callback', cb);
      url.searchParams.set('_', String(Date.now()));

      const script = document.createElement('script');
      const timer = setTimeout(() => done(new Error('เซิร์ฟเวอร์ตอบช้าเกินไป')), 20_000);
      function done(err, payload) {
        clearTimeout(timer);
        delete window[cb];
        script.remove();
        err ? reject(err) : resolve(payload);
      }
      window[cb] = (payload) => done(null, payload);
      script.onerror = () => done(new Error('เชื่อมต่อ API ไม่ได้'));
      script.src = url.toString();
      document.body.appendChild(script);
    });
  }

  async function load() {
    if (state.loading) return;
    state.loading = true;
    $('refreshBtn').classList.add('is-spinning');
    try {
      let data;
      if (MOCK) {
        const r = await fetch(`./dev/sample-${state.days}.json`, { cache: 'no-store' });
        data = await r.json();
      } else {
        if (!API_URL) throw new Error('ยังไม่ได้ตั้งค่า URL ของ API ใน index.html (window.ENVIDAS_API)');
        const query = { dashboard: '1', days: state.days, resolution: 'auto' };
        let e0 = null;
        if (CACHE_API) {
          try {
            data = await fetchWorker(state.days);
          } catch (err) {
            e0 = err;
          }
        }
        if (!data) {
          try {
            data = await fetchHedged(query);
          } catch (e1) {
            // สำรองสุดท้าย: JSONP (เผื่อเบราว์เซอร์/เครือข่ายบางแห่งบล็อก fetch ข้ามโดเมน)
            try {
              data = await fetchJsonp(query);
            } catch (e2) {
              throw new Error(`${e0 ? `cache: ${e0.message} / ` : ''}fetch: ${e1.message} / script: ${e2.message}`);
            }
          }
        }
      }
      if (!data || data.status !== 'ok') throw new Error((data && data.message) || 'API ตอบกลับผิดรูปแบบ');
      if (data.days && Number(data.days) !== state.days) return; // ผู้ใช้เปลี่ยนช่วงเวลาไปแล้ว
      state.data = data;
      state.lastLoadAt = Date.now();
      state.failures = 0;
      clearTimeout(state.retryTimer);
      $('errorBox').hidden = true;
      setNotice(data.stale ? 'Google Sheets ขัดข้องชั่วคราว กำลังแสดงข้อมูลสำรองชุดล่าสุด' : '');
      if (!data.stale) saveSnapshot(state.days, data);
      render();
    } catch (err) {
      state.failures += 1;
      const snap = !state.data ? loadSnapshot(state.days) : null;
      if (snap) {
        state.data = snap;
        render();
      }
      if (state.data) {
        $('errorBox').hidden = true;
        setNotice(`ยังเชื่อมต่อข้อมูลล่าสุดไม่ได้ กำลังแสดงข้อมูลที่โหลดไว้ครั้งก่อน และจะลองใหม่อัตโนมัติ (${err.message})`);
      } else {
        const box = $('errorBox');
        box.textContent = `โหลดข้อมูลไม่สำเร็จ: ${err.message} · จะลองใหม่อัตโนมัติ`;
        box.hidden = false;
        setFreshness('down', 'โหลดไม่สำเร็จ');
      }
      // ลองใหม่เร็วขึ้นหลังพลาด 15 วิ -> 30 -> 60 วิ ไม่ต้องรอรอบปกติ
      clearTimeout(state.retryTimer);
      const wait = Math.min(15_000 * 2 ** (state.failures - 1), REFRESH_MS);
      state.retryTimer = setTimeout(() => document.visibilityState === 'visible' && load(), wait);
    } finally {
      state.loading = false;
      $('refreshBtn').classList.remove('is-spinning');
    }
  }

  /* =============================================================== render */

  function render() {
    const d = state.data;
    renderHeader(d);
    renderFreshness();
    renderAqi(d);
    renderMap(d);
    renderTiles(d);
    renderCharts(d);
    renderTable(d);
  }

  /**
   * ชื่อจุดจอดจากช่อง location_label ในชีต Settings
   * ข้อความ "พิกัดที่ยืนยันด้วยมือ ..." เป็นค่าตั้งต้นที่ระบบเติมให้ตอนสร้างชีต ไม่ใช่ชื่อสถานที่
   * จึงไม่แสดง (dashboard ไม่บอกที่มาของพิกัด)
   */
  function placeLabel(loc) {
    const s = String((loc && loc.label) || '').trim();
    return /ยืนยันด้วยมือ|กรอกเอง|^manual$/i.test(s) ? '' : s;
  }

  const addressText = (loc) => (loc && loc.address && loc.address.text) || '';

  function renderHeader(d) {
    // ชื่อจุดที่กรอกเองมาก่อน แล้วต่อด้วยที่อยู่ระดับตำบลที่ได้จากพิกัด
    const place = [placeLabel(d.location), addressText(d.location)].filter(Boolean).join(' · ');
    $('placeLine').textContent = place ? `จอดอยู่ที่ ${place}` : '';
    $('updatedAt').textContent = d.live.updatedAt ? `อัปเดต ${thaiDateTime(d.live.updatedAtMs)} น.` : '';
  }

  function setFreshness(kind, text) {
    const el = $('freshness');
    el.className = `freshness is-${kind}`;
    $('freshnessText').textContent = text;
  }

  function renderFreshness() {
    const d = state.data;
    if (!d || !d.live.updatedAtMs) return setFreshness('loading', 'ไม่ทราบเวลา');
    const age = Date.now() - d.live.updatedAtMs;
    if (age < 3 * 60_000) setFreshness('live', `สด · ${ago(age)}ที่แล้ว`);
    else if (age < 15 * 60_000) setFreshness('late', `ล่าช้า ${ago(age)}`);
    else setFreshness('down', `ขาดการติดต่อ ${ago(age)}`);
  }

  /* ------------------------------------------------------------------ AQI */

  function mean(arr) {
    const xs = arr.filter((x) => x !== null && Number.isFinite(x));
    return xs.length ? { avg: xs.reduce((a, b) => a + b, 0) / xs.length, n: xs.length } : { avg: null, n: 0 };
  }

  /** สมการเส้นตรงตามเว็บ: I = (Ij − Ii)/(Xj − Xi) × (X − Xi) + Ii  เกินช่วงบนสุด = >200 */
  function subIndex(x, bp) {
    for (let i = 0; i < bp.length; i++) {
      const [lo, hi] = bp[i];
      // ช่องว่างระหว่างช่วง (เช่น 15.0 กับ 15.1) ปัดเข้าช่วงที่ต่ำกว่า
      if (x <= hi || (i + 1 < bp.length && x < bp[i + 1][0])) {
        const [ilo, ihi] = AQI_INDEX[i];
        return Math.round(((ihi - ilo) / (hi - lo)) * (Math.min(Math.max(x, lo), hi) - lo) + ilo);
      }
    }
    return Infinity;
  }

  /**
   * ตัดเฉพาะแถวในช่วง N ชั่วโมงล่าสุดตามเวลาจริง
   * ห้ามนับจากจำนวนแถว: API ส่งแถวล่าสุดมาตามจำนวน ถ้าสถานีหยุดไปนาน
   * แถวเก่าหลายเดือนจะถูกนับเป็น "24 ชม. ล่าสุด" (เจอจริง 15/12/2026)
   */
  function lastHours(recent, col, hours, now) {
    const t = recent.t || [];
    const end = t.length ? t[t.length - 1] : null;
    if (end === null || now - end > AQI_MAX_LAG_MS) return [];
    return col.filter((_, i) => t[i] > end - hours * 3_600_000 && t[i] <= end);
  }

  function computeAqi(recent, now) {
    const parts = [];
    Object.entries(AQI_RULES).forEach(([name, rule]) => {
      const col = recent[name];
      if (!col) return;
      const { avg, n } = mean(lastHours(recent, col, rule.hours, now));
      if (avg === null || n < rule.minHours) return;
      parts.push({ name, rule, avg, n, index: subIndex(avg, rule.bp) });
    });
    if (!parts.length) return null;
    parts.sort((a, b) => b.index - a.index);
    return { top: parts[0], parts };
  }

  function renderAqi(d) {
    const aqi = computeAqi(d.recent || {}, MOCK ? d.live.updatedAtMs : Date.now());
    const items = document.querySelectorAll('.aqi-scale li');
    items.forEach((li) => li.classList.remove('is-current'));

    if (!aqi) {
      $('aqiValue').textContent = '–';
      $('aqiLabel').textContent = 'ข้อมูลไม่พอ';
      $('aqiSwatch').style.background = '';
      $('aqiAdvice').textContent = 'ต้องมีข้อมูลรายชั่วโมงอย่างน้อย 12 ชั่วโมงในรอบ 24 ชั่วโมงล่าสุด';
      $('aqiNote').textContent = '';
      return;
    }
    const { top } = aqi;
    const bandIdx = AQI_BANDS.findIndex((b) => top.index <= b.max);
    const band = AQI_BANDS[bandIdx];
    $('aqiValue').textContent = top.index > 200 ? '>200' : String(top.index);
    $('aqiLabel').textContent = band.label;
    $('aqiSwatch').style.background = band.color;
    $('aqiAdvice').innerHTML = band.risk
      ? `<b>ประชาชนทั่วไป</b> ${escapeHtml(band.general)}<br><b>กลุ่มเสี่ยง</b> ${escapeHtml(band.risk)}`
      : escapeHtml(band.general);
    items[bandIdx] && items[bandIdx].classList.add('is-current');

    const unit = top.name.startsWith('PM') ? 'µg/m³' : top.name === 'CO' ? 'ppm' : 'ppb';
    $('aqiNote').textContent =
      `ค่าหลักคือ ${top.rule.label} = ${fmt(top.avg, top.name === 'CO' ? 2 : 1)} ${unit}` +
      (top.rule.hours > 1 ? ` (มีข้อมูล ${top.n}/${top.rule.hours} ชม.)` : '');
  }

  /* ------------------------------------------------------------------ map */

  function renderMap(d) {
    const loc = d.location;
    if (!loc || !window.L) {
      $('locLabel').textContent = 'ไม่ทราบตำแหน่ง';
      $('locCoords').textContent = '';
      $('gmapsLink').hidden = true;
      $('locWind').hidden = true;
      return;
    }
    const custom = placeLabel(loc);
    const address = addressText(loc);
    const label = custom || address;
    $('locLabel').textContent = label || 'ตำแหน่งรถ';
    $('locCoords').textContent = [custom && address ? address : '', `${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}`]
      .filter(Boolean).join(' · ');
    const gm = $('gmapsLink');
    gm.hidden = false;
    gm.href = `https://www.google.com/maps?q=${loc.lat},${loc.lon}`;

    // OpenStreetMap ใช้ได้ฟรีไม่ต้องมี API key (CARTO เดิมขึ้นลายน้ำ "API KEY REQUIRED")
    // โหมดมืดใช้ CSS กลับสีพื้นแผนที่แทน เพราะ OSM ไม่มีแบบมืด
    const tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    $('map').classList.toggle('is-dark', isDark());

    if (!state.map) {
      // บนมือถือปิดการลากด้วยนิ้วเดียว ไม่งั้นนิ้วที่ปัดเลื่อนหน้าจะไปลากแผนที่แทน
      // ยังซูมได้ด้วยสองนิ้วหรือปุ่ม +/−
      state.map = L.map('map', {
        scrollWheelZoom: false,
        dragging: !L.Browser.mobile,
        touchZoom: true,
        attributionControl: true,
      }).setView([loc.lat, loc.lon], 14);
      state.tiles = L.tileLayer(tileUrl, {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
      }).addTo(state.map);
    } else {
      state.tiles.setUrl(tileUrl);
    }

    const accent = css('--accent');
    const surface = css('--surface');
    if (state.ring) state.ring.remove();
    if (state.marker) state.marker.remove();
    if (state.windArrow) state.windArrow.remove();
    state.windArrow = mapWindArrow(d, loc);
    if (state.windArrow) state.windArrow.addTo(state.map);
    const wind = windSummary(d);
    $('locWind').hidden = !wind;
    $('locWind').textContent = wind ? `${state.windArrow ? 'ลูกศรบนแผนที่: ' : ''}${wind} (เฉลี่ย 10 นาที)` : '';
    if (loc.accuracy && loc.accuracy > 15) {
      state.ring = L.circle([loc.lat, loc.lon], { radius: loc.accuracy, color: accent, weight: 1, fillOpacity: 0.08 }).addTo(state.map);
    }
    state.marker = L.circleMarker([loc.lat, loc.lon], {
      radius: 9,
      color: surface,
      weight: 3,
      fillColor: accent,
      fillOpacity: 1,
    })
      .addTo(state.map)
      .bindTooltip([label || 'ตำแหน่งรถ', windSummary(d)].filter(Boolean).map(escapeHtml).join('<br>'), { direction: 'top', offset: [0, -8] });

    if (!state.mapCentered || state.lastLoc !== `${loc.lat},${loc.lon}`) {
      state.map.setView([loc.lat, loc.lon], state.map.getZoom());
      state.mapCentered = true;
      state.lastLoc = `${loc.lat},${loc.lon}`;
    }
    setTimeout(() => state.map.invalidateSize(), 50);
  }

  /**
   * ลูกศรลมที่หมุดรถ: หางอยู่ที่จุดรถ ชี้ไปทางที่ลมพัดไป (WD คือทิศที่ลมพัดมา จึง +180°)
   * ยาวตามความเร็วลม 56–96 px วาดเป็นสัญลักษณ์ลม (เส้นกลางเป็นลูกศร) คงที่ทุกระดับซูม ใช้ค่าเฉลี่ย 10 นาที ให้ทันลมตอนนี้ (ค่า 1 ชม. ลมเบามักต่ำกว่า 0.5 ทั้งที่ลมยังพัด)
   * วาดใน pane ของตัวเองใต้ overlayPane เพื่อให้จุดรถอยู่บนลูกศร และไม่บังการคลิก
   * ไม่มีข้อมูลทิศลมจะไม่แสดงลูกศร ลมสงบยังแสดงลูกศรสั้นสุด
   */
  function mapWindArrow(d, loc) {
    const ch = (name) => d.live && d.live.channels && d.live.channels.find((c) => c.name === name);
    const wdCh = ch('WD');
    const wsCh = ch('WS');
    const wd = mapWindValue(wdCh, 'WD');
    const ws = mapWindValue(wsCh, 'WS');
    if (!Number.isFinite(wd)) return null;

    if (!state.map.getPane('windPane')) {
      const pane = state.map.createPane('windPane');
      pane.style.zIndex = '350'; // อยู่เหนือแผนที่ (200) แต่ใต้หมุดรถใน overlayPane (400)
      pane.style.pointerEvents = 'none';
    }
    const len = Number.isFinite(ws) ? Math.round(56 + (Math.min(Math.max(ws, 0.5), 6) - 0.5) / 5.5 * 40) : 70;
    const to = (wd + 180) % 360;
    const r = 6; // รัศมีปลายม้วน
    const half = len + 2 * r + 6;
    const size = half * 2;
    const c = half;
    // สัญลักษณ์ลม วาดชี้ขึ้นจากจุดรถ แล้วหมุนรอบกึ่งกลาง (= จุดรถ)
    // เส้นกลางเป็นลูกศร เส้นสองข้างมีขีดสั้นที่ต้นลมและม้วนปลายออกด้านนอก
    const start = c - 14; // เริ่มพ้นหมุดรถ
    const tip = c - len;
    const side = (dx, k) => {
      const x = c + dx;
      const y1 = c - len * k;
      const out = dx < 0 ? -1 : 1;
      return `M${x} ${start} V${start - 4} M${x} ${start - 10} V${y1} ` +
        `a${r} ${r} 0 0 ${out > 0 ? 1 : 0} ${out * 2 * r} 0 v3`;
    };
    const lines = [
      `M${c} ${start} V${tip} M${c - 7} ${tip + 7} L${c} ${tip} L${c + 7} ${tip + 7}`,
      side(-11, 0.62),
      side(11, 0.42),
    ];
    const stale = Boolean((wdCh && wdCh.problem) || (wsCh && wsCh.problem));
    const strokes = (cls) => lines.map((d) => `<path class="${cls}" d="${d}"/>`).join('');
    const html = `<svg class="map-wind${stale ? ' is-stale' : ''}" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true">
        <g transform="rotate(${to.toFixed(1)} ${c} ${c})">${strokes('wind-halo')}${strokes('wind-line')}</g>
      </svg>`;
    return L.marker([loc.lat, loc.lon], {
      pane: 'windPane',
      interactive: false,
      keyboard: false,
      icon: L.divIcon({ className: 'map-wind-icon', html, iconSize: [size, size], iconAnchor: [half, half] }),
    });
  }

  // ค่าลมสำหรับแผนที่: เฉลี่ย 10 นาที ถ้าไม่มีใช้ 1 ชม.
  function mapWindValue(c, name) {
    if (!c) return NaN;
    const v = Number.isFinite(c.values['10 นาที']) ? c.values['10 นาที'] : c.values['1 ชม.'];
    return Number.isFinite(v) ? conv(name, v) : NaN;
  }

  function windSummary(d) {
    const ch = (name) => d.live && d.live.channels && d.live.channels.find((c) => c.name === name);
    const wd = mapWindValue(ch('WD'), 'WD');
    const ws = mapWindValue(ch('WS'), 'WS');
    if (!Number.isFinite(wd)) return '';
    if (Number.isFinite(ws) && ws < 0.5) return `ลมสงบ ${fmt(ws, 1)} m/s พัดไปทาง${COMPASS[compassIndex((wd + 180) % 360)]}`;
    const to = (wd + 180) % 360;
    return `ลมพัดไปทาง${COMPASS[compassIndex(to)]}` + (Number.isFinite(ws) ? ` ${fmt(ws, 1)} m/s` : '');
  }

  /* ---------------------------------------------------------------- tiles */

  function renderTiles(d) {
    const byName = Object.fromEntries(d.live.channels.map((c) => [c.name, c]));
    const html = TILE_ORDER.filter((n) => byName[n]).map((name) => {
      const c = byName[name];
      const meta = CH[name] || { th: name, dp: 1 };
      const hour = conv(name, c.values['1 ชม.']);
      const minute = conv(name, c.values['1 นาที']);
      const unit = unitFor(name, c.unit);
      const deg = (v) => (Number.isFinite(v) ? `${fmt(v, 0)}°` : '–');
      const empty = !Number.isFinite(hour);
      const problem = c.problem
        ? `<p class="tile-flag">${ICON_WARN}<span>${escapeHtml(c.problem)}</span></p>`
        : '';
      return `
        <article class="tile${c.problem ? ' has-problem' : ''}${empty ? ' is-empty' : ''}">
          <p class="tile-name">${meta.th}${meta.short ? ` <small>${meta.short}</small>` : ''}</p>
          ${name === 'WD'
            ? `<div class="wind">
                ${windArrow(hour)}
                <p class="wind-label">${empty ? 'ไม่มีข้อมูล' : `ลมจากทิศ${COMPASS[compassIndex(hour)]} (${COMPASS_EN[compassIndex(hour)]})`}</p>
              </div>
              <p class="tile-sub">${empty ? '' : `${deg(hour)} · `}1 นาที: ${deg(minute)}</p>`
            : `<span class="tile-value">${fmt(hour, meta.dp)}<span class="unit">${unit}</span></span>
              <p class="tile-sub">1 นาที: ${fmt(minute, meta.dp)}</p>`}
          ${problem}
        </article>`;
    });
    $('tiles').innerHTML = html.join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  /* --------------------------------------------------------------- charts */

  function theme() {
    return {
      text: css('--text'),
      text2: css('--text-2'),
      text3: css('--text-3'),
      grid: css('--grid'),
      line: css('--line'),
      surface: css('--surface'),
      s1: css('--series-1'),
      s2: css('--series-2'),
      font: getComputedStyle(document.body).fontFamily,
    };
  }

  function chart(id) {
    const el = $(id);
    if (!el || !window.echarts) return null;
    let c = state.charts[id];
    if (c && c.getDom() !== el) {
      c.dispose();
      c = null;
    }
    if (!c) {
      c = echarts.init(el, null, { renderer: 'svg' });
      state.charts[id] = c;
    }
    return c;
  }

  function timeAxis(t, days) {
    return {
      type: 'time',
      axisLine: { lineStyle: { color: t.line } },
      axisTick: { show: false },
      axisLabel: {
        color: t.text3,
        hideOverlap: true,
        formatter: (v) => {
          const dt = new Date(v);
          return days <= 1
            ? dt.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit' })
            : dt.toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short' });
        },
      },
      splitLine: { show: false },
    };
  }

  function valueAxis(t, zero) {
    const axis = {
      type: 'value',
      splitNumber: 3,
      axisLabel: { color: t.text3, hideOverlap: true },
      splitLine: { lineStyle: { color: t.grid } },
    };
    if (zero) {
      axis.min = 0;
    } else {
      // อุณหภูมิ ความชื้น ความกดอากาศ ไม่ควรเริ่มจากศูนย์ ไม่งั้นเส้นแบนดูไม่ออก
      // เผื่อขอบบนล่าง 10% ของช่วงค่าจริง
      axis.min = (v) => {
        const pad = Math.max((v.max - v.min) * 0.1, 0.5);
        return Math.floor(v.min - pad);
      };
      axis.max = (v) => {
        const pad = Math.max((v.max - v.min) * 0.1, 0.5);
        return Math.ceil(v.max + pad);
      };
    }
    return axis;
  }

  function tooltip(t, dp, unit) {
    return {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: t.text3, width: 1 } },
      backgroundColor: t.surface,
      borderColor: t.line,
      textStyle: { color: t.text, fontFamily: t.font },
      valueFormatter: (v) => (v === null || v === undefined ? 'ไม่มีข้อมูล' : `${fmt(v, dp)} ${unit}`),
    };
  }

  const pairs = (ts, vs) => ts.map((x, i) => [x, vs ? vs[i] : null]);

  function renderCharts(d) {
    const t = theme();
    const s = d.series;
    const unitOf = Object.fromEntries(d.channels.map((c) => [c.name, unitText(c.unit)]));

    const resLabel = { '1h': '1 ชั่วโมง', '3h': '3 ชั่วโมง', '6h': '6 ชั่วโมง', '1d': '1 วัน' }[d.resolution] || d.resolution;
    $('resolutionNote').textContent = `ค่าเฉลี่ยทุก ${resLabel} · ${s.t.length} จุด${s.t.length ? ` · ${thaiDateTime(s.t[0])} – ${thaiDateTime(s.t[s.t.length - 1])}` : ''}`;

    // ---- PM ----------------------------------------------------------------
    const pm = chart('pmChart');
    if (pm) {
      const stdLine = (name) => ({
        silent: true,
        symbol: 'none',
        lineStyle: { color: t.text3, type: [4, 3], width: 1 },
        label: { color: t.text3, fontSize: 11, position: 'insideEndTop', formatter: `${name} ${STANDARD_24H[name]}` },
        data: [{ yAxis: STANDARD_24H[name] }],
      });
      pm.setOption(
        {
          animation: false,
          textStyle: { fontFamily: t.font },
          grid: { left: 44, right: 16, top: 16, bottom: 28 },
          tooltip: tooltip(t, 1, 'µg/m³'),
          xAxis: timeAxis(t, d.days),
          yAxis: valueAxis(t, true),
          series: [
            {
              name: 'PM2.5', type: 'line', showSymbol: false, connectNulls: false,
              lineStyle: { width: 2, color: t.s1 }, itemStyle: { color: t.s1 },
              emphasis: { focus: 'series' },
              data: pairs(s.t, s['PM2.5']), markLine: stdLine('PM2.5'),
            },
            {
              name: 'PM10', type: 'line', showSymbol: false, connectNulls: false,
              lineStyle: { width: 2, color: t.s2 }, itemStyle: { color: t.s2 },
              emphasis: { focus: 'series' },
              data: pairs(s.t, s.PM10), markLine: stdLine('PM10'),
            },
          ],
        },
        true
      );
    }

    // ---- small multiples ----------------------------------------------------
    renderMultiples('gasCharts', GAS, d, t, unitOf);

    renderWindRose(d, t);
    renderHeatmap(d, t);
  }

  function renderMultiples(containerId, names, d, t, unitOf) {
    const box = $(containerId);
    const present = names.filter((n) => d.series[n]);
    const key = present.join('|');
    if (box.dataset.key !== key) {
      box.innerHTML = present
        .map((n) => `
          <article class="panel">
            <div class="mini-head">
              <h3>${CH[n].th}${CH[n].short ? ` (${CH[n].short})` : ''}</h3>
              <span id="mini-last-${n.replace('.', '')}"></span>
            </div>
            <div id="mini-${n.replace('.', '')}" class="chart chart-sm"></div>
          </article>`)
        .join('');
      box.dataset.key = key;
    }

    present.forEach((n) => {
      const id = `mini-${n.replace('.', '')}`;
      const c = chart(id);
      if (!c) return;
      const vals = d.series[n];
      const lastIdx = vals.map((v, i) => (v === null ? -1 : i)).filter((i) => i >= 0).pop();
      const unit = unitOf[n] || '';
      $(`mini-last-${n.replace('.', '')}`).textContent =
        lastIdx !== undefined ? `ล่าสุด ${fmt(vals[lastIdx], CH[n].dp)} ${unit}` : 'ไม่มีข้อมูล';

      c.setOption(
        {
          animation: false,
          textStyle: { fontFamily: t.font },
          grid: { left: 40, right: 8, top: 10, bottom: 22 },
          tooltip: tooltip(t, CH[n].dp, unit),
          xAxis: timeAxis(t, d.days),
          yAxis: valueAxis(t, ZERO_BASED.has(n)),
          series: [
            {
              name: CH[n].th, type: 'line', showSymbol: false, connectNulls: false,
              lineStyle: { width: 2, color: t.s1 }, itemStyle: { color: t.s1 },
              // พื้นที่ใต้เส้นใช้เฉพาะกราฟที่แกนเริ่มจากศูนย์ ถ้าแกนไม่เริ่มศูนย์
              // พื้นที่จะดึงแกนลงไปหาศูนย์จนเส้นแบน
              areaStyle: ZERO_BASED.has(n) ? { color: t.s1, opacity: 0.06 } : undefined,
              data: pairs(d.series.t, vals),
            },
          ],
        },
        true
      );
    });
  }

  function renderWindRose(d, t) {
    const c = chart('windChart');
    const w = d.windRose;
    if (!c || !w) return;
    const ramp = isDark() ? ['#184f95', '#2a78d6', '#6da7ec', '#b7d3f6'] : ['#86b6ef', '#3987e5', '#1c5cab', '#0d366b'];
    const thaiSector = { N: 'N', E: 'E', S: 'S', W: 'W' };
    $('windNote').textContent = w.hours ? `${w.hours} ชม. · ลมสงบ (< 0.5 m/s) ${fmt(w.calmPct, 1)}%` : 'ไม่มีข้อมูลลม';

    c.setOption(
      {
        animation: false,
        textStyle: { fontFamily: t.font },
        polar: { radius: ['6%', '72%'], center: ['50%', '48%'] },
        angleAxis: {
          type: 'category',
          data: w.sectors,
          startAngle: 90 + 11.25,
          boundaryGap: true,
          axisLine: { lineStyle: { color: t.line } },
          axisTick: { show: false },
          axisLabel: { color: t.text3, formatter: (v) => thaiSector[v] || (v.length === 2 ? v : '') },
          splitLine: { show: true, lineStyle: { color: t.grid } },
        },
        radiusAxis: {
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: t.text3, formatter: '{value}%', fontSize: 10 },
          splitLine: { lineStyle: { color: t.grid } },
        },
        tooltip: {
          trigger: 'item',
          backgroundColor: t.surface,
          borderColor: t.line,
          textStyle: { color: t.text, fontFamily: t.font },
          formatter: (p) => `ทิศ ${p.name}<br>${p.seriesName} m/s: <b>${fmt(p.value, 1)}%</b>`,
        },
        legend: {
          bottom: 0,
          itemWidth: 12,
          itemHeight: 12,
          textStyle: { color: t.text2 },
          data: w.bins.map((b) => `${b} m/s`),
        },
        series: w.bins.map((b, i) => ({
          type: 'bar',
          name: `${b} m/s`,
          coordinateSystem: 'polar',
          stack: 'wind',
          data: w.pct[i],
          itemStyle: { color: ramp[i], borderColor: t.surface, borderWidth: 1 },
          emphasis: { focus: 'series' },
        })),
      },
      true
    );
  }

  /* -------------------------------------------------------------- heatmap */
  // แบบเดียวกับหน้า T640: เลือกดูเป็น วัน / สัปดาห์ / เดือน / ปี ตามปฏิทินจริง
  //   วัน     แกน x = ชั่วโมง, 1 แถว
  //   สัปดาห์  แกน x = ชั่วโมง, แกน y = จันทร์–อาทิตย์ของสัปดาห์นั้น
  //   เดือน    แกน x = ชั่วโมง, แกน y = ทุกวันที่ในเดือน
  //   ปี      แกน x = เดือน, แกน y = วันที่ 1–31 (ค่าเฉลี่ยรายวัน)
  // ช่องไม่มีข้อมูลเป็นสีเทา เวลาเป็น "เวลาสิ้นสุดชั่วโมง" ตามที่ Envidas ลงไว้ (แถว 10:00 = 09:01–10:00)
  // ข้อมูลรายชั่วโมงมาจาก pm25Hourly ของ API ถ้าช่วงที่โหลดอยู่ไม่ครอบคลุมช่วงที่เลือก จะโหลดชุด 1 ปีมาใช้

  const DAY_MS = 86400e3;
  const BKK_MS = 7 * 3600e3;
  const HEAT_MODES = { day: 'วัน', week: 'สัปดาห์', month: 'เดือน', year: 'ปี' };
  const MODE_BY_DAYS = { 1: 'day', 7: 'week', 30: 'month', 90: 'month', 365: 'year' };
  const WEEKDAYS = ['จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.', 'อา.'];
  const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const HOUR_ENDING = 'เวลาสิ้นสุดชั่วโมง';
  const heat = { mode: 'week', period: '', full: null, fullAt: 0, fullLoading: false };

  const pad2 = (n) => String(n).padStart(2, '0');
  const bkk = (ts) => new Date(ts + BKK_MS); // อ่านด้วย getUTC* = เวลาไทย
  const localMs = (y, m0, d) => Date.UTC(y, m0, d) - BKK_MS;
  const dm = (ts) => `${pad2(bkk(ts).getUTCDate())}/${pad2(bkk(ts).getUTCMonth() + 1)}`;

  function defaultPeriod(mode) {
    const n = bkk(Date.now());
    const y = n.getUTCFullYear();
    if (mode === 'year') return String(y);
    if (mode === 'month') return `${y}-${pad2(n.getUTCMonth() + 1)}`;
    return `${y}-${pad2(n.getUTCMonth() + 1)}-${pad2(n.getUTCDate())}`;
  }

  function periodMatches(mode, v) {
    if (mode === 'year') return /^\d{4}$/.test(v);
    if (mode === 'month') return /^\d{4}-\d{2}$/.test(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(v);
  }

  /** ช่วงเวลา [from, to) ของช่วงที่เลือก */
  function periodRange(mode, v) {
    const [y, m, d] = v.split('-').map(Number);
    if (mode === 'year') return { from: localMs(y, 0, 1), to: localMs(y + 1, 0, 1) };
    if (mode === 'month') return { from: localMs(y, m - 1, 1), to: localMs(y, m, 1) };
    const day = localMs(y, m - 1, d);
    if (mode === 'day') return { from: day, to: day + DAY_MS };
    const monday = day - ((bkk(day).getUTCDay() + 6) % 7) * DAY_MS;
    return { from: monday, to: monday + 7 * DAY_MS };
  }

  function periodText(mode, range) {
    const s = bkk(range.from);
    const be = (x) => x.getUTCFullYear() + 543;
    if (mode === 'year') return `ปี ${be(s)}`;
    if (mode === 'month') return `${MONTHS[s.getUTCMonth()]} ${be(s)}`;
    if (mode === 'day') return `${s.getUTCDate()} ${MONTHS[s.getUTCMonth()]} ${be(s)}`;
    const e = bkk(range.to - DAY_MS);
    return `${s.getUTCDate()} ${MONTHS[s.getUTCMonth()]} – ${e.getUTCDate()} ${MONTHS[e.getUTCMonth()]} ${be(e)}`;
  }

  /** ชุดข้อมูลที่ครอบคลุมช่วงที่เลือก: ใช้ชุดที่โหลดอยู่ถ้าพอ ไม่งั้นใช้ชุด 1 ปี */
  function heatSource(range) {
    const d = state.data;
    if (d && d.pm25Hourly) {
      const winFrom = (d.live && d.live.updatedAtMs ? d.live.updatedAtMs : Date.now()) - d.days * DAY_MS;
      if (d.days >= 365 || winFrom <= range.from + 3600e3) return d;
    }
    if (heat.full && Date.now() - heat.fullAt < 5 * REFRESH_MS) return heat.full;
    loadHeatFull();
    return heat.full || (d && d.pm25Hourly ? d : null);
  }

  async function loadHeatFull() {
    if (heat.fullLoading) return;
    heat.fullLoading = true;
    try {
      let data;
      if (MOCK) {
        data = await (await fetch('./dev/sample-365.json', { cache: 'no-store' })).json();
      } else if (CACHE_API) {
        try { data = await fetchWorker(365); } catch (e) { /* ลองทางสำรอง */ }
      }
      if (!data && !MOCK) data = await fetchHedged({ dashboard: '1', days: 365, resolution: 'auto' });
      if (data && data.status === 'ok' && data.pm25Hourly) {
        heat.full = data;
        heat.fullAt = Date.now();
        renderHeatmap(state.data, theme());
      }
    } catch (e) {
      // โหลดไม่ได้ก็แสดงเท่าที่มี จะลองใหม่รอบวาดถัดไป
    } finally {
      heat.fullLoading = false;
    }
  }

  function syncHeatControls() {
    document.querySelectorAll('#heatMode button').forEach((b) => {
      const on = b.dataset.mode === heat.mode;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    const input = $('heatPeriod');
    const type = heat.mode === 'year' ? 'number' : heat.mode === 'month' ? 'month' : 'date';
    if (input.type !== type) input.type = type;
    if (type === 'number') {
      input.min = '2000';
      input.max = '2100';
      input.step = '1';
    }
    $('heatPeriodLabel').textContent = { day: 'วันที่', week: 'สัปดาห์ของ', month: 'เดือน', year: 'ปี ค.ศ.' }[heat.mode];
    input.value = heat.period;
  }

  function setHeatMode(mode, keepPeriod) {
    heat.mode = mode;
    if (!keepPeriod || !periodMatches(mode, heat.period)) heat.period = defaultPeriod(mode);
    syncHeatControls();
  }

  function renderHeatmap(d, t) {
    const c = chart('heatChart');
    if (!c) return;
    if (!periodMatches(heat.mode, heat.period)) heat.period = defaultPeriod(heat.mode);
    const mode = heat.mode;
    const range = periodRange(mode, heat.period);
    const src = heatSource(range);

    // ลงสีตามช่วง PM2.5 ของ TH AQI ใช้สีชุดเดียวกับการ์ด AQI ด้านบน (ยึดตาม pm2_5.nrct.go.th)
    // ช่องรายชั่วโมงเทียบกับเกณฑ์เฉลี่ย 24 ชม. จึงใช้เพื่อเทียบระดับเท่านั้น
    const PM25_PIECES = [
      { gte: 0, lte: 15, label: '0–15 ดีมาก', band: 0 },
      { gt: 15, lte: 25, label: '15.1–25 ดี', band: 1 },
      { gt: 25, lte: 37.5, label: '25.1–37.5 ปานกลาง', band: 2 },
      { gt: 37.5, lte: 75, label: '37.6–75 มีผลกระทบ', band: 3 },
      { gt: 75, label: '>75 มีผลกระทบมาก', band: 4 },
    ].map((p) => ({ ...p, color: AQI_BANDS[p.band].color }));
    const missingColor = isDark() ? '#3a3a36' : '#d9d8d3';
    $('heatLegend').innerHTML =
      PM25_PIECES.map((p) => `<span><i class="sw" style="background:${p.color}"></i>${p.label}</span>`).join('') +
      `<span><i class="sw" style="background:${missingColor};outline:1px solid ${t.line}"></i>ไม่มีข้อมูล</span>`;
    const levelOf = (v) => {
      const p = PM25_PIECES.find((x) => (x.gte !== undefined ? v >= x.gte : v > x.gt) && (x.lte === undefined || v <= x.lte));
      return p ? AQI_BANDS[p.band].label : '';
    };

    // ค่ารายชั่วโมงในช่วงที่เลือก [เวลา, ค่า]
    const points = [];
    const h = src && src.pm25Hourly;
    if (h && h.start !== null) {
      const i0 = Math.max(0, Math.ceil((range.from - h.start) / h.step));
      for (let i = i0; i < h.v.length; i++) {
        const ts = h.start + i * h.step;
        if (ts >= range.to) break;
        if (h.v[i] !== null) points.push([ts, h.v[i]]);
      }
    }

    const hours = Array.from({ length: 24 }, (_, i) => pad2(i));
    let xLabels = hours;
    let yLabels;
    let data = [];
    let cellLabel; // (x, y) -> ข้อความหัว tooltip
    let valueText = (v) => `PM2.5 <b>${fmt(v, 1)} µg/m³</b>`;

    if (mode === 'year') {
      const year = bkk(range.from).getUTCFullYear();
      xLabels = MONTHS;
      yLabels = Array.from({ length: 31 }, (_, i) => String(i + 1));
      const sum = {};
      const cnt = {};
      points.forEach(([ts, v]) => {
        const b = bkk(ts);
        const k = `${b.getUTCMonth()}-${b.getUTCDate() - 1}`;
        sum[k] = (sum[k] || 0) + v;
        cnt[k] = (cnt[k] || 0) + 1;
      });
      const valid = (m, dIdx) => new Date(Date.UTC(year, m, dIdx + 1)).getUTCMonth() === m;
      for (let m = 0; m < 12; m++) {
        for (let di = 0; di < 31; di++) {
          if (!valid(m, di)) continue;
          const k = `${m}-${di}`;
          data.push(cnt[k] ? [m, di, Math.round((sum[k] / cnt[k]) * 10) / 10, cnt[k]] : [m, di, null, 0]);
        }
      }
      cellLabel = (x, y) => `${y + 1} ${MONTHS[x]} ${year + 543}`;
      valueText = (v, n) => `PM2.5 เฉลี่ยรายวัน <b>${fmt(v, 1)} µg/m³</b><br><span style="color:${t.text3}">จาก ${n} ชั่วโมง</span>`;
    } else {
      const rows = mode === 'day' ? 1 : Math.round((range.to - range.from) / DAY_MS);
      const dayStart = (i) => range.from + i * DAY_MS;
      yLabels = Array.from({ length: rows }, (_, i) =>
        mode === 'week' ? `${WEEKDAYS[i]} ${dm(dayStart(i))}` : dm(dayStart(i))
      );
      const grid = {};
      points.forEach(([ts, v]) => {
        const row = Math.floor((ts - range.from) / DAY_MS);
        grid[`${bkk(ts).getUTCHours()}-${row}`] = v;
      });
      for (let r = 0; r < rows; r++) {
        for (let x = 0; x < 24; x++) {
          const v = grid[`${x}-${r}`];
          data.push(v === undefined ? [x, r, null, 0] : [x, r, v, 1]);
        }
      }
      cellLabel = (x, y) => `${mode === 'week' ? WEEKDAYS[y] + ' ' : ''}${dm(dayStart(y))} สิ้นสุด ${pad2(x)}:00`;
    }

    const filled = data.filter((p) => p[2] !== null);
    const missing = data.filter((p) => p[2] === null).map((p) => [p[0], p[1], 0]);

    $('heatTitle').textContent = mode === 'year' ? 'PM2.5 เฉลี่ยรายวัน แยกตามเดือน' : mode === 'day' ? 'PM2.5 ตามชั่วโมง' : 'PM2.5 ตามวันและชั่วโมง';
    $('heatNote').textContent = `${periodText(mode, range)} · ${
      mode === 'year' ? `มีข้อมูล ${filled.length} วัน` : `มีข้อมูล ${filled.length} ชั่วโมง`
    }${!src || (heat.fullLoading && src !== state.data && !heat.full) ? ' · กำลังโหลด…' : ''}`;

    const el = $('heatChart');
    const rowPx = mode === 'year' || mode === 'month' ? 18 : 34;
    const height = mode === 'day' ? 150 : yLabels.length * rowPx + 70;
    if (el.style.height !== `${height}px`) {
      el.style.height = `${height}px`;
      c.resize();
    }

    c.setOption(
      {
        animation: false,
        textStyle: { fontFamily: t.font },
        grid: { left: mode === 'week' ? 72 : mode === 'year' ? 30 : 48, right: 12, top: 8, bottom: 46 },
        tooltip: {
          backgroundColor: t.surface,
          borderColor: t.line,
          textStyle: { color: t.text, fontFamily: t.font },
          formatter: (p) =>
            p.seriesIndex === 0
              ? `${cellLabel(p.value[0], p.value[1])}<br>ไม่มีข้อมูล`
              : `${cellLabel(p.value[0], p.value[1])}<br>${valueText(p.value[2], p.value[3])}<br>${levelOf(p.value[2])}`,
        },
        xAxis: {
          type: 'category',
          data: xLabels,
          name: mode === 'year' ? 'เดือน' : HOUR_ENDING,
          nameLocation: 'middle',
          nameGap: 26,
          nameTextStyle: { color: t.text3, fontSize: 11 },
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: t.text3, interval: mode === 'year' ? 0 : mode === 'day' ? 1 : 2, fontSize: 11 },
        },
        yAxis: {
          type: 'category',
          data: yLabels,
          inverse: true,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: t.text3, fontSize: 11, interval: 0 },
        },
        visualMap: {
          // แต่ละช่องเก็บ [x, y, ค่า, จำนวนชั่วโมง] ลงสีจากมิติที่ 2 (ค่า) เฉพาะชุดที่มีข้อมูล
          dimension: 2,
          seriesIndex: 1,
          type: 'piecewise',
          pieces: PM25_PIECES.map(({ band, ...p }) => p),
          // คำอธิบายสีทำเป็น HTML ใต้กราฟแทน เพราะของ ECharts ไม่ตัดบรรทัดบนจอมือถือ
          show: false,
        },
        series: [
          {
            type: 'heatmap',
            data: missing,
            itemStyle: { color: missingColor, borderColor: t.surface, borderWidth: 1 },
            emphasis: { itemStyle: { borderColor: t.text, borderWidth: 1 } },
          },
          {
            type: 'heatmap',
            data: filled,
            itemStyle: { borderColor: t.surface, borderWidth: 1 },
            emphasis: { itemStyle: { borderColor: t.text, borderWidth: 1 } },
          },
        ],
      },
      true
    );
  }

  /* ---------------------------------------------------------------- table */

  function tableRows(d) {
    const names = d.channels.map((c) => c.name);
    const header = ['เวลา', ...d.channels.map((c) => `${c.name} (${unitFor(c.name, c.unit)})`)];
    const rows = d.series.t.map((t, i) => [
      new Date(t).toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' }).slice(0, 16),
      ...names.map((n) => (d.series[n] ? conv(n, d.series[n][i]) : null)),
    ]);
    return { header, rows, names };
  }

  function renderTable(d) {
    const { header, rows, names } = tableRows(d);
    const dp = names.map((n) => (CH[n] ? CH[n].dp : 2));
    const body = rows
      .slice()
      .reverse()
      .map((r) => `<tr>${r.map((v, i) => `<td>${i === 0 ? v : fmt(v, dp[i - 1])}</td>`).join('')}</tr>`)
      .join('');
    $('dataTable').innerHTML = `<thead><tr>${header.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody>`;
  }

  function downloadCsv() {
    const d = state.data;
    if (!d) return;
    const { header, rows } = tableRows(d);
    const esc = (v) => (v === null || v === undefined ? '' : typeof v === 'number' ? String(Math.round(v * 1000) / 1000) : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const csv = '﻿' + [header, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${d.station || 'envidas'}_${d.days}d_${d.resolution}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 0);
  }

  /* ================================================================ wiring */

  function setRange(days) {
    state.days = days;
    document.querySelectorAll('#rangeControl button').forEach((b) => {
      const on = Number(b.dataset.days) === days;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    try { localStorage.setItem('envidas.days', String(days)); } catch (e) { /* ไม่มี storage ก็ไม่เป็นไร */ }
    setHeatMode(MODE_BY_DAYS[days]);
    const snap = loadSnapshot(days);
    if (snap) {
      state.data = snap;
      render();
    }
    load();
  }

  function schedule() {
    clearInterval(state.timer);
    state.timer = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, REFRESH_MS);
  }

  document.addEventListener('DOMContentLoaded', () => {
    let saved = 7;
    try { saved = Number(localStorage.getItem('envidas.days')) || 7; } catch (e) { /* ignore */ }
    if (![1, 7, 30, 90, 365].includes(saved)) saved = 7;
    state.days = saved;
    document.querySelectorAll('#rangeControl button').forEach((b) => {
      const on = Number(b.dataset.days) === saved;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
      b.addEventListener('click', () => setRange(Number(b.dataset.days)));
    });

    setHeatMode(MODE_BY_DAYS[saved]);
    document.querySelectorAll('#heatMode button').forEach((b) =>
      b.addEventListener('click', () => {
        setHeatMode(b.dataset.mode, true);
        if (state.data) renderHeatmap(state.data, theme());
      })
    );
    $('heatPeriod').addEventListener('change', (e) => {
      if (!periodMatches(heat.mode, e.target.value)) return;
      heat.period = e.target.value;
      if (state.data) renderHeatmap(state.data, theme());
    });

    $('refreshBtn').addEventListener('click', load);
    $('csvBtn').addEventListener('click', downloadCsv);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.data && Date.now() - (state.lastLoadAt || 0) > REFRESH_MS) load();
    });
    setInterval(renderFreshness, 15_000);

    // สลับโหมดมืด/สว่างแล้ววาดกราฟใหม่ด้วยสีของโหมดนั้น
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => state.data && render());

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => Object.values(state.charts).forEach((c) => c.resize()), 120);
    });

    const snap = loadSnapshot(state.days);
    if (snap) {
      state.data = snap;
      render();
    }
    load();
    schedule();
  });
})();
