import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drugYen, japanTotal, domesticTotal, rank } from '../web/calc.js';

const trip = { transport: 150000, misc: 30000 };
const a = { prices: { '2.5': 10000 }, price3m: { '2.5': 27000 }, consult: 1000 };
const b = { prices: { '2.5': 12000, '5': 20000 }, consult: null };

test('3개월이면 묶음가, 아니면 단가×개월', () => {
  assert.equal(drugYen(a, '2.5', 1), 10000);
  assert.equal(drugYen(a, '2.5', 3), 27000);
  assert.equal(drugYen(b, '2.5', 3), 36000);
  assert.equal(drugYen(a, '5', 1), null);
  const bundleOnly = { prices: {}, price3m: { '2.5': 27000 } };
  assert.equal(drugYen(bundleOnly, '2.5', 3), 27000);
  assert.equal(drugYen(bundleOnly, '2.5', 1), null);
});

test('배송비는 한 번만 더한다', () => {
  const s = { prices: { '2.5': 10000 }, consult: 0, shipping: 2500 };
  assert.equal(japanTotal(s, '2.5', 2, 8, trip), (20000 + 2500) * 8 + 180000);
});

test('일본 총액 = (약값+초진료)×환율 + 교통 + 경비', () => {
  assert.equal(japanTotal(a, '2.5', 1, 8, trip), (10000 + 1000) * 8 + 180000);
  assert.equal(japanTotal(b, '2.5', 1, 8, trip), 12000 * 8 + 180000); // 초진료 미확인은 0
  assert.equal(japanTotal(a, '5', 1, 8, trip), null);
});

test('국내 총액에 적립률 반영', () => {
  assert.equal(domesticTotal(300000, 3), 900000);
  assert.equal(domesticTotal(300000, 3, 25), 675000);
});

test('싼 순 정렬, 가격 없는 곳은 맨 뒤', () => {
  const r = rank([b, a], '5', 1, 8, trip, 500000);
  assert.equal(r[0].clinic, b);
  assert.equal(r[1].total, null);
  assert.equal(r[0].saving, 500000 - (20000 * 8 + 180000));
});

test('prices.json 형식', () => {
  const d = JSON.parse(readFileSync(new URL('../web/data/prices.json', import.meta.url)));
  for (const dose of d.doses) assert.ok(d.domestic[dose] > 0, `국내가 ${dose}`);
  for (const t of Object.values(d.trips)) assert.ok(d.dests[t.dest] && t.transport > 0, t.label);
  for (const dest of Object.keys(d.dests)) assert.ok(d.clinics.some(c => c.dest === dest), dest);
  for (const c of d.clinics) {
    assert.ok(c.name && c.url && c.area && d.dests[c.dest], c.id);
    for (const k of Object.keys(c.prices)) assert.ok(d.doses.includes(k), `${c.id} ${k}`);
  }
});
