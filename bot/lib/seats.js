// Règles de placement communes : zone acceptée d'une tribune (largeur centrale, hauteur depuis le terrain)
// et image du plan envoyée avec chaque proposition.
// Siège : { id, x, y, rang, free } (x vers la droite, y vers le bas, dans l'unité du plan du site).
const os = require('os'), path = require('path');

// Écart habituel entre deux sièges voisins d'un même rang (1 sur une grille, ≈ 28 sur un plan en coordonnées)
function seatSpacing(seats) {
  const rows = {};
  for (const s of seats) (rows[Math.round(s.y)] = rows[Math.round(s.y)] || []).push(s.x);
  const d = [];
  for (const xs of Object.values(rows)) { xs.sort((a, b) => a - b); for (let i = 1; i < xs.length; i++) if (xs[i] - xs[i - 1] > 1e-6) d.push(xs[i] - xs[i - 1]); }
  d.sort((a, b) => a - b);
  return d.length ? d[Math.floor(d.length / 2)] : 1;
}

// Géométrie de la tribune : centre et demi-largeur, position verticale des rangs (0 = côté terrain, 1 = tout en haut)
// courtBottom : forcé si la billetterie sait de quel côté est le terrain (sinon : côté du rang A ou 1)
function geometry(seats, { courtBottom: forced } = {}) {
  const xs = seats.map(s => s.x), ys = seats.map(s => s.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const a = seats.find(s => s.rang === 'A' || s.rang === '1');
  const courtBottom = forced !== undefined ? forced : !a || a.y > (minY + maxY) / 2;  // le rang A (ou 1) le plus proche du terrain
  const span = (maxY - minY) || 1;
  return {
    minX, maxX, minY, maxY, courtBottom, unit: seatSpacing(seats), span,
    cx: (minX + maxX) / 2, half: ((maxX - minX) / 2) || 1,
    height: y => (courtBottom ? maxY - y : y - minY) / span,
  };
}

// Siège dans la zone acceptée : `milieu` de la largeur au centre, rangs depuis le terrain jusqu'à `hauteur` ; avec
// `sansPremierRang`, le rang au bord du terrain (ou de la glace) est écarté : sièges à moins d'un demi-rang du bord,
// et sièges signalés par la billetterie comme n'ayant personne devant eux (s.front)
const inZone = (geo, rules) => s => Math.abs(s.x - geo.cx) / geo.half <= rules.milieu + 1e-9 && geo.height(s.y) <= rules.hauteur + 1e-9
  && !(rules.sansPremierRang && (s.front || geo.height(s.y) * geo.span < geo.unit * 0.5));

// Groupes de `places` sièges voisins d'un même rang (s.row), tous acceptés par ok(s) et de même catégorie (same).
// Comme les sites qui l'interdisent, aucun groupe ne laisse un siège libre isolé à côté de lui (libre pour n'importe
// quel acheteur : s.open s'il est donné, PMR compris, sinon s.free).
function rowGroups(seats, places, ok, { gap, same = () => true }) {
  const near = (a, b) => !!a && !!b && Math.abs(a.x - b.x) <= gap;
  const rows = {};
  for (const s of seats) (rows[s.row] = rows[s.row] || []).push(s);
  const out = [];
  for (const list of Object.values(rows)) {
    list.sort((a, b) => a.x - b.x);
    for (let i = 0; i + places <= list.length; i++) {
      const grp = list.slice(i, i + places);
      if (!grp.every(ok) || grp.some((s, k) => k && (!near(s, grp[k - 1]) || !same(s, grp[0])))) continue;
      // Siège isolé : voisin libre dont l'autre voisin n'est pas libre
      const vacant = s => (s.open !== undefined ? s.open : s.free);
      const isolated = (n, n2, edge) => near(n, edge) && vacant(n) && !(near(n2, n) && vacant(n2));
      if (isolated(list[i - 1], list[i - 2], grp[0]) || isolated(list[i + places], list[i + places + 1], grp[places - 1])) continue;
      out.push(grp);
    }
  }
  return out;
}

// Hauteur du milieu de la zone de prédilection (0 = terrain) : au milieu de la zone acceptée, ou tout en haut de
// celle-ci avec predilectionHaut (basket : les bancs sont dans le haut des tribunes)
const bandCentre = rules => (rules.predilectionHaut ? rules.hauteur * (1 - rules.predilection / 2) : rules.hauteur / 2);

// Position d'un groupe par rapport à la zone de prédilection : rectangle centré en largeur dans la zone acceptée, de
// `predilection` de sa largeur et de sa hauteur (au milieu de la hauteur, ou en haut avec predilectionHaut).
// rank : 0 dedans, 1 dans l'axe central (au-dessus ou en dessous), 2 sur les côtés ; dist : écart au rectangle, en
// fraction de la zone acceptée ; u : écart à l'axe central de la tribune (0 = centre, 1 = bord).
function predilection(geo, rules, grp) {
  const p = rules.predilection;
  const u = Math.abs(grp.reduce((t, s) => t + s.x, 0) / grp.length - geo.cx) / geo.half;  // 0 = centre, 1 = bord
  const h = geo.height(grp[0].y), hc = bandCentre(rules);                                   // 0 = terrain, 1 = haut
  const dx = Math.max(0, u - p * rules.milieu) / rules.milieu;
  const dy = Math.max(0, Math.abs(h - hc) - (p * rules.hauteur) / 2) / rules.hauteur;
  const inside = dx < 1e-9 && dy < 1e-9;
  return { rank: inside ? 0 : dx < 1e-9 ? 1 : 2, dist: Math.hypot(dx, dy), u, h, rnd: Math.random() };
}
// Ordre de la zone de prédilection : dedans au hasard, puis l'axe central, puis les côtés, du plus proche au plus loin
const byPredilection = (a, b) => a.rank - b.rank || (a.rank ? a.dist - b.dist : 0) || a.rnd - b.rnd;

// Plan dessiné d'après les sièges : places proposées en rouge, libres en vert, zone acceptée en pointillés,
// terrain du côté du rang A. Renvoie le chemin d'un PNG.
async function seatMapImage(browser, seats, mine, title, rules, opts = {}) {
  const geo = geometry(seats, opts);
  const ids = new Set(mine.map(s => s.id));
  const C = 14, L = 34, T = 46, B = 44, k = C / geo.unit;
  const W = (geo.maxX - geo.minX) * k + C + 2 * L, H = T + (geo.maxY - geo.minY) * k + C + B;
  const X = x => L + (x - geo.minX) * k + C / 2, Y = y => T + (y - geo.minY) * k + C / 2;
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rows = {};
  for (const s of seats) if (!rows[s.rang]) rows[s.rang] = s;  // une étiquette par rang
  // Zone acceptée : largeur centrale, et rangs depuis le terrain jusqu'à la hauteur maximale
  const zx0 = X(geo.cx - rules.milieu * geo.half) - C / 2, zx1 = X(geo.cx + rules.milieu * geo.half) + C / 2;
  const span = geo.maxY - geo.minY;
  const yLimit = geo.courtBottom ? geo.maxY - rules.hauteur * span : geo.minY + rules.hauteur * span;
  const zy0 = geo.courtBottom ? Y(yLimit) - C / 2 : Y(geo.minY) - C / 2;
  const zy1 = geo.courtBottom ? Y(geo.maxY) + C / 2 : Y(yLimit) + C / 2;
  // Premier rang écarté (sansPremierRang) : les cadres s'arrêtent au premier rang accepté, avec une encoche autour des
  // sièges du rang suivant sans personne devant eux (s.front). side : +1 terrain en bas, -1 terrain en haut
  const side = geo.courtBottom ? 1 : -1;
  const kept = rules.sansPremierRang ? seats.filter(s => geo.height(s.y) * geo.span >= geo.unit * 0.5).map(s => Y(s.y)) : [];
  const edge = kept.length ? (side > 0 ? Math.max(...kept) : Math.min(...kept)) + side * C / 2 : side > 0 ? zy1 : zy0;
  const alone = rules.sansPremierRang ? seats.filter(s => s.front) : [];
  const notch = alone.length ? { x0: Math.min(...alone.map(s => X(s.x))) - C / 2, x1: Math.max(...alone.map(s => X(s.x))) + C / 2, y: Y(alone[0].y) - side * C / 2 } : null;
  const frame = (x0, x1, ya, yb, style) => {
    const far = side > 0 ? Math.min(ya, yb) : Math.max(ya, yb);
    const near = side > 0 ? Math.min(Math.max(ya, yb), edge) : Math.max(Math.min(ya, yb), edge);
    const n0 = notch ? Math.max(x0, notch.x0) : 0, n1 = notch ? Math.min(x1, notch.x1) : 0;
    const cut = n1 > n0 && (near - notch.y) * side > 0;
    const pts = [[x0, far], [x1, far], [x1, near], ...(cut ? [[n1, near], [n1, notch.y], [n0, notch.y], [n0, near]] : []), [x0, near]];
    // Points confondus retirés (encoche au bord du cadre)
    if (cut && n1 === x1) pts.splice(2, 2);
    if (cut && n0 === x0) pts.splice(-2, 2);
    return `<polygon points="${pts.map(q => q.join(',')).join(' ')}" ${style}/>`;
  };
  const courtY = geo.courtBottom ? Y(geo.maxY) + C : T - 24;
  // Zone de prédilection (si la règle en a une) : centrée en largeur dans la zone acceptée, au milieu ou en haut
  const yAt = h => (geo.courtBottom ? geo.maxY - h * span : geo.minY + h * span);
  const pz = rules.predilection && (() => {
    const p = rules.predilection, hc = bandCentre(rules), ya = Y(yAt(hc - (p * rules.hauteur) / 2)), yb = Y(yAt(hc + (p * rules.hauteur) / 2));
    // opts.inner : zone de prédilection collée au bord du bloc côté milieu de la glace (-1 : petits x, 1 : grands x)
    const w = p * (geo.maxX - geo.minX);
    const [x0, x1] = opts.inner < 0 ? [X(geo.minX), X(geo.minX + w)] : opts.inner > 0 ? [X(geo.maxX - w), X(geo.maxX)]
      : [X(geo.cx - p * rules.milieu * geo.half), X(geo.cx + p * rules.milieu * geo.half)];
    return frame(x0, x1, Math.min(ya, yb) - C / 2, Math.max(ya, yb) + C / 2, 'fill="#ffe9a8" stroke="#b07800" stroke-width="1.5"');
  })();
  const svg = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" font-family="Arial, sans-serif">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
    `<text x="${W / 2}" y="20" text-anchor="middle" font-size="15" font-weight="bold">${esc(title)}</text>`,
    `<text x="${W / 2}" y="37" text-anchor="middle" font-size="11" fill="#555"><tspan fill="#e3001b">●</tspan> réservé   <tspan fill="#8fd18f">●</tspan> libre   <tspan fill="#bbb">●</tspan> indisponible   ┅ zone acceptée${pz ? '   ▭ prédilection' : ''}</text>`,
    frame(zx0, zx1, zy0, zy1, 'fill="#fff8e0" stroke="#c90" stroke-dasharray="5 4"'),
    pz || '',
    ...Object.values(rows).map(s => `<text x="${L - 6}" y="${Y(s.y) + 4}" text-anchor="end" font-size="10" fill="#666">${esc(s.rang)}</text><text x="${W - L + 6}" y="${Y(s.y) + 4}" font-size="10" fill="#666">${esc(s.rang)}</text>`),
    ...seats.filter(s => !ids.has(s.id)).map(s => `<circle cx="${X(s.x)}" cy="${Y(s.y)}" r="4.5" fill="${s.free ? '#8fd18f' : '#dcdcdc'}"/>`),
    ...seats.filter(s => ids.has(s.id)).map(s => `<circle cx="${X(s.x)}" cy="${Y(s.y)}" r="6.5" fill="#e3001b" stroke="#000" stroke-width="1.5"/>`),
    `<rect x="${L}" y="${courtY}" width="${W - 2 * L}" height="20" fill="#c8102e"/>`,
    `<text x="${W / 2}" y="${courtY + 14}" text-anchor="middle" font-size="12" fill="#fff" font-weight="bold">TERRAIN</text>`,
    `</svg>`].join('\n');
  const page = await browser.newPage();
  try {
    await page.setContent(`<body style="margin:0">${svg}</body>`);
    const file = path.join(os.tmpdir(), `places-${Date.now()}.png`);
    await page.locator('svg').screenshot({ path: file });
    return file;
  } finally { await page.close(); }
}

module.exports = { geometry, inZone, rowGroups, predilection, byPredilection, seatMapImage };
