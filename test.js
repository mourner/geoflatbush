import test from 'node:test';
import assert from 'node:assert/strict';
import Flatbush from 'flatbush';
import cities from 'all-the-cities';
import {around, within, distance} from './index.js';

const index = new Flatbush(cities.length, 4);
for (const {lon, lat} of cities) index.add(lon, lat, lon, lat);
index.finish();

test('performs search according to maxResults', () => {
    const points = around(index, -119.7051, 34.4363, 5);
    assert.deepEqual(points.map(i => cities[i].name).join(', '), 'Mission Canyon, Santa Barbara, Montecito, Summerland, Goleta');
});

test('performs search within maxDistance', () => {
    const points = around(index, 30.5, 50.5, Infinity, 20);
    assert.deepEqual(points.map(i => cities[i].name).join(', '),
        'Kiev, Vyshhorod, Kotsyubyns’ke, Sofiyivska Borschagivka, Vyshneve, Kriukivschina, Irpin’, Hostomel’, Khotiv');
});

test('performs search using filter function', () => {
    const points = around(index, 30.5, 50.5, 10, Infinity, i => cities[i].population > 1000000);
    assert.deepEqual(points.map(i => cities[i].name).join(', '),
        'Kiev, Dnipropetrovsk, Kharkiv, Minsk, Odessa, Donets’k, Warsaw, Bucharest, Moscow, Rostov-na-Donu');
});

test('performs radius search', () => {
    const points = within(index, 30.5, 50.5, 20);
    const names = points.map(i => cities[i].name).sort();
    // same set as the equivalent maxDistance `around` query, order-independent
    const expected = around(index, 30.5, 50.5, Infinity, 20).map(i => cities[i].name).sort();
    assert.deepEqual(names, expected);
});

test('radius search matches a brute-force scan', () => {
    const radius = 50;
    const points = within(index, 30.5, 50.5, radius).sort((a, b) => a - b);
    const expected = cities
        .map((_, i) => i)
        .filter(i => distance(cities[i].lon, cities[i].lat, 30.5, 50.5) <= radius)
        .sort((a, b) => a - b);
    assert.deepEqual(points, expected);
});

test('radius search using filter function', () => {
    const points = within(index, 30.5, 50.5, 500, i => cities[i].population > 1000000);
    const names = points.map(i => cities[i].name).sort();
    assert.deepEqual(names, ['Dnipropetrovsk', 'Kharkiv', 'Kiev', 'Minsk', 'Odessa']);
});

test('performs exhaustive search in correct order', () => {
    const points = around(index, 30.5, 50.5).map(i => cities[i]);

    const lon = 30.5;
    const lat = 50.5;
    const expectedDistances = cities.map(p => distance(p.lon, p.lat, lon, lat)).sort((a, b) => a - b);
    const actualDistances = points.map(p => distance(p.lon, p.lat, lon, lat));

    assert.deepEqual(expectedDistances, actualDistances);
});

test('supports nested searches from inside filter functions', () => {
    const expected = around(index, 30.5, 50.5, 10);
    const nested = around(index, 30.5, 50.5, 10, Infinity, i => around(index, cities[i].lon, cities[i].lat, 3).length === 3);
    assert.deepEqual(nested, expected);

    const expectedWithin = within(index, 30.5, 50.5, 20);
    const nestedWithin = within(index, 30.5, 50.5, 20, i => within(index, cities[i].lon, cities[i].lat, 5).length > 0);
    assert.deepEqual(nestedWithin, expectedWithin);

    // around borrows the index's own heap, so nesting must also work against flatbush's neighbors
    const expectedKnn = index.neighbors(30.5, 50.5, 10);
    const nestedKnn = index.neighbors(30.5, 50.5, 10, Infinity, i => around(index, cities[i].lon, cities[i].lat, 3).length === 3);
    assert.deepEqual(nestedKnn, expectedKnn);
    const nestedAround = around(index, 30.5, 50.5, 10, Infinity, i => index.neighbors(cities[i].lon, cities[i].lat, 3).length === 3);
    assert.deepEqual(nestedAround, expected);
});

test('finds the single nearest item', () => {
    const [nearest] = around(index, 30.5, 50.5, 1);
    assert.equal(nearest, around(index, 30.5, 50.5, 2)[0]);
    assert.deepEqual(around(index, 30.5, 50.5, 1, 0.1), []);
});

test('returns nothing for an empty index', {timeout: 1000}, () => {
    const empty = new Flatbush(0);
    empty.finish();
    for (const idx of [empty, Flatbush.from(empty.data)]) {
        assert.deepEqual(around(idx, 30.5, 50.5), []);
        assert.deepEqual(around(idx, 30.5, 50.5, 1), []);
        assert.deepEqual(around(idx, 30.5, 50.5, 10, 100, () => true), []);
        assert.deepEqual(within(idx, 30.5, 50.5, 20000), []);
        assert.deepEqual(within(idx, 30.5, 50.5, 20, () => true), []);
    }

    // an index trimmed to nothing, then a regular query to check the borrowed heap is intact
    const trimmed = new Flatbush(10);
    trimmed.trim();
    trimmed.finish();
    assert.deepEqual(around(trimmed, 0, 0), []);
    assert.deepEqual(within(trimmed, 0, 0, 100), []);
    assert.equal(around(index, -119.7051, 34.4363, 5).length, 5);
});

test('calculates great circle distance', () => {
    assert.equal(10131.7396, Math.round(1e4 * distance(30.5, 50.5, -119.7, 34.4)) / 1e4);
});

test('includes antipodal points at half the circumference', () => {
    const idx = new Flatbush(1);
    idx.add(180, -8);
    idx.finish();

    const limit = Math.PI * 6371;
    assert.ok(Math.abs(distance(0, 8, 180, -8) - limit) < 0.001);
    assert.deepEqual(around(idx, 0, 8, 1, limit), [0]);
    assert.deepEqual(within(idx, 0, 8, limit), [0]);
});

test('increasing the radius past half the circumference keeps distant points', () => {
    const idx = new Flatbush(1);
    idx.add(180, -75);
    idx.finish();

    assert.deepEqual(within(idx, 0, 80, 19000), []);
    assert.deepEqual(within(idx, 0, 80, 20000), [0]);
    assert.deepEqual(within(idx, 0, 80, 25000), [0]);
});
