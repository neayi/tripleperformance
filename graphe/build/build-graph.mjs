// Construit le graphe des pages du wiki Triple Performance (FR) à partir de la base MediaWiki/SMW :
//   - nœuds : pages de contenu (namespaces principal, Structure, Formation), typées par "A un type de page"
//   - arêtes : propriétés sémantiques des modèles d'entête + liens internes filtrés
//   - positions : ForceAtlas2, communautés ("univers") : Louvain
// Écrit public/data/graph.json et public/data/details.json (et leurs versions .gz).
//
// Variables d'environnement : MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD, FR_MYSQL_DB (ou MYSQL_DB),
// WIKI_BASE_URL (ex. https://wiki.tripleperformance.fr), GRAPH_OUTPUT_DIR (défaut ./public/data).

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import Graph from 'graphology';
import forceAtlas2 from 'graphology-layout-forceatlas2';
import louvain from 'graphology-communities-louvain';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = process.env.GRAPH_OUTPUT_DIR || path.join(__dirname, '..', 'public', 'data');
const WIKI_BASE_URL = (process.env.WIKI_BASE_URL || 'https://wiki.tripleperformance.fr').replace(/\/$/, '');

const NS = { MAIN: 0, STRUCTURE: 3000, FORMATION: 3002 };
const NS_PREFIX = { [NS.MAIN]: '', [NS.STRUCTURE]: 'Structure:', [NS.FORMATION]: 'Formation:' };
const CONTENT_NS = Object.values(NS);
const SMW_NS_PROPERTY = 102;

// Types de page ("A un type de page") regroupés en familles pour la légende et les filtres.
const TYPE_GROUPS = [
    { key: 'pratiques', label: 'Pratiques & outils', types: ['Fiche technique', 'Itinéraire technique', "Outil d'aide à la décision", 'Matériel et équipement', 'Intrant'] },
    { key: 'vivant', label: 'Bioagresseurs & auxiliaires', types: ['Bioagresseur', 'Auxiliaire', 'Accident climatique ou physiologique'] },
    { key: 'productions', label: 'Cultures & productions', types: ['Culture et production', 'Cépage', 'Arbre'] },
    { key: 'fermes', label: "Fermes & retours d'expérience", types: ["Retour d'expérience", 'Portrait de ferme'] },
    { key: 'videos', label: 'Vidéos', types: ['Vidéo'] },
    { key: 'organismes', label: 'Organismes & projets', types: ['Structure', 'Projet', 'Programme', 'Formation'] },
    { key: 'themes', label: 'Thèmes & autres pages', types: [] }, // tout le reste, y compris les pages sans type
];
const EXCLUDED_TYPES = new Set(['Personne', 'Page en cours de rédaction', 'Aide', 'Présentation']);
const EXCLUDED_TITLES = new Set(['Triple_Performance', 'Search', 'À_propos', 'Accueil', 'Bac_à_sable']);

// Calques d'arêtes : propriétés sémantiques regroupées, avec leur poids dans la mise en page.
// Les relations agronomiques issues de l'import GECO (Evoque, Favorise, Défavorise…) sont volontairement ignorées.
const LAYERS = [
    { key: 'themes', label: 'Mots-clés & thèmes', weight: 1, props: ['A_un_mot-clé', 'Est_dans_le_portail', 'A_un_objectif'] },
    {
        key: 'productions', label: 'Productions & cultures', weight: 1,
        props: ['A_un_type_de_production', 'A_une_production', 'Type_de_culture', 'A_une_culture_principale', "S'attaque_à",
            'Type_de_bioagresseur', 'A_un_type_de_matériel', 'A_une_caractéristique', 'Régule'],
    },
    { key: 'organismes', label: 'Organismes producteurs', weight: 0.03, props: ['Est_produit_par', 'Page_construite_en_partenariat_avec', 'Est_dans_le_projet'] },
    { key: 'liens', label: 'Liens entre pages', weight: 0.1, props: [] },
];
for (const [k, w] of Object.entries(JSON.parse(process.env.LAYER_WEIGHTS || '{}'))) LAYERS.find(l => l.key === k).weight = w;
const LAYER_BIT = Object.fromEntries(LAYERS.map((l, i) => [l.key, 1 << i]));
const PROP_LAYER = new Map(LAYERS.flatMap(l => l.props.map(p => [p, l.key])));

const LINKS_PER_PAGE = 3;        // liens internes non réciproques conservés par page (les plus "rares")
const COLORED_COMMUNITIES = 8;   // au-delà : "Autres univers", en gris
const FA2_ITERATIONS = Number(process.env.FA2_ITERATIONS || 1500);

const log = (...a) => console.log(new Date().toISOString(), ...a);
const pageKey = (ns, title) => `${ns}:${title}`;

async function main() {
    const t0 = Date.now();
    const db = await mysql.createConnection({
        host: process.env.MYSQL_HOST || 'db',
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD,
        database: process.env.FR_MYSQL_DB || process.env.MYSQL_DB || 'wiki',
        charset: 'utf8mb4',
        // MediaWiki stocke titres et textes en binaire : on les décode en UTF-8.
        typeCast: (field, next) => (['BLOB', 'VAR_STRING', 'STRING'].includes(field.type) ? field.string('utf8') : next()),
    });
    const q = async (sql, params = []) => (await db.query(sql, params))[0];
    const nsList = CONTENT_NS.join(',');

    // --- Pages -------------------------------------------------------------------------------------
    const pages = await q(`
        SELECT p.page_id AS id, p.page_namespace AS ns, p.page_title AS title, COALESCE(hc.page_counter, 0) AS views,
               img.pp_value AS img, d.pp_value AS descr
        FROM page p
        LEFT JOIN hit_counter hc ON hc.page_id = p.page_id
        LEFT JOIN page_props img ON img.pp_page = p.page_id AND img.pp_propname = 'page_image_free'
        LEFT JOIN page_props d ON d.pp_page = p.page_id AND d.pp_propname = 'description'
        WHERE p.page_namespace IN (${nsList}) AND p.page_is_redirect = 0`);

    const typeRows = await q(`
        SELECT s.smw_namespace AS ns, s.smw_title AS title, COALESCE(b.o_blob, b.o_hash) AS type
        FROM smw_di_blob b
        JOIN smw_object_ids p ON p.smw_id = b.p_id AND p.smw_namespace = ${SMW_NS_PROPERTY} AND p.smw_title = 'A_un_type_de_page'
        JOIN smw_object_ids s ON s.smw_id = b.s_id AND s.smw_subobject = ''
        WHERE s.smw_namespace IN (${nsList})`);
    const pageType = new Map(typeRows.map(r => [pageKey(r.ns, r.title), r.type.trim()]));

    const groupOfType = new Map(TYPE_GROUPS.flatMap((g, i) => g.types.map(t => [t, i])));
    const themesGroup = TYPE_GROUPS.findIndex(g => g.key === 'themes');
    const types = [];
    const typeIndex = new Map();

    const nodes = new Map(); // pageKey -> node
    for (const p of pages) {
        if (p.ns === NS.MAIN && EXCLUDED_TITLES.has(p.title)) continue;
        const type = pageType.get(pageKey(p.ns, p.title)) || (p.ns === NS.STRUCTURE ? 'Structure' : p.ns === NS.FORMATION ? 'Formation' : '');
        if (EXCLUDED_TYPES.has(type)) continue;
        if (!typeIndex.has(type)) { typeIndex.set(type, types.length); types.push(type); }
        nodes.set(pageKey(p.ns, p.title), {
            key: pageKey(p.ns, p.title),
            ns: p.ns,
            title: p.title,
            label: p.title.replace(/_/g, ' '),
            type: typeIndex.get(type),
            group: groupOfType.has(type) ? groupOfType.get(type) : themesGroup,
            views: Number(p.views),
            img: p.img || null,
            descr: p.descr || null,
        });
    }
    log(`${nodes.size} pages retenues sur ${pages.length}`);

    // --- Redirections (pour résoudre les cibles des liens et des propriétés) -------------------------
    const redirects = new Map((await q(`
        SELECT p.page_namespace AS ns, p.page_title AS title, r.rd_namespace AS tns, r.rd_title AS ttitle
        FROM redirect r JOIN page p ON p.page_id = r.rd_from
        WHERE p.page_namespace IN (${nsList}) AND (r.rd_interwiki IS NULL OR r.rd_interwiki = '')`))
        .map(r => [pageKey(r.ns, r.title), pageKey(r.tns, r.ttitle)]));
    const resolve = (ns, title) => {
        let k = pageKey(ns, title);
        for (let i = 0; i < 3 && redirects.has(k); i++) k = redirects.get(k);
        return nodes.has(k) ? k : null;
    };

    // --- Arêtes ------------------------------------------------------------------------------------
    const edges = new Map(); // "a|b" (a<b) -> { a, b, mask }
    const addEdge = (a, b, layer) => {
        if (!a || !b || a === b) return false;
        const [x, y] = a < b ? [a, b] : [b, a];
        const id = `${x}|${y}`;
        const e = edges.get(id) || { a: x, b: y, mask: 0 };
        e.mask |= LAYER_BIT[layer];
        edges.set(id, e);
        return true;
    };

    const props = [...PROP_LAYER.keys()];
    const semRows = await q(`
        SELECT p.smw_title AS prop, s.smw_namespace AS sns, s.smw_title AS stitle, o.smw_namespace AS ons, o.smw_title AS otitle
        FROM smw_di_wikipage w
        JOIN smw_object_ids p ON p.smw_id = w.p_id AND p.smw_namespace = ${SMW_NS_PROPERTY}
        JOIN smw_object_ids s ON s.smw_id = w.s_id
        JOIN smw_object_ids o ON o.smw_id = w.o_id
        WHERE p.smw_title IN (?) AND s.smw_namespace IN (${nsList}) AND o.smw_namespace IN (${nsList})`, [props]);
    const semCount = {};
    for (const r of semRows) {
        const layer = PROP_LAYER.get(r.prop);
        if (addEdge(resolve(r.sns, r.stitle), resolve(r.ons, r.otitle), layer)) semCount[layer] = (semCount[layer] || 0) + 1;
    }
    log('Relations sémantiques retenues :', semCount);

    // Liens internes : très bruités (LinkTitles crée un lien vers chaque titre cité, modèles de navigation…).
    // On garde les liens réciproques, puis pour chaque page les K liens vers les cibles les moins citées.
    const linkRows = await q(`
        SELECT p.page_namespace AS sns, p.page_title AS stitle, lt.lt_namespace AS tns, lt.lt_title AS ttitle
        FROM pagelinks pl
        JOIN linktarget lt ON lt.lt_id = pl.pl_target_id
        JOIN page p ON p.page_id = pl.pl_from
        WHERE p.page_namespace IN (${nsList}) AND p.page_is_redirect = 0 AND lt.lt_namespace IN (${nsList})`);
    const out = new Map(); // source -> Set(target)
    const indeg = new Map();
    for (const r of linkRows) {
        const s = resolve(r.sns, r.stitle), t = resolve(r.tns, r.ttitle);
        if (!s || !t || s === t) continue;
        if (!out.has(s)) out.set(s, new Set());
        if (out.get(s).has(t)) continue;
        out.get(s).add(t);
        indeg.set(t, (indeg.get(t) || 0) + 1);
    }
    let reciprocal = 0, rare = 0;
    for (const [s, targets] of out) {
        const candidates = [];
        for (const t of targets) {
            const [x, y] = s < t ? [s, t] : [t, s];
            if (edges.has(`${x}|${y}`)) continue; // déjà relié sémantiquement
            if (out.get(t)?.has(s)) { if (addEdge(s, t, 'liens')) reciprocal++; continue; }
            candidates.push(t);
        }
        candidates.sort((u, v) => indeg.get(u) - indeg.get(v));
        for (const t of candidates.slice(0, LINKS_PER_PAGE)) if (addEdge(s, t, 'liens')) rare++;
    }
    log(`Liens internes : ${linkRows.length} bruts, ${reciprocal} réciproques + ${rare} liens "rares" retenus`);
    await db.end();

    // --- Graphe de mise en page ----------------------------------------------------------------------
    const layoutWeight = mask => LAYERS.reduce((w, l) => (mask & LAYER_BIT[l.key] ? Math.max(w, l.weight) : w), 0);
    const g = new Graph({ type: 'undirected' });
    for (const e of edges.values()) {
        const w = layoutWeight(e.mask);
        if (w <= 0) continue;
        if (!g.hasNode(e.a)) g.addNode(e.a);
        if (!g.hasNode(e.b)) g.addNode(e.b);
        g.addEdge(e.a, e.b, { weight: w });
    }
    // On ne garde que la composante principale (et les îlots d'au moins 3 pages) : les pages isolées n'apportent rien à la carte.
    const component = new Map();
    let compId = 0;
    for (const start of g.nodes()) {
        if (component.has(start)) continue;
        const stack = [start];
        component.set(start, compId);
        while (stack.length) {
            const n = stack.pop();
            g.forEachNeighbor(n, m => { if (!component.has(m)) { component.set(m, compId); stack.push(m); } });
        }
        compId++;
    }
    const compSize = new Map();
    for (const c of component.values()) compSize.set(c, (compSize.get(c) || 0) + 1);
    g.forEachNode(n => { if (compSize.get(component.get(n)) < 3) g.dropNode(n); });
    log(`Graphe de mise en page : ${g.order} nœuds, ${g.size} arêtes (${nodes.size - g.order} pages isolées écartées)`);

    // Positions initiales : celles de la génération précédente si elle existe (la carte reste stable d'une nuit à l'autre).
    const previous = loadPrevious();
    let reused = 0;
    g.forEachNode(n => {
        const p = previous.get(n);
        if (p) { g.mergeNodeAttributes(n, { x: p[0], y: p[1] }); reused++; }
    });
    g.forEachNode(n => {
        if (g.hasNodeAttribute(n, 'x')) return;
        const placed = g.neighbors(n).map(m => g.getNodeAttributes(m)).filter(a => a.x !== undefined);
        const base = placed[0] || { x: (Math.random() - 0.5) * 1000, y: (Math.random() - 0.5) * 1000 };
        g.mergeNodeAttributes(n, { x: base.x + (Math.random() - 0.5) * 10, y: base.y + (Math.random() - 0.5) * 10 });
    });
    log(`Positions reprises de la génération précédente : ${reused}`);

    // Communautés avant la mise en page : sert aussi à nommer les univers.
    louvain.assign(g, { getEdgeWeight: 'weight', resolution: Number(process.env.LOUVAIN_RESOLUTION || 0.8), rng: seededRandom(42) });

    // Les arêtes entre univers sont affaiblies pour la mise en page seulement : sans cela, le graphe très maillé
    // (liens, organismes transverses) donne un disque homogène où les univers se mélangent.
    const interFactor = Number(process.env.INTER_COMMUNITY_FACTOR ?? 0.08);
    g.forEachEdge((e, a, s, t, sa, ta) => {
        g.setEdgeAttribute(e, 'layoutWeight', sa.community === ta.community ? a.weight : a.weight * interFactor);
    });

    const settings = forceAtlas2.inferSettings(g);
    Object.assign(settings, {
        barnesHutOptimize: true,
        barnesHutTheta: 0.6,
        linLogMode: true,
        outboundAttractionDistribution: false,
        adjustSizes: false,
        edgeWeightInfluence: 1,
        gravity: 0.05,
        scalingRatio: 1,
        slowDown: 2,
    }, JSON.parse(process.env.FA2_SETTINGS || '{}'));
    const iterations = reused > g.order * 0.8 ? Math.round(FA2_ITERATIONS / 4) : FA2_ITERATIONS;
    const tl = Date.now();
    forceAtlas2.assign(g, { iterations, settings, getEdgeWeight: 'layoutWeight' });
    log(`ForceAtlas2 : ${iterations} itérations en ${((Date.now() - tl) / 1000).toFixed(1)} s`);

    // --- Univers (communautés) ------------------------------------------------------------------------
    const weightedDegree = n => g.reduceEdges(n, (s, _e, a) => s + a.weight, 0);
    const comms = new Map();
    g.forEachNode((n, a) => {
        if (!comms.has(a.community)) comms.set(a.community, { members: [] });
        comms.get(a.community).members.push(n);
    });
    const ranked = [...comms.entries()].sort((x, y) => y[1].members.length - x[1].members.length);
    const communities = ranked.slice(0, COLORED_COMMUNITIES).map(([id, c], i) => {
        // Nom de l'univers : les pages les plus reliées à l'intérieur de la communauté.
        const internal = c.members.map(n => [n, g.reduceEdges(n, (s, _e, a, src, tgt) =>
            s + (g.getNodeAttribute(src === n ? tgt : src, 'community') === id ? a.weight : 0), 0)]);
        internal.sort((x, y) => y[1] - x[1]);
        const top = internal.slice(0, 3).map(([n]) => nodes.get(n).label);
        const xs = c.members.map(n => g.getNodeAttribute(n, 'x')), ys = c.members.map(n => g.getNodeAttribute(n, 'y'));
        return { raw: id, index: i, hub: internal[0][0], label: top[0], keywords: top, size: c.members.length, x: median(xs), y: median(ys) };
    });
    const commIndex = new Map(communities.map(c => [c.raw, c.index]));
    const otherIndex = communities.length;
    log('Univers :', communities.map(c => `${c.label} (${c.size})`).join(', '));

    // --- Export -----------------------------------------------------------------------------------
    const order = g.nodes();
    const idx = new Map(order.map((n, i) => [n, i]));
    const maxWd = Math.max(...order.map(weightedDegree));
    const outNodes = order.map(n => {
        const node = nodes.get(n), a = g.getNodeAttributes(n);
        const size = 1.5 + 16 * Math.sqrt(weightedDegree(n) / maxWd);
        return [round(a.x), round(a.y), round(size), node.group, node.type, commIndex.has(a.community) ? commIndex.get(a.community) : otherIndex, node.label, NS_PREFIX[node.ns] + node.title];
    });
    const outEdges = [];
    for (const e of edges.values()) {
        if (idx.has(e.a) && idx.has(e.b)) outEdges.push([idx.get(e.a), idx.get(e.b), e.mask]);
    }
    const graphJson = {
        generated: new Date().toISOString(),
        wiki: WIKI_BASE_URL,
        nodeFields: ['x', 'y', 'size', 'group', 'type', 'community', 'label', 'page'],
        groups: TYPE_GROUPS.map(({ key, label }) => ({ key, label })),
        types,
        layers: LAYERS.map(({ key, label }) => ({ key, label, bit: LAYER_BIT[key], defaultOn: true })),
        communities: communities.map(({ hub, label, keywords, size, x, y }) => ({ label, keywords, size, hub: idx.get(hub), x: round(x), y: round(y) })),
        nodes: outNodes,
        edges: outEdges,
    };
    const details = order.map(n => {
        const node = nodes.get(n);
        return [node.descr ? truncate(cleanText(node.descr), 320) : '', node.img || '', node.views];
    });

    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    writeAtomic('graph.json', JSON.stringify(graphJson));
    writeAtomic('details.json', JSON.stringify(details));
    log(`Terminé : ${outNodes.length} nœuds, ${outEdges.length} arêtes, en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}

function loadPrevious() {
    try {
        const prev = JSON.parse(fs.readFileSync(path.join(OUTPUT_DIR, 'graph.json'), 'utf8'));
        const nsOf = page => (page.startsWith('Structure:') ? [NS.STRUCTURE, page.slice(10)] : page.startsWith('Formation:') ? [NS.FORMATION, page.slice(10)] : [NS.MAIN, page]);
        return new Map(prev.nodes.map(n => { const [ns, t] = nsOf(n[7]); return [pageKey(ns, t), [n[0], n[1]]]; }));
    } catch {
        return new Map();
    }
}

function writeAtomic(name, content) {
    const target = path.join(OUTPUT_DIR, name);
    fs.writeFileSync(`${target}.tmp`, content);
    fs.writeFileSync(`${target}.gz.tmp`, zlib.gzipSync(content, { level: 9 }));
    fs.renameSync(`${target}.gz.tmp`, `${target}.gz`);
    fs.renameSync(`${target}.tmp`, target);
}

function seededRandom(seed) {
    return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}
const round = v => Math.round(v * 10) / 10;
const median = arr => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
// Les descriptions (page_props) contiennent des entités HTML (&#160;, &nbsp;, &#91;, &amp;…) : on les décode
// (deux passes pour les doubles encodages comme &amp;nbsp;) après avoir retiré d'éventuelles balises, et on normalise les espaces.
const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', ndash: '–', mdash: '—', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', oelig: 'œ' };
function cleanText(s) {
    s = s.replace(/<[^>]*>/g, '');
    for (let i = 0; i < 2; i++) {
        s = s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e) => {
            if (e[0] === '#') {
                const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                if (code === 160) return ' ';
                return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
            }
            return NAMED_ENTITIES[e.toLowerCase()] ?? m;
        });
    }
    return s.replace(/\s+/g, ' ').trim();
}
const truncate = (s, n) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s);

main().catch(err => { console.error(err); process.exit(1); });
