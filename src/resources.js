import { dict } from './i18n.js';

/**
 * Public learning resources.
 *
 * To add an article later:
 * 1. Create root <slug>.html (bilingual via existing i18n toggle)
 * 2. Add i18n strings in src/i18n.js
 * 3. Add the HTML file to vite.config.js rollup input and public/sitemap.xml
 * 4. Append an entry to `resourceArticles` below, using tag ids from `resourceTags`
 *
 * Only published public pages belong here. Unpublished drafts stay off this list.
 */
export const resourceTags = [
  { id: 'learner-hours', zh: '學禁時間', en: 'Learner riding hours' },
  { id: 'learner-licence', zh: '學牌', en: "Learner's licence" },
  { id: 'test-technique', zh: '考試技巧', en: 'Test technique' },
  { id: 'left-right-feet', zh: '左腳右腳', en: 'Left and right feet' },
  { id: 'stopping', zh: '停車', en: 'Stopping' },
  { id: 'rear-brake', zh: '尾掣', en: 'Rear brake' },
  { id: 'figure-eight', zh: '打8字', en: 'Figure-of-eight' },
  { id: 'congestion', zh: '塞車', en: 'Congestion' },
];

export const resourceArticles = [
  {
    id: 'learner-riding-hours',
    href: './learner-riding-hours.html',
    titleKey: 'resourcesIndex.hoursTitle',
    summaryKey: 'resourcesIndex.hoursDesc',
    ctaKey: 'resourcesIndex.hoursCta',
    altKey: 'resourceHours.alt',
    tags: ['learner-hours', 'learner-licence'],
    imageZh: './resources/learner-riding-hours-zh.png',
    imageEn: './resources/learner-riding-hours-en.png',
    width: 1653,
    height: 2339,
  },
];

const TAG_BY_ID = Object.fromEntries(resourceTags.map((tag) => [tag.id, tag]));

export function getTag(id) {
  return TAG_BY_ID[id] || null;
}

export function tagsFor(article) {
  return (article.tags || []).map(getTag).filter(Boolean);
}

export function usedTags(articles = resourceArticles) {
  const seen = new Set();
  const list = [];
  for (const article of articles) {
    for (const tag of tagsFor(article)) {
      if (seen.has(tag.id)) continue;
      seen.add(tag.id);
      list.push(tag);
    }
  }
  return list;
}

function lookup(lang, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), dict[lang]);
}

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/['’‘`]/g, "'");
}

function fill(template, values) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) =>
    values[key] == null ? '' : String(values[key])
  );
}

export function searchText(article) {
  const parts = [];
  for (const lang of ['zh', 'en']) {
    parts.push(lookup(lang, article.titleKey), lookup(lang, article.summaryKey));
  }
  for (const tag of tagsFor(article)) {
    parts.push(tag.zh, tag.en, tag.id);
  }
  if (Array.isArray(article.keywords)) parts.push(...article.keywords);
  return parts.filter(Boolean).join('\n');
}

export function filterResources({ q = '', tag = '', articles = resourceArticles } = {}) {
  const query = normalize(q).trim();
  const tagId = String(tag || '').trim();
  return articles.filter((article) => {
    if (tagId && !(article.tags || []).includes(tagId)) return false;
    if (!query) return true;
    return normalize(searchText(article)).includes(query);
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function tagHref(tagId) {
  return `./resources.html?tag=${encodeURIComponent(tagId)}`;
}

function tagPillsHtml(article, lang, { linked = true } = {}) {
  return tagsFor(article)
    .map((tag) => {
      const label = escapeHtml(tag[lang] || tag.zh);
      if (!linked) return `<span class="resource-tag">${label}</span>`;
      return `<a class="resource-tag" href="${tagHref(tag.id)}">${label}</a>`;
    })
    .join('');
}

function readState() {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get('q') || '',
    tag: params.get('tag') || '',
  };
}

function writeState({ q, tag }) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (tag) params.set('tag', tag);
  const next = params.toString();
  const url = `${window.location.pathname}${next ? `?${next}` : ''}${window.location.hash}`;
  window.history.replaceState(null, '', url);
}

function cardHtml(article, lang) {
  const title = escapeHtml(lookup(lang, article.titleKey) || '');
  const summary = escapeHtml(lookup(lang, article.summaryKey) || '');
  const cta = escapeHtml(lookup(lang, article.ctaKey) || '');
  const alt = escapeHtml(lookup(lang, article.altKey) || title);
  const zhHidden = lang === 'zh' ? '' : ' hidden';
  const enHidden = lang === 'en' ? '' : ' hidden';
  return `
    <article class="resource-card" data-resource-id="${escapeHtml(article.id)}">
      <a class="resource-card-media" href="${escapeHtml(article.href)}">
        <img
          data-lang-only="zh"
          src="${escapeHtml(article.imageZh)}"
          alt="${lang === 'zh' ? alt : ''}"
          width="${article.width}"
          height="${article.height}"
          ${zhHidden}
        />
        <img
          data-lang-only="en"
          src="${escapeHtml(article.imageEn)}"
          alt="${lang === 'en' ? alt : ''}"
          width="${article.width}"
          height="${article.height}"
          ${enHidden}
        />
      </a>
      <div class="resource-card-body">
        <h2>${title}</h2>
        <p>${summary}</p>
        <div class="resource-tag-list">${tagPillsHtml(article, lang)}</div>
        <a class="btn btn-navy" href="${escapeHtml(article.href)}">${cta}</a>
      </div>
    </article>
  `;
}

function renderFilters(lang, state) {
  const root = document.querySelector('[data-resource-filters]');
  if (!root) return;
  const tags = usedTags();
  if (!tags.length) {
    root.hidden = true;
    root.innerHTML = '';
    return;
  }
  root.hidden = false;
  const label = escapeHtml(lookup(lang, 'resourcesIndex.tagsLabel') || '');
  root.innerHTML = `
    <p class="resource-filter-label">${label}</p>
    <div class="resource-tag-list">
      ${tags
        .map((tag) => {
          const active = state.tag === tag.id ? ' is-active' : '';
          const current = state.tag === tag.id ? 'true' : 'false';
          return `<a class="resource-tag${active}" href="${tagHref(tag.id)}" data-tag-filter="${escapeHtml(
            tag.id
          )}" aria-current="${current}">${escapeHtml(tag[lang] || tag.zh)}</a>`;
        })
        .join('')}
    </div>
  `;
}

function renderStatus(lang, state, matches) {
  const status = document.querySelector('[data-resource-status]');
  if (!status) return;
  const d = dict[lang].resourcesIndex;
  const tag = getTag(state.tag);
  const filtering = Boolean(state.q || state.tag);
  if (!filtering) {
    status.hidden = true;
    status.innerHTML = '';
    return;
  }
  status.hidden = false;
  if (!matches.length) {
    status.textContent = d.noResults;
    return;
  }
  const countText =
    matches.length === 1 ? d.resultCountOne : fill(d.resultCount, { count: matches.length });
  const tagText = tag ? fill(d.filterByTag, { tag: tag[lang] || tag.zh }) : '';
  status.textContent = [tagText, countText].filter(Boolean).join(' · ');
}

function syncSearchUi(lang, state) {
  const form = document.querySelector('[data-resource-search]');
  if (!form) return;
  const input = form.querySelector('[name="q"]');
  const clearBtn = form.querySelector('[data-resource-clear]');
  const d = dict[lang].resourcesIndex;
  if (input) {
    if (document.activeElement !== input) input.value = state.q;
    input.setAttribute('placeholder', d.searchPlaceholder);
    input.setAttribute('aria-label', d.searchLabel);
  }
  if (clearBtn) {
    clearBtn.textContent = d.searchClear;
    clearBtn.hidden = !(state.q || state.tag);
  }
}

function paintResources(lang) {
  const index = document.querySelector('[data-resource-index]');
  if (!index) return;
  const state = readState();
  const matches = filterResources(state);
  index.innerHTML = matches.map((article) => cardHtml(article, lang)).join('');
  renderFilters(lang, state);
  renderStatus(lang, state, matches);
  syncSearchUi(lang, state);
}

function currentLang() {
  return document.documentElement.dataset.lang === 'en' ? 'en' : 'zh';
}

function setState(next) {
  writeState(next);
  paintResources(currentLang());
}

function wireSearch() {
  const form = document.querySelector('[data-resource-search]');
  if (!form || form.dataset.wired === '1') return;
  form.dataset.wired = '1';
  const input = form.querySelector('[name="q"]');
  const clearBtn = form.querySelector('[data-resource-clear]');

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const state = readState();
    setState({ ...state, q: input?.value.trim() || '' });
  });

  input?.addEventListener('input', (event) => {
    if (event.isComposing) return;
    const state = readState();
    setState({ ...state, q: input.value });
  });
  input?.addEventListener('compositionend', () => {
    const state = readState();
    setState({ ...state, q: input.value });
  });

  clearBtn?.addEventListener('click', () => {
    if (input) input.value = '';
    setState({ q: '', tag: '' });
  });

  document.querySelector('[data-resource-filters]')?.addEventListener('click', (event) => {
    const link = event.target.closest('[data-tag-filter]');
    if (!link) return;
    event.preventDefault();
    const state = readState();
    const nextTag = link.getAttribute('data-tag-filter') || '';
    setState({ ...state, tag: state.tag === nextTag ? '' : nextTag });
  });
}

export function renderResources(lang) {
  if (!document.querySelector('[data-resource-index]')) return;
  wireSearch();
  paintResources(lang);
}

export function renderArticleTags(lang) {
  document.querySelectorAll('[data-article-tags]').forEach((root) => {
    const id = root.getAttribute('data-article-tags');
    const article = resourceArticles.find((item) => item.id === id);
    if (!article || !tagsFor(article).length) {
      root.hidden = true;
      root.innerHTML = '';
      return;
    }
    const label = escapeHtml(lookup(lang, 'resourcesIndex.tagsLabel') || '');
    root.hidden = false;
    root.innerHTML = `
      <p class="resource-filter-label">${label}</p>
      <div class="resource-tag-list">${tagPillsHtml(article, lang)}</div>
    `;
  });
}
