/**
 * [INPUT]: GA clusters + site dataset, GA.starText, DOM nodes declared in index.html
 * [OUTPUT]: GA.Panel — renders region, search-result, catalog, star-record and star-search views into the drawer
 * [POS]: presentation layer between app state and the DOM; owns no application state
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  const GA = window.GA = window.GA || {};

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function platformAttr(site) {
    return site.platform ? ' data-platform="' + esc(site.platform) + '"' : '';
  }

  function coord(lat, lon) {
    const ns = lat >= 0 ? 'N' : 'S';
    const ew = lon >= 0 ? 'E' : 'W';
    return Math.abs(lat).toFixed(2) + '°' + ns + ' · ' + Math.abs(lon).toFixed(2) + '°' + ew;
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function signed(value, digits) {
    return (value < 0 ? '−' : '+') + Math.abs(value).toFixed(digits);
  }

  function starMarkup(star) {
    const T = GA.starText;
    return [
      '<li>',
      '  <div class="result" data-star="' + esc(star.hr) + '">',
      '    <button class="result-hit" type="button" data-locate-star="' + esc(star.hr) + '">',
      '      <span class="result-dot" style="--c:' + esc(T.classColor(star.cls)) + '"></span>',
      '      <span class="result-main">',
      '        <b>' + esc(T.label(star)) + '</b>',
      '        <small>' + esc(star.desig || 'HR ' + star.hr) + ' · V ' + esc(T.mag(star.mag)) +
        ' · ' + esc(star.sp || 'unclassified') + '</small>',
      '      </span>',
      '    </button>',
      '  </div>',
      '</li>'
    ].join('');
  }

  function siteMarkup(site) {
    return [
      '<li>',
      '  <a class="site-link" data-site="' + esc(site.key) + '"' + platformAttr(site) + ' href="' + esc(site.url) + '" target="_blank" rel="noopener">',
      '    <span class="site-top">',
      '      <span class="site-name">' + esc(site.title) + '</span>',
      '      <svg class="site-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      '    </span>',
      '    <p class="site-zh">' + esc(site.zh) + '</p>',
      '    <p class="site-desc">' + esc(site.desc) + '</p>',
      '    <span class="tags">' + site.tags.map((t) => '<i>' + esc(t) + '</i>').join('') + '</span>',
      '  </a>',
      '</li>'
    ].join('');
  }

  class Panel {
    constructor(nodes, callbacks) {
      this.nodes = nodes;
      this.cb = callbacks || {};
      this.openFlag = false;
      this.activeClusterId = null;
      this.mode = 'none';
      this.filterKey = null;

      nodes.close.addEventListener('click', () => {
        if (this.cb.onClose) this.cb.onClose();
      });

      nodes.body.addEventListener('click', (e) => {
        const locateStar = e.target.closest('[data-locate-star]');
        if (locateStar) {
          e.preventDefault();
          if (this.cb.onLocateStar) this.cb.onLocateStar(locateStar.getAttribute('data-locate-star'));
          return;
        }
        const locate = e.target.closest('[data-locate]');
        if (locate) {
          e.preventDefault();
          if (this.cb.onLocate) this.cb.onLocate(locate.getAttribute('data-locate'));
          return;
        }
        const row = e.target.closest('[data-catalog-row]');
        if (row) {
          if (this.cb.onLocate) this.cb.onLocate(row.getAttribute('data-catalog-row'));
        }
      });

      nodes.body.addEventListener('pointermove', (e) => {
        const site = e.target.closest('[data-site]');
        if (site) {
          const platform = site.getAttribute('data-platform');
          if (platform) {
            this._emitFilter({ type: 'platform', key: platform });
            return;
          }
          this._emitFilter({ type: 'site', key: site.getAttribute('data-site') });
          return;
        }
        const inst = e.target.closest('[data-inst]');
        if (inst) {
          this._emitFilter({ type: 'institution', id: inst.getAttribute('data-inst') });
          return;
        }
        this._emitFilter(null);
      });

      nodes.body.addEventListener('pointerleave', () => this._emitFilter(null));
      nodes.body.addEventListener('scroll', () => this._emitFilter(null));
    }

    _emitFilter(filter) {
      const key = filter ? filter.type + ':' + (filter.id || filter.key) : null;
      if (key === this.filterKey) return;
      this.filterKey = key;
      if (this.cb.onFilterHover) this.cb.onFilterHover(filter);
    }

    _resetFilter() {
      this.filterKey = null;
      if (this.cb.onFilterHover) this.cb.onFilterHover(null);
    }

    open() {
      this.openFlag = true;
      this.nodes.panel.classList.add('is-open');
      this.nodes.panel.setAttribute('aria-hidden', 'false');
      document.body.classList.add('panel-open');
    }

    close() {
      this.openFlag = false;
      this.nodes.panel.classList.remove('is-open');
      this.nodes.panel.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('panel-open');
    }

    get isOpen() { return this.openFlag; }

    _head(eyebrow, title, meta, foot) {
      this.nodes.eyebrow.textContent = eyebrow;
      this.nodes.title.textContent = title;
      this.nodes.title.hidden = !title;
      this.nodes.meta.textContent = meta;
      if (this.nodes.foot) this.nodes.foot.textContent = foot || 'Links open in a new tab';
    }

    _resetScroll() {
      this.nodes.body.scrollTop = 0;
    }

    renderRegion(cluster) {
      this.mode = 'region';
      this.activeClusterId = cluster.id;
      this._resetFilter();
      const meta = [
        plural(cluster.institutions.length, 'institution', 'institutions'),
        plural(cluster.totalSites, 'resource', 'resources'),
        cluster.cityCount > 1 ? plural(cluster.cityCount, 'city', 'cities') : null
      ].filter(Boolean).join(' · ');
      this._head('GRID · ' + coord(cluster.lat, cluster.lon), '', meta);

      const html = cluster.institutions.map((inst) => {
        return [
          '<section class="inst" data-inst="' + esc(inst.id) + '">',
          '  <h3>' + esc(inst.name) + '</h3>',
          '  <p class="inst-zh">' + esc(inst.zh) + '</p>',
          '  <p class="inst-meta"><i style="--c:' + esc(cluster.color) + '"></i>' + esc(inst.city) + ' · ' + esc(inst.country),
          '    <span>· ' + plural(inst.sites.length, 'resource', 'resources') + '</span>',
          '  </p>',
          '  <ul class="sites">' + inst.sites.map(siteMarkup).join('') + '</ul>',
          '</section>'
        ].join('');
      }).join('');

      this.nodes.body.innerHTML = html;
      this._resetScroll();
    }

    renderSearch(query, results) {
      this.mode = 'search';
      this.activeClusterId = null;
      this._resetFilter();
      const institutions = new Set(results.map((r) => r.institution.id));
      const clusterInstitutions = new Map();
      for (const r of results) {
        let hits = clusterInstitutions.get(r.cluster.id);
        if (!hits) {
          hits = new Set();
          clusterInstitutions.set(r.cluster.id, hits);
        }
        hits.add(r.institution.id);
      }
      this._head('SEARCH', '“' + query + '”', [
        plural(results.length, 'resource', 'resources'),
        plural(institutions.size, 'institution', 'institutions')
      ].join(' · '));

      if (!results.length) {
        this.nodes.body.innerHTML = [
          '<div class="empty">',
          '  <strong>0</strong>',
          '  <p>No resources match <em>“' + esc(query) + '”</em>.<br>Try “epigraphy”, “Dunhuang” or “maps”.</p>',
          '</div>'
        ].join('');
        this._resetScroll();
        return;
      }

      const rows = results.map((r) => {
        const hits = clusterInstitutions.get(r.cluster.id).size;
        const color = GA.heatColor(hits);
        return [
          '<li>',
          '  <div class="result" data-cluster="' + esc(r.cluster.id) + '" data-site="' + esc(r.site.key) + '"' + platformAttr(r.site) + '>',
          '    <button class="result-hit" type="button" data-locate="' + esc(r.cluster.id) + '">',
          '      <span class="result-dot" style="--c:' + esc(color) + '"></span>',
          '      <span class="result-main">',
          '        <b>' + esc(r.site.title) + '</b>',
          '        <small>' + esc(r.institution.name) + ' · ' + esc(r.institution.city) + '</small>',
          '      </span>',
          '    </button>',
          '    <a class="result-open" href="' + esc(r.site.url) + '" target="_blank" rel="noopener" aria-label="Open ' + esc(r.site.title) + '">',
          '      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          '    </a>',
          '  </div>',
          '</li>'
        ].join('');
      }).join('');

      this.nodes.body.innerHTML = [
        '<div class="search-summary"><span>Click to locate</span><span>·</span><span>Color = match count</span><span>·</span><span>↗ Open site</span></div>',
        '<ul class="results">' + rows + '</ul>'
      ].join('');
      this._resetScroll();
    }

    // One star, one card: identity on top, the catalogue's own numbers below.
    renderStar(star) {
      this.mode = 'star';
      this.activeClusterId = null;
      this._resetFilter();
      const T = GA.starText;
      const title = T.label(star);
      this._head(
        'STAR · ' + (star.cls || '—'),
        title,
        ['V ' + T.mag(star.mag), star.sp || 'unclassified', 'HR ' + star.hr].join(' · '),
        'Epoch J2000 · Bright Star Catalogue'
      );

      const facts = [
        star.desig && star.desig !== title ? ['Designation', star.desig] : null,
        ['Spectral type', (star.sp || '—') +
          (star.cls ? ' · class ' + star.cls + ' (' + T.classWord(star.cls) + ')' : '')],
        ['Visual magnitude', T.mag(star.mag)],
        star.bv == null ? null : ['Colour index', 'B−V ' + signed(star.bv, 2)],
        ['Right ascension', T.ra(star.ra) + ' · ' + star.ra.toFixed(3) + '°'],
        ['Declination', T.dec(star.dec) + ' · ' + signed(star.dec, 3) + '°'],
        star.hd == null ? null : ['Henry Draper', 'HD ' + star.hd]
      ].filter(Boolean).map((pair) => {
        return '<div><dt>' + esc(pair[0]) + '</dt><dd>' + esc(pair[1]) + '</dd></div>';
      }).join('');

      this.nodes.body.innerHTML = [
        '<div class="star-head">',
        '  <span class="star-chip" style="--c:' + esc(T.classColor(star.cls)) + '"></span>',
        '  <p class="star-note">' + esc(star.cls ? T.classWord(star.cls) : 'Unclassified') +
          ' · visual magnitude ' + esc(T.mag(star.mag)) + '</p>',
        '</div>',
        '<dl class="facts">' + facts + '</dl>',
        '<p class="star-source">Position and photometry from the fifth revised edition of the ' +
          'Bright Star Catalogue. Positions are J2000 mean places; the catalogue carries no ' +
          'proper motion in this build.</p>'
      ].join('');
      this._resetScroll();
    }

    renderStarSearch(query, results, total) {
      this.mode = 'starsearch';
      this.activeClusterId = null;
      this._resetFilter();
      const counted = total == null ? results.length : total;
      const meta = counted > results.length
        ? 'Brightest ' + results.length + ' of ' + counted + ' stars'
        : plural(counted, 'star', 'stars');
      this._head('SEARCH', '“' + query + '”', meta,
        'Epoch J2000 · Bright Star Catalogue');

      if (!results.length) {
        this.nodes.body.innerHTML = [
          '<div class="empty">',
          '  <strong>0</strong>',
          '  <p>No star matches <em>“' + esc(query) + '”</em>.<br>Try “Vega”, “Orionis” or “HR 2491”.</p>',
          '</div>'
        ].join('');
        this._resetScroll();
        return;
      }

      this.nodes.body.innerHTML = [
        '<div class="search-summary"><span>Click to locate</span><span>·</span><span>Color = spectral class</span></div>',
        '<ul class="results">' + results.map(starMarkup).join('') + '</ul>'
      ].join('');
      this._resetScroll();
    }

    markActive(clusterId) {      this.activeClusterId = clusterId;
      const rows = this.nodes.body.querySelectorAll('.result');
      rows.forEach((row) => {
        row.classList.toggle('is-active', row.getAttribute('data-cluster') === clusterId);
      });
    }

    renderCatalog(groups, stats) {
      this.mode = 'catalog';
      this.activeClusterId = null;
      this._resetFilter();
      this._head('INDEX', 'Resources', plural(stats.institutions, 'institution', 'institutions') +
        ' · ' + plural(stats.sites, 'resource', 'resources'));

      const html = groups.map((group) => {
        const rows = group.items.map((item) => {
          return [
            '<button class="catalog-row" type="button" data-catalog-row="' + esc(item.cluster.id) + '" data-inst="' + esc(item.institution.id) + '">',
            '  <span class="dot" style="--c:' + esc(item.cluster.color) + '"></span>',
            '  <span class="name">' + esc(item.institution.name),
            '    <small>' + esc(item.institution.city) + ' · ' + esc(item.institution.country) + '</small>',
            '  </span>',
            '  <span class="n">' + item.institution.sites.length + '</span>',
            '</button>'
          ].join('');
        }).join('');
        return '<div class="catalog-group"><h4>' + esc(group.region) + '</h4>' + rows + '</div>';
      }).join('');

      this.nodes.body.innerHTML = html;
      this._resetScroll();
    }
  }

  GA.Panel = Panel;
})();
