/**
 * [INPUT]: GA.WorldMap, GA.StarField/GA.starText, GA.Panel, data-digires.yml, data-projects.yml, DOM declared in index.html
 * [OUTPUT]: the running application: stage, resource-type switch (DigiRes / Project; data-atlas-type digires / project), state, search, selection, untrusted-mode link interception and tooltip, and dismissal of the opening splash after the first painted frame or a boot error; virtual institutions are accepted without coordinates, left out of map clusters and stats, but indexed for search with null clusters
 * [POS]: orchestration layer. It owns user intent; world-map.js, star-field.js and panel.js own rendering.
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  const GA = window.GA;
  const $ = (sel) => document.querySelector(sel);
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const REGION_ORDER = ['Europe', 'North America', 'East Asia', 'Southeast Asia & Oceania', 'Middle East & Africa', 'Latin America'];

  const els = {
    scene: $('#scene'),
    brand: $('#brand'),
    search: $('#search'),
    searchWrap: $('#search-wrap'),
    mobileSearchBtn: $('#mobile-search-btn'),
    mobileMenuBtn: $('#mobile-menu-btn'),
    searchIcon: $('.search-icon'),
    searchKbd: $('.search-kbd'),
    searchClear: $('#search-clear'),
    panel: $('#panel'),
    panelBody: $('#panel-body'),
    panelClose: $('#panel-close'),
    panelTitle: $('#panel-title'),
    panelEyebrow: $('#panel-eyebrow'),
    panelMeta: $('#panel-meta'),
    tooltip: $('#tooltip'),
    tipMeta: $('#tip-meta'),
    tipList: $('#tip-list'),
    tipFoot: $('#tip-foot'),
    counter: $('#counter'),
    catalogTop: $('#catalog-btn-top'),
    typeSwitch: $('#type-switch'),
    stageToggle: $('#stage-toggle'),
    themeToggle: $('#theme-toggle'),
    terminatorToggle: $('#terminator-toggle'),
    untrustedToggle: $('#untrusted-toggle'),
    toast: $('#toast'),
    legend: $('.legend'),
    legendTitle: $('#legend-title'),
    legendScale: $('#legend-scale'),
    legendClasses: $('#legend-classes'),
    legendMono: $('#legend-mono'),
    panelFoot: $('#panel-foot-text'),
    brandStrong: $('.brand-text strong'),
    brandEm: $('.brand-text em'),
    brandText: $('.brand-text'),
    brandMark: $('.brand-mark'),
    doorLink: $('.door-link')
  };

  const toneTargets = [
    els.brandStrong, els.brandEm, els.brandMark,
    els.legendTitle, els.counter, els.doorLink
  ].filter(Boolean);

  const THEME_KEY = 'orbis:theme';
  const TERM_KEY = 'orbis:terminator';
  const STAGE_KEY = 'orbis:stage';
  const UNTRUSTED_KEY = 'orbis:untrusted';
  const TYPE_KEY = 'orbis:atlas-type';
  const mobileHeader = window.matchMedia('(max-width: 1000px)');

  const state = {
    mode: 'none',
    stage: 'world',
    type: 'digires',
    query: '',
    selected: null,
    selectedStar: null,
    matched: new Map(),
    results: [],
    total: 0,
    untrusted: false
  };

  let map = null;
  let panel = null;
  let allInstitutions = [];
  let institutions = [];
  let clusters = [];
  let clusterById = new Map();
  let index = [];
  let catalogGroups = [];
  let stats = { institutions: 0, sites: 0 };
  let worldCounter = '';
  let starTier = { limit: 5, shown: 0, total: 0 };
  let currentLod = 0;
  let tipW = 330;
  let tipH = 140;
  let toneAt = 0;
  let toastTimer = 0;

  // ------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------
  const DATA_FILES = [
    { url: 'data-digires.yml', type: 'digires' },
    { url: 'data-projects.yml', type: 'project' }
  ];

  async function loadInstitutions() {
    if (!window.jsyaml) throw new Error('js-yaml failed to load');
    const docs = await Promise.all(DATA_FILES.map(async (dataset) => {
      const res = await fetch(dataset.url, { cache: 'no-store' });
      if (!res.ok) throw new Error(dataset.url + ' ' + res.status);
      const parsed = window.jsyaml.load(await res.text());
      const list = Array.isArray(parsed) ? parsed : parsed && parsed.institutions;
      if (!Array.isArray(list) || !list.length) throw new Error(dataset.url + ' has no institutions');
      return { dataset, list };
    }));

    const byId = new Map();
    const list = [];
    docs.forEach(({ dataset, list: group }) => {
      const inFile = new Set();
      group.forEach((inst) => {
        if (!inst || !inst.id) throw new Error(dataset.url + ': institution is missing id');
        if (inFile.has(inst.id)) throw new Error(dataset.url + ': duplicate institution id: ' + inst.id);
        inFile.add(inst.id);
        let base = byId.get(inst.id);
        if (!base) {
          base = {};
          Object.keys(inst).forEach((key) => {
            if (key !== 'sites') base[key] = inst[key];
          });
          base.sites = [];
          byId.set(inst.id, base);
          list.push(base);
        } else {
          ['name', 'zh', 'city', 'country', 'region', 'lat', 'lon', 'virtual', 'metro'].forEach((key) => {
            if (base[key] == null && inst[key] != null) base[key] = inst[key];
          });
        }
        if (!Array.isArray(inst.sites)) throw new Error(dataset.url + ': ' + inst.id + ' has no sites list');
        inst.sites.forEach((site) => {
          if (site && !site.type) site.type = dataset.type;
          base.sites.push(site);
        });
      });
    });

    list.forEach((inst, i) => {
      const at = inst && inst.id ? 'institution ' + inst.id : 'institution #' + (i + 1);
      if (!inst || !inst.id || !inst.name || !inst.city || !inst.country) {
        throw new Error('data: ' + at + ' is missing id / name / city / country');
      }
      inst.virtual = inst.virtual === true;
      const hasLat = inst.lat != null && inst.lat !== '';
      const hasLon = inst.lon != null && inst.lon !== '';
      if (inst.virtual || (!hasLat && !hasLon)) {
        inst.lat = null;
        inst.lon = null;
      } else {
        if (!hasLat || !hasLon) throw new Error('data: ' + at + ' has an invalid lat / lon');
        inst.lat = Number(inst.lat);
        inst.lon = Number(inst.lon);
        if (!Number.isFinite(inst.lat) || !Number.isFinite(inst.lon)) {
          throw new Error('data: ' + at + ' has an invalid lat / lon');
        }
      }
      if (!Array.isArray(inst.sites) || (!inst.sites.length && !inst.virtual)) {
        throw new Error('data: ' + at + ' has no sites list');
      }
      inst.zh = inst.zh || '';
      inst.region = inst.region || 'Other';
      inst.sites.forEach((site, j) => {
        const where = at + ' resource #' + (j + 1);
        if (!site || !site.title || !site.url) {
          throw new Error('data: ' + where + ' is missing title / url');
        }
        site.zh = site.zh || '';
        site.desc = site.desc || '';
        site.desc_zh = site.desc_zh || '';
        site.tags = Array.isArray(site.tags)
          ? site.tags
          : (site.tags && typeof site.tags === 'object'
            ? [].concat(site.tags.fields || [], site.tags.kind || [], site.tags.tech || []).filter(Boolean)
            : []);
        site.id = site.id == null ? '' : String(site.id);
        site.manual_filter = site.manual_filter === true;
        site.key = site.id || site.url || site.title;
      });
    });

    return list;
  }

  function storedAtlasType() {
    try {
      const saved = localStorage.getItem(TYPE_KEY);
      return saved === 'project' || saved === 'digires' ? saved : 'digires';
    } catch (e) {
      return 'digires';
    }
  }

  function filterInstitutions(type) {
    const out = [];
    for (const inst of allInstitutions) {
      const sites = inst.sites.filter((site) => site.type === type);
      if (!sites.length) continue;
      const copy = {};
      Object.keys(inst).forEach((key) => {
        if (key !== 'sites') copy[key] = inst[key];
      });
      copy.sites = sites;
      out.push(copy);
    }
    return out;
  }

  function updateTypeButtons() {
    if (!els.typeSwitch) return;
    els.typeSwitch.querySelectorAll('[data-atlas-type]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.getAttribute('data-atlas-type') === state.type));
    });
  }

  function isPlaced(inst) {
    return !inst.virtual && Number.isFinite(inst.lat) && Number.isFinite(inst.lon);
  }

  function updateWorldStats() {
    stats = {
      institutions: institutions.filter(isPlaced).length,
      sites: institutions.reduce((n, i) => n + i.sites.length, 0)
    };
    worldCounter = plural(stats.institutions, 'institution', 'institutions') + ' · ' +
      plural(stats.sites, 'resource', 'resources');
  }

  function applyAtlasType(type, persist) {
    const next = type === 'project' ? 'project' : 'digires';
    state.type = next;
    if (persist) {
      try { localStorage.setItem(TYPE_KEY, next); } catch (e) { /* private mode */ }
    }
    institutions = filterInstitutions(next);
    updateWorldStats();
    updateTypeButtons();
    if (map) rebuildClusters(map.getLodStep(), true);
    updateChrome();
    if (window.__orbis) {
      window.__orbis.institutions = institutions;
      window.__orbis.stats = stats;
    }
  }

  async function boot() {
    if (!window.THREE) throw new Error('Three.js failed to load');

    // The lockup is justified with measured tracking. Keep the tagline hidden
    // until JSL Ancient is actually available, then fit and reveal it in one
    // step, so it never paints at its natural width and snaps later.
    let brandSettled = false;
    const settleBrand = () => {
      if (brandSettled) return;
      brandSettled = true;
      fitBrand();
      if (els.brandText) els.brandText.classList.add('is-ready');
    };
    if (document.fonts && document.fonts.check &&
        document.fonts.check('400 22px "JSL Ancient"')) {
      settleBrand();
    } else if (document.fonts && document.fonts.load) {
      document.fonts.load('400 22px "JSL Ancient"').then(settleBrand, settleBrand);
      setTimeout(settleBrand, 2000);
    } else {
      settleBrand();
    }
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(settleBrand);
    let brandFrame = 0;
    window.addEventListener('resize', () => {
      if (brandFrame) return;
      brandFrame = requestAnimationFrame(() => {
        brandFrame = 0;
        fitBrand();
      });
    });

    allInstitutions = await loadInstitutions();
    state.type = storedAtlasType();
    institutions = filterInstitutions(state.type);
    updateWorldStats();
    els.counter.textContent = worldCounter;
    updateTypeButtons();

    panel = new GA.Panel(
      {
        panel: els.panel,
        body: els.panelBody,
        close: els.panelClose,
        title: els.panelTitle,
        eyebrow: els.panelEyebrow,
        meta: els.panelMeta,
        foot: els.panelFoot
      },
      {
        onClose: closeAll,
        onLocate: locateCluster,
        onLocateStar: focusStar,
        onFilterHover: handleFilterHover
      }
    );

    map = new GA.WorldMap(els.scene, {
      onHover: handleHover,
      onFrame: handleFrame,
      onStarTier: handleStarTier,
      onSelect: (item) => {
        if (state.stage === 'sky') selectStar(item);
        else selectCluster(item);
      },
      onEmpty: () => { if (panel.isOpen) closeAll(); },
      onLodChange: handleLodChange
    });

    if (map.stars) {
      starTier = { limit: 5, shown: map.stars.shownAt(5), total: map.stars.stars.length };
    }

    const step = map.getLodStep();
    map.lodStep = step;
    rebuildClusters(step);

    buildSkyLegend();
    bindUI();
    applyTheme(currentTheme(), false);
    applyTerminator(storedTerminator(), false);
    applyUntrusted(storedUntrusted(), false);
    applyStage(storedStage(), false);
    if (!map.stars && els.stageToggle) els.stageToggle.hidden = true;
    window.__orbis = { map, panel, clusters, stats, institutions, state };
  }

  function rebuildClusters(step, animate) {
    currentLod = step;
    map.setFilter(null);
    clusters = GA.buildClusters(institutions, step);
    clusterById = new Map(clusters.map((c) => [c.id, c]));
    index = buildIndex(clusters);
    catalogGroups = buildCatalog(clusters);
    map.setClusters(clusters, !!animate);
    map.clearHover();

    if (state.mode === 'region' && state.selected) {
      const anchor = state.selected.institutions[0];
      const next = clusters.find((c) => c.institutions.some((i) => i.id === anchor.id));
      if (next) {
        state.selected = next;
        map.setHighlight('none', null, next);
        panel.renderRegion(next);
        panel.open();
        document.body.classList.add('panel-open');
      } else {
        closeAll();
      }
    } else if (state.mode === 'search') {
      state.selected = null;
      state.results = runSearch(state.query);
      state.matched = matchedCounts(state.results);
      map.setHighlight('search', state.matched, null);
      panel.renderSearch(state.query, state.results);
      panel.open();
      document.body.classList.add('panel-open');
    } else if (state.mode === 'catalog') {
      state.selected = null;
      state.matched = new Map();
      map.setHighlight('none', null, null);
      panel.renderCatalog(catalogGroups, stats);
      panel.open();
      document.body.classList.add('panel-open');
    } else {
      state.selected = null;
      state.matched = new Map();
      map.setHighlight('none', null, null);
    }

    if (window.__orbis) window.__orbis.clusters = clusters;
  }

  function handleLodChange(step) {
    if (!map || !institutions.length) return;
    if (state.stage === 'sky') return;
    rebuildClusters(step);
  }

  function buildIndex(list) {
    const out = [];
    const placed = new Set();
    const pushInstitution = (institution, cluster) => {
      placed.add(institution.id);
      for (const site of institution.sites) {
        const hay = [
          site.title, site.zh, site.desc, site.desc_zh, site.tags.join(' '),
          institution.name, institution.zh, institution.city, institution.metro || '',
          institution.country, institution.region, site.url
        ].join(' ').toLowerCase();
        out.push({ cluster, institution, site, hay });
      }
    };
    for (const cluster of list) {
      for (const institution of cluster.institutions) pushInstitution(institution, cluster);
    }
    // Virtual placeholders and coordinate-less (unmapped) institutions have no
    // map cluster but stay searchable.
    for (const institution of institutions) {
      if (!placed.has(institution.id)) pushInstitution(institution, null);
    }
    return out;
  }

  function buildCatalog(list) {
    const groups = new Map();
    for (const cluster of list) {
      for (const institution of cluster.institutions) {
        const region = institution.region || 'Other';
        if (!groups.has(region)) groups.set(region, []);
        groups.get(region).push({ institution, cluster });
      }
    }
    return [...groups.entries()]
      .sort((a, b) => REGION_ORDER.indexOf(a[0]) - REGION_ORDER.indexOf(b[0]))
      .map(([region, items]) => ({
        region,
        items: items.sort((a, b) =>
          a.institution.country.localeCompare(b.institution.country, 'en') ||
          a.institution.city.localeCompare(b.institution.city, 'en')
        )
      }));
  }

  // ------------------------------------------------------------------------
  // Search
  // ------------------------------------------------------------------------
  function runSearch(query) {
    const q = query.toLowerCase();
    const tokens = q.split(/\s+/).filter(Boolean);
    if (!tokens.length) return [];

    return index
      .filter((item) => tokens.every((t) => item.hay.includes(t)))
      .map((item) => ({ ...item, score: scoreItem(item, tokens, q) }))
      .sort((a, b) => b.score - a.score ||
        a.institution.name.localeCompare(b.institution.name, 'en'))
      .map(({ score, ...rest }) => rest);
  }

  function scoreItem(item, tokens, q) {
    const title = item.site.title.toLowerCase();
    const zh = (item.site.zh || '').toLowerCase();
    const inst = (item.institution.name + ' ' + (item.institution.zh || '')).toLowerCase();
    const tags = item.site.tags.join(' ').toLowerCase();
    const place = [item.institution.city, item.institution.metro, item.institution.country, item.institution.region]
      .join(' ').toLowerCase();
    const desc = item.site.desc.toLowerCase();
    const descZh = (item.site.desc_zh || '').toLowerCase();

    let score = 0;
    for (const t of tokens) {
      if (title.includes(t)) score += 6;
      if (zh.includes(t)) score += 5;
      if (inst.includes(t)) score += 4;
      if (tags.includes(t)) score += 4;
      if (place.includes(t)) score += 3;
      if (desc.includes(t)) score += 1;
      if (descZh.includes(t)) score += 1;
    }
    if (title.startsWith(q)) score += 8;
    if (zh.startsWith(q)) score += 6;
    return score;
  }

  function matchedCounts(results) {
    const byCluster = new Map();
    for (const result of results) {
      if (!result.cluster) continue;
      let institutions = byCluster.get(result.cluster.id);
      if (!institutions) {
        institutions = new Set();
        byCluster.set(result.cluster.id, institutions);
      }
      institutions.add(result.institution.id);
    }
    return new Map(
      [...byCluster].map(([clusterId, institutions]) => [clusterId, institutions.size])
    );
  }

  function onSearchInput() {
    const raw = els.search.value;
    els.searchClear.hidden = raw.length === 0;
    const q = raw.trim();

    if (!q) {
      if (state.mode === 'search' || state.mode === 'starsearch') closeAll();
      return;
    }

    state.query = q;

    if (state.stage === 'sky') {
      state.mode = 'starsearch';
      state.selectedStar = null;
      map.setSelectedStar(null);
      const found = map.stars ? map.stars.match(q) : { items: [], total: 0 };
      state.results = found.items;
      state.total = found.total;
      map.clearHover();
      panel.renderStarSearch(q, found.items, found.total);
      panel.open();
      document.body.classList.add('panel-open');
      hideTip();
      syncCatalogToggle();
      return;
    }

    state.mode = 'search';
    state.selected = null;
    state.results = runSearch(q);
    state.matched = matchedCounts(state.results);

    map.setFilter(null);
    map.setHighlight('search', state.matched, null);
    map.clearHover();
    panel.renderSearch(q, state.results);
    panel.open();
    hideTip();
    syncCatalogToggle();
  }

  // ------------------------------------------------------------------------
  // Selection and views
  // ------------------------------------------------------------------------
  function locateCluster(clusterId, resultKey) {
    const cluster = clusterId ? clusterById.get(clusterId) : null;

    if (state.mode === 'search') {
      map.setFilter(null);
      if (cluster) {
        map.panTo(cluster.lat, cluster.lon);
        map.setHighlight('search', state.matched, cluster);
      } else {
        // Virtual institution results have no map marker: only mark the row.
        map.setHighlight('search', state.matched, null);
      }
      panel.markActive(resultKey);
      hideTip();
      return;
    }
    if (!cluster) return;
    selectCluster(cluster);
  }

  function selectCluster(cluster) {
    state.mode = 'region';
    state.selected = cluster;
    state.matched = new Map();
    clearSearchField();

    map.setFilter(null);
    map.setHighlight('none', null, cluster);
    map.panTo(cluster.lat, cluster.lon);
    map.clearHover();
    panel.renderRegion(cluster);
    panel.open();
    document.body.classList.add('panel-open');
    hideTip();
    els.panelBody.scrollTop = 0;
    syncCatalogToggle();
  }

  // A star selection pans, marks the sprite with a ring and opens the record.
  function selectStar(star) {
    if (!star) return;
    state.mode = 'star';
    state.selected = null;
    state.selectedStar = star;
    state.matched = new Map();

    map.setFilter(null);
    map.setHighlight('none', null, null);
    map.setSelectedStar(star);
    // A star from search may belong to a tier the current zoom still hides.
    map.focusOn(star.lat, star.lon,
      Math.max(map.target.zoom, map.zoomForMagnitude(star.mag), 2.4));
    map.clearHover();
    panel.renderStar(star);
    panel.open();
    document.body.classList.add('panel-open');
    hideTip();
    els.panelBody.scrollTop = 0;
    syncCatalogToggle();
  }

  function focusStar(hr) {
    const star = map && map.findStar ? map.findStar(hr) : null;
    if (star) selectStar(star);
  }

  function syncCatalogToggle() {
    if (els.catalogTop) {
      els.catalogTop.setAttribute('aria-pressed', String(state.mode === 'catalog'));
    }
  }

  function openCatalog() {
    state.mode = 'catalog';
    state.selected = null;
    state.matched = new Map();
    clearSearchField();
    map.setFilter(null);
    map.setHighlight('none', null, null);
    map.clearHover();
    panel.renderCatalog(catalogGroups, stats);
    panel.open();
    document.body.classList.add('panel-open');
    hideTip();
    syncCatalogToggle();
  }

  function closeAll() {
    state.mode = 'none';
    state.selected = null;
    state.selectedStar = null;
    state.query = '';
    state.matched = new Map();
    state.results = [];
    state.total = 0;
    clearSearchField();
    panel.close();
    document.body.classList.remove('panel-open');
    map.setFilter(null);
    map.setHighlight('none', null, null);
    map.setSelectedStar(null);
    map.clearHover();
    hideTip();
    syncCatalogToggle();
  }

  function clearSearchField() {
    els.search.value = '';
    els.searchClear.hidden = true;
  }

  // ------------------------------------------------------------------------
  // Tooltip
  // ------------------------------------------------------------------------
  // During search a dot encodes matching institutions, not its total density.
  function displayColor(cluster) {
    if (state.mode === 'search' && state.matched && state.matched.get) {
      const hits = state.matched.get(cluster.id) || 0;
      if (hits > 0) return GA.heatColor(hits);
    }
    return cluster.color;
  }

  function handleHover(item) {
    if (!item) {
      hideTip();
      return;
    }
    if (state.stage === 'sky') {
      handleStarHover(item);
      return;
    }

    const cluster = item;
    const color = displayColor(cluster);
    els.tipMeta.textContent = plural(cluster.institutions.length, 'institution', 'institutions') +
      ' · ' + plural(cluster.totalSites, 'resource', 'resources');

    els.tipList.textContent = '';
    cluster.institutions.forEach((inst) => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'tip-inst-dot';
      dot.style.background = color;
      const main = document.createElement('span');
      main.className = 'tip-inst-main';
      const name = document.createElement('b');
      name.textContent = inst.name;
      const place = document.createElement('span');
      place.textContent = inst.city + ' · ' + inst.country;
      main.append(name, place);
      const count = document.createElement('span');
      count.className = 'tip-inst-n';
      count.textContent = inst.sites.length;
      li.append(dot, main, count);
      els.tipList.append(li);
    });

    const foot = els.tipFoot;
    foot.textContent = '';
    const action = document.createElement('span');
    action.className = 'tip-action';
    action.textContent = 'Click to expand →';
    foot.append(action);

    els.tooltip.classList.remove('is-on');
    els.tooltip.setAttribute('aria-hidden', 'false');
    tipW = els.tooltip.offsetWidth || 330;
    tipH = els.tooltip.offsetHeight || 140;
  }

  function hideTip() {
    els.tooltip.classList.remove('is-on');
    els.tooltip.setAttribute('aria-hidden', 'true');
  }

  // The same tooltip frame carries one star: name, designation, class.
  function handleStarHover(star) {
    const T = GA.starText;
    els.tipMeta.textContent = 'STAR · V ' + T.mag(star.mag) + ' · class ' + (star.cls || '—');

    els.tipList.textContent = '';
    const li = document.createElement('li');
    const dot = document.createElement('span');
    dot.className = 'tip-inst-dot';
    dot.style.background = T.classColor(star.cls);
    const main = document.createElement('span');
    main.className = 'tip-inst-main';
    const name = document.createElement('b');
    name.textContent = T.label(star);
    const sub = document.createElement('span');
    sub.textContent = (star.desig || 'HR ' + star.hr) + ' · ' + (star.sp || 'unclassified');
    main.append(name, sub);
    const n = document.createElement('span');
    n.className = 'tip-inst-n';
    n.textContent = star.cls || '';
    li.append(dot, main, n);
    els.tipList.append(li);

    els.tipFoot.textContent = '';
    const action = document.createElement('span');
    action.className = 'tip-action';
    action.textContent = 'Click for the record →';
    els.tipFoot.append(action);

    els.tooltip.classList.remove('is-on');
    els.tooltip.setAttribute('aria-hidden', 'false');
    tipW = els.tooltip.offsetWidth || 330;
    tipH = els.tooltip.offsetHeight || 140;
  }

  function handleFrame(cluster, screen) {
    if (map && document.body.classList.contains('terminator')) {
      const now = performance.now();
      if (now - toneAt > 250) {
        toneAt = now;
        applyChromeTone();
      }
    }
    if (!cluster || !screen) {
      if (els.tooltip.classList.contains('is-on')) hideTip();
      return;
    }
    if (document.hidden) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mobile = vw < 700;
    const sx = screen.x;
    const sy = screen.y;

    let x;
    let y;
    if (mobile) {
      x = clamp(sx - tipW / 2, 14, vw - tipW - 14);
      y = sy - tipH - 28;
      if (y < 78) y = sy + 28;
      y = clamp(y, 74, vh - tipH - 20);
    } else {
      x = sx + 32;
      y = sy - tipH * 0.46;
      if (x + tipW > vw - 20) x = sx - 32 - tipW;
      if (x < 20) {
        x = clamp(sx - tipW / 2, 20, vw - tipW - 20);
        y = sy + 34;
        if (y + tipH > vh - 72) y = sy - 34 - tipH;
      }
      y = clamp(y, 84, vh - tipH - 72);
    }

    if (!mobile && panel.isOpen) {
      const pr = els.panel.getBoundingClientRect();
      if (pr.width > 340) {
        if (sx < pr.right + 16) { hideTip(); return; }
        if (x < pr.right + 14) x = pr.right + 14;
        if (x + tipW > vw - 16) { hideTip(); return; }
      }
    }

    els.tooltip.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
    els.tooltip.classList.add('is-on');
  }

  // ------------------------------------------------------------------------
  // Brand
  // ------------------------------------------------------------------------
  // The wordmark and its tagline are one block: the tagline is stretched until
  // its ink meets the wordmark's on both sides, whatever metrics the loaded font
  // has. The ink is measured with a Range, because a stretched flex item reports
  // the column width rather than the text width. Tracking is sampled at 0 and at
  // 10px, so the solve is exact and the block can be renamed without retuning.
  function brandInk(el) {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().width;
  }

  function fitBrand() {
    const strong = els.brandStrong;
    const em = els.brandEm;
    if (!strong || !em || !em.offsetWidth) return;  // the tagline hides on narrow screens
    em.style.letterSpacing = '0px';
    const target = brandInk(strong);
    const zero = brandInk(em);
    em.style.letterSpacing = '10px';
    const per = (brandInk(em) - zero) / 10;
    if (!(per > 0)) {
      em.style.letterSpacing = '';
      return;
    }
    const track = (target - zero) / per;
    em.style.letterSpacing = Math.max(0, Math.min(8, track)).toFixed(2) + 'px';
  }

  // ------------------------------------------------------------------------
  // Theme
  // ------------------------------------------------------------------------
  function storedTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved === 'light' || saved === 'dark' ? saved : null;
    } catch (e) {
      return null;
    }
  }

  function currentTheme() {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  }

  // index.html resolves the theme before first paint; this keeps the map, the
  // button state and the browser chrome in agreement whenever it changes.
  function applyTheme(theme, persist) {
    const next = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    if (persist) {
      try { localStorage.setItem(THEME_KEY, next); } catch (e) { /* private mode */ }
    }

    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', next === 'light' ? '#e5e2da' : '#080d17');

    if (els.themeToggle) {
      const toLight = next === 'dark';
      const label = toLight ? 'Switch to light mode' : 'Switch to dark mode';
      els.themeToggle.setAttribute('aria-pressed', String(!toLight));
      els.themeToggle.setAttribute('aria-label', label);
      els.themeToggle.title = label;
    }

    if (map) map.setTheme(next);
    refreshPanel();
    updateChrome();
  }

  function toggleTheme() {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(next, true);
  }

  // Heat dots are inline colors, so an open panel is re-rendered on theme change.
  function refreshPanel() {
    if (!panel || state.mode === 'none') return;
    const top = els.panelBody.scrollTop;
    const active = panel.activeResultKey;
    if (state.mode === 'region' && state.selected) panel.renderRegion(state.selected);
    else if (state.mode === 'search') panel.renderSearch(state.query, state.results);
    else if (state.mode === 'catalog') panel.renderCatalog(catalogGroups, stats);
    else if (state.mode === 'star' && state.selectedStar) panel.renderStar(state.selectedStar);
    else if (state.mode === 'starsearch') panel.renderStarSearch(state.query, state.results, state.total);
    if (active) panel.markActive(active);
    els.panelBody.scrollTop = top;
  }

  // ------------------------------------------------------------------------
  // Stage: the atlas of institutions, or the sky
  // ------------------------------------------------------------------------
  function storedStage() {
    try {
      return localStorage.getItem(STAGE_KEY) === 'sky' ? 'sky' : 'world';
    } catch (e) {
      return 'world';
    }
  }

  // One camera, two catalogues: the stage decides which layer is on screen and
  // which chrome applies. The view never moves, because one column is the same
  // longitude on both spheres; the panel closes, because its subject belongs to
  // the other stage. The two layers dissolve over half a second, and the chrome
  // fades out, changes its words at the moment it is invisible, then fades back.
  const STAGE_SWAP_FALLBACK = 700;
  let stageSeq = 0;
  let stageSwap = null;

  function endStageSwap() {
    if (!stageSwap) return;
    stageSwap.probe.removeEventListener('transitionend', stageSwap.onEnd);
    clearTimeout(stageSwap.timer);
    stageSwap = null;
  }

  function finishStageSwap(seq, next) {
    if (!stageSwap || stageSwap.seq !== seq) return;
    endStageSwap();
    commitStageChrome(next);
    document.body.classList.remove('stage-swapping');
  }

  function applyStage(stage, persist) {
    const next = stage === 'sky' ? 'sky' : 'world';
    if (next === 'sky' && (!map || !map.stars)) return;
    state.stage = next;
    if (persist) {
      try { localStorage.setItem(STAGE_KEY, next); } catch (e) { /* private mode */ }
    }
    if (map) map.setStage(next, !persist);
    closeAll();

    // The sky keeps its own zoom-layered stars; institution clusters were
    // frozen at the world LOD in force when the sky opened. Rebuild them for
    // the current camera before the world dots become visible again.
    if (map && next === 'world') {
      const step = map.getLodStep();
      if (step !== currentLod) rebuildClusters(step);
    }

    endStageSwap();

    // Boot and restores land in one piece; a click dissolves.
    if (!persist) {
      document.body.classList.remove('stage-swapping');
      commitStageChrome(next);
      return;
    }

    // The swap waits for the chrome to be fully transparent, so the words change
    // unseen even when a slow frame delays the transition; the timer is a guard.
    const seq = ++stageSeq;
    const probe = document.querySelector('.topbar-right');
    document.body.classList.add('stage-swapping');
    const onEnd = (e) => {
      if (e.target === probe && e.propertyName === 'opacity') finishStageSwap(seq, next);
    };
    probe.addEventListener('transitionend', onEnd);
    stageSwap = {
      seq,
      probe,
      onEnd,
      timer: setTimeout(() => finishStageSwap(seq, next), STAGE_SWAP_FALLBACK)
    };
  }

  // Everything that reads state.stage: body class, HUD words, aria labels.
  function commitStageChrome(next) {
    document.body.classList.toggle('stage-sky', next === 'sky');
    updateChrome();
  }

  // The legend's seven stops are the palette itself, so it can never drift from
  // the sprite colours. M to O reads cool to hot, like the density ramp; the dots
  // stand alone, and the class letter stays in each dot's tooltip.
  function buildSkyLegend() {
    if (!els.legendClasses || !GA.starText) return;
    els.legendClasses.textContent = '';
    for (const entry of GA.starText.classes.slice().reverse()) {
      const item = document.createElement('span');
      item.className = 'legend-class';
      item.title = entry.cls + ' · ' + entry.word;
      item.style.setProperty('--c', entry.color);
      item.append(document.createElement('i'));
      els.legendClasses.append(item);
    }
  }

  function starCounter() {
    if (!starTier.total) return 'Stars';
    const total = starTier.total.toLocaleString('en-US');
    const shown = starTier.shown.toLocaleString('en-US');
    const head = starTier.shown >= starTier.total
      ? total + ' stars'
      : shown + ' of ' + total + ' stars';
    return head + ' · V < ' + starTier.limit.toFixed(1);
  }

  // The sky opens in layers: the counter always names the magnitude in force.
  function handleStarTier(tier) {
    starTier = tier;
    if (state.stage === 'sky') els.counter.textContent = starCounter();
  }

  function updateChrome() {
    const sky = state.stage === 'sky';
    // Colour is a property of the theme, or of the night half while the
    // terminator is on: the legend follows what the stars actually do.
    const spectral = sky && (currentTheme() === 'dark' || document.body.classList.contains('terminator'));
    els.counter.textContent = sky ? starCounter() : worldCounter;
    els.legendTitle.textContent = sky ? (spectral ? 'Spectral' : 'Stars') : 'Density';
    els.legendScale.hidden = sky;
    els.legendClasses.hidden = !sky || !spectral;
    els.legendMono.hidden = !sky || spectral;
    els.search.placeholder = sky ? 'Search the sky' : 'Search the atlas';
    if (els.legend) {
      els.legend.setAttribute('aria-label', sky
        ? (spectral
          ? 'Spectral class: red is class M, blue is class O'
          : 'Stars drawn in the theme ink')
        : 'Institution density: red is sparse, blue is dense');
    }
    if (els.stageToggle) {
      const label = sky ? 'Back to the resource atlas' : 'Show the star chart';
      els.stageToggle.setAttribute('aria-pressed', String(sky));
      els.stageToggle.setAttribute('aria-label', label);
      els.stageToggle.title = label;
    }
  }

  // ------------------------------------------------------------------------
  // Day / night terminator
  // ------------------------------------------------------------------------
  function storedTerminator() {
    try {
      return localStorage.getItem(TERM_KEY) === 'on';
    } catch (e) {
      return false;
    }
  }

  function applyTerminator(on, persist) {
    const active = !!on;
    document.body.classList.toggle('terminator', active);
    if (persist) {
      try { localStorage.setItem(TERM_KEY, active ? 'on' : 'off'); } catch (e) { /* private mode */ }
    }
    if (map) map.setTerminator(active, !persist);
    if (active) applyChromeTone();
    else clearChromeTone();
    if (els.terminatorToggle) {
      const label = active ? 'Hide the day–night terminator' : 'Show the day–night terminator';
      els.terminatorToggle.setAttribute('aria-pressed', String(active));
      els.terminatorToggle.setAttribute('aria-label', label);
      els.terminatorToggle.title = label;
    }
    updateChrome();
  }

  // ------------------------------------------------------------------------
  // Untrusted mode
  // ------------------------------------------------------------------------
  // In untrusted mode every external link is intercepted before the browser
  // can follow it; the href is copied to the clipboard instead.
  function storedUntrusted() {
    try {
      return localStorage.getItem(UNTRUSTED_KEY) === 'on';
    } catch (e) {
      return false;
    }
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('is-on'), 1900);
  }

  function applyUntrusted(on, persist) {
    const active = !!on;
    state.untrusted = active;
    document.body.classList.toggle('untrusted', active);
    if (persist) {
      try { localStorage.setItem(UNTRUSTED_KEY, active ? 'on' : 'off'); } catch (e) { /* private mode */ }
    }
    if (els.untrustedToggle) {
      const label = active
        ? '关闭不信任模式（当前外部链接只复制，不跳转）'
        : '开启不信任模式（外部链接复制到剪贴板，不跳转）';
      els.untrustedToggle.setAttribute('aria-pressed', String(active));
      els.untrustedToggle.setAttribute('aria-label', label);
      els.untrustedToggle.title = label;
    }
    if (els.panelFoot) {
      els.panelFoot.textContent = active
        ? '不信任模式：点击链接会复制到剪贴板'
        : 'Links open in a new tab';
    }
  }

  function externalHref(target) {
    const anchor = target && target.closest ? target.closest('a[href]') : null;
    if (!anchor) return null;
    try {
      const url = new URL(anchor.getAttribute('href'), location.href);
      if (!/^https?:$/.test(url.protocol)) return null;
      if (url.origin === location.origin) return null;
      return url.href;
    } catch (e) {
      return null;
    }
  }

  function fallbackCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { /* ignored */ }
    area.remove();
    return ok;
  }

  async function copyLink(url) {
    let ok = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        ok = await Promise.race([
          navigator.clipboard.writeText(url).then(() => true, () => false),
          new Promise((resolve) => setTimeout(() => resolve(false), 1500))
        ]);
      }
    } catch (e) {
      ok = false;
    }
    if (!ok) ok = fallbackCopy(url);
    if (ok) {
      showToast('链接已复制到剪贴板');
    } else {
      showToast('复制失败，请手动复制链接');
      try { window.prompt('复制链接', url); } catch (e) { /* ignored */ }
    }
  }

  function interceptExternal(e) {
    if (!state.untrusted) return;
    const href = externalHref(e.target);
    if (!href) return;
    e.preventDefault();
    e.stopPropagation();
    copyLink(href);
  }

  // ------------------------------------------------------------------------
  // UI wiring
  // ------------------------------------------------------------------------
  // Chrome ink takes the inverse of the sky colour beneath it, so a label that
  // sits on bare paper keeps the contrast of the day or night half it crosses.
  // The controls do not need this: their own fill gives them a mid-tone in both
  // halves, so their ink stays flat, white on the dark theme and black on the light.
  function applyChromeTone() {
    if (!map || !document.body.classList.contains('terminator')) return;
    for (const el of toneTargets) {
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const ink = map.skyInkAt(r.left + r.width / 2, r.top + r.height / 2);
      if (ink) el.style.color = ink;
    }
  }

  function clearChromeTone() {
    for (const el of toneTargets) {
      if (el) el.style.color = '';
    }
  }

  function handleFilterHover(filter) {
    if (!map) return;
    if (!filter) {
      map.setFilter(null);
      return;
    }

    const instIds = new Set();
    if (filter.type === 'institution') {
      instIds.add(filter.id);
    } else if (filter.type === 'site') {
      for (const inst of institutions) {
        if (filter.inst && inst.id !== filter.inst) continue;
        if (inst.sites.some((site) => site.key === filter.key)) instIds.add(inst.id);
      }
    }

    const counts = new Map();
    for (const cluster of clusters) {
      const n = cluster.institutions.reduce(
        (total, inst) => total + (instIds.has(inst.id) ? 1 : 0),
        0
      );
      if (n) counts.set(cluster.id, n);
    }
    map.setFilter(counts);
  }

  // ------------------------------------------------------------------------
  // Narrow header: search bar and the folded control tray
  // ------------------------------------------------------------------------
  function openMobileSearch() {
    closeMobileMenu();
    document.body.classList.add('mobile-search-open');
    if (els.mobileSearchBtn) {
      els.mobileSearchBtn.setAttribute('aria-expanded', 'true');
      els.mobileSearchBtn.setAttribute('aria-label', 'Close search');
    }
    requestAnimationFrame(() => {
      els.search.focus();
      els.search.select();
    });
  }

  function closeMobileSearch() {
    document.body.classList.remove('mobile-search-open');
    if (els.mobileSearchBtn) {
      els.mobileSearchBtn.setAttribute('aria-expanded', 'false');
      els.mobileSearchBtn.setAttribute('aria-label', 'Open search');
    }
  }

  function openMobileMenu() {
    closeMobileSearch();
    document.body.classList.add('mobile-menu-open');
    if (els.mobileMenuBtn) {
      els.mobileMenuBtn.setAttribute('aria-expanded', 'true');
      els.mobileMenuBtn.setAttribute('aria-label', 'Close controls');
    }
  }

  function closeMobileMenu() {
    document.body.classList.remove('mobile-menu-open');
    if (els.mobileMenuBtn) {
      els.mobileMenuBtn.setAttribute('aria-expanded', 'false');
      els.mobileMenuBtn.setAttribute('aria-label', 'Open controls');
    }
  }

  function closeMobileOverlays() {
    closeMobileSearch();
    closeMobileMenu();
  }

  function bindUI() {
    els.search.addEventListener('input', onSearchInput);

    els.searchClear.addEventListener('click', () => {
      clearSearchField();
      closeAll();
      els.search.focus();
    });

    els.brand.addEventListener('click', (e) => {
      e.preventDefault();
      if (state.stage === 'sky') {
        applyStage('world', true);
        return;
      }
      closeAll();
      if (map) map.resetView();
    });

    els.catalogTop.addEventListener('click', () => {
      if (state.mode === 'catalog') closeAll();
      else openCatalog();
    });

    if (els.mobileSearchBtn) {
      els.mobileSearchBtn.addEventListener('click', () => {
        if (document.body.classList.contains('mobile-search-open')) closeMobileSearch();
        else openMobileSearch();
      });
    }

    if (els.mobileMenuBtn) {
      els.mobileMenuBtn.addEventListener('click', () => {
        if (document.body.classList.contains('mobile-menu-open')) closeMobileMenu();
        else openMobileMenu();
      });
    }

    document.addEventListener('pointerdown', (e) => {
      if (!document.body.classList.contains('mobile-search-open') &&
          !document.body.classList.contains('mobile-menu-open')) return;
      if (!e.target.closest('.topbar')) closeMobileOverlays();
    });

    mobileHeader.addEventListener('change', (e) => {
      if (!e.matches) closeMobileOverlays();
    });

    if (els.typeSwitch) {
      els.typeSwitch.addEventListener('click', (e) => {
        const button = e.target.closest('[data-atlas-type]');
        if (!button || !els.typeSwitch.contains(button)) return;
        const next = button.getAttribute('data-atlas-type');
        if (next !== state.type) applyAtlasType(next, true);
      });
    }

    els.stageToggle.addEventListener('click', () => {
      applyStage(state.stage === 'sky' ? 'world' : 'sky', true);
    });

    els.themeToggle.addEventListener('click', toggleTheme);

    els.terminatorToggle.addEventListener('click', () => {
      applyTerminator(!document.body.classList.contains('terminator'), true);
    });

    if (els.untrustedToggle) {
      els.untrustedToggle.addEventListener('click', () => {
        const next = !state.untrusted;
        applyUntrusted(next, true);
        showToast(next
          ? '不信任模式已开启：外部链接将复制到剪贴板'
          : '不信任模式已关闭：外部链接将在新标签页打开');
      });
    }

    // Capture-phase interception beats target handlers and the browser's own
    // target=_blank navigation, so an external link never opens in this mode.
    document.addEventListener('click', interceptExternal, true);
    document.addEventListener('auxclick', (e) => {
      if (e.button === 1) interceptExternal(e);
    }, true);

    // With no explicit choice, keep following the OS setting.
    const scheme = window.matchMedia('(prefers-color-scheme: light)');
    scheme.addEventListener('change', (e) => {
      if (!storedTheme()) applyTheme(e.matches ? 'light' : 'dark', false);
    });

    window.addEventListener('keydown', (e) => {
      const typing = e.target === els.search || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA';
      if (e.key === '/' && !typing) {
        e.preventDefault();
        if (mobileHeader.matches) {
          openMobileSearch();
        } else {
          els.search.focus();
          els.search.select();
        }
        return;
      }
      if (e.key === 'Escape') {
        if (document.body.classList.contains('mobile-search-open') ||
            document.body.classList.contains('mobile-menu-open')) {
          closeMobileOverlays();
          return;
        }
        if (typing && els.search.value) {
          clearSearchField();
          closeAll();
          els.search.blur();
        } else if (panel && panel.isOpen) {
          closeAll();
        }
      }
    });
  }

  // ------------------------------------------------------------------------
  // Start
  // ------------------------------------------------------------------------
  function reportBootError(err) {
    console.error('[ERIDANE]', err);
    const box = document.createElement('div');
    box.className = 'scene-fallback';
    const title = document.createElement('p');
    title.textContent = 'Could not load the map data.';
    const detail = document.createElement('span');
    detail.textContent = (err && err.message ? err.message + ' · ' : '') +
      'Check that data-digires.yml and data-projects.yml are reachable and your browser supports WebGL, then open this page from a local server.';
    box.append(title, detail);
    els.scene.appendChild(box);
    els.scene.classList.add('has-fallback');
  }

  function closeOpening() {
    if (window.ERIDANE_OPENING && window.ERIDANE_OPENING.finish) window.ERIDANE_OPENING.finish();
  }

  boot().then(() => {
    // Let the stage paint its first frame before lifting the splash.
    requestAnimationFrame(() => requestAnimationFrame(closeOpening));
  }).catch((err) => {
    reportBootError(err);
    closeOpening();
  });
})();
