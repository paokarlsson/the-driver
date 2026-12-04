import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchLimit, LimitMap, tileOf } from '../js/limits.js';

// A tiny town: a north-south main road (60), a crossing east-west street (30),
// a one-way street (40 one way) and an unknown-limit lane.
const LAT = 59.3300, LON = 18.0600;
const dLat = m => m / 111320, dLon = m => m / (111320 * Math.cos(LAT * Math.PI / 180));
const ways = [
  { f: 60, b: 60, o: 0, g: [LAT - dLat(400), LON, LAT + dLat(400), LON] },                  // N-S
  { f: 30, b: 30, o: 0, g: [LAT, LON - dLon(400), LAT, LON + dLon(400)] },                  // E-W through the same point
  { f: 40, b: null, o: 1, g: [LAT + dLat(200), LON + dLon(100), LAT + dLat(200), LON + dLon(300)] }, // one-way eastwards
  { f: null, b: null, o: 0, g: [LAT - dLat(300), LON + dLon(200), LAT - dLat(100), LON + dLon(200)] },
];

test('matches the road you are on, using your heading at a crossing', () => {
  assert.equal(matchLimit(ways, LAT + dLat(50), LON + dLon(3), 0).limit, 60);
  // At the crossing itself the heading decides
  assert.equal(matchLimit(ways, LAT, LON, 0).limit, 60);
  assert.equal(matchLimit(ways, LAT, LON, 90).limit, 30);
  assert.equal(matchLimit(ways, LAT, LON, 270).limit, 30);
});

test('direction-dependent limits and unknown roads', () => {
  assert.equal(matchLimit(ways, LAT + dLat(200), LON + dLon(200), 90).limit, 40);
  assert.equal(matchLimit(ways, LAT - dLat(200), LON + dLon(200), 0).limit, null);
  assert.equal(matchLimit(ways, LAT + dLat(150), LON + dLon(150), 0), null, 'nowhere near a road');
});

test('LimitMap loads tiles from the Worker, steadies changes and survives failures', async () => {
  const asked = [];
  let fail = false;
  const fetchImpl = async url => {
    asked.push(url);
    if (fail) return new Response('busy', { status: 503 });
    return Response.json({ ways });
  };
  const map = new LimitMap({ url: 'https://w.example/', fetchImpl });
  const fix = (m, heading = 0) => ({ lat: LAT + dLat(m), lon: LON + dLon(2), heading, accuracy: 5 });
  assert.equal(map.update(fix(50)), null, 'nothing loaded yet');
  await Promise.all([...map.tiles.values()].map(t => t.loading));
  const t = tileOf(fix(50).lat, fix(50).lon);
  assert.ok(asked[0].startsWith(`https://w.example/limits?tile=${t.i}_${t.j}`));
  assert.ok(!asked.some(u => u.includes(String(LAT))), 'exact position is never sent');
  assert.equal(map.update(fix(60)), 60);
  // Turning onto the 30 street: needs a few fixes before the limit changes
  const east = m => ({ lat: LAT, lon: LON + dLon(m), heading: 90, accuracy: 5 });
  assert.equal(map.update(east(20)), 60);
  assert.equal(map.update(east(40)), 60);
  assert.equal(map.update(east(60)), 30);
  // A failed tile is not asked for again at once
  fail = true;
  const before = asked.length;
  map.load({ i: 1, j: 1 });
  await map.tiles.get('1_1').loading;
  map.load({ i: 1, j: 1 });
  assert.equal(asked.length, before + 1);
  assert.equal(new LimitMap({}).update(fix(0)), null, 'no Worker: no limits');
});
