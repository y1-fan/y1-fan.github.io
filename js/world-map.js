/**
 * [INPUT]: THREE (global), GA_LAND (0.25-degree land bitmap), GA.buildClusters institution clusters,
 *          GA.StarField + GA_STARS (star-field.js / star-catalog.js)
 * [OUTPUT]: GA.WorldMap — the flat equirectangular stage: land dots, heat points, star sprites; buildClusters skips virtual institutions and any missing coordinates so they never get a map dot
 * [POS]: the visual core of the site. app.js owns state, world-map.js owns map space and pixels.
 *        One world unit equals one degree of longitude or latitude; the bitmap is 0.25 degree.
 *        The atlas and the sky share one camera and one sun; switching dissolves one layer into
 *        the other and never moves the view, so a column is the same longitude on both spheres.
 * [PROTOCOL]: Update this header on change, then check CLAUDE.md
 */
(function () {
  'use strict';

  const GA = window.GA = window.GA || {};
  const MAP_W = 360;
  const MAP_H = 180;
  const CELL_RES = 4;            // bitmap cells per degree
  const GRID_W = MAP_W * CELL_RES; // 1440
  const GRID_H = MAP_H * CELL_RES; // 720
  const LOD0 = 8;                // bitmap cells per heat dot (2 degrees)
  const ZOOM_MIN = 1;
  const ZOOM_MAX = 6;
  const STAGE_FADE = 0.55;       // seconds for one stage to dissolve into the other
  const TERM_FADE = 0.5;         // seconds for the day/night terminator to fade in or out
  const CLUSTER_FADE_OUT = 0.16; // seconds for old map dots to fade out on a type switch
  const CLUSTER_FADE_IN = 0.24;  // seconds for the new map dots to fade back in
  // The chart opens over one continuous range: 5th magnitude at the widest view,
  // 7th at the deepest. The limit follows the zoom itself, so it needs no sweep.
  const MAG_WIDE = 5;
  const MAG_DEEP = 7;
  const SIZE_POWER = 0.45;       // sprite growth with zoom, so bright stars keep up

  // Stellar spectrum, cool to hot, sampled by institution count: 1 red,
  // 2 orange, 3 yellow, 4 white, 5 pale blue, 6 blue, 7 and above deep blue.
  // One palette for both themes, so switching light/dark never recolours the
  // heat dots.
  // Keep in sync with --heat-1..--heat-7 in css/style.css.
  const HEAT = ['#C74332', '#E88745', '#F5C75E', '#F4E2B2', '#DDEBFA', '#91B9F2', '#5289DC'];

  const PALETTES = {
    dark: {
      heat: HEAT,
      land: [0.1569, 0.2, 0.2627],
      dim: [0.1569, 0.2, 0.2627]
    },
    light: {
      heat: HEAT,
      land: [0.5569, 0.5294, 0.4706],
      dim: [0.7373, 0.7059, 0.6353]
    }
  };

  function themeName() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  let palette = PALETTES[themeName()];

  // Terminator palette: paper and land for the lit half, deep paper for the
  // night half, and the two twilight bands requested for dawn and dusk.
  const SKY = {
    day: hexToRgb('#E5E2DA'),
    night: hexToRgb('#080D17'),
    dawn: hexToRgb('#AED2EA'),
    dusk: hexToRgb('#F3C599'),
    dayLand: hexToRgb('#8E8778'),
    nightLand: hexToRgb('#283343')
  };

  // Subsolar point (declination and longitude) for a given instant, from the
  // low-precision solar position formulas. Good to well under a degree.
  // The sidereal angle rides along: every star is drawn at the Earth longitude
  // where it stands overhead, so one instant fixes both stages.
  function subsolarPoint(date) {
    const DEG = 180 / Math.PI;
    const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0;
    const g = (357.529 + 0.98560028 * n) / DEG;
    const q = 280.459 + 0.98564736 * n;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) / DEG;
    const e = (23.439 - 0.00000036 * n) / DEG;
    const decl = Math.asin(Math.sin(e) * Math.sin(L)) * DEG;
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) * DEG;
    const gmst = ((18.697374558 + 24.06570982441908 * n) % 24 + 24) % 24;
    let lon = ra - gmst * 15;
    lon = ((lon + 540) % 360) - 180;
    return { decl, lon, ra, gmst };
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  // 0 below, 1 above, smooth in between.
  function smoothstep01(x) {
    const t = clamp(x, 0, 1);
    return t * t * (3 - 2 * t);
  }

  function wrapDelta(deg) {
    return ((deg + 180) % 360 + 360) % 360 - 180;
  }

  // 0.25-degree cells per dot: 2 degrees, 1 degree, 0.5 degree.
  function lodStepFor(pxPerDeg) {
    return pxPerDeg < 10 ? 8 : pxPerDeg < 20 ? 4 : 2;
  }

  // Magnitude limit for a zoom level, and the zoom that reveals a given star.
  function magLimitFor(zoom) {
    const t = clamp((zoom - ZOOM_MIN) / (ZOOM_MAX - ZOOM_MIN), 0, 1);
    return MAG_WIDE + (MAG_DEEP - MAG_WIDE) * t;
  }

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // Dot size still eases toward full scale: each extra institution halves the
  // remaining distance. Colour is a discrete rank, not this curve.
  function densityT(n) {
    return 1 - Math.pow(0.5, Math.max(1, n) - 1);
  }

  // Colour is a rank lookup, not an interpolation: n institutions take stop n,
  // and every count past the last stop stays at the blue end.
  function heatColor(n) {
    const stops = palette.heat;
    return stops[clamp(Math.round(n), 1, stops.length) - 1];
  }

  function dotScaleFor(n) {
    return 0.62 + 0.18 * densityT(n);
  }

  // Institutions snap to the nearest 1-degree land dot, one level of the LOD
  // hierarchy. The dot, not the city coordinate, is the unit of the heat layer.
  let landBits = null;
  let landCols = GRID_W;
  let landRows = GRID_H;
  let landRes = CELL_RES;

  function getLandBits() {
    if (landBits) return landBits;
    const source = window.GA_LAND;
    if (!source) {
      landBits = new Uint8Array(0);
      return landBits;
    }
    const raw = atob(source.data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    landBits = bytes;
    landCols = source.cols;
    landRows = source.rows;
    landRes = source.res;
    return landBits;
  }

  function landAt(row, col) {
    const bits = getLandBits();
    if (row < 0 || row >= landRows) return false;
    col = ((col % landCols) + landCols) % landCols;
    const i = row * landCols + col;
    return ((bits[i >> 3] >> (i & 7)) & 1) === 1;
  }

  function nearestLandCell(lat, lon, step) {
    getLandBits();
    const stride = step || LOD0;
    // Bitmap row 0 is the south edge, so rows run from -90 upward.
    const row0 = Math.round(((lat + 90) * landRes) / stride) * stride;
    const col0 = Math.round(((lon + 180) * landRes) / stride) * stride;
    const radius = Math.max(1, Math.round((4 * landRes) / stride));
    let best = null;
    let bestDist = Infinity;

    // Coastal cities can fall in an ocean cell; walk outward for an active-level dot.
    for (let dr = -radius; dr <= radius; dr++) {
      const row = row0 + dr * stride;
      if (row < 0 || row > landRows - 1) continue;
      const clat = -90 + (row + 0.5) / landRes;
      for (let dc = -radius; dc <= radius; dc++) {
        const col = ((col0 + dc * stride) % landCols + landCols) % landCols;
        if (!landAt(row, col)) continue;
        const clon = -180 + (col + 0.5) / landRes;
        let dLon = clon - lon;
        while (dLon > 180) dLon -= 360;
        while (dLon < -180) dLon += 360;
        const dx = dLon * Math.cos(lat * Math.PI / 180);
        const dy = clat - lat;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = { row, col, lat: clat, lon: clon };
        }
      }
    }

    if (best) return best;
    const col = ((col0 % landCols) + landCols) % landCols;
    const row = clamp(row0, 0, landRows - stride);
    return {
      row,
      col,
      lat: -90 + (row + 0.5) / landRes,
      lon: -180 + (col + 0.5) / landRes
    };
  }

  function buildClusters(institutions, step) {
    const groups = new Map();
    for (const inst of institutions) {
      // Virtual placeholder institutions are searchable but never plotted.
      if (inst.virtual || !Number.isFinite(inst.lat) || !Number.isFinite(inst.lon)) continue;
      const cell = nearestLandCell(inst.lat, inst.lon, step);
      const key = cell.row + ',' + cell.col;
      let g = groups.get(key);
      if (!g) {
        g = { lat: cell.lat, lon: cell.lon, members: [] };
        groups.set(key, g);
      }
      g.members.push(inst);
    }

    const out = [];
    let index = 0;
    for (const g of groups.values()) {
      const members = g.members.slice()
        .sort((a, b) => b.sites.length - a.sites.length || a.id.localeCompare(b.id));
      const totalSites = members.reduce((n, m) => n + m.sites.length, 0);

      const citySet = new Set(members.map((m) => m.metro || m.city));
      const density = members.length;

      out.push({
        id: 'c' + (index++),
        lon: g.lon,
        lat: g.lat,
        pos: new THREE.Vector3(g.lon, g.lat, 0),
        institutions: members,
        totalSites,
        cityCount: citySet.size,
        density,
        color: heatColor(density),
        dotScale: dotScaleFor(density)
      });
    }

    return out.sort((a, b) => a.lon - b.lon);
  }

  // ------------------------------------------------------------------------
  // Shaders
  // ------------------------------------------------------------------------
  const LAND_VERT = [
    'varying vec2 vUv;',
    'void main() {',
    '  vUv = uv;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  // The bitmap is 0.25-degree; uStep thins it to 2/1/0.5-degree levels.
  // One dot per active cell; the cell grid lives in the fragment shader, so the
  // lattice is exact at every zoom and never rasterises unevenly.
  const SUN_GLSL = [
    'uniform float uDecl;',
    'uniform float uSubLon;',
    'float sunElevation(float lat, float lon) {',
    '  float d = radians(uDecl);',
    '  float p = radians(lat);',
    '  float H = radians(lon - uSubLon);',
    '  return degrees(asin(clamp(sin(p) * sin(d) + cos(p) * cos(d) * cos(H), -1.0, 1.0)));',
    '}'
  ].join('\n');

  // Shared with star-field.js, so the sky stage measures daylight the same way.
  GA.SUN_GLSL = SUN_GLSL;

  const LAND_FRAG = [
    'uniform sampler2D uMask;',
    'uniform vec2 uGrid;',
    'uniform float uStep;',
    'uniform vec3 uColor;',
    'uniform float uOpacity;',
    'uniform float uTerm;',
    'uniform float uRadius;',
    'uniform vec3 uDayLand;',
    'uniform vec3 uNightLand;',
    'varying vec2 vUv;',
    SUN_GLSL,
    'void main() {',
    // Every fragment measures against its nearest active cell centre, so a dot
    // may spill into neighbouring cells and keep one screen size at every LOD.
    '  vec2 grid = vUv * uGrid;',
    '  vec2 anchor = floor((grid - 0.5) / uStep + 0.5) * uStep + 0.5;',
    '  float cellPx = 1.0 / max(fwidth(grid.x), 1e-6);',
    '  float d = length(grid - anchor) * cellPx;',
    '  if (d > uRadius + 0.6) discard;',
    '  vec2 cell = mod(floor(anchor), uGrid);',
    '  float land = texture2D(uMask, (cell + 0.5) / uGrid).r;',
    '  if (land < 0.5) discard;',
    '  float a = 1.0 - smoothstep(uRadius - 0.6, uRadius + 0.6, d);',
    '  if (a < 0.02) discard;',
    '  vec3 col = uColor;',
    '  if (uTerm > 0.001) {',
    '    float lon = vUv.x * 360.0 - 180.0;',
    '    float lat = vUv.y * 180.0 - 90.0;',
    '    float day = smoothstep(-5.0, 5.0, sunElevation(lat, lon));',
    '    vec3 termCol = mix(uNightLand, uDayLand, day);',
    '    col = mix(uColor, termCol, uTerm);',
    '  }',
    '  gl_FragColor = vec4(col, a * uOpacity);',
    '}'
  ].join('\n');

  // Full-map sky behind the dots: light where the sun is up, dark where it is
  // down, with a dawn/dusk band that blends along the terminator.
  const SKY_FRAG = [
    'uniform vec3 uDay;',
    'uniform vec3 uNight;',
    'uniform vec3 uDawn;',
    'uniform vec3 uDusk;',
    'uniform float uOpacity;',
    'varying vec2 vUv;',
    SUN_GLSL,
    'void main() {',
    '  float lon = vUv.x * 360.0 - 180.0;',
    '  float lat = vUv.y * 180.0 - 90.0;',
    '  float h = sunElevation(lat, lon);',
    '  float day = smoothstep(-5.0, 5.0, h);',
    '  vec3 col = mix(uNight, uDay, day);',
    '  float hd = lon - uSubLon;',
    '  float twi = 1.0 - smoothstep(0.0, 3.0, abs(h));',
    '  vec3 tint = mix(uDawn, uDusk, 0.5 + 0.5 * sin(radians(hd)));',
    '  col = mix(col, tint, twi * 0.48);',
    '  gl_FragColor = vec4(col, uOpacity);',
    '}'
  ].join('\n');

  const HEAT_VERT = [
    'attribute float aSize;',
    'attribute vec3 aColor;',
    'attribute float aGlow;',
    'attribute float aAlpha;',
    'uniform float uCellPx;',
    'uniform float uDpr;',
    'uniform float uTerm;',
    'varying vec3 vColor;',
    'varying float vGlow;',
    'varying float vAlpha;',
    'varying float vDay;',
    SUN_GLSL,
    'void main() {',
    '  vColor = aColor;',
    '  vGlow = aGlow;',
    '  vAlpha = aAlpha;',
    '  vDay = uTerm * smoothstep(-5.0, 5.0, sunElevation(position.y, position.x));',
    '  gl_PointSize = max(uCellPx * aSize, 3.0 * uDpr) * (aGlow > 0.5 ? 2.4 : 1.0);',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  const HEAT_FRAG = [
    'uniform float uTime;',
    'uniform float uOpacity;',
    'uniform float uFade;',
    'varying vec3 vColor;',
    'varying float vGlow;',
    'varying float vAlpha;',
    'varying float vDay;',
    'void main() {',
    '  float d = length(gl_PointCoord - 0.5);',
    '  bool glow = vGlow > 0.5;',
    '  float rDot = glow ? 0.2083 : 0.5;',
    '  float edge = glow ? 0.016 : 0.05;',
    '  float dotA = 1.0 - smoothstep(rDot - edge, rDot, d);',
    '  float ringA = 0.0;',
    '  if (glow) {',
    '    float pulse = 0.62 + 0.38 * (0.5 + 0.5 * sin(uTime * 2.4));',
    '    ringA = smoothstep(0.345, 0.365, d) * (1.0 - smoothstep(0.405, 0.425, d)) * pulse;',
    '  }',
    '  float a = max(dotA, ringA);',
    '  if (a < 0.015) discard;',
    '  vec3 col = mix(vColor, vColor * 0.78, vDay);',
    '  gl_FragColor = vec4(col, a * vAlpha * uOpacity * uFade);',
    '}'
  ].join('\n');

  // ------------------------------------------------------------------------
  // World map
  // ------------------------------------------------------------------------
  class WorldMap {
    constructor(host, opts) {
      this.host = host;
      this.opts = opts || {};
      this.clusters = [];
      this.filter = null;
      this.hovered = null;
      this.selected = null;
      this.searchMatched = null;
      this.dragging = false;
      this.pointers = new Map();
      this.pointer = { x: 0, y: 0, valid: false };
      this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.theme = themeName();
      this.terminator = false;
      this.termT = 0;
      this.solar = subsolarPoint(new Date());
      this.subLon = this.solar.lon;
      this.stage = 'world';
      this.stageT = 0;
      this.heatFade = 1;
      this.heatFadingIn = false;
      this.heatFadingOut = false;
      this.pendingClusters = null;
      this.magLimit = MAG_WIDE;
      this.magReported = NaN;
      this.stars = null;
      this.view = { cx: 0, cy: 0, zoom: 1 };
      this.target = { cx: 0, cy: 0, zoom: 1 };
      this.fitPxPerDeg = 1;
      this.pxPerDeg = 1;
      this.activePitch = 5;
      this.lodStep = null;
      this.clock = new THREE.Clock();
      this._raf = 0;

      this._initRenderer();
      this._initScene();
      this._initLand();
      this._initSky();
      this._initStars();
      this._bindEvents();

      this.resize();
      this.resetView(true);
      this._tick = this._tick.bind(this);
      this._raf = requestAnimationFrame(this._tick);
    }

    // -- setup -------------------------------------------------------------
    _initRenderer() {
      this.renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance'
      });
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.outputEncoding = THREE.LinearEncoding;
      this.renderer.domElement.setAttribute('aria-hidden', 'true');
      this.host.appendChild(this.renderer.domElement);
      this.canvas = this.renderer.domElement;
    }

    _initScene() {
      this.scene = new THREE.Scene();
      this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
      this.camera.position.set(0, 0, 10);
      this.camera.lookAt(0, 0, 0);
    }

    _initLand() {
      if (!window.GA_LAND) return;
      getLandBits();
      const W = landCols;
      const H = landRows;

      // Expand the 1-bit land map into the RGBA texture the shader samples.
      const pixels = new Uint8Array(W * H * 4);
      for (let row = 0; row < H; row++) {
        for (let col = 0; col < W; col++) {
          if (!landAt(row, col)) continue;
          const p = (row * W + col) * 4;
          pixels[p] = 255;
          pixels[p + 1] = 255;
          pixels[p + 2] = 255;
          pixels[p + 3] = 255;
        }
      }

      const mask = new THREE.DataTexture(pixels, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
      mask.flipY = false;
      mask.magFilter = THREE.NearestFilter;
      mask.minFilter = THREE.NearestFilter;
      mask.needsUpdate = true;

      this.landMaterial = new THREE.ShaderMaterial({
        vertexShader: LAND_VERT,
        fragmentShader: LAND_FRAG,
        uniforms: {
          uMask: { value: mask },
          uGrid: { value: new THREE.Vector2(W, H) },
          uStep: { value: 8 },
          uColor: { value: new THREE.Vector3().fromArray(palette.land) },
          uOpacity: { value: 1.0 },
          uTerm: { value: 0 },
          uRadius: { value: 2.5 },
          uDecl: { value: 0 },
          uSubLon: { value: 0 },
          uDayLand: { value: new THREE.Vector3().fromArray(SKY.dayLand) },
          uNightLand: { value: new THREE.Vector3().fromArray(SKY.nightLand) }
        },
        transparent: true,
        depthWrite: false,
        depthTest: false,
        extensions: { derivatives: true }
      });

      const geo = new THREE.PlaneGeometry(MAP_W, MAP_H);
      this.landPlanes = [];
      // Five copies make horizontal scrolling endless with no visible seam.
      for (let k = -2; k <= 2; k++) {
        const mesh = new THREE.Mesh(geo, this.landMaterial);
        mesh.position.x = k * MAP_W;
        mesh.renderOrder = 1;
        mesh.frustumCulled = false;
        this.scene.add(mesh);
        this.landPlanes.push(mesh);
      }
    }

    // The night half needs its own opaque backdrop, otherwise the CSS paper
    // stays bright behind transparent canvas pixels.
    _initSky() {
      this.skyMaterial = new THREE.ShaderMaterial({
        vertexShader: LAND_VERT,
        fragmentShader: SKY_FRAG,
        uniforms: {
          uDay: { value: new THREE.Vector3().fromArray(SKY.day) },
          uNight: { value: new THREE.Vector3().fromArray(SKY.night) },
          uDawn: { value: new THREE.Vector3().fromArray(SKY.dawn) },
          uDusk: { value: new THREE.Vector3().fromArray(SKY.dusk) },
          uOpacity: { value: 0 },
          uDecl: { value: this.solar.decl },
          uSubLon: { value: this.solar.lon }
        },
        transparent: true,
        depthWrite: false,
        depthTest: false
      });

      const geo = new THREE.PlaneGeometry(MAP_W, MAP_H);
      this.skyPlanes = [];
      for (let k = -2; k <= 2; k++) {
        const mesh = new THREE.Mesh(geo, this.skyMaterial);
        mesh.position.x = k * MAP_W;
        mesh.renderOrder = 0;
        mesh.frustumCulled = false;
        mesh.visible = this.termT > 0.002;
        this.scene.add(mesh);
        this.skyPlanes.push(mesh);
      }
    }

    // The star layer owns its own geometry and material; world-map only mounts
    // it and decides when it is on screen.
    _initStars() {
      if (!window.GA_STARS || !GA.StarField || !window.GA_STARS.stars) return;
      this.stars = new GA.StarField(window.GA_STARS);
      this.stars.mount(this.scene, MAP_W);
      this.stars.setDpr(this.dpr());
      this.stars.setTheme(this.theme);
      this.stars.setTerminator(this.termT);
      this.stars.setSun(this.solar.decl, this.subLon);
      this.stars.setSpin(this.solar.gmst * 15);
      this.stars.setMagnitudeLimit(this.magLimit);
    }

    setClusters(clusters, animate) {
      if (animate && !this.reducedMotion && this.heatMaterial && this.heatFade > 0.001) {
        // Fade the old dots out first; the pending clusters are built and
        // faded in once the current layer reaches zero.
        this.pendingClusters = clusters;
        this.heatFadingOut = true;
        this.heatFadingIn = false;
        return;
      }
      this.pendingClusters = null;
      this.heatFadingOut = false;
      this._buildClusters(clusters, !!animate && !this.reducedMotion);
    }

    _buildClusters(clusters, fadeIn) {
      this.clusters = clusters;
      this.filter = null;
      if (this.heatCopies) {
        for (const p of this.heatCopies) this.scene.remove(p);
        this.heatGeometry.dispose();
        this.heatMaterial.dispose();
      }

      const n = clusters.length;
      const positions = new Float32Array(n * 3);
      const sizes = new Float32Array(n);
      const colors = new Float32Array(n * 3);
      const glow = new Float32Array(n);
      const alpha = new Float32Array(n);

      clusters.forEach((c, i) => {
        positions[i * 3] = c.pos.x;
        positions[i * 3 + 1] = c.pos.y;
        positions[i * 3 + 2] = 0;
        sizes[i] = c.dotScale;
        const rgb = hexToRgb(c.color);
        colors[i * 3] = rgb[0];
        colors[i * 3 + 1] = rgb[1];
        colors[i * 3 + 2] = rgb[2];
        alpha[i] = 1;
      });

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
      geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
      geo.setAttribute('aGlow', new THREE.BufferAttribute(glow, 1));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));

      this.heatFade = fadeIn ? 0 : 1;
      this.heatFadingIn = !!fadeIn;
      this.heatMaterial = new THREE.ShaderMaterial({
        vertexShader: HEAT_VERT,
        fragmentShader: HEAT_FRAG,
        uniforms: {
          uCellPx: { value: this.activePitch * this.dpr() },
          uDpr: { value: this.dpr() },
          uTime: { value: 0 },
          uOpacity: { value: 1 - this.stageT },
          uFade: { value: this.heatFade },
          uTerm: { value: this.terminator ? 1 : 0 },
          uDecl: { value: this.solar.decl },
          uSubLon: { value: this.subLon }
        },
        transparent: true,
        depthWrite: false,
        depthTest: false
      });
      this.heatGeometry = geo;
      this.heatCopies = [];
      for (let k = -2; k <= 2; k++) {
        const pts = new THREE.Points(geo, this.heatMaterial);
        pts.position.x = k * MAP_W;
        pts.renderOrder = 2;
        pts.frustumCulled = false;
        pts.visible = this.stageT < 0.999;
        this.scene.add(pts);
        this.heatCopies.push(pts);
      }
      this._refreshHeat();
    }

    dpr() {
      return Math.min(window.devicePixelRatio || 1, 2);
    }

    // -- public state ------------------------------------------------------
    // Two stages share one camera and one graticule: the atlas of institutions,
    // and the sky. Switching keeps the view exactly where it is, because the same
    // column is the same longitude on both spheres, and cross-fades the layers
    // instead of swapping them.
    setStage(stage, immediate) {
      this.stage = stage === 'sky' ? 'sky' : 'world';
      this._updateSolar();
      this._setHovered(null);
      if (immediate) this._stageOpacity(this.stage === 'sky' ? 1 : 0);
    }

    // 0 is the atlas, 1 is the sky. The outgoing layer is out by 65% of the way
    // and the incoming one starts at 35%, so the two never stack at half strength.
    _stageOpacity(t) {
      const v = clamp(t, 0, 1);
      this.stageT = v;
      const landA = 1 - smoothstep01(v / 0.65);
      const starA = smoothstep01((v - 0.35) / 0.65);
      if (this.landMaterial) this.landMaterial.uniforms.uOpacity.value = landA;
      if (this.heatMaterial) this.heatMaterial.uniforms.uOpacity.value = landA;
      if (this.landPlanes) for (const mesh of this.landPlanes) mesh.visible = landA > 0.002;
      if (this.heatCopies) for (const points of this.heatCopies) points.visible = landA > 0.002;
      if (this.stars) {
        this.stars.setOpacity(starA);
        this.stars.setVisible(starA > 0.002);
      }
    }

    // Move the magnitude limit and report it to the HUD. The chart itself takes
    // the exact value; the report is rounded to a tenth, and the count is taken
    // at that same tenth, so the number and the words always agree.
    _setStarLimit(value) {
      this.magLimit = value;
      if (!this.stars) return;
      this.stars.setMagnitudeLimit(value);
      const report = Math.round(value * 10) / 10;
      if (report === this.magReported) return;
      this.magReported = report;
      if (this.opts.onStarTier) {
        this.opts.onStarTier({
          limit: report,
          shown: this.stars.shownAt(report),
          total: this.stars.stars.length
        });
      }
    }

    // The zoom at which a star of this magnitude enters the chart. A star past
    // the deepest limit still relies on the focus exemption, so this saturates.
    zoomForMagnitude(mag) {
      if (mag <= MAG_WIDE) return ZOOM_MIN;
      const t = Math.min(1, (mag - MAG_WIDE) / (MAG_DEEP - MAG_WIDE));
      return Math.min(ZOOM_MAX, ZOOM_MIN + t * (ZOOM_MAX - ZOOM_MIN) + 0.05);
    }

    setSelectedStar(star) {
      if (this.stars) this.stars.setSelected(star || null);
    }

    findStar(hr) {
      if (!this.stars) return null;
      return this.stars.byHr.get(Number(hr)) || null;
    }

    setHighlight(mode, matchedIds, selectedCluster) {
      this.searchMode = mode === 'search';
      this.searchMatched = matchedIds || null;
      this.selected = selectedCluster || null;
      this._refreshHeat();
    }

    setFilter(counts) {
      const next = counts && counts.size ? counts : null;
      this.filter = next;
      this._refreshHeat();
    }

    // Inverse of the sky colour under a viewport point, for chrome text.
    skyInkAt(clientX, clientY) {
      if (!this.terminator) return null;
      const rect = this.canvas.getBoundingClientRect();
      const lon = this.view.cx + (clientX - rect.left - rect.width / 2) / this.pxPerDeg;
      const lat = this.view.cy - (clientY - rect.top - rect.height / 2) / this.pxPerDeg;
      const D = Math.PI / 180;
      const p = lat * D;
      const d = this.solar.decl * D;
      const H = (lon - this.subLon) * D;
      const h = Math.asin(clamp(Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(H), -1, 1)) / D;

      const s = clamp((h + 5) / 10, 0, 1);
      const day = s * s * (3 - 2 * s);
      const t = clamp(Math.abs(h) / 3, 0, 1);
      const twi = 1 - t * t * (3 - 2 * t);
      const phase = 0.5 + 0.5 * Math.sin(H);

      const out = [0, 0, 0];
      for (let i = 0; i < 3; i++) {
        const base = SKY.night[i] + (SKY.day[i] - SKY.night[i]) * day;
        const tint = SKY.dawn[i] + (SKY.dusk[i] - SKY.dawn[i]) * phase;
        out[i] = 255 - Math.round(255 * (base + (tint - base) * twi * 0.48));
      }
      return 'rgb(' + out.map((v) => clamp(v, 0, 255)).join(', ') + ')';
    }

    // Day/night mode: light half, dark half, blue dawn and amber dusk bands.
    // The target flips at once; _setTermProgress eases the whole effect, so the
    // backdrop, land, dots and stars all cross-fade together.
    setTerminator(on, immediate) {
      this.terminator = !!on;
      if (immediate) this._setTermProgress(this.terminator ? 1 : 0);
      if (this.terminator) this._updateSolar();
    }

    // 0 is the plain atlas palette, 1 is full day/night shading. Every layer
    // reads the same progress, so one fade moves the whole stage.
    _setTermProgress(t) {
      const v = clamp(t, 0, 1);
      this.termT = v;
      if (this.skyMaterial) this.skyMaterial.uniforms.uOpacity.value = v;
      if (this.skyPlanes) for (const mesh of this.skyPlanes) mesh.visible = v > 0.002;
      if (this.landMaterial) this.landMaterial.uniforms.uTerm.value = v;
      if (this.heatMaterial) this.heatMaterial.uniforms.uTerm.value = v;
      if (this.stars) this.stars.setTerminator(v);
    }

    // The sun has one place, not two: the subsolar point it lights on Earth is
    // also where the sun sits on the star chart, because every star is drawn at
    // the longitude where it stands overhead. One elevation field therefore
    // shades both stages, and the night half of the sky is the night half of Earth.
    _updateSolar() {
      this.solar = subsolarPoint(new Date());
      this.subLon = this.solar.lon;
      for (const material of [this.skyMaterial, this.landMaterial, this.heatMaterial]) {
        if (!material) continue;
        material.uniforms.uDecl.value = this.solar.decl;
        material.uniforms.uSubLon.value = this.subLon;
      }
      if (this.stars) {
        this.stars.setSun(this.solar.decl, this.subLon);
        // The sky turns with sidereal time; the Earth's graticule is the dial.
        this.stars.setSpin(this.solar.gmst * 15);
      }
    }

    // Repaint the stage for the given theme: land dots and the heat ramp. The
    // star layer keeps one spectral palette and only swaps its mono ink.
    setTheme(name) {
      const next = PALETTES[name] ? name : 'dark';
      if (next === this.theme) return;
      this.theme = next;
      palette = PALETTES[next];

      if (this.landMaterial) {
        this.landMaterial.uniforms.uColor.value.fromArray(palette.land);
      }
      if (this.stars) this.stars.setTheme(next);
      for (const c of this.clusters) {
        c.color = heatColor(c.density || c.institutions.length);
      }
      this._refreshHeat();
    }

    panTo(lat, lon) {
      this.focusOn(lat, lon, this.target.zoom);
    }

    focusOn(lat, lon, zoom) {
      const z = clamp(typeof zoom === 'number' ? zoom : 2.4, ZOOM_MIN, ZOOM_MAX);
      this.target.cx = this.view.cx + wrapDelta(lon - this.view.cx);
      this.target.cy = lat;
      this.target.zoom = z;
      this.target = this._clampedTarget(this.target);
    }

    clearHover() {
      this.pointer.valid = false;
      this._setHovered(null);
    }

    resetView(immediate) {
      this.target.cy = 0;
      this.target.zoom = 1;
      if (immediate) {
        this.target.cx = 0;
        this.view.cx = 0;
        this.view.cy = 0;
        this.view.zoom = 1;
      } else {
        this.target.cx = this.view.cx + wrapDelta(-this.view.cx);
      }
    }

    // -- projection / hit testing -----------------------------------------
    // Screen position of whatever the pointer is over, in client coordinates.
    screenOf(item) {
      if (!item) return null;
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      if (this.stage === 'sky' && this.stars) {
        const at = this.stars.screenOf(item, this._view(rect));
        if (!at) return null;
        if (at.x < rect.left || at.x > rect.right || at.y < rect.top || at.y > rect.bottom) return null;
        return at;
      }
      const dx = wrapDelta(item.pos.x - this.view.cx);
      const x = rect.left + rect.width / 2 + dx * this.pxPerDeg;
      const y = rect.top + rect.height / 2 - (item.pos.y - this.view.cy) * this.pxPerDeg;
      if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
      return { x, y };
    }

    _view(rect) {
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        cx: this.view.cx,
        cy: this.view.cy,
        pxPerDeg: this.pxPerDeg
      };
    }

    _pickAt(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      if (this.stage === 'sky' && this.stars) {
        return this.stars.pick(clientX, clientY, this._view(rect));
      }
      if (!this.clusters.length) return null;
      const x = clientX - rect.left;
      const y = clientY - rect.top;

      let best = null;
      let bestDist = Infinity;
      for (const c of this.clusters) {
        const dx = wrapDelta(c.pos.x - this.view.cx);
        const cx = rect.width / 2 + dx * this.pxPerDeg;
        const cy = rect.height / 2 - (c.pos.y - this.view.cy) * this.pxPerDeg;
        const dist = Math.hypot(x - cx, y - cy);
        const radius = Math.max(12, this.activePitch * (c.dotScale || 0.5) * 1.5);
        if (dist <= radius && dist < bestDist) {
          best = c;
          bestDist = dist;
        }
      }
      return best;
    }

    _refreshHeat() {
      if (!this.heatGeometry) return;
      const geo = this.heatGeometry;
      const glow = geo.getAttribute('aGlow');
      const alpha = geo.getAttribute('aAlpha');
      const colors = geo.getAttribute('aColor');
      const sizes = geo.getAttribute('aSize');
      const matched = this.searchMatched;
      const searching = this.searchMode && matched;
      const hitsAt = (id) => {
        if (!matched) return 0;
        return matched.get ? (matched.get(id) || 0) : (matched.has(id) ? 1 : 0);
      };

      this.clusters.forEach((c, i) => {
        if (this.filter) {
          const count = this.filter.get(c.id) || 0;
          const on = count > 0;
          const rgb = on ? hexToRgb(heatColor(count)) : palette.dim;
          alpha.array[i] = on ? 1 : 0.12;
          sizes.array[i] = on ? dotScaleFor(count) : c.dotScale;
          colors.array[i * 3] = rgb[0];
          colors.array[i * 3 + 1] = rgb[1];
          colors.array[i * 3 + 2] = rgb[2];
          glow.array[i] = on ? 1 : 0;
          return;
        }
        const hits = searching ? hitsAt(c.id) : 0;
        const dim = searching && !hits;
        const rgb = dim ? palette.dim : hexToRgb(hits ? heatColor(hits) : c.color);
        alpha.array[i] = dim ? 0.22 : 1;
        sizes.array[i] = dim ? c.dotScale : (hits ? dotScaleFor(hits) : c.dotScale);
        colors.array[i * 3] = rgb[0];
        colors.array[i * 3 + 1] = rgb[1];
        colors.array[i * 3 + 2] = rgb[2];
        const isGlow = (searching && hits > 0) ||
          (this.selected && this.selected.id === c.id) ||
          (this.hovered && this.hovered.id === c.id);
        glow.array[i] = isGlow ? 1 : 0;
      });
      glow.needsUpdate = true;
      alpha.needsUpdate = true;
      colors.needsUpdate = true;
      sizes.needsUpdate = true;
    }

    _setHovered(item) {
      if (this.hovered === item) return;
      this.hovered = item;
      this.host.classList.toggle('is-pointing', !!item);
      if (this.stars) this.stars.setHovered(this.stage === 'sky' ? item : null);
      this._refreshHeat();
      if (this.opts.onHover) this.opts.onHover(item);
    }

    // -- events ------------------------------------------------------------
    _bindEvents() {
      const canvas = this.canvas;

      canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.pointers.size === 1) {
          this.dragging = true;
          this.dragStart = { x: e.clientX, y: e.clientY };
          this.dragLast = { x: e.clientX, y: e.clientY };
          this.host.classList.add('is-dragging');
          this._setHovered(null);
          canvas.setPointerCapture(e.pointerId);
        } else if (this.pointers.size === 2) {
          const pts = [...this.pointers.values()];
          this.pinchStart = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          this.pinchZoom = this.target.zoom;
        }
      });

      canvas.addEventListener('pointermove', (e) => {
        if (this.pointers.has(e.pointerId)) {
          this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        }

        if (this.pointers.size === 2 && this.pinchStart) {
          const pts = [...this.pointers.values()];
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
          if (dist > 0) {
            this.target.zoom = this._clampZoom(this.pinchZoom * (dist / this.pinchStart));
            this.target = this._clampedTarget(this.target);
          }
          return;
        }

        if (this.dragging) {
          const dx = e.clientX - this.dragLast.x;
          const dy = e.clientY - this.dragLast.y;
          this.dragLast = { x: e.clientX, y: e.clientY };
          const ppd = this.fitPxPerDeg * this.target.zoom;
          this.target.cx -= dx / ppd;
          this.target.cy += dy / ppd;
          this.target = this._clampedTarget(this.target);
          this._wrapX();
          return;
        }

        this._updatePointer(e.clientX, e.clientY);
      });

      const end = (e) => {
        if (this.pointers.has(e.pointerId)) this.pointers.delete(e.pointerId);
        if (this.pointers.size === 0) {
          const wasDragging = this.dragging;
          const moved = this.dragStart ?
            Math.hypot(e.clientX - this.dragStart.x, e.clientY - this.dragStart.y) : 999;
          this.dragging = false;
          this.pinchStart = 0;
          this.host.classList.remove('is-dragging');
          if (wasDragging && moved < 6) {
            const picked = this._pickAt(e.clientX, e.clientY);
            if (picked) {
              if (this.opts.onSelect) this.opts.onSelect(picked);
            } else if (this.opts.onEmpty) {
              this.opts.onEmpty();
            }
          }
          this._updatePointer(e.clientX, e.clientY);
        }
      };
      canvas.addEventListener('pointerup', end);
      canvas.addEventListener('pointercancel', end);

      canvas.addEventListener('pointerleave', () => {
        if (!this.dragging) {
          this.pointer.valid = false;
          this._setHovered(null);
        }
      });

      canvas.addEventListener('pointerenter', (e) => {
        this._updatePointer(e.clientX, e.clientY);
      });

      canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        this._zoomAt(e.clientX, e.clientY,
          this.target.zoom * Math.exp(-e.deltaY * 0.0014));
      }, { passive: false });

      window.addEventListener('resize', () => this.resize());
    }

    _zoomAt(clientX, clientY, zoom) {
      const z = this._clampZoom(zoom);
      const rect = this.canvas.getBoundingClientRect();
      const ppdOld = this.fitPxPerDeg * this.target.zoom;
      const relY = clientY - rect.top - rect.height / 2;
      const beforeX = this.target.cx + (clientX - rect.left - rect.width / 2) / ppdOld;
      const beforeY = this.target.cy - relY / ppdOld;
      const ppd = this.fitPxPerDeg * z;
      const cx = beforeX - (clientX - rect.left - rect.width / 2) / ppd;
      const cy = beforeY + relY / ppd;
      const c = this._clampCenter(cx, cy, z);
      this.target.cx = c.cx;
      this.target.cy = c.cy;
      this.target.zoom = z;
      this._wrapX();
    }

    _updatePointer(x, y) {
      const rect = this.canvas.getBoundingClientRect();
      this.pointer.x = x;
      this.pointer.y = y;
      this.pointer.valid = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    }

    _clampZoom(z) {
      return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
    }

    _clampCenter(cx, cy, zoom) {
      const h = this.canvas.clientHeight || window.innerHeight;
      const halfH = h / (2 * this.fitPxPerDeg * zoom);
      const my = Math.max(0, MAP_H / 2 - halfH);
      return {
        cx,
        cy: clamp(cy, -my, my)
      };
    }

    // Keep the camera near the five rendered map copies; the content repeats,
    // so shifting both view and target by a whole world is invisible.
    _wrapX() {
      const shift = Math.round(this.target.cx / MAP_W) * MAP_W;
      if (!shift) return;
      this.target.cx -= shift;
      this.view.cx -= shift;
    }

    _clampedTarget(t) {
      const c = this._clampCenter(t.cx, t.cy, t.zoom);
      return { cx: c.cx, cy: c.cy, zoom: t.zoom };
    }

    // -- layout ------------------------------------------------------------
    resize() {
      const w = this.host.clientWidth || window.innerWidth;
      const h = this.host.clientHeight || window.innerHeight;
      const dpr = this.dpr();
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false);

      // The most zoomed-out view covers the viewport: the map is never shorter
      // than the screen. On a landscape screen this fills the height exactly.
      this.fitPxPerDeg = Math.max(w / MAP_W, h / MAP_H);

      this.target = this._clampedTarget(this.target);
      this.view = this._clampedTarget(this.view);

      if (this.heatMaterial) this.heatMaterial.uniforms.uDpr.value = dpr;
      if (this.stars) this.stars.setDpr(dpr);
      if (this.landMaterial) {
        this.landMaterial.uniforms.uRadius.value = this._landRadius();
      }
    }

    // Land dots keep the size they reach at maximum zoom. Otherwise a coarser
    // LOD tier would shrink them as the view pulls back.
    _landRadius() {
      const ppdMax = this.fitPxPerDeg * ZOOM_MAX;
      const fineStep = lodStepFor(ppdMax);
      const activePx = ppdMax * (fineStep / CELL_RES) * this.dpr();
      return clamp(activePx * 0.15, 0.65, 3.5);
    }

    // -- frame -------------------------------------------------------------
    _tick() {
      const dt = Math.min(0.05, this.clock.getDelta());
      const ease = this.reducedMotion ? 1 : 1 - Math.pow(0.0015, dt);

      // The clock advances the sun even when the terminator is hidden: the sky
      // stage is drawn at the longitudes where its stars stand overhead.
      this._updateSolar();

      // The stage dissolve is time-based, so it lasts the same whatever the frame
      // rate; reduced motion jumps straight to the other layer.
      const goal = this.stage === 'sky' ? 1 : 0;
      if (this.stageT !== goal) {
        if (this.reducedMotion) {
          this._stageOpacity(goal);
        } else {
          const step = dt / STAGE_FADE;
          const next = this.stageT + (goal > this.stageT ? step : -step);
          this._stageOpacity(Math.abs(goal - next) < step ? goal : next);
        }
      }

      // The terminator fades on its own clock, so its backdrop, land, dots and
      // stars cross-fade together; reduced motion jumps straight to the target.
      const termGoal = this.terminator ? 1 : 0;
      if (this.termT !== termGoal) {
        if (this.reducedMotion) {
          this._setTermProgress(termGoal);
        } else {
          const step = dt / TERM_FADE;
          const next = this.termT + (termGoal > this.termT ? step : -step);
          this._setTermProgress(Math.abs(termGoal - next) < step ? termGoal : next);
        }
      }

      // The magnitude limit follows the zoom that is on screen, so the chart opens
      // as the camera moves; the eased zoom makes the sweep smooth by itself.
      this._setStarLimit(magLimitFor(this.view.zoom));

      this.view.cx += (this.target.cx - this.view.cx) * ease;
      this.view.cy += (this.target.cy - this.view.cy) * ease;
      this.view.zoom += (this.target.zoom - this.view.zoom) * ease;

      this._applyCamera();

      // Type switches fade the current dots out, swap the geometry, then
      // fade the new dots in; reduced motion skips the fade.
      if (this.heatFadingOut) {
        this.heatFade -= dt / CLUSTER_FADE_OUT;
        if (this.heatFade <= 0) {
          this.heatFade = 0;
          this.heatFadingOut = false;
          const pending = this.pendingClusters;
          this.pendingClusters = null;
          if (pending) this._buildClusters(pending, !this.reducedMotion);
        }
      } else if (this.heatFadingIn) {
        this.heatFade += dt / CLUSTER_FADE_IN;
        if (this.heatFade >= 1) {
          this.heatFade = 1;
          this.heatFadingIn = false;
        }
      }
      if (this.heatMaterial) {
        this.heatMaterial.uniforms.uFade.value = this.heatFade;
        this.heatMaterial.uniforms.uTime.value += dt;
      }

      if (this.pointer.valid && !this.dragging) {
        this._setHovered(this._pickAt(this.pointer.x, this.pointer.y));
      }

      this.renderer.render(this.scene, this.camera);

      if (this.opts.onFrame) {
        const screen = this.hovered ? this.screenOf(this.hovered) : null;
        this.opts.onFrame(this.hovered, screen);
      }

      this._raf = requestAnimationFrame(this._tick);
    }

    getLodStep() {
      const ppd = this.fitPxPerDeg * this.target.zoom;
      const step = lodStepFor(ppd);
      this.activePitch = ppd * (step / CELL_RES);
      return step;
    }

    _applyCamera() {
      const w = this.canvas.clientWidth || window.innerWidth;
      const h = this.canvas.clientHeight || window.innerHeight;
      const ppd = this.fitPxPerDeg * this.view.zoom;
      this.pxPerDeg = ppd;

      this.camera.left = -w / (2 * ppd);
      this.camera.right = w / (2 * ppd);
      this.camera.top = h / (2 * ppd);
      this.camera.bottom = -h / (2 * ppd);
      this.camera.position.set(this.view.cx, this.view.cy, 10);
      this.camera.lookAt(this.view.cx, this.view.cy, 0);
      this.camera.updateProjectionMatrix();

      const step = lodStepFor(ppd);
      // Three density levels: 2 degrees under 10 px/deg, 1 under 20, 0.5 above.
      this.activePitch = ppd * (step / CELL_RES);
      if (this.landMaterial) this.landMaterial.uniforms.uStep.value = step;
      if (this.heatMaterial) {
        this.heatMaterial.uniforms.uCellPx.value = this.activePitch * this.dpr();
      }
      // Stars grow with the view instead of holding one screen size, so the
      // brightest keep their weight as fainter neighbours are let in.
      if (this.stars) this.stars.setScale(Math.pow(this.view.zoom, SIZE_POWER));
      if (this.lodStep !== step) {
        this.lodStep = step;
        if (this.opts.onLodChange) this.opts.onLodChange(step);
      }
    }
  }

  GA.WorldMap = WorldMap;
  GA.buildClusters = buildClusters;
  GA.heatColor = heatColor;
  Object.defineProperty(GA, 'HEAT', { get: () => palette.heat });
})();
