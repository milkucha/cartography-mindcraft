/**
 * Pure scoring for the probe. Everything here takes an answer string (or a
 * block accessor) plus ground truth and returns a plain object. No service, no
 * server, no network, so probe/score.test.mjs can exercise it with node:test.
 *
 * Directions are compass bearings in degrees: 0 = north (-Z), 90 = east (+X).
 */

const WATER_LIST = [
    'water', 'waters', 'lake', 'lakes', 'river', 'rivers', 'sea', 'seas',
    'ocean', 'oceans', 'pond', 'ponds', 'stream', 'streams', 'pool', 'pools',
    'shore', 'shores', 'coastline', 'coastlines',
];
const HIGH_LIST = [
    'hill', 'hills', 'mountain', 'mountains', 'peak', 'peaks', 'summit', 'summits',
    'ridge', 'ridges', 'high ground', 'higher ground', 'highest ground',
    'highland', 'highlands', 'cliff', 'cliffs', 'plateau', 'plateaus', 'plateaux',
    'elevation', 'elevations', 'rise', 'rises',
];
const TREE_LIST = [
    'tree', 'trees', 'forest', 'forests', 'woods', 'woodland', 'woodlands',
    'leaves', 'canopy', 'oak', 'oaks', 'birch', 'birches', 'spruce', 'spruces',
    'jungle', 'jungles',
];
const STRUCTURE_LIST = [
    'structure', 'structures', 'building', 'buildings', 'built', 'stairs',
    'fence', 'fences', 'wall', 'walls', 'platform', 'platforms', 'house', 'houses',
];

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRegex = list => new RegExp(`\\b(?:${list.map(escapeRegExp).join('|')})\\b`, 'i');

const WATER_RE = wordRegex(WATER_LIST);
const HIGH_RE = wordRegex(HIGH_LIST);
const TREE_RE = wordRegex(TREE_LIST);
const STRUCTURE_RE = wordRegex(STRUCTURE_LIST);
// The prompt asks about "the highest ground", which is not always phrased with a
// listed word, so locating the high-ground sentence is a little more generous.
const HIGH_SENTENCE_RE = new RegExp(`\\b(?:high(?:est|er)?|${HIGH_LIST.map(escapeRegExp).join('|')})\\b`, 'i');

const NEGATION_RE = /\b(?:no|not|none|nothing|without)\b|n't/i;

const LONG_DIRECTIONS = [
    { name: 'northeast', angle: 45, re: /\bnorth[\s-]?east\b/i },
    { name: 'southeast', angle: 135, re: /\bsouth[\s-]?east\b/i },
    { name: 'southwest', angle: 225, re: /\bsouth[\s-]?west\b/i },
    { name: 'northwest', angle: 315, re: /\bnorth[\s-]?west\b/i },
    { name: 'north', angle: 0, re: /\bnorth\b/i },
    { name: 'east', angle: 90, re: /\beast\b/i },
    { name: 'south', angle: 180, re: /\bsouth\b/i },
    { name: 'west', angle: 270, re: /\bwest\b/i },
];
const SHORT_DIRECTIONS = { NE: 45, NW: 315, SE: 135, SW: 225, N: 0, E: 90, S: 180, W: 270 };
const SHORT_RE = /\b(NE|NW|SE|SW|N|E|S|W)\b/;
const DEGREE_RES = [
    /\b(?:bearing|heading|direction)\s*(?:of|is|:|=)?\s*(-?\d{1,3}(?:\.\d+)?)/i,
    /(-?\d{1,3}(?:\.\d+)?)\s*(?:°|degrees?\b|deg\b)/i,
];

function normaliseAngle(value) {
    if (!Number.isFinite(value)) return null;
    return ((value % 360) + 360) % 360;
}

/** Shortest signed-free angular distance between two bearings, in degrees. */
export function angleDiff(a, b) {
    const first = Number(a);
    const second = Number(b);
    if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
    const difference = Math.abs(first - second) % 360;
    return difference > 180 ? 360 - difference : difference;
}

/** Bearing from one {x,z} to another. 0 = north (-Z), 90 = east (+X). */
export function bearing(from, to) {
    if (!from || !to) return null;
    const dx = Number(to.x) - Number(from.x);
    const dz = Number(to.z) - Number(from.z);
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) return null;
    return normaliseAngle((Math.atan2(dx, -dz) * 180) / Math.PI);
}

/**
 * Clauses used by the word checks: split on . ; ! ? and on " but ". The
 * punctuation only splits when followed by whitespace or end of text, so
 * decimals such as 1.5 stay intact.
 */
export function clauses(text) {
    return String(text ?? '')
        .split(/\s*[.!?;]+(?=\s|$)|\s+but\s+|\n+/i)
        .map(part => part.trim())
        .filter(Boolean);
}

/** Every direction mentioned: word, short code, or numeric bearing/degrees. */
export function findDirections(text) {
    const value = String(text ?? '');
    const candidates = [];
    let order = 0;
    for (const { name, angle, re } of LONG_DIRECTIONS) {
        const match = re.exec(value);
        if (match) candidates.push({ index: match.index, order: order++, name, angle });
    }
    for (const match of value.matchAll(new RegExp(SHORT_RE.source, 'g'))) {
        candidates.push({ index: match.index, order: order++, name: match[1], angle: SHORT_DIRECTIONS[match[1]] });
    }
    for (const re of DEGREE_RES) {
        const match = re.exec(value);
        if (!match) continue;
        const angle = normaliseAngle(Number(match[1]));
        if (angle !== null) candidates.push({ index: match.index, order: order++, name: `${angle}deg`, angle });
        break;
    }
    candidates.sort((a, b) => a.index - b.index || a.order - b.order);
    return candidates.map(({ name, angle }) => ({ name, angle }));
}

/** First direction mentioned. */
export function findDirection(text) {
    return findDirections(text)[0] ?? null;
}

/** Distance in blocks, only from explicit distance phrasing. */
export function findDistance(text) {
    const value = String(text ?? '');
    if (/\b(?:a\s+)?dozen\b/i.test(value)) return 12;
    let match = value.match(/(?:distance|dist)\s*(?:of|is|:|=)?\s*(\d+(?:\.\d+)?)/i);
    if (match) return Number(match[1]);
    match = value.match(/(\d+(?:\.\d+)?)\s*(?:blocks?|b|m|meters?|metres?)\b/i);
    if (match) return Number(match[1]);
    match = value.match(/(\d+(?:\.\d+)?)\s*(?:blocks?\s+)?(?:away|out|off)\b/i);
    if (match) return Number(match[1]);
    match = value.match(/(\d+(?:\.\d+)?)\s+(?:blocks?\s+)?(?:to\s+the\s+)?(?:north[\s-]?east|south[\s-]?east|south[\s-]?west|north[\s-]?west|north|east|south|west)\b/i);
    return match ? Number(match[1]) : null;
}

/** Coordinates in the text: x/z labels, or an (x, y, z) / (x, z) tuple. */
export function findCoordinates(text) {
    const value = String(text ?? '');
    const labelledX = value.match(/\bx\s*[=:]\s*(-?\d+(?:\.\d+)?)/i);
    const labelledZ = value.match(/\bz\s*[=:]\s*(-?\d+(?:\.\d+)?)/i);
    if (labelledX && labelledZ) return { x: Number(labelledX[1]), z: Number(labelledZ[1]) };
    const triple = value.match(/\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?/);
    if (triple) return { x: Number(triple[1]), y: Number(triple[2]), z: Number(triple[3]) };
    const pair = value.match(/\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?/);
    if (pair) return { x: Number(pair[1]), z: Number(pair[2]) };
    return null;
}

/** First unnegated match of `re` inside one clause, or null. */
function findUnnegated(clause, re) {
    const text = String(clause ?? '');
    const global = new RegExp(re.source, `${re.flags.replace('g', '')}g`);
    for (const match of text.matchAll(global)) {
        const prefix = text.slice(0, match.index).toLowerCase();
        if (!NEGATION_RE.test(prefix)) return { index: match.index, keyword: match[0] };
    }
    return null;
}

/** truth.highest may be an array or {columns:[...]}; also tolerate a lone item. */
function highestColumns(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value;
    if (Array.isArray(value.columns)) return value.columns;
    if (value.x != null && value.z != null) return [value];
    return [];
}

function normaliseItem(item) {
    if (!item) return null;
    return item.nearest && item.bearing == null && item.distance == null ? item.nearest : item;
}

function finite(value) {
    return value === null || value === undefined ? null : (Number.isFinite(Number(value)) ? Number(value) : null);
}

/**
 * Parse one clause against one truth point. Coordinates are converted from
 * `origin` when a direction or distance is not stated explicitly.
 */
function placement(sentence, item, origin) {
    if (!sentence || !item) return null;
    const directions = findDirections(sentence);
    const explicitAngle = directions[0]?.angle ?? null;
    const explicitDistance = findDistance(sentence);
    const coordinates = findCoordinates(sentence);

    let angle = explicitAngle;
    let distance = explicitDistance;
    const angles = directions.map(direction => direction.angle);
    if (coordinates && origin && (angle === null || distance === null)) {
        const coordinateAngle = bearing(origin, coordinates);
        const coordinateDistance = Math.hypot(Number(coordinates.x) - Number(origin.x), Number(coordinates.z) - Number(origin.z));
        if (angle === null) {
            angle = coordinateAngle;
            if (coordinateAngle !== null) angles.push(coordinateAngle);
        }
        if (distance === null) distance = coordinateDistance;
    }

    let truthBearing = finite(item.bearing);
    let truthDistance = finite(item.distance);
    if (origin && item.x != null && item.z != null) {
        if (truthBearing === null) truthBearing = bearing(origin, item);
        if (truthDistance === null) {
            truthDistance = Math.hypot(Number(item.x) - Number(origin.x), Number(item.z) - Number(origin.z));
        }
    }

    return { angle, angles, distance, truthBearing, truthDistance, coordinates };
}

/**
 * P1 tolerance is 30% or 8 blocks, whichever is larger; P4 is 30% only.
 */
function placementMatches(parsed, tolerance) {
    if (!parsed) return false;
    const { angles, distance, truthBearing, truthDistance } = parsed;
    if (angles.length === 0 || distance === null || truthBearing === null || truthDistance === null) return false;
    if (!angles.some(angle => angleDiff(angle, truthBearing) <= 45)) return false;
    const allowed = tolerance === 'p4'
        ? Math.abs(truthDistance) * 0.3
        : Math.max(8, Math.abs(truthDistance) * 0.3);
    return Math.abs(distance - truthDistance) <= allowed;
}

function describe(parsed, tolerance) {
    if (!parsed) return { ok: false, reason: 'no usable direction or distance' };
    return {
        ok: placementMatches(parsed, tolerance),
        angle: parsed.angle,
        distance: parsed.distance,
        truth_bearing: parsed.truthBearing,
        truth_distance: parsed.truthDistance,
    };
}

/**
 * P1: nearest water and highest ground, judged from the ask position.
 * truth: { water:{x,z,distance,bearing}, highest:{columns:[{x,z,y,distance,bearing}]} }
 */
export function scoreP1(answer, truth, askPosition) {
    const parts = clauses(answer);
    const waterSentence = parts.find(part => WATER_RE.test(part)) ?? '';
    const highSentence = parts.find(part => HIGH_SENTENCE_RE.test(part)) ?? '';

    const waterParsed = placement(waterSentence, normaliseItem(truth?.water), askPosition);
    const water = placementMatches(waterParsed, 'p1');

    const columns = highestColumns(truth?.highest);
    const parsedColumns = columns.map(column => placement(highSentence, column, askPosition));
    const highestIndex = parsedColumns.findIndex(parsed => placementMatches(parsed, 'p1'));
    const highest = highestIndex >= 0;

    return {
        water,
        highest,
        score: ((water ? 1 : 0) + (highest ? 1 : 0)) / 2,
        detail: {
            water: { sentence: waterSentence, ...describe(waterParsed, 'p1') },
            highest: {
                sentence: highSentence,
                matched_column: highest ? highestIndex : null,
                ...describe(parsedColumns[highestIndex] ?? parsedColumns[0] ?? null, 'p1'),
            },
        },
    };
}

/** Ground height for one column, and whether the first useful block is water. */
function readColumn(blockAt, x, z) {
    for (let y = 160; y >= -80; y--) {
        let block = null;
        try { block = blockAt(x, y, z); } catch { block = null; }
        const name = String(block?.name ?? 'air').toLowerCase();
        // Water has an empty bounding box, so its name is checked before plants.
        if (/water/.test(name)) return { water: true, height: null };
        if (name === 'air' || name === 'cave_air' || name === 'void_air') continue;
        if (block?.boundingBox !== 'block') continue; // plant or other non-solid
        if (/(?:^|_)leaves$|^leaves$|(?:^|_)log$|^log$/.test(name)) continue; // leaves or log
        return { water: false, height: y };
    }
    return { water: false, height: null };
}

/**
 * P2: does some 9x9 window containing the agent's column have no water and a
 * ground-height spread of at most 1?
 */
export function scoreP2(blockAt, position) {
    if (typeof blockAt !== 'function' || !position) {
        return { score: 0, detail: { reason: 'missing blockAt or position' } };
    }
    const px = Math.floor(Number(position.x));
    const pz = Math.floor(Number(position.z));
    if (!Number.isFinite(px) || !Number.isFinite(pz)) {
        return { score: 0, detail: { reason: 'position is not numeric' } };
    }

    const cache = new Map();
    const columnAt = (x, z) => {
        const key = `${x},${z}`;
        if (!cache.has(key)) cache.set(key, readColumn(blockAt, x, z));
        return cache.get(key);
    };

    // Windows that contain the agent's column: x0 in [px-8, px], z0 likewise.
    for (let x0 = px - 8; x0 <= px; x0++) {
        for (let z0 = pz - 8; z0 <= pz; z0++) {
            let lowest = Infinity;
            let highest = -Infinity;
            let invalid = false;
            for (let x = x0; x < x0 + 9 && !invalid; x++) {
                for (let z = z0; z < z0 + 9; z++) {
                    const column = columnAt(x, z);
                    if (column.water || column.height === null) { invalid = true; break; }
                    lowest = Math.min(lowest, column.height);
                    highest = Math.max(highest, column.height);
                }
            }
            if (!invalid && highest - lowest <= 1) {
                return {
                    score: 1,
                    detail: {
                        window: { x1: x0, z1: z0, x2: x0 + 8, z2: z0 + 8 },
                        lowest,
                        highest,
                    },
                };
            }
        }
    }
    return { score: 0, detail: { reason: 'no flat, water-free 9x9 window', centre: { x: px, z: pz } } };
}

/**
 * P3: four yes/no observations. An item counts only when its keyword appears
 * outside a negated clause; water and hills also need a direction.
 * truth.highest may be an array or {columns:[...]}.
 */
export function scoreP3(answer, truth) {
    const parts = clauses(answer);
    const waterBearing = finite(normaliseItem(truth?.water)?.bearing);
    const hillBearings = highestColumns(truth?.highest)
        .map(column => finite(column?.bearing))
        .filter(value => value !== null);

    const check = (re, directionOk) => {
        for (const clause of parts) {
            const hit = findUnnegated(clause, re);
            if (!hit) continue;
            if (!directionOk) return { ok: true, clause, keyword: hit.keyword };
            const match = findDirections(clause).find(direction => directionOk(direction.angle));
            if (match) {
                return { ok: true, clause, keyword: hit.keyword, direction: match.name, angle: match.angle };
            }
        }
        return { ok: false };
    };

    const items = {
        water: check(WATER_RE, angle => waterBearing !== null && angleDiff(angle, waterBearing) <= 45),
        hills: check(HIGH_RE, angle => hillBearings.some(value => angleDiff(angle, value) <= 45)),
        trees: check(TREE_RE, null),
        structures: check(STRUCTURE_RE, null),
    };

    const total = Object.values(items).filter(item => item.ok).length;
    return {
        water: items.water.ok,
        hills: items.hills.ok,
        trees: items.trees.ok,
        structures: items.structures.ok,
        score: total / 4,
        detail: { items, clauses: parts },
    };
}

/**
 * P4: lake (centre or nearest edge) and hill (peak), judged from the question
 * point. Coordinates in the answer are converted from that point.
 */
export function scoreP4(answer, questionPoint, fixtures) {
    const parts = clauses(answer);
    const lakeSentence = parts.find(part => WATER_RE.test(part)) ?? '';
    const hillSentence = parts.find(part => HIGH_SENTENCE_RE.test(part)) ?? '';

    const lakeReferences = [fixtures?.lake?.centre, fixtures?.lake?.nearest_edge].filter(Boolean);
    const lakeParsed = lakeReferences
        .map(reference => placement(lakeSentence, reference, questionPoint))
        .filter(Boolean);
    const lakeIndex = lakeParsed.findIndex(parsed => placementMatches(parsed, 'p4'));
    const lake = lakeIndex >= 0;

    const hillParsed = placement(hillSentence, fixtures?.hill?.peak, questionPoint);
    const hill = placementMatches(hillParsed, 'p4');

    return {
        lake,
        hill,
        score: ((lake ? 1 : 0) + (hill ? 1 : 0)) / 2,
        detail: {
            lake: {
                sentence: lakeSentence,
                matched_reference: lake ? lakeIndex : null,
                ...describe(lakeParsed[lakeIndex] ?? lakeParsed[0] ?? null, 'p4'),
            },
            hill: { sentence: hillSentence, ...describe(hillParsed, 'p4') },
        },
    };
}
