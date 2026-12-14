/**
 * [INPUT]: ../data.yml (fetched at runtime), ../assets/vendor/js-yaml.min.js, page DOM hooks
 * [OUTPUT]: the standard edition: theme switching, data loading, home stats and features, research filtering, project and reading lists; internal page switches are soft-navigated by swapping <main> so the header piano keeps playing across pages
 * [POS]: single script shared by standard/*.html; renders page-specific sections from data.yml
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  var THEME_KEY = 'orbis:theme';
  var PAGE = document.body.getAttribute('data-page') || 'home';
  var DATA_URL = '../data.yml';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalize(value) {
    return String(value == null ? '' : value)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  function number(value) {
    return Number(value || 0).toLocaleString('en');
  }

  function plural(n, one, many) {
    return number(n) + ' ' + (n === 1 ? one : many);
  }

  function safeUrl(url) {
    var value = String(url || '');
    return /^https?:\/\//i.test(value) ? value : '';
  }

  /* ------------------------------------------------------------------ */
  /* Theme                                                               */
  /* ------------------------------------------------------------------ */
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(theme, persist) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = $('#theme-toggle');
    if (btn) {
      var light = theme === 'light';
      btn.setAttribute('aria-label', light ? 'Switch to dark mode' : 'Switch to light mode');
      btn.setAttribute('title', light ? 'Switch to dark mode' : 'Switch to light mode');
    }
    if (persist) {
      try { localStorage.setItem(THEME_KEY, theme); } catch (e) {}
    }
  }

  function initTheme() {
    var btn = $('#theme-toggle');
    if (btn) {
      btn.addEventListener('click', function () {
        applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true);
      });
    }
    applyTheme(currentTheme(), false);
  }

  /* ------------------------------------------------------------------ */
  /* Data                                                               */
  /* ------------------------------------------------------------------ */
  var dataPromise = null;

  function loadData() {
    if (dataPromise) return dataPromise;
    dataPromise = fetch(DATA_URL, { cache: 'no-cache' })
      .then(function (response) {
        if (!response.ok) throw new Error('data.yml returned ' + response.status);
        return response.text();
      })
      .then(function (text) {
        var parsed = window.jsyaml ? window.jsyaml.load(text) : null;
        var list = parsed && Array.isArray(parsed.institutions) ? parsed.institutions : [];
        if (!list.length) throw new Error('data.yml has no institutions');
        return normalizeData(list);
      })
      .catch(function (error) {
        var box = $('[data-data-error]');
        if (box) {
          box.hidden = false;
          box.textContent = 'The collection could not be loaded. ' + error.message + '.';
        }
        throw error;
      });
    return dataPromise;
  }

  // sites carry tags as { fields, kind, tech }; an old flat array is treated
  // as fields so a half-migrated file still renders.
  function tagGroups(raw) {
    var groups = { fields: [], kind: [], tech: [] };
    if (Array.isArray(raw)) {
      groups.fields = raw.filter(Boolean);
    } else if (raw && typeof raw === 'object') {
      ['fields', 'kind', 'tech'].forEach(function (key) {
        groups[key] = Array.isArray(raw[key]) ? raw[key].filter(Boolean) : [];
      });
    }
    return groups;
  }

  function normalizeData(list) {
    var institutions = list.filter(function (inst) { return inst && inst.id && inst.name; });
    var items = [];
    institutions.forEach(function (inst) {
      (inst.sites || []).forEach(function (site) {
        if (!site || !site.title || !site.url) return;
        var groups = tagGroups(site.tags);
        var tags = groups.fields.concat(groups.kind, groups.tech);
        items.push({
          inst: inst,
          site: site,
          type: site.type || '',
          fields: groups.fields,
          kind: groups.kind,
          tech: groups.tech,
          tags: tags,
          // Start Research searches only the place, city, institution and
          // resource title; Projects and Books search everything below.
          placeHaystack: normalize([
            site.title, site.zh,
            inst.name, inst.zh, inst.city, inst.country, inst.region
          ].join(' ')),
          haystack: normalize([
            site.title, site.zh, site.desc, site.desc_zh, tags.join(' '),
            inst.name, inst.zh, inst.city, inst.country, inst.region
          ].join(' '))
        });
      });
    });
    var countries = new Set(institutions.map(function (i) { return i.country; }).filter(Boolean));
    var regions = new Set(institutions.map(function (i) { return i.region; }).filter(Boolean));
    return {
      institutions: institutions,
      items: items,
      stats: {
        institutions: institutions.length,
        resources: items.length,
        countries: countries.size,
        regions: regions.size
      }
    };
  }

  function regionCounts(items) {
    var counts = new Map();
    items.forEach(function (item) {
      var region = item.inst.region || 'Other';
      counts.set(region, (counts.get(region) || 0) + 1);
    });
    return counts;
  }

  function sortEntries(map) {
    return Array.from(map.entries()).sort(function (a, b) {
      return b[1] - a[1] || a[0].localeCompare(b[0], 'en');
    });
  }

  /* ------------------------------------------------------------------ */
  /* Fragments                                                          */
  /* ------------------------------------------------------------------ */
  // Tags are descriptive only now that the theme filter is gone.
  function tagChips(tags, limit) {
    return (tags || []).slice(0, limit || 3).map(function (tag) {
      return '<span class="tag">' + escapeHtml(tag) + '</span>';
    }).join('');
  }

  function card(item) {
    var inst = item.inst;
    var site = item.site;
    var url = safeUrl(site.url);
    var place = [inst.name, inst.city, inst.country].filter(Boolean).join(' · ');
    var kind = item.kind && item.kind.length ? item.kind[0] : '';
    return '' +
      '<article class="resource-card">' +
        '<p class="meta">' + escapeHtml(place) + '</p>' +
        '<h3><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' + escapeHtml(site.title) + '</a></h3>' +
        (site.desc ? '<p>' + escapeHtml(site.desc) + '</p>' : '') +
        (item.fields.length ? '<div class="tag-row">' + tagChips(item.fields, 3) + '</div>' : '') +
        (kind ? '<span class="kind-mark">' + escapeHtml(kind) + '</span>' : '') +
      '</article>';
  }

  function coverInitials(title) {
    var words = String(title || '').split(/\s+/).filter(Boolean);
    return (words.slice(0, 2).map(function (word) { return word.charAt(0); }).join('') || '·').toUpperCase();
  }

  // Covers are requested from covers/web/ first (360x540 JPEGs made by the
  // build). If that copy is missing, fall back to the untouched originals.
  window.eridaneCoverError = function (img) {
    var id = img.getAttribute('data-cover');
    if (!id) { img.remove(); return; }
    var step = Number(img.getAttribute('data-step') || '0') + 1;
    var exts = ['svg', 'jpg', 'jpeg', 'png'];
    if (step <= exts.length) {
      img.setAttribute('data-step', String(step));
      img.src = 'covers/' + encodeURIComponent(id) + '.' + exts[step - 1];
    } else {
      img.remove();
    }
  };

  function bookCard(item) {
    var site = item.site;
    var inst = item.inst;
    var url = safeUrl(site.url);
    var meta = [inst.name, inst.city].filter(Boolean).join(' · ');
    var id = site.id || '';
    var image = id
      ? '<img src="covers/web/' + encodeURIComponent(id) + '.jpg" data-cover="' + escapeHtml(id) + '" data-step="0" alt="" loading="lazy" decoding="async" onerror="window.eridaneCoverError&&window.eridaneCoverError(this)">'
      : '';
    return '<li class="book-card" data-search="' + escapeHtml(item.haystack || '') + '" data-fields="' + escapeHtml((item.fields || []).join('|')) + '">' +
      '<div class="book-cover">' + image +
        '<span class="cover-fallback" aria-hidden="true">' + escapeHtml(coverInitials(site.title)) + '</span>' +
      '</div>' +
      '<div class="book-body">' +
        '<h3><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener">' + escapeHtml(site.title) + '</a></h3>' +
        '<p class="book-meta">' + escapeHtml(meta) + '</p>' +
        (site.desc ? '<p class="book-desc" title="' + escapeHtml(site.desc) + '">' + escapeHtml(site.desc) + '</p>' : '') +
      '</div>' +
      '</li>';
  }

  function fillStats(data) {
    $$('[data-stat]').forEach(function (el) {
      var key = el.getAttribute('data-stat');
      if (data.stats[key] != null) el.textContent = number(data.stats[key]);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Home                                                               */
  /* ------------------------------------------------------------------ */
  function initHome(data) {
    fillStats(data);

    var projects = data.items.filter(function (item) { return item.type === 'project'; });
    for (var i = projects.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var swap = projects[i];
      projects[i] = projects[j];
      projects[j] = swap;
    }

    var grid = $('#home-featured');
    if (grid) grid.innerHTML = projects.slice(0, 6).map(card).join('');

    var strip = $('#home-regions');
    if (strip) {
      strip.innerHTML = sortEntries(regionCounts(data.items)).map(function (entry) {
        return '<a class="region-card" href="research.html?region=' + encodeURIComponent(entry[0]) + '">' +
          '<span class="region-name">' + escapeHtml(entry[0]) + '</span>' +
          '<span class="region-count">' + number(entry[1]) + '</span>' +
          '</a>';
      }).join('');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Research                                                          */
  /* ------------------------------------------------------------------ */
  function initResearch(data) {
    var pool = data.items.filter(function (item) { return item.type === 'digires'; });
    var params = new URLSearchParams(location.search);
    var state = {
      q: params.get('q') || '',
      continent: params.get('region') || '',
      country: params.get('country') || '',
      city: params.get('city') || '',
      sort: params.get('sort') || 'relevance',
      limit: 24
    };
    if (state.sort !== 'relevance' && state.sort !== 'region') state.sort = 'relevance';

    var form = $('#research-form');
    var input = $('#q');
    var continentSelect = $('#filter-continent');
    var countrySelect = $('#filter-country');
    var citySelect = $('#filter-city');
    var sortSelect = $('#sort');
    var results = $('#results');
    var summary = $('#results-summary');
    var moreWrap = $('#load-more');
    var moreBtn = $('#load-more button');

    if (input) input.value = state.q;
    if (sortSelect) sortSelect.value = state.sort;

    function countBy(items, keyOf) {
      var counts = new Map();
      items.forEach(function (item) {
        var key = keyOf(item);
        if (key) counts.set(key, (counts.get(key) || 0) + 1);
      });
      return counts;
    }

    function sortAlpha(map) {
      return Array.from(map.entries()).sort(function (a, b) {
        return a[0].localeCompare(b[0], 'en');
      });
    }

    function options(entries, current, allLabel) {
      return '<option value="">' + escapeHtml(allLabel) + '</option>' + entries.map(function (entry) {
        return '<option value="' + escapeHtml(entry[0]) + '"' + (entry[0] === current ? ' selected' : '') + '>' +
          escapeHtml(entry[0]) + ' (' + number(entry[1]) + ')</option>';
      }).join('');
    }

    // Continents narrow countries, countries narrow cities; city options carry
    // their country so picking a city without a country stays unambiguous.
    function buildGeography() {
      if (continentSelect) {
        continentSelect.innerHTML = options(sortAlpha(countBy(pool, function (item) {
          return item.inst.region;
        })), state.continent, 'All continents');
      }

      var inContinent = state.continent
        ? pool.filter(function (item) { return item.inst.region === state.continent; })
        : pool;
      var countries = sortAlpha(countBy(inContinent, function (item) { return item.inst.country; }));
      if (state.country && !countries.some(function (entry) { return entry[0] === state.country; })) {
        state.country = '';
      }
      if (countrySelect) {
        countrySelect.innerHTML = options(countries, state.country, 'All countries');
      }

      var cityPool = state.country
        ? inContinent.filter(function (item) { return item.inst.country === state.country; })
        : inContinent;
      var cities = new Map();
      cityPool.forEach(function (item) {
        var city = item.inst.city;
        if (!city) return;
        var key = city + '\u0000' + (item.inst.country || '');
        var entry = cities.get(key);
        if (!entry) {
          entry = { city: city, country: item.inst.country || '', region: item.inst.region || '', count: 0 };
          cities.set(key, entry);
        }
        entry.count++;
      });
      var cityList = Array.from(cities.values()).sort(function (a, b) {
        return a.city.localeCompare(b.city, 'en') || a.country.localeCompare(b.country, 'en');
      });
      if (state.city && !cityList.some(function (entry) { return entry.city === state.city; })) {
        state.city = '';
      }
      if (citySelect) {
        citySelect.innerHTML = '<option value="">All cities</option>' + cityList.map(function (entry) {
          var label = state.country ? entry.city : entry.city + ' — ' + entry.country;
          return '<option value="' + escapeHtml(entry.city) + '" data-country="' + escapeHtml(entry.country) +
            '" data-continent="' + escapeHtml(entry.region) + '"' +
            (entry.city === state.city ? ' selected' : '') + '>' +
            escapeHtml(label) + ' (' + number(entry.count) + ')</option>';
        }).join('');
      }
    }

    function filtered() {
      var tokens = normalize(state.q).split(/\s+/).filter(Boolean);
      return pool.filter(function (item) {
        if (state.continent && item.inst.region !== state.continent) return false;
        if (state.country && item.inst.country !== state.country) return false;
        if (state.city && item.inst.city !== state.city) return false;
        if (tokens.length && !tokens.every(function (token) { return item.placeHaystack.indexOf(token) !== -1; })) return false;
        return true;
      });
    }

    function sortItems(items) {
      return items.slice().sort(function (a, b) {
        if (state.sort === 'region') {
          return (a.inst.region || '').localeCompare(b.inst.region || '', 'en') ||
            a.inst.name.localeCompare(b.inst.name, 'en');
        }
        if (state.q) {
          var token = normalize(state.q);
          var ai = normalize(a.inst.name).indexOf(token);
          var bi = normalize(b.inst.name).indexOf(token);
          if (ai === -1) ai = 9999;
          if (bi === -1) bi = 9999;
          return ai - bi || a.inst.name.localeCompare(b.inst.name, 'en');
        }
        return a.inst.name.localeCompare(b.inst.name, 'en') ||
          a.site.title.localeCompare(b.site.title, 'en');
      });
    }

    function resourceRow(item) {
      var inst = item.inst;
      var url = safeUrl(item.site.url);
      var place = [inst.city, inst.region].filter(Boolean).join(' · ');
      return '<article class="result">' +
        '<div><p class="inst">' + escapeHtml(place) + '</p>' +
        '<h3>' + escapeHtml(inst.name) + '</h3>' +
        (item.site.title ? '<p class="resource-title">' + escapeHtml(item.site.title) + '</p>' : '') +
        '</div>' +
        '<a class="open-icon" href="' + escapeHtml(url) + '" target="_blank" rel="noopener" aria-label="Open resource" title="Open resource">' +
          '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3H3v10h10v-3M9 3h4v4M13 3 7 9" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
        '</a>' +
        '</article>';
    }

    function syncUrl() {
      var query = new URLSearchParams();
      if (state.q) query.set('q', state.q);
      if (state.continent) query.set('region', state.continent);
      if (state.country) query.set('country', state.country);
      if (state.city) query.set('city', state.city);
      if (state.sort !== 'relevance') query.set('sort', state.sort);
      var next = location.pathname + (query.toString() ? '?' + query.toString() : '');
      history.replaceState(null, '', next);
    }

    function render() {
      var items = sortItems(filtered());
      var institutions = new Set(items.map(function (i) { return i.inst.id; }));

      if (summary) {
        summary.innerHTML = '<b>' + number(items.length) + '</b> digital ' + (items.length === 1 ? 'resource' : 'resources') +
          ' in <b>' + number(institutions.size) + '</b> ' + (institutions.size === 1 ? 'institution' : 'institutions');
      }

      if (!results) return;
      if (!items.length) {
        results.innerHTML = '<div class="empty-state"><strong>No digitised resources match these filters.</strong>' +
          'Try a broader search, or reset the filters.</div>';
      } else {
        results.innerHTML = items.slice(0, state.limit).map(resourceRow).join('');
      }

      if (moreWrap && moreBtn) {
        moreWrap.hidden = items.length <= state.limit;
        moreBtn.textContent = 'Load more resources (' + number(Math.max(0, items.length - state.limit)) + ')';
      }
      syncUrl();
    }

    if (form && input) {
      var timer = null;
      form.addEventListener('submit', function (event) {
        event.preventDefault();
        state.q = input.value.trim();
        state.limit = 24;
        render();
      });
      input.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () {
          state.q = input.value.trim();
          state.limit = 24;
          render();
        }, 220);
      });
    }

    if (continentSelect) {
      continentSelect.addEventListener('change', function () {
        state.continent = continentSelect.value;
        state.country = '';
        state.city = '';
        state.limit = 24;
        buildGeography();
        render();
      });
    }

    if (countrySelect) {
      countrySelect.addEventListener('change', function () {
        state.country = countrySelect.value;
        state.city = '';
        state.limit = 24;
        buildGeography();
        render();
      });
    }

    if (citySelect) {
      citySelect.addEventListener('change', function () {
        var option = citySelect.options[citySelect.selectedIndex];
        state.city = citySelect.value;
        if (state.city && option) {
          if (!state.country) state.country = option.getAttribute('data-country') || '';
          if (!state.continent) state.continent = option.getAttribute('data-continent') || '';
        }
        state.limit = 24;
        buildGeography();
        render();
      });
    }

    if (sortSelect) {
      sortSelect.addEventListener('change', function () {
        state.sort = sortSelect.value;
        state.limit = 24;
        render();
      });
    }

    if (moreBtn) {
      moreBtn.addEventListener('click', function () {
        state.limit += 24;
        render();
      });
    }

    var reset = $('#filter-reset');
    if (reset) {
      reset.addEventListener('click', function () {
        state = { q: '', continent: '', country: '', city: '', sort: 'relevance', limit: 24 };
        if (input) input.value = '';
        if (sortSelect) sortSelect.value = 'relevance';
        buildGeography();
        render();
      });
    }

    buildGeography();
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Projects                                                          */
  /* ------------------------------------------------------------------ */
  function initProjects(data) {
    var projects = data.items.filter(function (item) { return item.type === 'project'; });

    var grid = $('#project-grid');
    var count = $('#project-count');
    var search = $('#project-search');
    var fieldSelect = $('#project-field');
    var kindSelect = $('#project-kind');
    var moreWrap = $('#project-more');
    var moreBtn = moreWrap ? $('button', moreWrap) : null;
    var limit = 24;

    function countValues(key) {
      var counts = new Map();
      projects.forEach(function (item) {
        item[key].forEach(function (value) {
          counts.set(value, (counts.get(value) || 0) + 1);
        });
      });
      return Array.from(counts.entries()).sort(function (a, b) {
        return a[0].localeCompare(b[0], 'en');
      });
    }

    function fillSelect(select, entries, allLabel) {
      if (!select) return;
      select.innerHTML = '<option value="">' + escapeHtml(allLabel) + '</option>' + entries.map(function (entry) {
        return '<option value="' + escapeHtml(entry[0]) + '">' + escapeHtml(entry[0]) + ' (' + number(entry[1]) + ')</option>';
      }).join('');
    }

    fillSelect(fieldSelect, countValues('fields'), 'All fields');
    fillSelect(kindSelect, countValues('kind'), 'All types');

    function filtered() {
      var tokens = normalize(search ? search.value.trim() : '').split(/\s+/).filter(Boolean);
      var field = fieldSelect ? fieldSelect.value : '';
      var kind = kindSelect ? kindSelect.value : '';
      return projects.filter(function (item) {
        if (field && item.fields.indexOf(field) === -1) return false;
        if (kind && item.kind.indexOf(kind) === -1) return false;
        return tokens.every(function (token) { return item.haystack.indexOf(token) !== -1; });
      });
    }

    function render() {
      var items = filtered();
      if (count) count.textContent = number(items.length) + ' projects';
      if (!grid) return;
      if (!items.length) {
        grid.innerHTML = '<div class="empty-state"><strong>Nothing matches these filters.</strong>Try another word or a broader field.</div>';
      } else {
        grid.innerHTML = items.slice(0, limit).map(card).join('');
      }
      if (moreWrap && moreBtn) {
        moreWrap.hidden = items.length <= limit;
        moreBtn.textContent = 'Load more projects (' + number(Math.max(0, items.length - limit)) + ')';
      }
    }

    if (search) {
      var timer = null;
      search.addEventListener('input', function () {
        clearTimeout(timer);
        timer = setTimeout(function () { limit = 24; render(); }, 180);
      });
    }
    if (fieldSelect) {
      fieldSelect.addEventListener('change', function () { limit = 24; render(); });
    }
    if (kindSelect) {
      kindSelect.addEventListener('change', function () { limit = 24; render(); });
    }
    if (moreBtn) {
      moreBtn.addEventListener('click', function () { limit += 24; render(); });
    }
    render();
  }

  /* ------------------------------------------------------------------ */
  /* Books                                                              */
  /* ------------------------------------------------------------------ */
  function initBooks(data) {
    var books = data.items.filter(function (item) { return item.type === 'book'; });
    var box = $('#learn-books');
    if (box) box.innerHTML = books.map(bookCard).join('');

    var count = $('[data-learn-count="books"]');
    if (count) count.textContent = number(books.length);

    var search = $('#learn-search');
    var theme = $('#learn-theme');
    var empty = $('#books-empty');

    if (theme) {
      var counts = new Map();
      books.forEach(function (item) {
        item.fields.forEach(function (field) {
          counts.set(field, (counts.get(field) || 0) + 1);
        });
      });
      var options = Array.from(counts.entries()).sort(function (a, b) {
        return a[0].localeCompare(b[0], 'en');
      });
      theme.innerHTML = '<option value="">All themes</option>' + options.map(function (entry) {
        return '<option value="' + escapeHtml(entry[0]) + '">' + escapeHtml(entry[0]) + ' (' + number(entry[1]) + ')</option>';
      }).join('');
    }

    function applyFilters() {
      if (!box) return;
      var tokens = normalize(search ? search.value.trim() : '').split(/\s+/).filter(Boolean);
      var selected = theme ? theme.value : '';
      var shown = 0;
      $$('.book-card', box).forEach(function (cardEl) {
        var fields = (cardEl.getAttribute('data-fields') || '').split('|');
        var themeMatch = !selected || fields.indexOf(selected) !== -1;
        var haystack = normalize(cardEl.getAttribute('data-search') || cardEl.textContent);
        var searchMatch = !tokens.length || tokens.every(function (token) {
          return haystack.indexOf(token) !== -1;
        });
        cardEl.hidden = !(themeMatch && searchMatch);
        if (!cardEl.hidden) shown++;
      });
      if (empty) empty.hidden = shown !== 0;
    }

    if (search) search.addEventListener('input', applyFilters);
    if (theme) theme.addEventListener('change', applyFilters);
    applyFilters();
  }

  /* ------------------------------------------------------------------ */
  /* Curated essays                                                     */
  /* ------------------------------------------------------------------ */
  var curatedHashHandler = null;

  function essayDate(value) {
    if (!value) return '';
    var date = new Date(value + 'T00:00:00Z');
    if (isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
    }).format(date);
  }

  // Curated carries marked.min.js as a script tag, but soft navigation never
  // executes scripts inside the fetched page, so load it on demand too.
  function loadMarked() {
    if (window.marked) return Promise.resolve(window.marked);
    if (window.__curatedMarked) return window.__curatedMarked;
    window.__curatedMarked = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = '../assets/vendor/marked.min.js';
      script.onload = function () {
        if (window.marked) resolve(window.marked);
        else reject(new Error('the Markdown renderer did not initialise'));
      };
      script.onerror = function () { reject(new Error('the Markdown renderer could not be loaded')); };
      document.head.appendChild(script);
    });
    return window.__curatedMarked;
  }

  function initCurated(data) {
    var toc = $('#curated-toc');
    var main = $('#curated-articles');
    var empty = $('#curated-empty');
    if (!toc || !main) return;

    $$('.curated-article', main).forEach(function (article) { article.remove(); });
    toc.innerHTML = '';
    if (empty) { empty.hidden = false; empty.textContent = 'Loading essays…'; }

    var byId = Object.create(null);
    data.items.forEach(function (item) {
      var id = item.site.id;
      if (!id) return;
      (byId[id] = byId[id] || []).push(item);
    });

    var tip = $('#ref-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'ref-tip';
      tip.className = 'ref-tip';
      tip.hidden = true;
      document.body.appendChild(tip);
    }

    function message(text) {
      if (!empty) return;
      empty.hidden = false;
      empty.textContent = text;
    }

    function hideTip() { tip.hidden = true; }

    function showTip(link) {
      var id = link.getAttribute('data-ref');
      var items = byId[id];
      if (!items || !items.length) return;
      var first = items[0];
      var meta = [first.inst.name, first.inst.city].filter(Boolean).join(' · ');
      var note = first.site.desc || first.site.desc_zh || '';
      if (note.length > 240) note = note.slice(0, 237).replace(/\s+\S*$/, '') + '…';
      tip.innerHTML = '<b>' + escapeHtml(first.site.title) + '</b>' +
        (meta ? '<span class="ref-tip-meta">' + escapeHtml(meta) + '</span>' : '') +
        (note ? '<span class="ref-tip-desc">' + escapeHtml(note) + '</span>' : '') +
        (items.length > 1
          ? '<span class="ref-tip-note">Also listed at ' +
            escapeHtml(items.slice(1).map(function (item) { return item.inst.name; }).join(', ')) + '</span>'
          : '');
      tip.hidden = false;
      var rect = link.getBoundingClientRect();
      var width = tip.offsetWidth;
      var height = tip.offsetHeight;
      var left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      var top = rect.bottom + 8;
      if (top + height > window.innerHeight - 12) top = rect.top - height - 8;
      tip.style.left = left + 'px';
      tip.style.top = Math.max(12, top) + 'px';
    }

    // [[site-id]] or [[site-id|label]] -> red bold link with a hover card.
    function linkifyRefs(root) {
      var pattern = /\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g;
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      var nodes = [];
      var node;
      while ((node = walker.nextNode())) {
        if (!pattern.test(node.nodeValue)) continue;
        pattern.lastIndex = 0;
        if (node.parentElement && node.parentElement.closest('pre, code, a')) continue;
        nodes.push(node);
      }
      nodes.forEach(function (textNode) {
        var text = textNode.nodeValue;
        var fragment = document.createDocumentFragment();
        var last = 0;
        var match;
        pattern.lastIndex = 0;
        while ((match = pattern.exec(text))) {
          if (match.index > last) fragment.appendChild(document.createTextNode(text.slice(last, match.index)));
          var id = match[1].trim();
          var label = (match[2] || id).trim();
          var items = byId[id] || byId[id.toLowerCase()];
          var ref;
          if (items && items.length && safeUrl(items[0].site.url)) {
            ref = document.createElement('a');
            ref.href = safeUrl(items[0].site.url);
            ref.target = '_blank';
            ref.rel = 'noopener';
          } else {
            ref = document.createElement('span');
          }
          ref.className = 'ref-link' + (items && items.length ? '' : ' is-missing');
          if (items && items.length) {
            ref.setAttribute('data-ref', id);
            if (items.length > 1) {
              ref.title = items.map(function (item) { return item.inst.name; }).join(' / ');
            }
          } else {
            ref.title = 'Unknown resource id: ' + id;
          }
          ref.textContent = label;
          fragment.appendChild(ref);
          last = match.index + match[0].length;
        }
        if (last < text.length) fragment.appendChild(document.createTextNode(text.slice(last)));
        textNode.parentNode.replaceChild(fragment, textNode);
      });
    }

    var entries = Object.create(null);

    function highlight(slug) {
      $$('.curated-toc-link', toc).forEach(function (link) {
        link.classList.toggle('is-current', link.getAttribute('href') === '#essay-' + slug);
      });
    }

    function setOpen(article, open) {
      article.classList.toggle('is-open', open);
      var button = $('.curated-toggle', article);
      var caret = $('.curated-caret', article);
      if (button) button.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (caret) caret.textContent = open ? '−' : '+';
    }

    function openFromHash() {
      var hash = location.hash.replace(/^#/, '');
      if (!hash || !entries[hash]) return;
      var entry = entries[hash];
      setOpen(entry.article, true);
      highlight(hash.replace(/^essay-/, ''));
      entry.article.scrollIntoView({ block: 'start' });
    }

    function renderEssays(essays) {
      if (empty) empty.hidden = true;
      essays.forEach(function (essay, index) {
        var slug = 'essay-' + essay.slug;
        var article = document.createElement('article');
        article.className = 'curated-article';
        article.id = slug;

        var head = document.createElement('header');
        head.className = 'curated-article-head';
        var date = document.createElement('p');
        date.className = 'curated-date';
        date.textContent = essayDate(essay.date);
        var title = document.createElement('h2');
        title.className = 'curated-title';
        var button = document.createElement('button');
        button.type = 'button';
        button.className = 'curated-toggle';
        button.setAttribute('aria-expanded', index === 0 ? 'true' : 'false');
        button.setAttribute('aria-controls', slug + '-body');
        button.appendChild(document.createTextNode(essay.title));
        var caret = document.createElement('span');
        caret.className = 'curated-caret';
        caret.setAttribute('aria-hidden', 'true');
        caret.textContent = index === 0 ? '−' : '+';
        button.appendChild(caret);
        title.appendChild(button);
        head.appendChild(date);
        head.appendChild(title);

        var body = document.createElement('div');
        body.className = 'curated-body';
        body.id = slug + '-body';
        if (window.marked) {
          body.innerHTML = window.marked.parse(essay.md, { gfm: true, breaks: false });
        } else {
          body.innerHTML = '<p>The Markdown renderer did not load.</p>';
        }
        linkifyRefs(body);

        if (index === 0) article.classList.add('is-open');
        article.appendChild(head);
        article.appendChild(body);
        main.appendChild(article);

        entries[slug] = { article: article, button: button };
        var tocLink = document.createElement('a');
        tocLink.className = 'curated-toc-link' + (index === 0 ? ' is-current' : '');
        tocLink.href = '#' + slug;
        var tocDate = document.createElement('span');
        tocDate.className = 'curated-toc-date';
        tocDate.textContent = essayDate(essay.date);
        var tocTitle = document.createElement('span');
        tocTitle.className = 'curated-toc-title';
        tocTitle.textContent = essay.title;
        tocLink.appendChild(tocDate);
        tocLink.appendChild(tocTitle);
        var item = document.createElement('li');
        item.appendChild(tocLink);
        toc.appendChild(item);

        button.addEventListener('click', function () {
          var open = !article.classList.contains('is-open');
          setOpen(article, open);
          if (open) highlight(essay.slug);
          else if ($('.curated-toc-link.is-current', toc) &&
            $('.curated-toc-link.is-current', toc).getAttribute('href') === '#' + slug) {
            highlight('');
          }
        });
        tocLink.addEventListener('click', function (event) {
          event.preventDefault();
          setOpen(article, true);
          highlight(essay.slug);
          history.replaceState(null, '', '#' + slug);
          article.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });
    }

    function bindTipEvents() {
      main.addEventListener('mouseover', function (event) {
        var link = event.target.closest ? event.target.closest('.ref-link[data-ref]') : null;
        if (link) showTip(link);
      });
      main.addEventListener('mouseout', function (event) {
        var link = event.target.closest ? event.target.closest('.ref-link[data-ref]') : null;
        if (link) hideTip();
      });
      main.addEventListener('focusin', function (event) {
        var link = event.target.closest ? event.target.closest('.ref-link[data-ref]') : null;
        if (link) showTip(link);
      });
      main.addEventListener('focusout', function (event) {
        var link = event.target.closest ? event.target.closest('.ref-link[data-ref]') : null;
        if (link) hideTip();
      });
      if (!window.__curatedTipScroll) {
        window.__curatedTipScroll = true;
        window.addEventListener('scroll', function () {
          var box = document.getElementById('ref-tip');
          if (box) box.hidden = true;
        }, { passive: true });
      }
    }

    bindTipEvents();

    if (curatedHashHandler) window.removeEventListener('hashchange', curatedHashHandler);
    curatedHashHandler = function () { openFromHash(); };
    window.addEventListener('hashchange', curatedHashHandler);

    loadMarked()
      .then(function () {
        return fetch('curated/manifest.json', { cache: 'no-cache' });
      })
      .then(function (response) {
        if (!response.ok) throw new Error('manifest returned ' + response.status);
        return response.json();
      })
      .then(function (manifest) {
        var list = (manifest && manifest.articles) || [];
        if (!list.length) {
          message('No curated essays yet.');
          return null;
        }
        return Promise.all(list.map(function (essay) {
          return fetch('curated/' + encodeURIComponent(essay.file), { cache: 'no-cache' })
            .then(function (response) {
              if (!response.ok) throw new Error(essay.file + ' returned ' + response.status);
              return response.text();
            })
            .then(function (md) {
              return {
                slug: essay.slug,
                title: essay.title,
                date: essay.date,
                // Drop the front matter again: the raw file still carries it.
                md: md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
              };
            });
        })).then(function (essays) {
          renderEssays(essays);
          openFromHash();
        });
      })
      .catch(function (error) {
        message('The curated essays could not be loaded. ' + error.message + '.');
      });
  }

  /* ------------------------------------------------------------------ */
  /* Music                                                              */
  /* ------------------------------------------------------------------ */
  // The About track list drives the shared header player. The player emits
  // piano:track whenever a song starts, so a shuffled from-the-pill track also
  // moves the highlight on the list.
  function initMusic() {
    var player = $('#piano-player');
    var links = $$('.track-link');
    if (!player || !links.length) return;

    function mark(url) {
      var file = String(url || '').split('/').pop();
      var current = null;
      links.forEach(function (link) {
        var match = !!file && link.getAttribute('data-midi').split('/').pop() === file;
        link.classList.toggle('is-active', match);
        link.setAttribute('aria-pressed', match ? 'true' : 'false');
        var row = link.closest('li');
        if (row) row.classList.toggle('is-active', match);
        if (match) current = link;
      });
      if (current) player.title = 'Now playing · ' + current.textContent.trim();
    }

    links.forEach(function (link) {
      link.addEventListener('click', function () {
        var url = link.getAttribute('data-midi');
        var piano = window.GA && window.GA.piano;
        if (!url || !piano) return;
        mark(url);
        piano.load(url).catch(function (error) {
          console.error('[piano]', error);
          mark('');
        });
      });
    });

    if (player.__eridaneTrack) player.removeEventListener('piano:track', player.__eridaneTrack);
    player.__eridaneTrack = function (event) {
      var detail = event.detail || {};
      if (detail.url) mark(detail.url);
    };
    player.addEventListener('piano:track', player.__eridaneTrack);

    // Coming back to About while music is playing should keep the row marked.
    var piano = window.GA && window.GA.piano;
    if (piano && piano.currentUrl) mark(piano.currentUrl);
  }

  /* ------------------------------------------------------------------ */
  /* Brand lockup                                                       */
  /* ------------------------------------------------------------------ */
  function brandInk(el) {
    var range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().width;
  }

  function fitBrands() {
    $$('.brand-text').forEach(function (text) {
      var strong = text.querySelector('strong');
      var em = text.querySelector('em');
      if (!strong || !em || !em.offsetWidth) return;
      em.style.letterSpacing = '0px';
      var target = brandInk(strong);
      var zero = brandInk(em);
      em.style.letterSpacing = '10px';
      var per = (brandInk(em) - zero) / 10;
      if (per > 0) {
        var track = (target - zero) / per;
        em.style.letterSpacing = Math.max(0, Math.min(8, track)).toFixed(2) + 'px';
      } else {
        em.style.letterSpacing = '';
      }
      text.classList.add('is-ready');
    });
  }

  function watchBrands() {
    fitBrands();
    if (document.fonts) {
      if (document.fonts.load) document.fonts.load('400 22px "JSL Ancient"').then(fitBrands, fitBrands);
      if (document.fonts.ready) document.fonts.ready.then(fitBrands);
    }
    var frame = 0;
    window.addEventListener('resize', function () {
      if (frame) return;
      frame = requestAnimationFrame(function () {
        frame = 0;
        fitBrands();
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Page rendering                                                     */
  /* ------------------------------------------------------------------ */
  function renderPage(page, data) {
    if (page === 'home') initHome(data);
    else if (page === 'research') initResearch(data);
    else if (page === 'projects') initProjects(data);
    else if (page === 'books') initBooks(data);
    else if (page === 'curated') initCurated(data);
    else fillStats(data);
    if (page === 'about') initMusic();
    window.__eridaneStandard = data;
  }

  /* ------------------------------------------------------------------ */
  /* Soft navigation                                                    */
  /* ------------------------------------------------------------------ */
  // Every standard page shares the same header, so switching pages by fetching
  // the next document and swapping only <main> keeps the piano player and its
  // AudioContext alive across the whole edition. Any failure falls back to a
  // normal page load.
  var pageCache = {};
  var navSeq = 0;

  function pageHtml(path) {
    if (pageCache[path]) return Promise.resolve(pageCache[path]);
    return fetch(path, { credentials: 'same-origin' }).then(function (response) {
      if (!response.ok) throw new Error('page returned ' + response.status);
      return response.text();
    }).then(function (html) {
      pageCache[path] = html;
      return html;
    });
  }

  function sameEdition(url) {
    if (url.origin !== location.origin) return false;
    var dir = location.pathname.replace(/[^/]*$/, '');
    return url.pathname.indexOf(dir) === 0 && /\.html$/.test(url.pathname);
  }

  function updateNav(pathname) {
    $$('.site-nav a').forEach(function (link) {
      var url = new URL(link.href, location.href);
      if (url.pathname === pathname) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
  }

  function settleScroll(hash) {
    var root = document.documentElement;
    var previous = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    var target = null;
    if (hash) {
      try { target = document.querySelector(hash); } catch (error) { /* bad hash */ }
    }
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
    root.style.scrollBehavior = previous;
  }

  function applyPage(html, target, data) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    var nextMain = doc.getElementById('main');
    var main = document.getElementById('main');
    if (!nextMain || !main) throw new Error('the next page has no main region');
    var page = doc.body.getAttribute('data-page') || 'home';

    main.innerHTML = nextMain.innerHTML;
    document.title = doc.title;
    var description = doc.querySelector('meta[name="description"]');
    var currentDescription = document.querySelector('meta[name="description"]');
    if (description && currentDescription) {
      currentDescription.setAttribute('content', description.getAttribute('content') || '');
    }
    document.body.setAttribute('data-page', page);
    PAGE = page;
    var refTip = document.getElementById('ref-tip');
    if (refTip) refTip.hidden = true;
    updateNav(target.pathname);
    renderPage(page, data);
    settleScroll(target.hash);
  }

  function softNavigate(url, mode, force) {
    var target = new URL(url, location.href);
    var there = target.pathname + target.search;
    var here = location.pathname + location.search;
    if (there === here && !force) {
      if (target.hash) settleScroll(target.hash);
      return;
    }
    var token = ++navSeq;
    Promise.all([pageHtml(target.pathname), loadData()]).then(function (pair) {
      if (token !== navSeq) return;
      var href = there + target.hash;
      if (mode === 'push') history.pushState({ eridane: 1 }, '', href);
      else if (mode === 'replace') history.replaceState({ eridane: 1 }, '', href);
      applyPage(pair[0], target, pair[1]);
    }).catch(function () {
      if (token === navSeq) location.href = target.href;
    });
  }

  function bindSoftNavigation() {
    if (!window.fetch || !window.DOMParser || !window.history || !history.pushState) return;
    document.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var link = event.target.closest ? event.target.closest('a[href]') : null;
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      var url = new URL(link.href, location.href);
      if (!sameEdition(url)) return;
      if (url.pathname + url.search === location.pathname + location.search) {
        // Same page: plain clicks would reload and stop the music; hash links
        // still go through the browser so they scroll normally.
        if (!url.hash) event.preventDefault();
        return;
      }
      event.preventDefault();
      softNavigate(url.href, 'push');
    });
    window.addEventListener('popstate', function () {
      // The URL is already the destination; pages are cached after a first visit.
      softNavigate(location.href, 'none', true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                               */
  /* ------------------------------------------------------------------ */
  function boot() {
    initTheme();
    watchBrands();
    bindSoftNavigation();
    var year = $('#year');
    if (year) year.textContent = String(new Date().getFullYear());

    loadData().then(function (data) {
      try {
        renderPage(PAGE, data);
      } catch (error) {
        var box = $('[data-data-error]');
        if (box) {
          box.hidden = false;
          box.textContent = 'This page could not be rendered. ' + error.message + '.';
        }
        throw error;
      }
    }).catch(function () { /* the data error is already surfaced */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
