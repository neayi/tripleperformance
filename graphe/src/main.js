import Graph from 'graphology';
import Sigma from 'sigma';
import './style.css';

// Palette catégorielle (mode sombre), ordre fixe, validée daltonisme contre le fond #10141c.
const PALETTE = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const OTHER_COLOR = '#5d6473';
const DIM_NODE = '#262c38';
const BG = '#10141c';
const FONT = 'Raleway, system-ui, sans-serif';

const $ = id => document.getElementById(id);
const state = {
    hovered: null,
    selected: null,
    neighbors: new Set(),
    focusCommunity: null,
    hiddenGroups: new Set(),
    layerMask: 0,
};

const data = await fetch('/data/graph.json').then(r => {
    if (!r.ok) throw new Error(r.status === 404 ? 'La carte est en cours de préparation, revenez dans quelques minutes.' : `Erreur ${r.status}`);
    return r.json();
}).catch(err => { $('subtitle').textContent = err.message; throw err; });
let details = null;
const detailsPromise = fetch('/data/details.json').then(r => r.json()).then(d => (details = d)).catch(() => null);

// --- Graphe ---------------------------------------------------------------------------------------
const communityColor = c => PALETTE[c] || OTHER_COLOR;
const graph = new Graph({ type: 'undirected' });
data.nodes.forEach(([x, y, size, group, type, community, label, page], i) => {
    graph.addNode(i, { x, y, size, label, color: communityColor(community), group, ptype: type, community, page });
});
data.edges.forEach(([a, b, mask]) => {
    const ca = data.nodes[a][5], cb = data.nodes[b][5];
    const color = ca === cb && PALETTE[ca] ? `${PALETTE[ca]}30` : '#ffffff09';
    graph.addEdge(a, b, { mask, color, size: 0.5, inter: ca !== cb });
});
state.layerMask = data.layers.filter(l => l.defaultOn).reduce((m, l) => m | l.bit, 0);

const layerLabel = mask => data.layers.find(l => mask & l.bit)?.label || '';
const typeLabel = n => data.types[graph.getNodeAttribute(n, 'ptype')] || data.groups[graph.getNodeAttribute(n, 'group')].label;
const pageUrl = (page, utm = true) => `${data.wiki}/wiki/${encodeURIComponent(page.replace(/ /g, '_')).replace(/%3A/g, ':').replace(/%2F/g, '/')}${utm ? '?utm_source=graphe&utm_medium=referral&utm_campaign=carte-agroecologie' : ''}`;
// Sur petit écran, les nœuds (dimensionnés pour un grand écran) sont réduits pour que les univers restent lisibles.
const mobile = window.matchMedia('(max-width: 800px)');
const sizeFactor = () => Math.min(1, Math.max(0.4, Math.min(window.innerWidth, window.innerHeight) / 900));
let nodeScale = sizeFactor();
const nodeVisible = n => !state.hiddenGroups.has(graph.getNodeAttribute(n, 'group'));

$('subtitle').textContent = `${fmt(graph.order)} pages de Triple Performance et ${fmt(graph.size)} relations entre elles`;
$('generated').textContent = `carte mise à jour le ${new Date(data.generated).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}`;

// --- Rendu ----------------------------------------------------------------------------------------
function drawLabel(ctx, d, settings) {
    if (!d.label) return;
    ctx.font = `${settings.labelWeight} ${settings.labelSize}px ${settings.labelFont}`;
    const x = d.x + d.size + 4, y = d.y + settings.labelSize / 3;
    ctx.lineWidth = 3;
    ctx.strokeStyle = BG;
    ctx.strokeText(d.label, x, y);
    ctx.fillStyle = d.labelColor || '#e6e8ec';
    ctx.fillText(d.label, x, y);
}

function drawHover(ctx, d, settings) {
    const size = settings.labelSize + 2;
    ctx.font = `600 ${size}px ${settings.labelFont}`;
    const w = ctx.measureText(d.label).width;
    const h = size + 10, x = d.x + d.size + 6, y = d.y - h / 2;
    ctx.fillStyle = '#181d28f0';
    ctx.strokeStyle = d.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x - 6, y, w + 12, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(d.x, d.y, d.size + 2, 0, Math.PI * 2);
    ctx.fillStyle = d.color;
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(d.label, x, d.y + size / 3);
}

// Vue d'ensemble : les libellés d'univers remplacent celui de leur page principale (évite les doublons).
const hubs = new Set(data.communities.map(c => String(c.hub)));
let zoomedOut = true;

const renderer = new Sigma(graph, $('graph'), {
    labelFont: FONT,
    labelWeight: '600',
    labelSize: mobile.matches ? 12 : 13,
    labelDensity: 0.6,
    labelGridCellSize: 120,
    labelRenderedSizeThreshold: 9,
    defaultDrawNodeLabel: drawLabel,
    defaultDrawNodeHover: drawHover,
    minEdgeThickness: 0.4,
    zIndex: true,
    hideEdgesOnMove: false,
    minCameraRatio: 0.02,
    maxCameraRatio: 1.6,
    stagePadding: mobile.matches ? 16 : 40,
    nodeReducer(node, attrs) {
        const res = { ...attrs, size: attrs.size * nodeScale };
        if (!nodeVisible(node)) { res.hidden = true; return res; }
        const focus = state.selected ?? state.hovered;
        if (focus !== null) {
            if (node === focus) { res.highlighted = true; res.zIndex = 3; res.forceLabel = true; }
            else if (state.neighbors.has(node)) { res.zIndex = 2; res.forceLabel = state.neighbors.size <= 40; }
            else { res.color = DIM_NODE; res.label = ''; res.zIndex = 0; }
        } else if (state.focusCommunity !== null) {
            if (attrs.community === state.focusCommunity) { res.zIndex = 2; if (zoomedOut && hubs.has(node)) res.label = ''; }
            else { res.color = DIM_NODE; res.label = ''; res.zIndex = 0; }
        } else if (zoomedOut && hubs.has(node)) res.label = '';
        return res;
    },
    edgeReducer(edge, attrs) {
        const res = { ...attrs };
        const [s, t] = graph.extremities(edge);
        if (!(attrs.mask & state.layerMask) || !nodeVisible(s) || !nodeVisible(t)) { res.hidden = true; return res; }
        const focus = state.selected ?? state.hovered;
        if (focus !== null) {
            if (s === focus || t === focus) { res.color = '#ffffff59'; res.size = 0.8; res.zIndex = 2; }
            else res.hidden = true;
        } else if (state.focusCommunity !== null) {
            const c = state.focusCommunity;
            if (graph.getNodeAttribute(s, 'community') !== c && graph.getNodeAttribute(t, 'community') !== c) res.hidden = true;
        } else if (attrs.inter && nodeScale < 0.7) {
            res.hidden = true; // petit écran : les liens entre univers formeraient un voile blanc au centre
        }
        return res;
    },
});
const camera = renderer.getCamera();

window.addEventListener('resize', () => {
    const f = sizeFactor();
    if (f !== nodeScale) { nodeScale = f; renderer.refresh({ skipIndexation: true }); }
});

camera.on('updated', ({ ratio }) => {
    if ((ratio > 0.35) !== zoomedOut) { zoomedOut = !zoomedOut; renderer.refresh({ skipIndexation: true }); }
});

// Voisins visibles d'une page, compte tenu des calques et filtres actifs.
function visibleNeighbors(node) {
    const out = new Map();
    graph.forEachEdge(node, (_e, attrs, s, t) => {
        const other = s === node ? t : s;
        if ((attrs.mask & state.layerMask) && nodeVisible(other)) out.set(other, attrs.mask & state.layerMask);
    });
    return out;
}
function setFocus() {
    const focus = state.selected ?? state.hovered;
    state.neighbors = focus === null ? new Set() : new Set(visibleNeighbors(focus).keys());
    renderer.refresh({ skipIndexation: true });
}

// --- Libellés des univers -----------------------------------------------------------------------
const labelsLayer = $('community-labels');
const communityEls = data.communities.map((c, i) => {
    const el = document.createElement('div');
    el.className = 'community-label';
    el.style.setProperty('--c', PALETTE[i]);
    el.textContent = c.label;
    labelsLayer.appendChild(el);
    return el;
});
renderer.on('afterRender', () => {
    const ratio = camera.getState().ratio;
    const show = ratio > 0.35 && state.selected === null && state.hovered === null;
    const box = $('graph').getBoundingClientRect();
    data.communities.forEach((c, i) => {
        const el = communityEls[i];
        const p = renderer.graphToViewport(graph.getNodeAttributes(String(c.hub)));
        // Le libellé est centré sur sa page principale, mais ne déborde jamais de l'écran.
        const half = el.offsetWidth / 2 + 6;
        el.style.left = `${Math.min(Math.max(box.left + p.x, half), window.innerWidth - half)}px`;
        el.style.top = `${box.top + p.y}px`;
        el.style.opacity = show && (state.focusCommunity === null || state.focusCommunity === i) ? 1 : 0;
    });
});
renderer.refresh(); // le premier rendu a eu lieu avant que ce gestionnaire soit branché

// --- Interactions -------------------------------------------------------------------------------
renderer.on('enterNode', ({ node }) => { state.hovered = node; setFocus(); document.body.style.cursor = 'pointer'; });
renderer.on('leaveNode', () => { state.hovered = null; setFocus(); document.body.style.cursor = ''; });
renderer.on('clickNode', ({ node }) => select(node, { move: false }));
renderer.on('clickStage', () => { if (state.selected !== null) select(null); else if (state.focusCommunity !== null) focusCommunity(null); });

function select(node, { move = true } = {}) {
    state.selected = node;
    state.hovered = null;
    setFocus();
    if (node === null) {
        $('panel').hidden = true;
        setPanelLayout(false);
        history.replaceState(null, '', location.pathname);
        return;
    }
    const attrs = graph.getNodeAttributes(node);
    history.replaceState(null, '', `#${encodeURIComponent(attrs.page)}`);
    showPanel(node);
    // Sur mobile, la carte se replie au-dessus du panneau : on recadre toujours, même après un tap sur la carte.
    if (setPanelLayout(true) || move) frame([node, ...state.neighbors], renderer.getNodeDisplayData(node));
}

// Hauteur de l'en-tête (variable CSS) : sur mobile, la carte repliée commence sous lui.
const syncTopbar = () => document.documentElement.style.setProperty('--topbar-h', `${document.querySelector('.topbar').offsetHeight}px`);
syncTopbar();
window.addEventListener('resize', syncTopbar);

// Sur mobile, le panneau occupe le bas de l'écran : la zone de la carte est réduite à ce qui reste visible.
// Renvoie true si la taille de la carte a changé.
function setPanelLayout(open) {
    const shrink = open && mobile.matches;
    $('panel').classList.remove('expanded');
    if (document.body.classList.contains('panel-open') === shrink) return false;
    document.body.classList.toggle('panel-open', shrink);
    renderer.resize();
    renderer.refresh({ skipIndexation: true });
    return true;
}
$('panel-handle').onclick = () => $('panel').classList.toggle('expanded');

function showPanel(node) {
    const attrs = graph.getNodeAttributes(node);
    const comm = data.communities[attrs.community];
    $('panel').hidden = false;
    $('panel-title').textContent = attrs.label;
    $('panel-meta').innerHTML = '';
    $('panel-meta').append(
        Object.assign(document.createElement('span'), { className: 'dot', style: `--c:${attrs.color}` }),
        document.createTextNode([typeLabel(node), comm?.label].filter(Boolean).join(' · ')),
    );
    $('panel-link').href = pageUrl(attrs.page);
    const fillDetails = () => {
        const [descr, img] = details?.[node] || ['', ''];
        $('panel-descr').textContent = descr;
        $('panel-image').innerHTML = '';
        if (img) {
            const el = new Image();
            el.alt = '';
            el.loading = 'lazy';
            el.src = `${data.wiki}/thumb.php?f=${encodeURIComponent(img)}&width=200`;
            el.onerror = () => el.remove();
            $('panel-image').appendChild(el);
        }
    };
    if (details) fillDetails(); else { $('panel-descr').textContent = ''; detailsPromise.then(() => state.selected === node && fillDetails()); }

    const neighbors = [...visibleNeighbors(node)].sort((a, b) => graph.getNodeAttribute(b[0], 'size') - graph.getNodeAttribute(a[0], 'size'));
    $('panel-neighbors-title').textContent = `${neighbors.length} page${neighbors.length > 1 ? 's' : ''} reliée${neighbors.length > 1 ? 's' : ''}`;
    const list = $('panel-neighbors');
    list.innerHTML = '';
    for (const [n, mask] of neighbors.slice(0, 60)) {
        const li = document.createElement('li');
        li.append(
            Object.assign(document.createElement('span'), { className: 'dot', style: `--c:${graph.getNodeAttribute(n, 'color')}` }),
            document.createTextNode(graph.getNodeAttribute(n, 'label')),
            Object.assign(document.createElement('span'), { className: 'rel', textContent: layerLabel(mask).split(' ')[0] }),
        );
        li.onclick = () => select(n);
        list.appendChild(li);
    }
    if (neighbors.length > 60) list.appendChild(Object.assign(document.createElement('li'), { textContent: `… et ${neighbors.length - 60} autres` }));
    $('panel').scrollTop = 0;
}
$('panel-close').onclick = () => select(null);

// Cadrage sur un univers : centre de masse et étendue des pages de la communauté.
function focusCommunity(c) {
    state.focusCommunity = c;
    document.querySelectorAll('#legend-communities li').forEach((li, i) => li.classList.toggle('active', i === c));
    if (c === null) { camera.animate({ x: 0.5, y: 0.5, ratio: 1, angle: 0 }, { duration: 700 }); renderer.refresh({ skipIndexation: true }); return; }
    frame(graph.filterNodes((n, a) => a.community === c && nodeVisible(n)));
    renderer.refresh({ skipIndexation: true });
}

// Anime la caméra pour cadrer un ensemble de pages (en ignorant les 10 % les plus excentrées).
function frame(nodes, center = null) {
    const pts = nodes.map(n => renderer.getNodeDisplayData(n)).filter(Boolean);
    const xs = pts.map(p => p.x).sort((a, b) => a - b), ys = pts.map(p => p.y).sort((a, b) => a - b);
    const q = (arr, f) => arr[Math.floor(f * (arr.length - 1))];
    const cx = center?.x ?? (q(xs, 0.05) + q(xs, 0.95)) / 2, cy = center?.y ?? (q(ys, 0.05) + q(ys, 0.95)) / 2;
    const extent = center
        ? 2 * Math.max(...pts.map(p => Math.max(Math.abs(p.x - cx), Math.abs(p.y - cy))).sort((a, b) => a - b).slice(0, Math.ceil(pts.length * 0.9)))
        : Math.max(q(xs, 0.95) - q(xs, 0.05), q(ys, 0.95) - q(ys, 0.05));
    camera.animate({ x: cx, y: cy, ratio: Math.min(Math.max(extent * 1.25, 0.04), 1) }, { duration: 700 });
}

// --- Légende ------------------------------------------------------------------------------------
const otherCount = graph.filterNodes((_n, a) => a.community >= data.communities.length).length;
data.communities.forEach((c, i) => {
    const li = document.createElement('li');
    li.title = c.keywords.join(' · ');
    li.innerHTML = `<span class="dot" style="--c:${PALETTE[i]}"></span><span></span><span class="count">${fmt(c.size)}</span>`;
    li.children[1].textContent = c.label;
    li.onclick = () => { select(null); focusCommunity(state.focusCommunity === i ? null : i); };
    $('legend-communities').appendChild(li);
});
if (otherCount) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="dot" style="--c:${OTHER_COLOR}"></span><span>Autres univers</span><span class="count">${fmt(otherCount)}</span>`;
    li.style.cursor = 'default';
    $('legend-communities').appendChild(li);
}

const groupCounts = data.groups.map((_g, i) => graph.filterNodes((_n, a) => a.group === i).length);
data.groups.forEach((g, i) => {
    if (!groupCounts[i]) return;
    $('legend-groups').appendChild(checkItem(g.label, groupCounts[i], true, on => {
        if (on) state.hiddenGroups.delete(i); else state.hiddenGroups.add(i);
        if (state.selected !== null && !nodeVisible(state.selected)) select(null); else if (state.selected !== null) showPanel(state.selected);
        setFocus();
    }));
});
data.layers.forEach(l => {
    const count = data.edges.filter(e => e[2] & l.bit).length;
    if (!count) return;
    $('legend-layers').appendChild(checkItem(l.label, count, l.defaultOn, on => {
        state.layerMask = on ? state.layerMask | l.bit : state.layerMask & ~l.bit;
        if (state.selected !== null) showPanel(state.selected);
        setFocus();
    }));
});
function checkItem(label, count, checked, onChange) {
    const li = document.createElement('li');
    li.innerHTML = `<label><input type="checkbox"${checked ? ' checked' : ''}><span></span><span class="count">${fmt(count)}</span></label>`;
    li.querySelector('span').textContent = label;
    li.querySelector('input').onchange = e => onChange(e.target.checked);
    return li;
}
$('legend-toggle').onclick = () => {
    const open = $('legend').classList.toggle('open');
    $('legend-toggle').setAttribute('aria-expanded', open);
};
if (window.matchMedia('(min-width: 801px)').matches) $('legend').classList.add('open');

// --- Recherche ----------------------------------------------------------------------------------
const normalize = s => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const searchIndex = graph.mapNodes((n, a) => [n, normalize(a.label)]);
let suggestions = [], active = -1;
$('search').addEventListener('input', () => {
    const q = normalize($('search').value.trim());
    if (q.length < 2) { renderSuggestions([]); return; }
    const scored = [];
    for (const [n, label] of searchIndex) {
        const pos = label.indexOf(q);
        if (pos === -1 || !nodeVisible(n)) continue;
        scored.push([n, (pos === 0 ? 0 : label[pos - 1] === ' ' ? 1 : 2) * 1000 - graph.getNodeAttribute(n, 'size') * 10 + label.length]);
    }
    scored.sort((a, b) => a[1] - b[1]);
    renderSuggestions(scored.slice(0, 12).map(s => s[0]));
});
$('search').addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length;
        [...$('suggestions').children].forEach((li, i) => li.setAttribute('aria-selected', i === active));
    } else if (e.key === 'Enter' && suggestions.length) {
        pick(suggestions[Math.max(active, 0)]);
    } else if (e.key === 'Escape') {
        renderSuggestions([]);
    }
});
$('search').addEventListener('blur', () => setTimeout(() => renderSuggestions([]), 150));
function renderSuggestions(list) {
    suggestions = list;
    active = -1;
    const ul = $('suggestions');
    ul.innerHTML = '';
    ul.hidden = !list.length;
    for (const n of list) {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.append(
            Object.assign(document.createElement('span'), { className: 'dot', style: `--c:${graph.getNodeAttribute(n, 'color')}` }),
            document.createTextNode(graph.getNodeAttribute(n, 'label')),
            Object.assign(document.createElement('span'), { className: 'type', textContent: typeLabel(n) }),
        );
        li.onmousedown = e => { e.preventDefault(); pick(n); };
        ul.appendChild(li);
    }
}
function pick(n) {
    renderSuggestions([]);
    $('search').value = '';
    $('search').blur();
    state.focusCommunity = null;
    select(n);
}

// --- Boutons, lien direct ------------------------------------------------------------------------
$('reset').onclick = () => { select(null); focusCommunity(null); };
$('random').onclick = () => {
    // Au hasard, mais parmi les pages assez reliées pour que le voyage soit intéressant.
    const candidates = graph.filterNodes((n, a) => nodeVisible(n) && a.size > 3);
    select(candidates[Math.floor(Math.random() * candidates.length)]);
};

const byPage = new Map(graph.mapNodes((n, a) => [a.page, n]));
function openFromHash() {
    const page = decodeURIComponent(location.hash.slice(1)).replace(/ /g, '_');
    if (byPage.has(page)) select(byPage.get(page));
}
window.addEventListener('hashchange', openFromHash);
openFromHash();

// Mode « ?og » : carte seule avec un titre, pour fabriquer l'image de partage (public/og-image.png, voir README).
if (new URLSearchParams(location.search).has('og')) {
    document.body.classList.add('og');
    const card = document.createElement('div');
    card.className = 'og-card';
    card.innerHTML = `<h1>La carte de<br>l'agroécologie</h1><p></p><span>graphe.tripleperformance.fr</span>`;
    card.querySelector('p').textContent = `${fmt(graph.order)} pages de Triple Performance, ${fmt(graph.size)} relations : explorez la complexité du monde agricole.`;
    document.body.appendChild(card);
    renderer.setSetting('renderLabels', false);
    camera.setState({ x: 0.2, y: 0.5, ratio: 1 });
}

function fmt(n) { return n.toLocaleString('fr-FR'); }
