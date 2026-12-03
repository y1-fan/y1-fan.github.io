/**
 * [INPUT]: THREE (global), GA.HEAT and GA.SUN_GLSL (world-map.js), GA_STARS (star-catalog.js)
 * [OUTPUT]: GA.StarField — the all-sky layer: 9,096 star sprites, spectral colour, picking
 * [POS]: sibling of the land and heat layers. World-map owns the camera and the graticule;
 *        this file owns the sky: each star is drawn at the Earth longitude where it stands
 *        overhead (x = RA - sidereal angle), so the sun's place among the stars and its
 *        subsolar point become one coordinate and one terminator shades both stages.
 *        Declination is latitude; visual magnitude becomes sprite size and alpha, the whole
 *        layer grows with the zoom (uScale), and the chart thins by magnitude as it is read
 *        from far to near. The sky therefore reads as a celestial globe, the mirror of a
 *        planisphere: Earth is seen from outside, the sphere from within, and only that flip
 *        lets the shadows coincide.
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  const GA = window.GA = window.GA || {};

  const CLASSES = 'OBAFGKM';          // hot to cool
  const CLASS_WORDS = {
    O: 'Blue', B: 'Blue-white', A: 'White-blue', F: 'Yellow-white',
    G: 'Yellow', K: 'Orange', M: 'Red'
  };
  const MIN_PX = 1.6;                 // no star falls below a visible pixel
  const FOCUS_SCALE = 2.6;            // ring room around a hovered star
  const MAG_OPEN = 6;                 // the catalogue's own limit, all stars shown
  const MAG_FADE = 0.15;              // a star dissolves over a quarter magnitude

  // Same order as HEAT: index 0 is red M, index 6 is blue O.
  function classIndex(cls) {
    const i = CLASSES.indexOf(cls);
    return i < 0 ? 3 : 6 - i;         // unknown classes land on the F stop
  }

  function classColor(cls) {
    const ramp = GA.HEAT;
    return ramp ? ramp[classIndex(cls)] : '#F4E2B2';
  }

  // The palette letter, not the luminosity class: "gG9" is G, "kA3hA5mAs" is A,
  // "sdB0" is B, "DA2" is A. Prefixes are conventionally lowercase, so the first
  // case-sensitive class letter wins. Same rule as tools/build-star-catalog.cjs.
  function spectralClass(sp) {
    const text = String(sp || '');
    for (const ch of text) if (CLASSES.includes(ch)) return ch;
    for (const ch of text.toUpperCase()) if (CLASSES.includes(ch)) return ch;
    return '';
  }

  // Right ascension becomes the Earth longitude where the star stands overhead:
  // lon = RA - sidereal angle. Both spheres share one dial, so the sun's place in
  // the sky and its subsolar point are the same coordinate.
  function lonFor(raDeg, spinDeg) {
    return wrapDelta(raDeg - spinDeg);
  }

  function raText(deg) {
    const hours = deg / 15;
    const h = Math.floor(hours);
    const m = Math.floor((hours - h) * 60);
    const s = ((hours - h) * 60 - m) * 60;
    return pad(h) + 'h ' + pad(m) + 'm ' + (s < 10 ? '0' : '') + s.toFixed(1) + 's';
  }

  function decText(deg) {
    const sign = deg < 0 ? '−' : '+';
    const abs = Math.abs(deg);
    const d = Math.floor(abs);
    const m = Math.floor((abs - d) * 60);
    const s = ((abs - d) * 60 - m) * 60;
    return sign + pad(d) + '° ' + pad(m) + '′ ' + (s < 10 ? '0' : '') + s.toFixed(0) + '″';
  }

  function pad(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function magText(mag) {
    return (mag < 0 ? '−' : '+') + Math.abs(mag).toFixed(2);
  }

  // Greek letters are how the catalogue writes Bayer designations, but nobody
  // types them. The searchable text carries the Latin names too.
  const GREEK_NAMES = {
    α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta',
    η: 'eta', θ: 'theta', ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu',
    ν: 'nu', ξ: 'xi', ο: 'omicron', π: 'pi', ρ: 'rho', σ: 'sigma', τ: 'tau',
    υ: 'upsilon', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega'
  };

  function latinise(text) {
    return text.replace(/[α-ω]/g, (c) => GREEK_NAMES[c] || c);
  }

  function label(star) {
    if (!star) return '';
    return star.name || star.desig || ('HR ' + star.hr);
  }

  // One catalogue row becomes one star: coordinates, palette class, search haystack.
  // The sprite radius follows the flux, r ~ 10^(-0.1·V), with a floor so a sixth
  // magnitude star still owns a pixel; the whole layer is then scaled by the zoom,
  // so a bright star keeps growing while fainter neighbours are let in.
  function hydrate(row) {
    const hr = row[0];
    const ra = row[1];
    const dec = row[2];
    const mag = row[3];
    const sp = row[4] || '';
    const cls = spectralClass(sp);
    const size = Math.max(0.78, 4.2 * Math.pow(10, -0.1 * mag)) * 2;
    return {
      hr,
      ra,
      dec,
      mag,
      sp,
      cls,
      desig: row[5] || '',
      name: row[6] || '',
      hd: row[7],
      bv: row[8],
      lon: wrapDelta(ra),
      lat: dec,
      size,
      alpha: Math.max(0.46, Math.min(1, 1.06 - 0.075 * mag)),
      hay: ''
    };
  }

  const STAR_VERT = [
    'attribute float aSize;',
    'attribute vec3 aColor;',
    'attribute float aAlpha;',
    'attribute float aGlow;',
    'attribute float aMag;',
    'uniform float uDpr;',
    'uniform float uSpectral;',
    'uniform float uOpacity;',
    'uniform float uScale;',
    'uniform float uMagLimit;',
    'uniform float uMagFade;',
    'uniform vec3 uInk;',
    'uniform vec3 uDayInk;',
    'uniform vec3 uNightInk;',
    'uniform float uTerm;',
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'varying float vGlow;',
    // SUN_GLSL brings uDecl, uSubLon and sunElevation(lat, lon).
    GA.SUN_GLSL,
    'void main() {',
    // Daylight is a property of the point, not the sprite: the sun's own frame
    // decides which half of the sky is washed out.
    '  float day = smoothstep(-5.0, 5.0, sunElevation(position.y, position.x));',
    // Ink follows the paper under the star: black on a lit sky, white on a dark
    // one. uTerm fades the whole rule in, so the terminator never snaps.
    '  vec3 ink = mix(uInk, mix(uNightInk, uDayInk, day), uTerm);',
    // With the terminator on, the half under the sun is daytime: its stars turn
    // monochrome and wash out, while the night half keeps the spectral colours.
    '  float colorize = mix(uSpectral, 1.0 - day, uTerm);',
    '  vColor = mix(ink, aColor, colorize);',
    '  float boost = mix(1.0, 1.25, colorize);',
    // The layer thins by magnitude: a star fades in as the limit passes it. A
    // focused star is exempt, so a search hit stays visible past the limit.
    '  float vis = aGlow > 0.5 ? 1.0 : 1.0 - smoothstep(uMagLimit - uMagFade, uMagLimit + uMagFade, aMag);',
    '  float dim = mix(1.0, mix(1.0, 0.24, day), uTerm);',
    '  vAlpha = min(1.0, aAlpha * boost) * dim * uOpacity * vis;',
    '  vGlow = aGlow;',
    '  float px = max(aSize * uScale * uDpr, ' + MIN_PX + ' * uDpr);',
    '  gl_PointSize = px * (aGlow > 0.5 ? ' + FOCUS_SCALE + ' : 1.0);',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  // A round sprite with a soft limb; the core keeps the same radius when a ring
  // is drawn around a hovered star.
  const STAR_FRAG = [
    'varying vec3 vColor;',
    'varying float vAlpha;',
    'varying float vGlow;',
    'void main() {',
    '  float d = length(gl_PointCoord - 0.5);',
    '  float core = 1.0 - smoothstep(0.30, 0.50, d);',
    '  float ring = 0.0;',
    '  if (vGlow > 0.5) {',
    '    float r = 0.5 / ' + FOCUS_SCALE + ';',
    '    core = 1.0 - smoothstep(r * 0.7, r, d);',
    '    ring = smoothstep(0.32, 0.335, d) * (1.0 - smoothstep(0.375, 0.39, d));',
    '  }',
    '  float a = max(core, ring) * vAlpha;',
    '  if (a < 0.012) discard;',
    '  gl_FragColor = vec4(vColor, a);',
    '}'
  ].join('\n');

  class StarField {
    constructor(catalog) {
      this.stars = (catalog && catalog.stars ? catalog.stars : []).map(hydrate);
      this.byHr = new Map(this.stars.map((s) => [s.hr, s]));
      this.source = catalog ? catalog.source : '';
      this.epoch = catalog ? catalog.epoch : 2000;
      this.theme = 'dark';
      this.terminator = false;
      this.spin = null;
      this.magLimit = MAG_OPEN;
      this.scale = 1;
      this.selected = null;
      this.hovered = null;
      this._build();

      // Picking touches every star per pointer move; a coarse bucket by screen
      // distance would add state for no gain at 5,000 points.
    }

    _build() {
      const n = this.stars.length;
      const position = new Float32Array(n * 3);
      const color = new Float32Array(n * 3);
      const size = new Float32Array(n);
      const alpha = new Float32Array(n);
      const glow = new Float32Array(n);
      const mags = new Float32Array(n);

      this.stars.forEach((star, i) => {
        position[i * 3] = star.lon;
        position[i * 3 + 1] = star.lat;
        const rgb = hexToRgb(this.paintColor(star.cls));
        color[i * 3] = rgb[0];
        color[i * 3 + 1] = rgb[1];
        color[i * 3 + 2] = rgb[2];
        size[i] = star.size;
        alpha[i] = star.alpha;
        mags[i] = star.mag;
      });

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(position, 3));
      geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
      geo.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
      geo.setAttribute('aMag', new THREE.BufferAttribute(mags, 1));

      this.material = new THREE.ShaderMaterial({
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        uniforms: {
          uDpr: { value: 1 },
          uSpectral: { value: 0 },
          uOpacity: { value: 1 },
          uScale: { value: 1 },
          uMagLimit: { value: MAG_OPEN },
          uMagFade: { value: MAG_FADE },
          uInk: { value: new THREE.Vector3(1, 1, 1) },
          uDayInk: { value: new THREE.Vector3(0, 0, 0) },
          uNightInk: { value: new THREE.Vector3(1, 1, 1) },
          uTerm: { value: 0 },
          uDecl: { value: 0 },
          uSubLon: { value: 0 }
        },
        transparent: true,
        depthWrite: false,
        depthTest: false
      });

      this.geometry = geo;
      this.copies = [];
    }

    // Five copies make the seam invisible while the stage wraps sideways.
    mount(scene, span) {
      for (let k = -2; k <= 2; k++) {
        const points = new THREE.Points(this.geometry, this.material);
        points.position.x = k * span;
        points.renderOrder = 3;
        points.frustumCulled = false;
        points.visible = false;
        scene.add(points);
        this.copies.push(points);
      }
    }

    // -- state ------------------------------------------------------------
    // Colour is a property of the theme, not a switch: light draws the sky as
    // black ink on the paper, dark draws the stellar spectrum. The ramp itself
    // is shared, so a class keeps one colour from view to view.
    setTheme(name) {
      this.theme = name === 'light' ? 'light' : 'dark';
      this.material.uniforms.uInk.value.fromArray(this.theme === 'light' ? [0, 0, 0] : [1, 1, 1]);
      this.material.uniforms.uSpectral.value = this.theme === 'dark' ? 1 : 0;
    }

    // Sprite colour: the heat ramp itself, identical in both themes.
    paintColor(cls) {
      const ramp = GA.HEAT || [];
      return ramp[classIndex(cls)] || '#F4E2B2';
    }

    setDpr(dpr) {
      this.material.uniforms.uDpr.value = dpr;
    }

    setSun(decl, lon) {
      this.material.uniforms.uDecl.value = decl;
      this.material.uniforms.uSubLon.value = lon;
    }

    // Turn the sky with sidereal time. A rebake costs 5,000 writes, so it waits
    // until the chart has moved 0.02 degrees, which is well under a pixel.
    setSpin(deg) {
      const g = ((deg % 360) + 360) % 360;
      if (this.spin != null && Math.abs(wrapDelta(g - this.spin)) < 0.02) return;
      this.spin = g;
      const pos = this.geometry.getAttribute('position');
      this.stars.forEach((star, i) => {
        const lon = lonFor(star.ra, g);
        star.lon = lon;
        pos.array[i * 3] = lon;
      });
      pos.needsUpdate = true;
    }

    setTerminator(value) {
      const v = Math.max(0, Math.min(1, Number(value) || 0));
      this.terminator = v > 0.001;
      this.material.uniforms.uTerm.value = v;
    }

    setVisible(on) {
      for (const points of this.copies) points.visible = !!on;
    }

    // The layer thins by visual magnitude: everything fainter than the limit is
    // gone, and a star fades in over MAG_FADE as the limit passes it.
    setMagnitudeLimit(value) {
      const v = Math.max(-2, Math.min(8, value));
      if (v === this.magLimit) return;
      this.magLimit = v;
      this.material.uniforms.uMagLimit.value = v;
    }

    // How many stars the limit leaves on the chart, for the HUD counter.
    shownAt(value) {
      let n = 0;
      for (const star of this.stars) if (star.mag <= value) n++;
      return n;
    }

    // Whole-layer dissolve, driven by the stage transition in world-map.
    setOpacity(value) {
      this.material.uniforms.uOpacity.value = Math.max(0, Math.min(1, value));
    }

    // Sprites grow as the chart is read closer: the bright stars keep their
    // dominance over the faint ones that the magnitude limit lets in.
    setScale(value) {
      const s = Math.max(0.5, Math.min(4, value));
      if (s === this.scale) return;
      this.scale = s;
      this.material.uniforms.uScale.value = s;
    }

    setHovered(star) {
      if (this.hovered === star) return;
      this.hovered = star;
      this._refreshFocus();
    }

    setSelected(star) {
      if (this.selected === star) return;
      this.selected = star;
      this._refreshFocus();
    }

    _refreshFocus() {
      const glow = this.geometry.getAttribute('aGlow');
      const focus = new Set([this.hovered, this.selected]);
      this.stars.forEach((star, i) => {
        glow.array[i] = focus.has(star) ? 1 : 0;
      });
      glow.needsUpdate = true;
    }

    // -- projection -------------------------------------------------------
    screenOf(star, view) {
      if (!star) return null;
      const dx = wrapDelta(star.lon - view.cx);
      return {
        x: view.left + view.width / 2 + dx * view.pxPerDeg,
        y: view.top + view.height / 2 - (star.lat - view.cy) * view.pxPerDeg
      };
    }

    // Nearest sprite wins, normalised by its own hit radius so a bright star
    // grabs the pointer before a faint neighbour does.
    pick(clientX, clientY, view) {
      const x = clientX - view.left;
      const y = clientY - view.top;
      let best = null;
      let bestScore = Infinity;
      for (const star of this.stars) {
        if (star.mag > this.magLimit) continue;
        const dx = wrapDelta(star.lon - view.cx);
        const sx = view.width / 2 + dx * view.pxPerDeg;
        const sy = view.height / 2 - (star.lat - view.cy) * view.pxPerDeg;
        if (sx < -14 || sx > view.width + 14 || sy < -14 || sy > view.height + 14) continue;
        const dist = Math.hypot(x - sx, y - sy);
        const radius = Math.max(9, star.size * 0.5 * this.scale + 7);
        if (dist > radius) continue;
        const score = dist / radius;
        if (score < bestScore) {
          bestScore = score;
          best = star;
        }
      }
      return best;
    }

    // Built on first search so a page that never opens the sky never pays.
    // "HR 2491" and "HD 48915" are exact catalogue lookups, not token matches:
    // otherwise the numerals would hit half the sky. Everything else is tokens.
    match(query) {
      const text = String(query || '').trim().toLowerCase();
      const exact = /^(hr|hd)\s*0*(\d+)$/.exec(text);
      if (exact) {
        const n = Number(exact[2]);
        const hits = this.stars.filter((star) =>
          exact[1] === 'hr' ? star.hr === n : star.hd === n);
        return { items: hits.slice(0, 60), total: hits.length };
      }
      const tokens = text.split(/\s+/).filter(Boolean);
      if (!tokens.length) return { items: [], total: 0 };
      if (!this._indexed) {
        for (const star of this.stars) {
          star.hay = [
            star.name, star.desig, latinise(star.desig), latinise(star.name),
            star.sp, 'hr' + star.hr,
            star.hd == null ? '' : 'hd' + star.hd, 'mag' + star.mag
          ].join(' ').toLowerCase();
        }
        this._indexed = true;
      }
      const hits = this.stars.filter((star) => tokens.every((t) => star.hay.includes(t)));
      hits.sort((a, b) => a.mag - b.mag);
      return { items: hits.slice(0, 60), total: hits.length };
    }
  }

  function wrapDelta(deg) {
    return ((deg + 180) % 360 + 360) % 360 - 180;
  }

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  GA.StarField = StarField;
  GA.starText = {
    label,
    ra: raText,
    dec: decText,
    mag: magText,
    classWord: (cls) => CLASS_WORDS[cls] || 'Unclassified',
    classColor,
    classes: CLASSES.split('').map((cls) => ({
      cls,
      word: CLASS_WORDS[cls],
      color: classColor(cls)
    }))
  };
})();
