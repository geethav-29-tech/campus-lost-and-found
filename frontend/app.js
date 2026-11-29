'use strict';

const categories = ['Electronics', 'ID & Cards', 'Bottles', 'Bags', 'Books', 'Clothing', 'Other'];
const query = selector => document.querySelector(selector);
const modal = query('#modal');
const modalBody = query('#modal-body');
const accountButton = query('#account-button');
const dashboardButton = query('#dashboard-button');
const adminButton = query('#admin-button');
const reports = query('#reports');
const search = query('#search');
const categoryFilter = query('#category-filter');
let session = null;
let currentType = '';
let browseVersion = 0;
let modalVersion = 0;
let toastTimer;

function element(tag, text, className) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function button(label, action, className = 'button') {
  const result = element('button', label, className);
  result.type = 'button';
  result.addEventListener('click', action);
  return result;
}

function formatDate(date) {
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    .format(new Date(date + 'T00:00:00'));
}

function imageFor(item, className) {
  if (!item.imageUrl) return element('div', item.category, 'image-placeholder');
  const image = element('img', '', className);
  image.src = item.imageUrl;
  image.alt = '';
  image.loading = 'lazy';
  image.addEventListener('error', () => image.replaceWith(element('div', item.category, 'image-placeholder')), { once: true });
  return image;
}

function badge(text) {
  return element('span', text, 'badge ' + text);
}

function fillCategories(select) {
  for (const category of categories) select.add(new Option(category, category));
}

async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch('/api' + path, {
    method, headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: response.status });
  return data;
}

function toast(message) {
  const node = query('#toast');
  clearTimeout(toastTimer);
  node.textContent = message;
  node.hidden = false;
  toastTimer = setTimeout(() => { node.hidden = true; }, 4800);
}

function setSession(user) {
  session = user;
  accountButton.textContent = user ? 'Sign out' : 'Sign in';
  dashboardButton.hidden = !user;
  adminButton.hidden = !user?.isAdmin;
}

function show(title, content) {
  modalVersion += 1;
  query('#modal-title').textContent = title;
  modalBody.replaceChildren(content);
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
  content.querySelector?.('input, textarea, select')?.focus();
  return modalVersion;
}

function showError(form, error) {
  const target = form.querySelector('.form-error');
  target.textContent = error.status ? error.message : error.message === 'Failed to fetch'
    ? 'Cannot reach the server. Check your connection and try again.' : error.message;
  target.hidden = false;
}

function submit(form, handler) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submitButton = form.querySelector('[type="submit"]');
    const errorBox = form.querySelector('.form-error');
    submitButton.disabled = true;
    errorBox.hidden = true;
    try {
      await handler(Object.fromEntries(new FormData(form)));
    } catch (error) {
      if (error.status === 401 && session) setSession(null);
      showError(form, error);
    } finally {
      submitButton.disabled = false;
    }
  });
}

function openAuth(mode = 'login', after) {
  const form = query('#auth-template').content.firstElementChild.cloneNode(true);
  const register = mode === 'register';
  form.querySelector('[data-register]').hidden = !register;
  form.elements.name.disabled = !register;
  form.elements.name.required = register;
  form.elements.password.autocomplete = register ? 'new-password' : 'current-password';
  form.elements.password.minLength = register ? 8 : 0;
  form.querySelector('.form-submit').textContent = register ? 'Create account' : 'Sign in';
  const switchMode = form.querySelector('.mode-switch');
  switchMode.textContent = register ? 'Already have an account? Sign in' : 'New here? Create an account';
  switchMode.addEventListener('click', () => openAuth(register ? 'login' : 'register', after));
  const version = show(register ? 'Create an account' : 'Sign in', form);
  submit(form, async body => {
    const { user } = await api('/auth/' + mode, { method: 'POST', body });
    setSession(user);
    toast('Signed in as ' + user.name);
    if (version !== modalVersion || !modal.open) return;
    if (after) await after();
    else modal.close();
  });
}

function readPhoto(file) {
  if (!file?.size) return Promise.resolve(null);
  if (file.size > 1024 * 1024 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    return Promise.reject(new Error('Choose a JPG, PNG, or WebP photo of at most 1 MB.'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('The photo could not be read.'));
    reader.readAsDataURL(file);
  });
}

function openReport() {
  if (!session) return openAuth('login', openReport);
  const form = query('#report-template').content.firstElementChild.cloneNode(true);
  fillCategories(form.elements.category);
  form.elements.date.max = new Date().toISOString().slice(0, 10);
  form.elements.date.value = form.elements.date.max;
  const version = show('Report an item', form);
  submit(form, async ({ photo, ...fields }) => {
    const { item } = await api('/items', { method: 'POST', body: { ...fields, photo: await readPhoto(photo) } });
    toast('Your report was published.');
    search.value = '';
    categoryFilter.value = '';
    setType('');
    if (modal.open && version === modalVersion) await openDetails(item.id);
  });
}

function renderCard(item) {
  const card = element('article', '', 'report');
  const cover = element('div', '', 'report-cover');
  cover.append(imageFor(item));
  const body = element('div', '', 'card-body');
  const title = element('h3');
  const open = button(item.title, () => openDetails(item.id), 'card-open');
  const arrow = element('span', '↗', 'card-arrow');
  arrow.setAttribute('aria-hidden', 'true');
  title.append(open, arrow);
  body.append(title, element('p', item.location + ' · ' + formatDate(item.date)));
  card.append(cover, badge(item.status === 'resolved' ? 'resolved' : item.type), body);
  return card;
}

async function loadReports() {
  const version = ++browseVersion;
  const params = new URLSearchParams({ type: currentType, category: categoryFilter.value, q: search.value.trim() });
  reports.setAttribute('aria-busy', 'true');
  try {
    const { items } = await api('/items?' + params);
    if (version !== browseVersion) return;
    query('#results-count').textContent = items.length + (items.length === 1 ? ' report' : ' reports');
    reports.replaceChildren(...items.map(renderCard));
    if (!items.length) {
      reports.append(element('p', 'No reports match. Try a different search or filter.', 'empty'));
    }
  } catch {
    if (version !== browseVersion) return;
    query('#results-count').textContent = 'Reports unavailable';
    reports.replaceChildren(button('Try again', loadReports, 'empty'));
  } finally {
    if (version === browseVersion) reports.setAttribute('aria-busy', 'false');
  }
}

function setType(type) {
  currentType = type;
  document.querySelectorAll('[data-type]').forEach(control => {
    control.setAttribute('aria-pressed', String(control.dataset.type === type));
  });
  void loadReports();
}

function claimForm(item) {
  const form = element('form', '', 'stack');
  const label = element('label', 'How can you identify this item?');
  const field = element('textarea');
  Object.assign(field, { name: 'message', rows: 3, required: true, minLength: 10, maxLength: 500 });
  label.append(field);
  const error = element('p', '', 'form-error');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  const send = element('button', 'Send claim', 'button');
  send.type = 'submit';
  form.append(label, error, send);
  const version = show('Claim an item', form);
  submit(form, async body => {
    await api('/items/' + item.id + '/claims', { method: 'POST', body });
    toast('Claim sent. Check My activity for updates.');
    if (version === modalVersion && modal.open) await openActivity();
  });
}

async function openDetails(id) {
  const content = element('div', '', 'stack');
  content.append(element('p', 'Loading…', 'muted'));
  const version = show('Report details', content);
  try {
    const { item } = await api('/items/' + encodeURIComponent(id));
    if (!modal.open || version !== modalVersion) return;
    query('#modal-title').textContent = item.title;
    const meta = element('div', '', 'detail-meta');
    meta.append(badge(item.type), badge(item.status), element('span', item.location + ' · ' + formatDate(item.date)));
    content.replaceChildren(meta, element('p', item.description, 'detail-text'));
    if (item.imageUrl) content.prepend(imageFor(item, 'detail-image'));
    if (item.demo) content.append(element('p', 'Example report for demonstration.', 'muted'));
    if (item.type === 'found' && item.status === 'open' && !item.demo) {
      const start = () => claimForm(item);
      content.append(button('Claim this item', () => session ? start() : openAuth('login', start)));
    }
    if (item.type === 'lost' && item.status === 'open') {
      const params = new URLSearchParams({ type: 'found', category: item.category });
      const matches = await api('/items?' + params).catch(() => null);
      if (!matches || !modal.open || version !== modalVersion) return;
      const suggestions = matches.items.filter(candidate => candidate.status === 'open' && !candidate.demo).slice(0, 3);
      if (suggestions.length) {
        content.append(element('h3', 'Found reports in this category'));
        for (const suggestion of suggestions) {
          content.append(button(suggestion.title + ' · ' + suggestion.location, () => openDetails(suggestion.id), 'plain'));
        }
      }
    }
  } catch (error) {
    content.replaceChildren(element('p', error.message, 'form-error'));
  }
}

function activityReport(item, refresh, route = '/items') {
  const box = element('article', '', 'activity-item');
  const title = element('h3');
  title.append(button(item.title, () => openDetails(item.id), 'plain'));
  box.append(title, badge(item.status));
  if (item.status === 'open') {
    box.append(button('Mark as resolved', control => refresh(control.currentTarget, route + '/' + item.id + '/status', 'resolved')));
  }
  for (const claim of item.claims) {
    const row = element('div', '', 'claim');
    row.append(element('h4', claim.name), element('p', claim.message, 'detail-text'), badge(claim.status));
    if (claim.status === 'pending' && item.status === 'open') {
      const actions = element('div', '', 'claim-actions');
      const url = route + '/' + item.id + '/claims/' + claim.id;
      for (const [label, status] of [['Accept claim', 'accepted'], ['Decline claim', 'declined']]) {
        actions.append(button(label, control => refresh(control.currentTarget, url, status)));
      }
      row.append(actions);
    }
    box.append(row);
  }
  return box;
}

async function openAdmin() {
  const content = element('div', '', 'stack');
  content.append(element('p', 'Loading.', 'muted'));
  const version = show('Admin dashboard', content);
  try {
    const { stats, items } = await api('/admin/items');
    if (!modal.open || version !== modalVersion) return;
    const summary = element('dl', '', 'admin-stats');
    for (const [label, count] of [
      ['User reports', stats.reports], ['Open', stats.open], ['Resolved', stats.resolved],
      ['Pending claims', stats.pendingClaims], ['Demo reports', stats.demoReports]
    ]) {
      const tile = element('div');
      tile.append(element('dt', label), element('dd', String(count)));
      summary.append(tile);
    }
    async function refresh(control, url, status) {
      control.disabled = true;
      try {
        await api(url, { method: 'PATCH', body: { status } });
        toast('Status updated.');
        void loadReports();
        if (modal.open && version === modalVersion) await openAdmin();
      } catch (error) {
        if (error.status === 401) setSession(null);
        if (modal.open && version === modalVersion) content.prepend(element('p', error.message, 'form-error'));
      } finally {
        control.disabled = false;
      }
    }
    content.replaceChildren(summary, element('h3', 'User reports'));
    if (!items.length) content.append(element('p', 'No user reports yet.', 'muted'));
    for (const item of items) content.append(activityReport(item, refresh, '/admin/items'));
  } catch (error) {
    if (error.status === 401) setSession(null);
    content.replaceChildren(element('p', error.message, 'form-error'));
  }
}

async function openActivity() {
  if (!session) return openAuth('login', openActivity);
  const content = element('div', '', 'stack');
  content.append(element('p', 'Loading…', 'muted'));
  const version = show('My activity', content);
  try {
    const { items, claims } = await api('/items/mine');
    if (!modal.open || version !== modalVersion) return;
    async function refresh(control, url, status) {
      control.disabled = true;
      try {
        await api(url, { method: 'PATCH', body: { status } });
        toast('Status updated.');
        void loadReports();
        if (modal.open && version === modalVersion) await openActivity();
      } catch (error) {
        if (error.status === 401) setSession(null);
        if (modal.open && version === modalVersion) content.prepend(element('p', error.message, 'form-error'));
      } finally {
        control.disabled = false;
      }
    }
    content.replaceChildren(element('h3', 'My reports'));
    if (!items.length) content.append(element('p', 'You haven’t posted any reports.', 'muted'));
    for (const item of items) content.append(activityReport(item, refresh));
    content.append(element('h3', 'My claims'));
    if (!claims.length) content.append(element('p', 'You haven’t sent any claims.', 'muted'));
    for (const claim of claims) {
      const box = element('article', '', 'activity-item');
      const title = element('h4');
      title.append(button(claim.title, () => openDetails(claim.itemId), 'plain'));
      box.append(title, badge(claim.status), element('p', claim.message, 'detail-text'));
      content.append(box);
    }
    content.append(element('p', 'Account ID: ' + session.id, 'muted help'));
  } catch (error) {
    if (error.status === 401) setSession(null);
    content.replaceChildren(element('p', error.message, 'form-error'));
  }
}

query('#search-form').addEventListener('submit', event => {
  event.preventDefault();
  void loadReports();
  query('#browse').scrollIntoView({ block: 'start' });
});
search.addEventListener('search', () => { if (!search.value) void loadReports(); });
fillCategories(categoryFilter);
categoryFilter.addEventListener('change', loadReports);
document.querySelectorAll('[data-type]').forEach(control => {
  control.addEventListener('click', () => setType(control.dataset.type));
});
document.querySelectorAll('[data-report]').forEach(control => control.addEventListener('click', openReport));
dashboardButton.addEventListener('click', openActivity);
adminButton.addEventListener('click', openAdmin);
query('#modal-close').addEventListener('click', () => modal.close());
accountButton.addEventListener('click', async () => {
  if (!session) return openAuth();
  try {
    await api('/auth/logout', { method: 'POST' });
    setSession(null);
    toast('Signed out.');
  } catch {
    toast('Could not sign out. Try again.');
  }
});

Promise.allSettled([
  loadReports(),
  api('/auth/me').then(({ user }) => { if (!session) setSession(user); })
]);
