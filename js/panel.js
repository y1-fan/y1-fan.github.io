/**
 * [INPUT]: GA clusters + site dataset, GA.starText, DOM nodes declared in index.html
 * [OUTPUT]: GA.Panel — renders region, search-result, catalog, star-record and star-search views into the drawer, including the per-resource English/Chinese description toggle, the expandable search row, red institution names on DigiRes whose manual_filter flag is true, and a per-row active highlight; virtual-institution search rows omit the institution subtitle and have an empty locate id so clicking only expands the row without panning the map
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

  function descMarkup(site) {
    if (!site.desc_zh) {
      return '    <p class="site-desc">' + esc(site.desc) + '</p>';
    }
    return [
      '    <p class="site-desc">',
      '      <span class="site-desc-text" data-desc="en">' + esc(site.desc) + '</span>',
      '      <span class="site-desc-text" data-desc="zh" hidden>' + esc(site.desc_zh) + '</span>',
      '      <button class="desc-toggle" type="button" data-desc-toggle aria-pressed="false">查看中文描述 &gt;</button>',
      '    </p>'
    ].join('');
  }

  function tagsMarkup(tags) {
    return '<span class="tags">' + tags.map((t) => '<i>' + esc(t) + '</i>').join('') + '</span>';
  }

  function siteMarkup(site) {
    return [
      '<li>',
      '  <div class="site" data-site="' + esc(site.key) + '">',
      '    <a class="site-link" href="' + esc(site.url) + '" target="_blank" rel="noopener">',
      '      <span class="site-top">',
      '        <span class="site-name">' + esc(site.title) + '</span>',
      '        <svg class="site-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      '      </span>',
      '      <p class="site-zh">' + esc(site.zh) + '</p>',
      '    </a>',
      (site.desc || site.desc_zh ? descMarkup(site) : ''),
      '    ' + tagsMarkup(site.tags),
      '  </div>',
      '</li>'
    ].join('');
  }

  // The expanded half of a search result: the full description (with its
  // language toggle) and the tags. The wrapper animates height so the rows
  // below are pushed outward rather than jumping.
  function siteDetail(site) {
    if (!site.desc && !site.desc_zh && !site.tags.length) return '';
    return [
      '  <div class="result-detail-wrap">',
      '    <div class="result-detail">',
      '      <div class="result-detail-body">',
      site.desc || site.desc_zh ? descMarkup(site) : '',
      site.tags.length ? '    ' + tagsMarkup(site.tags) : '',
      '      </div>',
      '    </div>',
      '  </div>'
    ].filter(Boolean).join('\n');
  }

  function frameOrigin(li) {
    const dot = li.querySelector('.result-dot');
    if (!dot) return null;
    const box = li.getBoundingClientRect();
    const point = dot.getBoundingClientRect();
    return {
      x: point.left - box.left + point.width / 2,
      y: point.top - box.top + point.height / 2,
      color: getComputedStyle(dot).backgroundColor
    };
  }

  // The dot travels left, hollows out and unfolds into a border around the
  // whole entry while the description below opens and pushes the list outward.
  function growFrame(li) {
    const frame = li.querySelector('.result-frame');
    const origin = frameOrigin(li);
    if (!frame || !origin) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const size = 8;
    const left = origin.x - size / 2;
    const top = origin.y - size / 2;
    frame.getAnimations().forEach((a) => a.cancel());
    frame._color = origin.color;
    frame.animate([
      { left: left + 'px', top: top + 'px', width: size + 'px', height: size + 'px',
        borderRadius: '50%', backgroundColor: origin.color, opacity: 0, easing: 'ease-out' },
      { offset: 0.08, left: left + 'px', top: top + 'px', width: size + 'px', height: size + 'px',
        borderRadius: '50%', backgroundColor: origin.color, opacity: 1, easing: 'cubic-bezier(0.33, 0, 0.67, 1)' },
      { offset: 0.26, left: (left - 14) + 'px', top: top + 'px', width: size + 'px', height: size + 'px',
        borderRadius: '50%', backgroundColor: origin.color, opacity: 1, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      { offset: 0.36, left: (left - 16) + 'px', top: (top - 2) + 'px', width: (size + 4) + 'px', height: (size + 4) + 'px',
        borderRadius: '50%', backgroundColor: 'rgba(0, 0, 0, 0)', opacity: 1, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      { left: '0px', top: '0px', width: '100%', height: '100%',
        borderRadius: '15px', backgroundColor: 'rgba(0, 0, 0, 0)', opacity: 1 }
    ], { duration: 640, easing: 'linear', fill: 'forwards' });
  }

  function shrinkFrame(li) {
    const frame = li.querySelector('.result-frame');
    const origin = frameOrigin(li);
    if (!frame || !origin) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const size = 8;
    const left = origin.x - size / 2;
    const top = origin.y - size / 2;
    const width = li.offsetWidth;
    const height = li.offsetHeight;
    const color = frame._color || origin.color;
    frame.getAnimations().forEach((a) => a.cancel());
    const anim = frame.animate([
      { left: '0px', top: '0px', width: width + 'px', height: height + 'px',
        borderRadius: '15px', backgroundColor: 'rgba(0, 0, 0, 0)', opacity: 1, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      { offset: 0.44, left: (left - 16) + 'px', top: (top - 2) + 'px', width: (size + 4) + 'px', height: (size + 4) + 'px',
        borderRadius: '50%', backgroundColor: 'rgba(0, 0, 0, 0)', opacity: 1, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
      { offset: 0.58, left: (left - 14) + 'px', top: top + 'px', width: size + 'px', height: size + 'px',
        borderRadius: '50%', backgroundColor: color, opacity: 1, easing: 'ease-out' },
      { left: left + 'px', top: top + 'px', width: size + 'px', height: size + 'px',
        borderRadius: '50%', backgroundColor: color, opacity: 1 }
    ], { duration: 480, easing: 'linear', fill: 'forwards' });
    anim.onfinish = () => anim.cancel();
  }

  class Panel {
    constructor(nodes, callbacks) {
      this.nodes = nodes;
      this.cb = callbacks || {};
      this.openFlag = false;
      this.activeResultKey = null;
      this.mode = 'none';
      this.filterKey = null;

      nodes.close.addEventListener('click', () => {
        if (this.cb.onClose) this.cb.onClose();
      });

      nodes.body.addEventListener('click', (e) => {
        const toggle = e.target.closest('[data-desc-toggle]');
        if (toggle) {
          e.preventDefault();
          const desc = toggle.closest('.site-desc');
          if (desc) {
            const showZh = toggle.getAttribute('aria-pressed') !== 'true';
            desc.querySelectorAll('[data-desc]').forEach((span) => {
              span.hidden = (span.getAttribute('data-desc') === 'zh') !== showZh;
            });
            toggle.setAttribute('aria-pressed', String(showZh));
            toggle.textContent = showZh ? 'Back to English >' : '查看中文描述 >';
          }
          return;
        }
        const locateStar = e.target.closest('[data-locate-star]');
        if (locateStar) {
          e.preventDefault();
          if (this.cb.onLocateStar) this.cb.onLocateStar(locateStar.getAttribute('data-locate-star'));
          return;
        }
        if (e.target.closest('.result-open')) return;
        const locate = e.target.closest('[data-locate]');
        if (locate) {
          e.preventDefault();
          const item = locate.closest('.result-item');
          const hit = item ? item.querySelector('.result-hit') : null;
          const wrap = item ? item.querySelector('.result-detail-wrap') : null;
          if (item && wrap) {
            if (!item.classList.contains('is-expanded')) {
              item.classList.remove('hover-off');
              item.classList.add('is-expanded');
              if (hit) hit.setAttribute('aria-expanded', 'true');
              growFrame(item);
            } else {
              shrinkFrame(item);
              item.classList.remove('is-expanded');
              this.activeResultKey = null;
              this.nodes.body.querySelectorAll('.result.is-active').forEach((row) => {
                row.classList.remove('is-active');
              });
              // The pointer is still over the row when it closes; drop the
              // hover tint until it leaves, so the row reads as unselected.
              if (!item.classList.contains('hover-off')) {
                item.classList.add('hover-off');
                const clearHover = () => item.classList.remove('hover-off');
                item.addEventListener('pointerleave', clearHover, { once: true });
                item.addEventListener('pointerenter', clearHover, { once: true });
              }
              if (hit) hit.setAttribute('aria-expanded', 'false');
              return;
            }
          }
          if (this.cb.onLocate) {
            this.cb.onLocate(
              locate.getAttribute('data-locate'),
              item ? item.getAttribute('data-result') : null
            );
          }
          return;
        }
        const row = e.target.closest('[data-catalog-row]');
        if (row) {
          if (this.cb.onLocate) this.cb.onLocate(row.getAttribute('data-catalog-row'));
        }
      });

      nodes.body.addEventListener('pointermove', (e) => {
        // A search row belongs to one institution even when its site id is
        // shared (joint maintenance); keep the map filter on that row alone.
        const result = e.target.closest('.result-item[data-site]');
        if (result) {
          this._emitFilter({
            type: 'site',
            key: result.getAttribute('data-site'),
            inst: result.getAttribute('data-inst')
          });
          return;
        }
        const site = e.target.closest('[data-site]');
        if (site) {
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
      const key = filter
        ? filter.type + ':' + (filter.id || filter.key) + (filter.inst ? '@' + filter.inst : '')
        : null;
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
      this.activeResultKey = null;
      this._resetFilter();
      const meta = [
        plural(cluster.institutions.length, 'institution', 'institutions'),
        plural(cluster.totalSites, 'resource', 'resources'),
        cluster.cityCount > 1 ? plural(cluster.cityCount, 'city', 'cities') : null
      ].filter(Boolean).join(' · ');
      this._head('GRID · ' + coord(cluster.lat, cluster.lon), '', meta);

      const html = cluster.institutions.map((inst) => {
        // Red institution names mark sites whose manual_filter flag means the
        // user has to search for the resource on the site themselves.
        const manual = inst.sites.some((site) => site && site.manual_filter === true);
        return [
          '<section class="inst" data-inst="' + esc(inst.id) + '">',
          '  <h3' + (manual ? ' class="is-manual"' : '') + '>' + esc(inst.name) + '</h3>',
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
      this.activeResultKey = null;
      this._resetFilter();
      const institutions = new Set(results.filter((r) => !r.institution.virtual).map((r) => r.institution.id));
      const clusterInstitutions = new Map();
      for (const r of results) {
        if (!r.cluster) continue;
        let hits = clusterInstitutions.get(r.cluster.id);
        if (!hits) {
          hits = new Set();
          clusterInstitutions.set(r.cluster.id, hits);
        }
        hits.add(r.institution.id);
      }
      const meta = [plural(results.length, 'resource', 'resources')];
      if (institutions.size) meta.push(plural(institutions.size, 'institution', 'institutions'));
      this._head('SEARCH', '“' + query + '”', meta.join(' · '));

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
        const hits = r.cluster ? clusterInstitutions.get(r.cluster.id).size : 1;
        const color = GA.heatColor(hits);
        const detail = siteDetail(r.site);
        const manual = r.site && r.site.manual_filter === true;
        const instName = manual
          ? '<span class="is-manual">' + esc(r.institution.name) + '</span>'
          : esc(r.institution.name);
        const subtitle = r.institution.virtual
          ? ''
          : '        <small>' + instName + ' · ' + esc(r.institution.city) + '</small>';
        const locate = r.cluster ? r.cluster.id : '';
        return [
          '<li class="result-item" style="--c:' + esc(color) + '" data-site="' + esc(r.site.key) +
            '" data-inst="' + esc(r.institution.id) +
            '" data-result="' + esc(r.institution.id + '|' + r.site.key) + '">',
          '  <div class="result-frame" aria-hidden="true"></div>',
          '  <div class="result" data-locate="' + esc(locate) + '">',
          '    <button class="result-hit" type="button"' + (detail ? ' aria-expanded="false"' : '') + '>',
          '      <span class="result-dot"></span>',
          '      <span class="result-main">',
          '        <b>' + esc(r.site.title) + '</b>',
          subtitle,
          '      </span>',
          '    </button>',
          '    <a class="result-open" href="' + esc(r.site.url) + '" target="_blank" rel="noopener" aria-label="Open ' + esc(r.site.title) + '">',
          '      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 11.5 11.5 4.5M6 4.5h5.5V10" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
          '    </a>',
          '  </div>',
          detail,
          '</li>'
        ].join('\n');
      }).join('');

      this.nodes.body.innerHTML = '<ul class="results">' + rows + '</ul>';
      this._resetScroll();
    }

    // One star, one card: identity on top, the catalogue's own numbers below.
    renderStar(star) {
      this.mode = 'star';
      this.activeResultKey = null;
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
      this.activeResultKey = null;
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

    // Only the chosen search row is marked; other resources at the same
    // institution (or another institution sharing a site id) stay unhighlighted.
    markActive(resultKey) {
      this.activeResultKey = resultKey || null;
      this.nodes.body.querySelectorAll('.result-item[data-result]').forEach((item) => {
        const row = item.querySelector('.result');
        if (row) row.classList.toggle('is-active', item.getAttribute('data-result') === this.activeResultKey);
      });
    }

    renderCatalog(groups, stats) {
      this.mode = 'catalog';
      this.activeResultKey = null;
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
