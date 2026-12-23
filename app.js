// Budget: one page for two roles. The Editor changes the budget, the Viewer only looks.
// All data is one file, budget.json, in a private GitHub repository.
// The role only changes the screen. The real protection is that the Viewer's key is read-only.

const REPO = 'https://api.github.com/repos/wam090/budget-data';   // both roles use this one
const FILE = '/contents/budget.json';
const DEVICE = 'budget-app';   // localStorage name for { key, role }, on this device only
const TIMEOUT = 15000;         // ms, for every request
const SAVE_DELAY = 800;        // ms, groups quick changes into one save
const LIVE_CHECK = 10000;      // ms, how often an open Viewer screen looks for changes
const MAX_NAME = 80;
const START_MONTH = '2026-12';   // for a new budget, or a file saved before months existed
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

const app = document.getElementById('app');
const statusLine = h('p', { class: 'status', role: 'status' });

let device = readDevice();     // { key, role } or null
let data = null;               // the budget on screen
let sha = null;                // which version of budget.json it came from
let refresh = () => {};        // redraws every number on screen

// ---------- Small helpers ----------

// Builds an element. Text always goes in as text, never as HTML.
function h(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === 'function') element.addEventListener(name, value);
    else if (value === true) element.setAttribute(name, '');
    else if (value !== false && value != null) element.setAttribute(name, value);
  }
  element.append(...children);
  return element;
}

function svg(tag, attributes, ...children) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

const PLUS = 'M12 5v14M5 12h14';
const PENCIL = 'M4 20v-4L15.5 4.5l4 4L8 20zM12.5 7.5l4 4';
const CROSS = 'M6 6l12 12M18 6L6 18';
const iconButton = (icon, label, click) => h('button', { type: 'button', class: 'icon', 'aria-label': label, click },
  svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: icon })));

const round = n => Math.round(n * 100) / 100;
const spentIn = cat => round(cat.items.reduce((total, item) => total + item.amount, 0));
const spentInAll = () => round(data.cats.reduce((total, cat) => total + spentIn(cat), 0));

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const halalas = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plain = n => (Number.isInteger(n) ? whole : halalas).format(n);
const sar = n => `SAR\u00a0${plain(n)}`;

// Reads a typed amount: 1250, 1,250.50, 49,5 or Arabic digits. Returns null if it is not one.
function parseAmount(text) {
  let s = text
    .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660)
    .replace(/٫/g, '.')
    .replace(/[٬\s]/g, '');
  s = /^\d+,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  return /^(\d+\.?\d*|\.\d+)$/.test(s) && Number(s) < 1e10 ? round(Number(s)) : null;
}
const parseOptional = text => (text.trim() ? parseAmount(text) : 0);

// A month is stored as "2026-12".
const monthName = month => MONTHS[Number(month.slice(5)) - 1];
const monthAndYear = month => `${monthName(month)} ${month.slice(0, 4)}`;
const monthAfter = month => {
  const [year, number] = month.split('-').map(Number);
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
};

function setStatus(text, isProblem = false) {
  if (statusLine.textContent !== text) statusLine.textContent = text;
  statusLine.classList.toggle('problem', isProblem);
}

// ---------- The data ----------

const objects = x => (Array.isArray(x) ? x.filter(v => v && typeof v === 'object') : []);
const cleanName = x => (typeof x === 'string' && [...x.trim()].slice(0, MAX_NAME).join('')) || 'Untitled';
const cleanAmount = x => {
  const n = typeof x === 'number' || typeof x === 'string' ? Number(x) : 0;
  return n > 0 && Number.isFinite(n) ? round(n) : 0;
};

const cleanMonth = x => (typeof x === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(x) ? x : START_MONTH);

// Never trust a loaded file: keep only the fields we know, in the shape we expect.
function clean(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    month: cleanMonth(source.month),
    total: cleanAmount(source.total),
    cats: objects(source.cats).map(cat => ({
      name: cleanName(cat.name),
      budget: cleanAmount(cat.budget),
      items: objects(cat.items).map(item => ({ name: cleanName(item.name), amount: cleanAmount(item.amount) })),
    })),
  };
}

// ---------- This device ----------

function readDevice() {
  try {
    const saved = JSON.parse(localStorage.getItem(DEVICE));
    return saved?.key && saved.role ? saved : null;
  } catch {
    return null;
  }
}

// ---------- GitHub ----------

class Problem extends Error {}   // its message is safe to show on screen
const UNREACHABLE = 'could not reach GitHub';
const reason = error => (error instanceof Problem ? error.message : UNREACHABLE);

function problem(status) {
  if (status === 401) return new Problem('key rejected');
  if (status === 403 || status === 404) return new Problem('this key has no access to budget-data');
  return new Problem(UNREACHABLE);
}

async function github(who, path, options) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT);
  try {
    const response = await fetch(REPO + path, {
      ...options,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${who.key}`,
        ...(options?.body && { 'Content-Type': 'application/json' }),
      },
      cache: 'no-store',   // never show, or save over, an old copy
      credentials: 'omit',
      signal: abort.signal,
    });
    return { status: response.status, body: await response.json() };
  } catch {
    throw new Problem(UNREACHABLE);
  } finally {
    clearTimeout(timer);
  }
}

// budget.json travels as Base64 of UTF-8, so Arabic names survive.
const decode = text => new TextDecoder().decode(Uint8Array.from(atob(text), c => c.charCodeAt(0)));
const encode = text => btoa(Array.from(new TextEncoder().encode(text), b => String.fromCharCode(b)).join(''));

async function load(who) {
  const file = await github(who, FILE);
  if (file.status === 200) {
    const text = decode(file.body.content);
    let raw;
    try {
      raw = text.trim() ? JSON.parse(text) : null;
    } catch {
      throw new Problem('budget.json is damaged');   // stop here, so a save cannot overwrite it
    }
    return { data: clean(raw), sha: file.body.sha };
  }
  if (file.status === 404) {
    // GitHub answers 404 for "no file yet" and for "no access". The repository tells them apart.
    const repo = await github(who, '');
    if (repo.status === 200) return { data: clean(null), sha: null };
    throw problem(repo.status);
  }
  throw problem(file.status);
}

async function put() {
  const content = encode(`${JSON.stringify(data, null, 2)}\n`);
  const send = () => github(device, FILE, {
    method: 'PUT',
    body: JSON.stringify({ message: `Update ${monthAndYear(data.month)}`, content, sha: sha ?? undefined }),
  });
  let reply = await send();
  if (reply.status === 409 || reply.status === 422) {   // the file changed: take its new sha, retry once
    const file = await github(device, FILE);
    sha = file.status === 200 ? file.body.sha : null;
    reply = await send();
  }
  if (reply.status === 403) throw new Problem('this key can only view');
  if (reply.status !== 200 && reply.status !== 201) throw problem(reply.status);
  sha = reply.body.content.sha;
}

// ---------- Saving (Editor) ----------

let dirty = false;    // something on screen is not on GitHub yet
let timer = 0;
let saving = null;    // the save that is running, if any

function changed() {
  dirty = true;
  refresh();
  setStatus('Saving…');
  clearTimeout(timer);
  timer = setTimeout(save, SAVE_DELAY);
}

// Resolves to true once everything on screen is on GitHub, or false if that failed.
function save() {
  clearTimeout(timer);
  saving ??= saveAll().finally(() => { saving = null; });
  return saving;
}

async function saveAll() {
  try {
    while (dirty) {   // also picks up changes made during a save
      dirty = false;
      await put();
      if (!dirty) setStatus('Saved');
    }
    return true;
  } catch (error) {
    dirty = true;
    setStatus(`Not saved: ${reason(error)}`, true);
    return false;
  }
}

// ---------- Opening and reloading ----------

const allGood = () => setStatus(device.role === 'editor' ? 'Saved' : 'Up to date');

async function openBudget() {
  const who = device;
  data = null;
  app.replaceChildren(h('p', { class: 'loading' }, 'Loading your budget…'));
  try {
    const result = await load(who);
    if (device !== who) return;
    ({ data, sha } = result);
    showBudget();
    allGood();
  } catch (error) {
    if (device === who) showCannotOpen(reason(error));
  }
}

async function reload(quiet = false) {
  const who = device;
  const before = sha;
  const outdated = () => device !== who || dirty || saving || sha !== before;   // changed here meanwhile
  if (!quiet) setStatus('Updating…');
  try {
    const result = await load(who);
    if (outdated()) return;
    if (result.sha !== sha) {
      ({ data, sha } = result);
      document.querySelector('dialog')?.close();   // an open question was about the old data
      showBudget();
    }
    allGood();
  } catch (error) {
    if (!outdated()) setStatus(`Not updated: ${reason(error)}`, true);
  }
}

document.addEventListener('visibilitychange', async () => {
  if (!device) return;
  if (document.visibilityState === 'hidden') {
    document.activeElement?.blur();   // keeps a number that is still being typed
    if (dirty) save();
  } else if (data) {
    await saving;                     // leaving the app can cut a save off
    if (dirty) save();
    else reload();
  } else openBudget();
});

// While the Viewer's screen stays open, it looks for changes by itself.
setInterval(() => {
  if (data && device?.role === 'viewer' && document.visibilityState === 'visible') reload(true);
}, LIVE_CHECK);

// ---------- Shared pieces of screen ----------

// A small question box. Resolves to true only if the action button is pressed.
function ask({ title, body, action, look }) {
  return new Promise(resolve => {
    const button = (text, answer, style) =>
      h('button', { type: 'button', class: style, click: () => box.close(answer) }, text);
    const box = h('dialog', { class: 'ask', 'aria-labelledby': 'ask-title', 'aria-describedby': 'ask-body' },
      h('h2', { id: 'ask-title' }, ...title),
      h('p', { id: 'ask-body' }, body),
      h('div', { class: 'ask-buttons' }, button('Cancel', 'no', ''), button(action, 'yes', look)));
    box.addEventListener('close', () => {
      box.remove();
      resolve(box.returnValue === 'yes');
    });
    document.body.append(box);
    box.showModal();
  });
}

// A number the Editor can type over. Shows 12,000 at rest and 12000 while typing.
function moneyInput(label, value, commit, optional = false) {
  const none = () => optional && value === 0;
  const read = optional ? parseOptional : parseAmount;
  return h('input', {
    type: 'text', inputmode: 'decimal', enterkeyhint: 'done', autocomplete: 'off', class: 'money',
    'aria-label': label, value: none() ? '' : plain(value), placeholder: optional && 'None',
    focus: event => {
      event.target.value = none() ? '' : value;
      event.target.setSelectionRange(0, 99);   // select() alone is unreliable on iPhone
    },
    blur: event => {
      const typed = read(event.target.value);
      if (typed !== null && typed !== value) {
        value = typed;
        commit(value);
      }
      event.target.value = none() ? '' : plain(value);
    },
    keydown: event => { if (event.key === 'Enter') event.target.blur(); },
  });
}

// A name, an amount and an Add button.
// With an `item` it changes that one: its name and amount, or with `topUp` only an amount to add.
function addForm(what, amountLabel, add, { optional = false, item, topUp = false, action = 'Add' } = {}) {
  const read = optional ? parseOptional : parseAmount;
  const name = h('input', {
    type: 'text', placeholder: what, 'aria-label': what, maxlength: MAX_NAME, required: true,
    dir: 'auto', autocomplete: 'off', enterkeyhint: 'next', value: item?.name,
    keydown: event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();   // go to the amount, do not add yet
      amount.focus();
    },
  });
  const amount = h('input', {
    type: 'text', inputmode: 'decimal', placeholder: amountLabel, 'aria-label': `${amountLabel} in SAR`,
    required: !optional, autocomplete: 'off', enterkeyhint: 'done', value: topUp ? null : item?.amount,
    input: () => amount.setCustomValidity(''),
  });
  const form = h('form', {
    class: topUp ? 'add top-up' : 'add',
    submit: event => {
      event.preventDefault();
      const value = read(amount.value);
      if (!name.value.trim()) {
        name.value = '';
        name.reportValidity();
      } else if (value === null) {
        amount.setCustomValidity('Enter an amount, like 250 or 49.50.');
        amount.reportValidity();
      } else {
        add(cleanName(name.value), value);
        form.reset();
        name.focus();
      }
    },
  }, ...(topUp ? [] : [name]), amount, h('button', { type: 'submit' }, action));
  return form;
}

function signOutButton() {
  return h('button', {
    type: 'button', class: 'quiet',
    click: async () => {
      const body = dirty || saving
        ? 'Your latest changes are not saved yet and will be lost.'
        : 'You need the key to open the budget here again, and GitHub only shows a key once.';
      if (!await ask({ title: ['Sign out of this device?'], body, action: 'Sign out', look: 'danger' })) return;
      localStorage.removeItem(DEVICE);
      device = null;
      location.reload();   // start again with nothing left in memory
    },
  }, 'Sign out of this device');
}

// Starts the next month: keeps the categories, their budgets and the Total, clears the expenses.
async function startNextMonth() {
  const next = monthAfter(data.month);
  const yes = await ask({
    title: [`Start ${monthAndYear(next)}?`],
    body: `${monthName(data.month)}’s expenses will be cleared and spending goes back to SAR\u00a00. `
      + 'Your categories, budgets and Total stay.',
    action: `Start ${monthName(next)}`, look: 'primary',
  });
  // This month's last changes must reach GitHub first. If they cannot, nothing is cleared.
  if (!yes || !await save()) return;
  data.month = next;
  for (const cat of data.cats) cat.items = [];
  showBudget();
  changed();
  scrollTo(0, 0);
}

// ---------- Screens ----------

function showSetup() {
  const error = h('p', { class: 'error', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'primary' }, 'Open budget');
  const field = (label, attributes) => h('label', { class: 'field' }, label, h('input', {
    required: true, autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', ...attributes,
  }));
  const role = (value, label, note) => h('label', { class: 'role' },
    h('input', { type: 'radio', name: 'role', value, required: true }),
    h('span', {}, h('strong', {}, label), note));

  const form = h('form', {
    class: 'setup',
    submit: async event => {
      event.preventDefault();
      const typed = new FormData(form);
      const who = { key: typed.get('key').trim(), role: typed.get('role') };
      error.textContent = '';
      if (!/^\w+$/.test(who.key)) {
        error.textContent = 'That is not a GitHub key. Copy the whole key and paste it again.';
        return;
      }
      submit.disabled = true;
      submit.textContent = 'Checking…';
      try {
        const result = await load(who);
        localStorage.setItem(DEVICE, JSON.stringify(who));
        device = who;
        ({ data, sha } = result);
        showBudget();
        allGood();
      } catch (failure) {
        const text = reason(failure);
        error.textContent = `${text[0].toUpperCase()}${text.slice(1)}.`;
        submit.disabled = false;
        submit.textContent = 'Open budget';
      }
    },
  },
  h('h1', {}, 'Set up this device'),
  h('p', {}, 'You only do this once. The key is saved on this device and nowhere else.'),
  field('Key', { name: 'key', type: 'password' }),
  h('fieldset', {}, h('legend', {}, 'Who uses this device?'),
    role('editor', 'Editor', 'Can change everything'),
    role('viewer', 'Viewer', 'Can only look')),
  error, submit);

  app.replaceChildren(form);
}

function showCannotOpen(why) {
  const hint = why === 'key rejected' ? ' It may have expired. Sign out below, then enter a new key.' : '';
  app.replaceChildren(h('section', { class: 'cannot' },
    h('h1', {}, 'The budget did not open'),
    h('p', {}, `${why[0].toUpperCase()}${why.slice(1)}.${hint}`),
    h('button', { type: 'button', class: 'primary', click: openBudget }, 'Try again'),
    signOutButton()));
}

function showBudget() {
  const canEdit = device.role === 'editor';
  const openNames = new Set([...app.querySelectorAll('details[open]')].map(row => row.cat.name));

  // Top: the ring with what is left
  const circle = look => svg('circle', { class: look, cx: 100, cy: 100, r: 88, pathLength: 100 });
  const spentArc = circle('arc-spent');
  const leftArc = circle('arc-left');
  const drawing = svg('svg', { viewBox: '0 0 200 200', 'aria-hidden': 'true' }, leftArc, spentArc);
  const ringLabel = h('span', { class: 'ring-label' });
  const ringValue = h('strong', { class: 'ring-value' });
  const ring = h('div', { class: 'ring' }, drawing,
    h('p', { class: 'ring-text' }, ringLabel, ringValue, h('span', { class: 'unit' }, 'SAR')));

  // Three cards
  const totalValue = canEdit
    ? moneyInput('Total budget in SAR', data.total, n => { data.total = n; changed(); })
    : h('span', { class: 'money' });
  const spentValue = h('span', { class: 'money' });
  const leftValue = h('span', { class: 'money' });
  const leftLabel = h('dt', {});
  const card = (look, label, value, click) =>
    h('div', { class: `stat ${look}`, click }, label, h('dd', {}, value, h('span', { class: 'unit' }, 'SAR')));
  const stats = h('dl', { class: 'stats' },
    card('', h('dt', {}, 'Total'), totalValue, canEdit && (() => totalValue.focus())),
    card('key-spent', h('dt', {}, 'Spent'), spentValue),
    card('key-left', leftLabel, leftValue));

  // The categories
  const rows = h('div', { class: 'cats' }, ...data.cats.map(cat => categoryRow(cat, canEdit, openNames.has(cat.name))));
  const none = h('p', { class: 'empty' }, 'No categories yet.');

  refresh = () => {
    const spent = spentInAll();
    const left = round(data.total - spent);
    const over = left < 0;
    const share = over ? 100 : data.total ? (spent / data.total) * 100 : 0;

    // Two arcs with a small gap. A sliver always stays visible, so 99.9% never looks like 100%.
    const gap = share > 0 && share < 100 ? 0.7 : 0;
    const end = gap ? Math.min(Math.max(share, 1.5), 98.5) : share;
    const dash = length => (length === 100 ? 'none' : `${length} 200`);
    spentArc.setAttribute('stroke-dasharray', dash(end - gap));
    spentArc.setAttribute('stroke-dashoffset', -gap / 2);
    leftArc.setAttribute('stroke-dasharray', dash(100 - end - gap));
    leftArc.setAttribute('stroke-dashoffset', -(end + gap / 2));
    spentArc.toggleAttribute('hidden', share === 0);
    leftArc.toggleAttribute('hidden', share === 100);

    ring.classList.toggle('over', over);
    stats.classList.toggle('over', over);
    ringLabel.textContent = leftLabel.textContent = over ? 'Over by' : 'Left';
    ringValue.textContent = leftValue.textContent = plain(Math.abs(left));
    spentValue.textContent = plain(spent);
    if (!canEdit) totalValue.textContent = plain(data.total);
    // The type shrinks to fit long amounts, and the three cards always match.
    ring.style.setProperty('--digits', ringValue.textContent.length);
    stats.style.setProperty('--digits', Math.max(...[data.total, spent, Math.abs(left)].map(n => plain(n).length)));

    for (const row of rows.children) row.refresh();
    none.hidden = data.cats.length > 0;
  };

  app.replaceChildren(
    h('header', {},
      h('div', {}, h('h1', {}, monthAndYear(data.month)), statusLine),
      h('span', { class: canEdit ? 'pill edit' : 'pill' }, canEdit ? 'EDIT' : 'VIEW ONLY')),
    ring, stats,
    h('h2', {}, 'Categories'), none, rows,
    ...(canEdit ? [
      h('section', { class: 'new-cat' }, h('h3', {}, 'New category ', h('small', {}, 'budget is optional')),
        addForm('Category', 'Budget', (name, budget) => {
          const cat = { name, budget, items: [] };
          data.cats.push(cat);
          rows.append(categoryRow(cat, canEdit, false));
          changed();
        }, { optional: true })),
      h('button', { type: 'button', class: 'new-month', click: startNextMonth }, 'New month'),
    ] : []),
    h('footer', {}, signOutButton()));
  refresh();
}

function categoryRow(cat, canEdit, isOpen) {
  const left = h('span', { class: 'cat-left' });
  const sums = h('span', { class: 'cat-sums' });
  const fill = h('span', { class: 'fill' });
  const none = h('p', { class: 'empty' }, 'No expenses yet.');
  const items = h('ul', { class: 'items' });

  const itemRow = item => {
    const line = h('li', {}, h('bdi', {}, item.name), h('span', { class: 'amount' }, sar(item.amount)));
    if (!canEdit) return line;

    // The plus and the pencil open a small form under the expense. The same button closes it again.
    const opener = (icon, label, action, options, change) => {
      const button = iconButton(icon, `${label} ${item.name}`, () => {
        const wasOpen = button.getAttribute('aria-expanded') === 'true';
        items.querySelector('form')?.remove();
        items.querySelector('[aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
        if (wasOpen) return;
        button.setAttribute('aria-expanded', 'true');
        line.append(addForm('Expense', options.topUp ? 'Amount to add' : 'Amount', (name, amount) => {
          change(name, amount);
          line.replaceWith(itemRow(item));
          changed();
        }, { item, action, ...options }));
        const field = line.querySelector('[inputmode]');
        field.focus();
        field.setSelectionRange(0, 99);
      });
      button.setAttribute('aria-expanded', 'false');
      return button;
    };
    line.append(h('span', { class: 'tools' },
      opener(PLUS, 'Top up', 'Add', { topUp: true }, (name, amount) => { item.amount = round(item.amount + amount); }),
      opener(PENCIL, 'Edit', 'Save', {}, (name, amount) => { Object.assign(item, { name, amount }); }),
      iconButton(CROSS, `Delete ${item.name}`, () => {
        cat.items = cat.items.filter(other => other !== item);
        line.remove();
        changed();
      })));
    return line;
  };
  items.append(...cat.items.map(itemRow));

  const row = h('details', { class: 'cat', open: isOpen },
    h('summary', {},
      h('bdi', { class: 'cat-name' }, cat.name), left,
      h('span', { class: 'bar', 'aria-hidden': 'true' }, fill), sums),
    h('div', { class: 'cat-body' }, items, none));

  if (canEdit) {
    row.lastChild.append(
      addForm('Expense', 'Amount', (name, amount) => {
        const item = { name, amount };
        cat.items.push(item);
        items.append(itemRow(item));
        changed();
      }),
      h('div', { class: 'cat-tools' },
        h('label', {}, 'Budget', moneyInput(`Budget for ${cat.name} in SAR`, cat.budget, n => { cat.budget = n; changed(); }, true)),
        h('button', {
          type: 'button', class: 'quiet',
          click: async () => {
            const count = cat.items.length;
            const yes = await ask({
              title: ['Delete ', h('bdi', {}, cat.name), '?'],
              body: count ? `Its ${count === 1 ? 'expense' : `${count} expenses`} will be deleted too.` : 'It has no expenses.',
              action: 'Delete category', look: 'danger',
            });
            if (!yes) return;
            data.cats = data.cats.filter(other => other !== cat);
            row.remove();
            changed();
          },
        }, 'Delete category')));
  }

  row.cat = cat;
  row.refresh = () => {
    const spent = spentIn(cat);
    const limited = cat.budget > 0;   // a budget of 0 means none is set
    const over = limited && spent > cat.budget;
    row.classList.toggle('over', over);
    row.classList.toggle('no-budget', !limited);
    left.textContent = limited ? `${sar(round(Math.abs(cat.budget - spent)))} ${over ? 'over' : 'left'}` : `${sar(spent)} spent`;
    sums.textContent = limited ? `${sar(spent)} / ${plain(cat.budget)}` : 'No budget set';
    fill.style.width = `${over ? 100 : limited ? (spent / cat.budget) * 100 : 0}%`;
    none.hidden = cat.items.length > 0;
  };
  return row;
}

if (device) openBudget();
else showSetup();
