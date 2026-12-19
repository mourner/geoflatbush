/** @import Flatbush from 'flatbush' */

const earthRadius = 6371;
const rad = Math.PI / 180;

/**
 * Use an unbounded search at half the circumference and beyond. Near antipodes the
 * computed cosine can fall just below -1, and cosine stops being monotonic past π.
 * @param {number} radius
 */
function distanceBound(radius) {
    return radius >= Math.PI * earthRadius ? Infinity : -Math.cos(radius / earthRadius);
}

// Scratch stack reused across `within` calls. Each call takes ownership (nulling the cache) and hands
// it back when done, so a nested call from inside filterFn allocates its own instead of clobbering it.
/** @type {number[] | null} */
let stackCache = null;

/**
 * Search items in a given Flatbush index in order of geographical distance from the given point.
 * Assumes the index contains bbox values of the form [minLng, minLat, maxLng, maxLat].
 *
 * @param {Flatbush} index Flatbush index.
 * @param {number} lng Longitude.
 * @param {number} lat Latitude.
 * @param {number} [maxResults=Infinity] Number of items to return (if not provided, search will return all the items in the index, sorted).
 * @param {number} [maxDistance=Infinity] Maximum distance to search for in kilometers.
 * @param {(index: number) => boolean} [filterFn] An optional function for filtering the results.
 * @returns {number[]} An array of indices of items found.
 */
export function around(index, lng, lat, maxResults = Infinity, maxDistance = Infinity, filterFn) {
    // Flatbush's neighbors() also returns early here, so the heap borrowed below would never be created.
    if (maxResults === 0 || index.numItems === 0) return [];
    const result = [];

    const cosLat = Math.cos(lat * rad);
    const sinLat = Math.sin(lat * rad);

    // Order the heap by negative cosine of angular distance (smaller = closer) to avoid a Math.acos per
    // box. Convert maxDistance to the same scale once.
    let bound = distanceBound(maxDistance);

    const {_boxes: boxes, _indices: indices, _levelBounds: levelBounds} = index;
    const nodeSize4 = index.nodeSize * 4;

    // For a single nearest neighbor, keep the best leaf outside the heap and use its
    // distance to prune the search. Only tree nodes need to go through the heap.
    const trackNearest = maxResults === 1;
    let nearest = -1;

    // Borrow the index's own heap the same way flatbush's neighbors() does: take ownership for the
    // duration of the search, so nested searches from inside filterFn don't clobber it. The heap is
    // created lazily and absent while another search holds it, so run a trivial search to get a new one.
    if (!index._heap) index.neighbors(index.minX, index.minY, 1);
    const heap = /** @type {NonNullable<Flatbush['_heap']>} */ (index._heap);
    index._heap = null;
    heap.size = 0;

    // Node offsets are multiples of four, so only leaf ids need encoding (low bit set).
    heap.push(boxes.length - 4, 0);

    while (heap.size) {
        // No queued subtree can improve on the best leaf already found.
        if (trackNearest && nearest !== -1 && heap.dists[0] >= bound) break;
        const top = heap.ids[0];
        heap.pop();

        // if the closest queued entry is a leaf, it's the next result in distance order
        if (top & 1) {
            result.push(top >>> 1);
            if (result.length === maxResults) break;
            continue;
        }

        let level = 0;
        while (top >= levelBounds[level]) level++;
        const end = Math.min(top + nodeSize4, levelBounds[level]);

        for (let pos = top; pos < end; pos += 4) {
            const dist = boxNegCosDist(lng, lat, boxes[pos], boxes[pos + 1], boxes[pos + 2], boxes[pos + 3], cosLat, sinLat);
            if (dist > bound) continue;

            const childIndex = indices[pos >> 2] | 0;
            if (level === 0) {
                if (!filterFn || filterFn(childIndex)) {
                    if (trackNearest) {
                        nearest = childIndex;
                        bound = dist;
                    } else {
                        heap.push((childIndex << 1) | 1, dist); // leaf item (odd id)
                    }
                }
            } else {
                heap.push(childIndex, dist); // node (even id)
            }
        }
    }

    if (nearest !== -1) result.push(nearest);
    index._heap = heap;
    return result;
}

/**
 * Search items in a given Flatbush index within a geographical radius from the given point.
 * Unlike `around`, results are returned in arbitrary order, which makes this significantly faster
 * for radius queries because it avoids maintaining a priority queue and sorting.
 * Assumes the index contains bbox values of the form [minLng, minLat, maxLng, maxLat].
 *
 * @param {Flatbush} index Flatbush index.
 * @param {number} lng Longitude.
 * @param {number} lat Latitude.
 * @param {number} radius Search radius in kilometers.
 * @param {(index: number) => boolean} [filterFn] An optional function for filtering the results.
 * @returns {number[]} An array of indices of items found.
 */
export function within(index, lng, lat, radius, filterFn) {
    if (index.numItems === 0) return [];
    const result = [];

    const cosLat = Math.cos(lat * rad);
    const sinLat = Math.sin(lat * rad);

    // Compare in negative-cosine space (smaller = closer) to avoid a Math.acos per box.
    const negCosRadius = distanceBound(radius);

    // Angular radius in degrees. The latitude gap to a box is a trig-free lower bound on the
    // distance to it (great-circle distance is always >= the latitude difference), so anything
    // more than this many degrees away in latitude can be pruned without the full distance test.
    const angularRadius = radius / earthRadius / rad;

    // Conservative planar bracket setup (degrees). Over the query's latitude band
    // B = [|lat| - ρ, |lat| + ρ] the only varying metric term, cos²φ, is bounded by cmin2/cmax2,
    // which rigorously bracket the great-circle distance with trig-free arithmetic:
    //   latGap² + cmin2·lngGap²  ≤  σ²  ≤  latGap² + cmax2·lngGap²   (all in degrees²)
    // so most boxes are pruned/accepted without any trig; only the boundary band needs the exact
    // spherical test. No special-casing for large radii: the lower bound's only premise (the
    // disk's geodesic convexity) can fail only when ρ ≥ π/2, but that forces bandHi ≥ 90 and hence
    // cmin2 = 0, collapsing it to the always-valid latitude prune. cmin2 > 0 implies ρ < π/2.
    const rho2 = angularRadius * angularRadius;
    const latAbs = lat < 0 ? -lat : lat;
    const bandHi = latAbs + angularRadius;
    const bandLo = latAbs - angularRadius;
    const cosMax = Math.cos(Math.max(0, bandLo) * rad);        // largest cosφ in B (1 if B straddles equator)
    const cosMin = bandHi >= 90 ? 0 : Math.cos(bandHi * rad);  // smallest cosφ in B (0 if B reaches a pole)
    const cmax2 = cosMax * cosMax;
    const cmin2 = cosMin * cosMin;

    const {_boxes: boxes, _indices: indices, _levelBounds: levelBounds} = index;
    const nodeSize4 = index.nodeSize * 4;

    // Stack-based depth-first traversal from the root, pruning any node whose lower-bound distance
    // exceeds the radius. Each node's level rides on the stack next to its offset, which measured
    // faster than re-deriving it from levelBounds with the linear scan that around uses.
    const stack = stackCache || [];
    stackCache = null;
    let sp = 0;
    stack[sp++] = boxes.length - 4;
    stack[sp++] = levelBounds.length - 1;

    while (sp > 0) {
        const level = stack[--sp];
        const nodeIndex = stack[--sp];
        const end = Math.min(nodeIndex + nodeSize4, levelBounds[level]);

        for (let pos = nodeIndex; pos < end; pos += 4) {
            // cheap trig-free pre-prune: the latitude gap is a lower bound on the distance
            const minLng = boxes[pos];
            const minLat = boxes[pos + 1];
            const maxLng = boxes[pos + 2];
            const maxLat = boxes[pos + 3];
            const latGap = lat > maxLat ? lat - maxLat : lat < minLat ? minLat - lat : 0;
            if (latGap > angularRadius) continue;

            // longitude gap to the nearest box edge, wrapped to [0, 180] (trig-free)
            let lngGap;
            if (lng >= minLng && lng <= maxLng) {
                lngGap = 0;
            } else {
                let w = minLng - lng; if (w < 0) w += 360;
                let e = lng - maxLng; if (e < 0) e += 360;
                lngGap = w <= e ? w : e;
                if (lngGap > 180) lngGap = 360 - lngGap;
            }
            const latGap2 = latGap * latGap;
            const lngGap2 = lngGap * lngGap;
            if (latGap2 + cmin2 * lngGap2 > rho2) continue; // rigorous lower bound beyond radius — prune (no trig)

            const childIndex = indices[pos >> 2] | 0;
            if (level !== 0) {
                stack[sp++] = childIndex;
                stack[sp++] = level - 1;
                continue;
            }

            // Accept leaf points outright when the upper bound is also within radius; only the boundary
            // band (lower bound in, upper bound out) falls through to the exact spherical test.
            if (latGap2 + cmax2 * lngGap2 > rho2 &&
                boxNegCosDist(lng, lat, minLng, minLat, maxLng, maxLat, cosLat, sinLat) > negCosRadius) continue;

            if (!filterFn || filterFn(childIndex)) result.push(childIndex);
        }
    }

    stackCache = stack;
    return result;
}

/**
 * Lower bound for distance from a location to points inside a bounding box,
 * expressed as the negative cosine of the angular distance (monotonic with real distance,
 * but avoids a Math.acos call on every comparison).
 * @param {number} lng
 * @param {number} lat
 * @param {number} minLng
 * @param {number} minLat
 * @param {number} maxLng
 * @param {number} maxLat
 * @param {number} cosLat
 * @param {number} sinLat
 */
function boxNegCosDist(lng, lat, minLng, minLat, maxLng, maxLat, cosLat, sinLat) {
    // query point is between minimum and maximum longitudes
    if (lng >= minLng && lng <= maxLng) {
        if (lat < minLat) return -Math.cos((minLat - lat) * rad); // south
        if (lat > maxLat) return -Math.cos((lat - maxLat) * rad); // north
        return -1; // inside the bbox
    }

    // query point is west or east of the bounding box;
    // calculate the extremum for great circle distance from query point to the closest longitude
    let westGap = minLng - lng; if (westGap < 0) westGap += 360;
    let eastGap = lng - maxLng; if (eastGap < 0) eastGap += 360;
    const closestLng = westGap <= eastGap ? minLng : maxLng;
    const cosLngDelta = Math.cos((closestLng - lng) * rad);

    // bigger d = closer; take the max of candidate cosines as the lower bound on distance
    const dMin = cosAngular(minLat, cosLat, sinLat, cosLngDelta);
    if (minLat === maxLat) return -dMin; // point item — skip second corner and extremum check
    let d = Math.max(dMin, cosAngular(maxLat, cosLat, sinLat, cosLngDelta));

    const extremumLat = Math.atan(sinLat / (cosLat * cosLngDelta)) / rad;
    if (extremumLat > minLat && extremumLat < maxLat) {
        d = Math.max(d, cosAngular(extremumLat, cosLat, sinLat, cosLngDelta));
    }

    return -d;
}

/**
 * Cosine of angular distance between query point and (any_lng_with_cosLngDelta, lat).
 * @param {number} lat
 * @param {number} cosLat
 * @param {number} sinLat
 * @param {number} cosLngDelta
 */
function cosAngular(lat, cosLat, sinLat, cosLngDelta) {
    const d = sinLat * Math.sin(lat * rad) + cosLat * Math.cos(lat * rad) * cosLngDelta;
    return d < 1 ? d : 1;
}

/**
 * Geographical distance between two points in kilometers using the spherical law of cosines.
 * @param {number} lng Longitude of the first point.
 * @param {number} lat Latitude of the first point.
 * @param {number} lng2 Longitude of the second point.
 * @param {number} lat2 Latitude of the second point.
 * @returns {number}
 */
export function distance(lng, lat, lng2, lat2) {
    const cosLat = Math.cos(lat * rad);
    const sinLat = Math.sin(lat * rad);
    const cosLngDelta = Math.cos((lng2 - lng) * rad);
    return earthRadius * Math.acos(Math.max(-1, cosAngular(lat2, cosLat, sinLat, cosLngDelta)));
}
