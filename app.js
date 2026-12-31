'use strict';

const KEY = 'water-tracker-v1';
const SIZES = [150, 200, 250, 350, 500];
const LB = 0.45359237;
const $ = id => document.getElementById(id);

const defaults = () => ({
  version: 1,
  profile: null,                 // { weightKg, unit, age }
  customTarget: null,
  glass: 250,
  reminders: { on: false, every: 60, from: '08:00', until: '22:00', last: 0 },
  drinks: [],                    // { t: epoch ms, ml }
  goals: {}                      // 'YYYY-MM-DD' -> target that applied that day
});

/* ---------- Storage ---------- */

const isNum = (n, lo, hi) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
const isTime = s => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

// Builds a clean state from anything stored or imported; throws if it is not our data.
function clean(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.drinks)) throw new Error('not water data');
  const s = defaults();
  const p = raw.profile;
  if (p && isNum(p.weightKg, 10, 400) && isNum(p.age, 4, 120)) {
    s.profile = { weightKg: p.weightKg, unit: p.unit === 'lb' ? 'lb' : 'kg', age: p.age };
  }
  if (isNum(raw.customTarget, 500, 6000)) s.customTarget = raw.customTarget;
  if (SIZES.includes(raw.glass)) s.glass = raw.glass;
  const r = raw.reminders || {};
  s.reminders = {
    on: r.on === true,
    every: isNum(r.every, 15, 720) ? r.every : 60,
    from: isTime(r.from) ? r.from : '08:00',
    until: isTime(r.until) ? r.until : '22:00',
    last: isNum(r.last, 0, Date.now()) ? r.last : 0
  };
  s.drinks = raw.drinks
    .filter(d => d && isNum(d.t, 0, 8e15) && isNum(d.ml, 1, 5000))
    .map(d => ({ t: d.t, ml: d.ml }))
    .sort((a, b) => a.t - b.t);
  for (const [day, goal] of Object.entries(raw.goals || {})) {
    if (/^\d{4}-\d\d-\d\d$/.test(day) && isNum(goal, 500, 6000)) s.goals[day] = goal;
  }
  return s;
}

function load() {
  try {
    const text = localStorage.getItem(KEY);
    return text ? clean(JSON.parse(text)) : defaults();
  } catch { return defaults(); }
}

let state = load();

// Re-reads first, so two open tabs never overwrite each other's drinks.
function change(fn) {
  state = load();
  fn(state);
  if (state.profile || state.customTarget) state.goals[dayKey(new Date())] = target();
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    toast('Could not save. Browser storage is full or blocked.');
  }
  render();
}

/* ---------- Target, days, streaks ---------- */

// Total daily fluid. Adults: ml per kg, falling with age. Under 18: Holliday-Segar steps.
function suggest(kg, age) {
  let ml;
  if (age < 18) ml = 100 * Math.min(kg, 10) + 50 * Math.min(Math.max(kg - 10, 0), 10) + 20 * Math.max(kg - 20, 0);
  else ml = kg * (age <= 55 ? 35 : age <= 75 ? 30 : 25);
  return Math.round(Math.min(4000, Math.max(1000, ml)) / 50) * 50;
}

const target = () => state.customTarget || (state.profile ? suggest(state.profile.weightKg, state.profile.age) : 2000);

const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const daysAgo = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - n); return d; };

function totals() {
  const out = {};
  for (const d of state.drinks) { const k = dayKey(new Date(d.t)); out[k] = (out[k] || 0) + d.ml; }
  return out;
}

const goalFor = key => key === dayKey(new Date()) ? target() : state.goals[key] || target();

function streaks(sum) {
  const met = key => (sum[key] || 0) >= goalFor(key);
  let current = 0;
  const today = met(dayKey(new Date()));
  for (let i = today ? 0 : 1; met(dayKey(daysAgo(i))); i++) current++;
  let best = 0, run = 0, prev = null;
  for (const key of Object.keys(sum).filter(met).sort()) {
    const [y, m, d] = key.split('-').map(Number);
    const serial = Date.UTC(y, m - 1, d) / 864e5;
    run = prev !== null && serial === prev + 1 ? run + 1 : 1;
    prev = serial;
    best = Math.max(best, run);
  }
  return { current, best, today };
}

/* ---------- Drinks ---------- */

function drink() {
  const entry = { t: Date.now(), ml: state.glass };
  const before = totals()[dayKey(new Date())] || 0;
  change(s => s.drinks.push(entry));
  hideReminder();
  pour(entry.ml);
  toast(`Added ${entry.ml} ml`, () => removeDrink(entry));
  if (before < target() && before + entry.ml >= target()) celebrate();
}

function removeDrink(entry) {
  change(s => {
    const i = s.drinks.findIndex(d => d.t === entry.t && d.ml === entry.ml);
    if (i >= 0) s.drinks.splice(i, 1);
  });
}

/* ---------- Drinks for an earlier date ---------- */

const isDay = s => /^\d{4}-\d\d-\d\d$/.test(s);
const noon = key => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d, 12); };

function openPast() {
  $('pastDate').max = dayKey(new Date());
  $('pastDate').value = dayKey(daysAgo(1));
  $('pastTime').value = '12:00';
  $('pastMl').value = state.glass;
  $('pastError').textContent = $('pastDone').textContent = '';
  renderPast();
  $('past').showModal();
}

function addPast(e) {
  e.preventDefault();
  const day = $('pastDate').value, time = $('pastTime').value, ml = $('pastMl').valueAsNumber, today = dayKey(new Date());
  const when = isDay(day) && isTime(time) ? at(noon(day), time) : null;
  const error = !isDay(day) || day < '2000-01-01' ? 'Choose a date.'
    : day > today ? 'Choose today or an earlier date.'
    : !when ? 'Enter a time.'
    : when > new Date() ? 'That time hasn’t come yet. Enter an earlier time.'
    : !isNum(ml, 1, 5000) ? 'Enter an amount between 1 and 5,000 ml.' : '';
  $('pastError').textContent = error;
  $('pastDone').textContent = '';
  if (error) return;
  const before = totals()[today] || 0, entry = { t: when.getTime(), ml: Math.round(ml) };
  change(s => {
    while (s.drinks.some(d => d.t === entry.t)) entry.t++;      // two drinks at the same minute stay separate
    s.drinks.push(entry);
    s.drinks.sort((a, b) => a.t - b.t);
    if (day !== today && !s.goals[day]) s.goals[day] = target();
  });
  $('pastDone').textContent = `Added ${entry.ml.toLocaleString()} ml on ${longDate(when)}.`;
  if (day === today && before < target() && before + entry.ml >= target()) { $('past').close(); celebrate(); }
}

// The chosen day's total and drinks, so a mistake can be removed later too.
function renderPast() {
  const day = $('pastDate').value, ok = isDay(day);
  const list = ok ? state.drinks.filter(d => dayKey(new Date(d.t)) === day).reverse() : [];
  $('pastDay').textContent = ok ? longDate(noon(day)) : '';
  $('pastTotal').textContent = !ok ? '' : list.length
    ? `${list.reduce((n, d) => n + d.ml, 0).toLocaleString()} of ${goalFor(day).toLocaleString()} ml`
    : 'Nothing logged on this day.';
  $('pastLog').replaceChildren(...list.map(d => drinkRow(d, () => { $('pastDone').textContent = `Removed ${d.ml} ml.`; })));
}

let toastTimer;
function toast(text, undo) {
  $('toastText').textContent = text;
  $('toastUndo').hidden = !undo;
  $('toastUndo').onclick = () => { undo(); $('toast').hidden = true; };
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}

/* ---------- Animations ---------- */

const calm = matchMedia('(prefers-reduced-motion: reduce)');

// A drop falls in, the water sloshes, and the amount floats up.
function pour(ml) {
  if (calm.matches || !$('glass').animate) return;
  $('drop').animate([
    { transform: 'translateY(-50px)', opacity: 1 },
    { transform: `translateY(${Math.max(20, waterTop - 20)}px)`, opacity: 1, offset: .95 },
    { transform: `translateY(${Math.max(20, waterTop - 20)}px)`, opacity: 0 }
  ], { duration: 330, easing: 'ease-in' });
  $('slosh').animate([0, 5, -4, 2.5, -1.2, 0].map(a => ({ transform: `rotate(${a}deg)` })),
    { duration: 1300, delay: 260, easing: 'ease-in-out' });
  $('glassLabel').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.18)' }, { transform: 'scale(1)' }],
    { duration: 380, easing: 'ease-out' });
  const f = el('span', `+${ml}`, 'float');
  f.setAttribute('aria-hidden', 'true');
  $('glass').append(f);
  f.animate([{ transform: 'translateY(20px)', opacity: 0 }, { opacity: 1, offset: .25 }, { transform: 'translateY(-46px)', opacity: 0 }],
    { duration: 1000, easing: 'ease-out' }).onfinish = () => f.remove();
}

let countFrame = 0, shownTotal = null;
function countTo(n) {
  cancelAnimationFrame(countFrame);
  const from = shownTotal;
  shownTotal = n;
  // Hidden pages get no animation frames, so write the number straight away there.
  if (from === null || from === n || calm.matches || document.hidden) { $('total').textContent = n.toLocaleString(); return; }
  const start = performance.now();
  const step = now => {
    const p = Math.min(1, Math.max(0, (now - start) / 700));
    $('total').textContent = Math.round(from + (n - from) * (1 - (1 - p) ** 3)).toLocaleString();
    if (p < 1) countFrame = requestAnimationFrame(step);
  };
  countFrame = requestAnimationFrame(step);
}

let confettiFrame = 0;
function confetti() {
  const c = $('confetti'), g = c.getContext('2d'), scale = Math.min(devicePixelRatio || 1, 2);
  const w = innerWidth, h = innerHeight;
  c.width = w * scale;
  c.height = h * scale;
  g.scale(scale, scale);
  const colors = ['#ffd166', '#ff8a5c', '#ffffff', '#8fe0f5', '#7be0b0'];
  const rand = (a, b) => a + Math.random() * (b - a);
  const bits = Array.from({ length: 170 }, (_, i) => {
    const burst = i < 100, side = i % 2 ? 1 : -1;
    return {
      wait: burst ? .7 : rand(1, 3.2),
      x: burst ? w / 2 - side * w * .5 : rand(0, w), y: burst ? h * .75 : -20,
      vx: burst ? side * rand(.25, 1.1) * Math.min(w, 700) : rand(-30, 30), vy: burst ? -rand(.6, 1.35) * h : rand(60, 160),
      size: rand(6, 12), spin: rand(-7, 7), turn: rand(0, 6), flip: rand(4, 10),
      color: colors[i % colors.length], drop: i % 3 === 0
    };
  });
  let last = performance.now(), time = 0;
  cancelAnimationFrame(confettiFrame);
  const step = now => {
    const dt = Math.min(.04, Math.max(0, (now - last) / 1000));
    last = now;
    time += dt;
    g.clearRect(0, 0, w, h);
    let alive = false;
    for (const b of bits) {
      if (b.y > h + 30) continue;
      alive = true;
      if (time < b.wait) continue;
      b.vy = Math.min(b.vy + h * 1.1 * dt, 260);
      b.vx *= 1 - 1.3 * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.turn += b.spin * dt;
      g.save();
      g.translate(b.x, b.y);
      g.fillStyle = b.color;
      g.beginPath();
      if (b.drop) {
        const r = b.size * .55;
        g.moveTo(0, -r * 2.2);
        g.quadraticCurveTo(r * 1.3, -r * .3, r, r * .2);
        g.arc(0, r * .2, r, 0, Math.PI);
        g.quadraticCurveTo(-r * 1.3, -r * .3, 0, -r * 2.2);
      } else {
        g.rotate(b.turn);
        g.scale(1, Math.cos(time * b.flip));
        g.rect(-b.size / 2, -b.size / 3, b.size, b.size * .66);
      }
      g.fill();
      g.restore();
    }
    if (alive && $('party').open) confettiFrame = requestAnimationFrame(step);
  };
  confettiFrame = requestAnimationFrame(step);
}

function celebrate() {
  const sum = totals(), run = streaks(sum).current, party = $('party');
  $('partyText').textContent = `${sum[dayKey(new Date())].toLocaleString()} ml on ${longDate(new Date())}`;
  $('partyRun').textContent = run > 1 ? `${run} days in a row` : 'Day 1 of a new streak';
  party.classList.remove('leaving');
  if (!party.open) party.showModal();
  if (!calm.matches) confetti();
}

function endParty() {
  const party = $('party');
  if (party.classList.contains('leaving')) return;
  party.classList.add('leaving');
  setTimeout(() => party.close(), calm.matches ? 0 : 650);
}

/* ---------- Reminders ---------- */

const canNotify = () => 'Notification' in window;
const swReady = 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).catch(() => null)
  : Promise.resolve(null);

async function askPermission() {
  if (!canNotify()) return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  return Notification.requestPermission();
}

async function notify(title, body) {
  if (!canNotify() || Notification.permission !== 'granted') return false;
  const options = { body, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'water-reminder', renotify: true };
  const reg = await swReady;
  try {
    if (reg) await reg.showNotification(title, { ...options, actions: [{ action: 'drink', title: 'I drank a glass' }] });
    else new Notification(title, { body, icon: 'icon-192.png' });
    return true;
  } catch { return false; }
}

const at = (date, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const d = new Date(date); d.setHours(h, m, 0, 0); return d; };

function inWindow(d) {
  const { from, until } = state.reminders;
  const now = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (from === until) return true;
  return from < until ? now >= from && now < until : now >= from || now < until;
}

function nextReminder() {
  const r = state.reminders;
  if (!r.on) return null;
  const lastDrink = state.drinks.length ? state.drinks[state.drinks.length - 1].t : 0;
  let due = new Date(Math.max(Math.max(lastDrink, r.last) + r.every * 60000, Date.now()));
  const reached = (totals()[dayKey(new Date())] || 0) >= target();
  if (reached && dayKey(due) === dayKey(new Date())) { due = new Date(); due.setHours(24, 0, 0, 0); }
  if (!inWindow(due)) {
    const start = at(due, r.from);
    if (start < due) start.setDate(start.getDate() + 1);
    due = start;
  }
  return due;
}

async function checkReminder() {
  const due = () => { state = load(); const n = nextReminder(); return n && n.getTime() <= Date.now(); };
  const fire = async () => {
    if (!due()) return;
    change(s => { s.reminders.last = Date.now(); });
    $('banner').hidden = false;
    const left = target() - (totals()[dayKey(new Date())] || 0);
    await notify('Time for some water', `${left.toLocaleString()} ml to go today.`);
  };
  // The lock stops two open tabs from sending the same reminder twice.
  if (navigator.locks) await navigator.locks.request('water-reminder', fire);
  else await fire();
}

async function hideReminder() {
  $('banner').hidden = true;
  const reg = await swReady;
  if (reg && reg.getNotifications) (await reg.getNotifications({ tag: 'water-reminder' })).forEach(n => n.close());
}

async function setReminders(on) {
  if (on) await askPermission();
  change(s => { s.reminders.on = on; if (on) s.reminders.last = Date.now(); });
  if (!on) hideReminder();
}

/* ---------- Rendering ---------- */

const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text !== undefined) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

const longDate = d => d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
const shortDate = d => d.toLocaleDateString([], { day: 'numeric', month: 'short' });

const TICK = '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10.5 8.5 15 16 6"/></svg>';
let shownDay = '', shownDrinks = null, waterTop = 290;
function render() {
  const today = dayKey(new Date());
  shownDay = today;
  const sum = totals(), total = sum[today] || 0, goal = target(), left = goal - total;

  $('date').textContent = longDate(new Date());
  countTo(total);
  $('target').textContent = goal.toLocaleString();
  const glasses = Math.ceil(left / state.glass);
  $('left').textContent = left > 0
    ? `${glasses} more ${glasses === 1 ? 'glass' : 'glasses'} to reach today’s target`
    : 'Target reached. Drink more only if you’re thirsty.';
  waterTop = total ? 262 - 232 * Math.min(1, total / goal) : 290;
  $('water').style.transform = `translateY(${waterTop}px)`;
  $('bubbles').style.setProperty('--rise', `${Math.min(0, waterTop - 240)}px`);
  $('bubbles').style.display = waterTop > 225 ? 'none' : '';
  $('glass').classList.toggle('done', left <= 0);
  $('glassLabel').textContent = `+${state.glass} ml`;
  $('glass').setAttribute('aria-label', `Log a ${state.glass} ml glass of water`);
  document.querySelectorAll('#sizes input').forEach(i => { i.checked = Number(i.value) === state.glass; });

  const st = streaks(sum);
  $('streak').textContent = st.current;
  $('streakUnit').textContent = st.current === 1 ? 'day' : 'days';
  $('streakNote').textContent = (st.today ? 'Today counts. '
    : st.current ? 'Reach today’s target to keep it going. '
    : 'Reach today’s target to start one. ') + (st.best ? `Best: ${st.best} ${st.best === 1 ? 'day' : 'days'}.` : '');

  $('week').replaceChildren(...[6, 5, 4, 3, 2, 1, 0].map(n => {
    const d = daysAgo(n), k = dayKey(d), ml = sum[k] || 0, met = ml >= goalFor(k);
    const li = el('li', undefined, n ? '' : 'today'), cup = el('div', undefined, 'cup'), fill = el('i');
    fill.style.height = Math.min(100, ml / goalFor(k) * 100) + '%';
    cup.append(fill);
    if (met) cup.insertAdjacentHTML('beforeend', TICK);
    li.append(cup, el('b', (n ? d.toLocaleDateString([], { weekday: 'short' }) : 'Today')), el('span', shortDate(d)), el('small', (ml / 1000).toFixed(1) + ' L'));
    li.title = `${longDate(d)}: ${ml.toLocaleString()} of ${goalFor(k).toLocaleString()} ml${met ? ', target reached' : ''}`;
    return li;
  }));

  $('week').classList.toggle('still', shownDrinks !== null);   // only fill up on first load

  const mine = state.drinks.filter(d => dayKey(new Date(d.t)) === today).reverse();
  $('empty').hidden = mine.length > 0;
  $('log').replaceChildren(...mine.map(d => {
    const li = drinkRow(d);
    if (shownDrinks !== null && mine.length > shownDrinks && d === mine[0]) li.className = 'new';
    return li;
  }));
  shownDrinks = mine.length;
  if ($('past').open) renderPast();
  renderReminders();
}

function drinkRow(d, after = () => {}) {
  const li = el('li'), b = el('button', 'Remove');
  b.type = 'button';
  b.setAttribute('aria-label', `Remove ${d.ml} ml at ${clock(d.t)}`);
  b.onclick = () => { removeDrink(d); after(); };
  li.append(el('time', clock(d.t)), el('span', `${d.ml} ml`), b);
  return li;
}

function renderReminders() {
  const on = state.reminders.on;
  $('remToggle').setAttribute('aria-checked', on);
  if (!on) {
    $('remStatus').textContent = 'Off';
    $('remHelp').textContent = 'Turn on to get a notification when it’s time to drink.';
    return;
  }
  const n = nextReminder(), k = dayKey(n);
  const day = k === dayKey(new Date()) ? '' : k === dayKey(daysAgo(-1)) ? 'tomorrow ' : n.toLocaleDateString([], { weekday: 'long' }) + ' ';
  $('remStatus').textContent = `Next one ${day}at ${clock(n)}`;
  const p = canNotify() ? Notification.permission : 'unsupported';
  $('remHelp').textContent = p === 'granted'
    ? 'Keep this page or the installed app open, minimised is fine. Closing it stops reminders.'
    : p === 'denied'
      ? 'Notifications are blocked for this site, so reminders only show on this page. Allow them in your browser’s site settings.'
      : p === 'default'
        ? 'Notifications aren’t allowed yet, so reminders only show on this page. Switch reminders off and on to allow them.'
        : 'This browser can’t show notifications here. On iPhone or iPad, add the app to your Home Screen first.';
}

/* ---------- Settings ---------- */

const formWeightKg = () => $('weight').valueAsNumber * ($('unit').value === 'lb' ? LB : 1);
const profileOk = () => isNum(formWeightKg(), 10, 400) && isNum($('age').valueAsNumber, 4, 120);

function renderCalc() {
  $('customWrap').hidden = !$('useCustom').checked;
  $('calc').textContent = profileOk()
    ? `Suggested target: ${suggest(formWeightKg(), $('age').valueAsNumber).toLocaleString()} ml a day`
    : 'Enter your weight and age to see your target.';
}

function openSettings() {
  const p = state.profile, r = state.reminders, first = !p;
  $('setH').textContent = first ? 'Set your target' : 'Settings';
  $('welcome').hidden = !first;
  $('unit').value = p ? p.unit : 'kg';
  $('weight').value = p ? Math.round(p.weightKg / (p.unit === 'lb' ? LB : 1) * 10) / 10 : '';
  $('age').value = p ? p.age : '';
  $('useCustom').checked = !!state.customTarget;
  $('custom').value = state.customTarget || '';
  if (![...$('interval').options].some(o => Number(o.value) === r.every)) $('interval').add(new Option(`${r.every} min`, r.every));
  $('interval').value = r.every;
  $('from').value = r.from;
  $('until').value = r.until;
  for (const id of ['formError', 'testResult', 'dataResult']) $(id).textContent = '';
  renderCalc();
  $('settings').showModal();
}

$('settingsForm').addEventListener('submit', e => {
  e.preventDefault();
  const custom = $('useCustom').checked ? $('custom').valueAsNumber : null;
  const error = !isNum(formWeightKg(), 10, 400) ? 'Enter a weight between 10 and 400 kg (22 to 880 lb).'
    : !isNum($('age').valueAsNumber, 4, 120) ? 'Enter an age between 4 and 120.'
    : custom !== null && !isNum(custom, 500, 6000) ? 'Enter a target between 500 and 6,000 ml.'
    : !isTime($('from').value) || !isTime($('until').value) ? 'Enter both reminder times.' : '';
  $('formError').textContent = error;
  if (error) return;
  change(s => {
    s.profile = { weightKg: formWeightKg(), unit: $('unit').value, age: Math.floor($('age').valueAsNumber) };
    s.customTarget = custom;
    s.reminders.every = Number($('interval').value);
    s.reminders.from = $('from').value;
    s.reminders.until = $('until').value;
  });
  $('settings').close();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
});

$('testNote').onclick = async () => {
  const p = await askPermission();
  const sent = p === 'granted' && await notify('Time for some water', 'This is a test. Reminders will look like this.');
  $('testResult').textContent = sent ? 'Sent. If you don’t see it, check that your device isn’t in Do Not Disturb.'
    : p === 'denied' ? 'Notifications are blocked. Allow them in your browser’s site settings.'
    : 'Notifications aren’t available or weren’t allowed.';
  renderReminders();
};

/* ---------- Export and import ---------- */

$('exportBtn').onclick = () => {
  state = load();
  const url = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
  const a = el('a');
  a.href = url;
  a.download = `water-tracker-${dayKey(new Date())}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  $('dataResult').textContent = `Exported ${state.drinks.length} drinks.`;
};

let incoming = null;
$('importBtn').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    incoming = clean(JSON.parse(await file.text()));
    const days = new Set(incoming.drinks.map(d => dayKey(new Date(d.t)))).size;
    $('impText').textContent = `This file has ${incoming.drinks.length} drinks over ${days} ${days === 1 ? 'day' : 'days'}.`;
    $('importDialog').showModal();
  } catch {
    $('dataResult').textContent = 'That file isn’t a Water Tracker export. Nothing was changed.';
  }
  e.target.value = '';
};

function finishImport(replace) {
  change(s => {
    if (replace) { Object.assign(s, incoming); return; }
    const seen = new Set(s.drinks.map(d => d.t + '|' + d.ml));
    s.drinks = s.drinks.concat(incoming.drinks.filter(d => !seen.has(d.t + '|' + d.ml))).sort((a, b) => a.t - b.t);
    s.goals = { ...incoming.goals, ...s.goals };
    s.profile = s.profile || incoming.profile;
  });
  $('importDialog').close();
  $('settings').close();
  toast(replace ? 'Data replaced' : 'Data merged');
}
$('impMerge').onclick = () => finishImport(false);
$('impReplace').onclick = () => finishImport(true);
$('impCancel').onclick = () => $('importDialog').close();

/* ---------- Wiring ---------- */

$('sizes').append(...SIZES.map(ml => {
  const label = el('label'), input = el('input');
  Object.assign(input, { type: 'radio', name: 'size', value: ml });
  input.onchange = () => change(s => { s.glass = ml; });
  const text = el('span', String(ml));
  text.append(' ', el('small', 'ml'));
  label.append(input, text);
  return label;
}));
$('glass').onclick = drink;
$('partyClose').onclick = endParty;
$('party').addEventListener('cancel', e => { e.preventDefault(); endParty(); });
$('bannerDrink').onclick = drink;
$('bannerLater').onclick = hideReminder;
$('remToggle').onclick = () => setReminders(!state.reminders.on);
$('openSettings').onclick = openSettings;
$('openPast').onclick = openPast;
$('pastForm').addEventListener('submit', addPast);
$('pastDate').addEventListener('input', () => { $('pastError').textContent = $('pastDone').textContent = ''; renderPast(); });
$('pastClose').onclick = () => $('past').close();
$('cancel').onclick = () => $('settings').close();
for (const id of ['weight', 'unit', 'age', 'useCustom']) $(id).addEventListener('input', renderCalc);

window.addEventListener('storage', e => { if (e.key === KEY) { state = load(); render(); } });
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'drink') drink(); });

function tick() {
  if (shownDay !== dayKey(new Date())) render(); else renderReminders();
  checkReminder();
}
setInterval(tick, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });

render();
if (location.hash === '#drink') {          // opened from the notification's button
  history.replaceState(null, '', location.pathname);
  drink();
}
if (!state.profile) openSettings();
tick();
