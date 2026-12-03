import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drugYen, japanTotal, domesticCost, domesticTotal, localKrw, rank, liveOptions, clinicOpen, plans } from '../web/calc.js';

test('실시간 교통편: 경로별 필터, 엔화 환산 후 싼 순', () => {
  const fares = { bySource: {
    daea: { route: 'tsu', days: { '2026-12-01': [{ op: 'D', krw: 112000, yen: 3500 }] } },
    ps: { route: 'tsu', days: { '2026-12-01': [{ op: 'P', krw: 130000, yen: 0 }], '2026-12-02': [{ op: 'P', krw: 1, yen: 0 }] } },
    kf: { route: 'fuk', days: { '2026-12-03': [{ op: 'K', krw: 1, yen: 0 }] } },
  } };
  assert.deepEqual(liveOptions(fares, 'tsu', '2026-12-01', 10).map(o => [o.op, o.total]), [['P', 130000], ['D', 147000]]);
  assert.deepEqual(liveOptions(fares, 'fuk', '2026-12-01', 10), []);
  assert.deepEqual(liveOptions(null, 'tsu', '2026-12-01', 10), []);
});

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

test('국내: 2.5mg은 닥터나우 수집값, 다른 용량은 참고값 × 개월 + 수집 진료비', () => {
  const dn = { drug: { min: [275500, 552000, 828000], avg: [293720, 587240, 872960] },
               consult: { min: [2900, 5000, 5000], avg: [21200, 41000, 48630] } };
  const c25 = domesticCost(297000, dn, '2.5', 3);
  assert.deepEqual([c25.drug, c25.consult, c25.drugAvg, c25.auto], [828000, 5000, 872960, true]);
  const c5 = domesticCost(360000, dn, '5', 2);
  assert.deepEqual([c5.drug, c5.consult, c5.auto], [720000, 5000, false]);
  assert.deepEqual(domesticCost(360000, null, '2.5', 1), { drug: 360000, consult: 0, auto: false });
  assert.equal(domesticTotal(c25), 833000);
  assert.equal(domesticTotal(c25, 25), 624750);
});

test('현지 교통·식비 합계', () => {
  assert.equal(localKrw({ local: [{ yen: 1000 }, { yen: 1500 }, { yen: 9, port: 'B' }] }, 'A', 8.34), 8340 + 12510);
  assert.equal(localKrw({ local: [{ yen: 1 }, { yen: 1 }] }, 'A', 8.4), 16); // 항목별 반올림
  assert.equal(localKrw({}, 'A', 8), 0);
});

test('싼 순 정렬, 가격 없는 곳은 맨 뒤', () => {
  const r = rank([b, a], '5', 1, 8, trip, 500000);
  assert.equal(r[0].clinic, b);
  assert.equal(r[1].total, null);
  assert.equal(r[0].saving, 500000 - (20000 * 8 + 180000));
});

test('이용할 수 없는 날의 클리닉은 뺀다', () => {
  const open = (c, visit) => clinicOpen(c, visit, '2026-12-03', ['2026-12-31', '2027-01-03']);
  assert.equal(open({}, '2026-12-04'), true);
  assert.equal(open({}, '2027-01-03'), false);                               // 연말연시
  assert.equal(open({ from: '2027-01-01' }, '2026-12-20'), false);           // 예약 마감
  assert.equal(open({ closedDays: [0, 4] }, '2026-12-06'), false);           // 일요일 휴진
  assert.equal(open({ leadDays: 7 }, '2026-12-09'), false);                  // 6일 뒤라 사전 진료 불가
  assert.equal(open({ leadDays: 7 }, '2026-12-10'), true);
});

test('경로별 일정: 지난 날짜·휴진일 제외, 총액 싼 순, 1박은 다음 날 방문', () => {
  const opt = krw => [{ op: 'A', port: 'X', krw, yen: 0 }];
  const fares = { bySource: { s: { route: 'r', days: {
    '2026-12-03': opt(1), '2026-12-05': opt(300), '2026-12-07': opt(200), '2026-12-08': opt(100) } } } };
  const data = { skip: null, trips: { r: { dest: 'd', local: [{ yen: 10 }] } },
    clinics: [{ dest: 'd', prices: { '5': 10 }, closedDays: [2] }, { dest: 'z', prices: { '5': 1 } }] };
  const run = () => plans(fares, data, 'r', '5', 1, 10, 1000, '2026-12-03').map(p => [p.date, p.total, p.saving]);
  assert.deepEqual(run(), [['2026-12-07', 400, 600], ['2026-12-05', 500, 500]]); // 12/8(화) 휴진
  data.trips.r.overnight = true;
  assert.deepEqual(run().map(x => x[0]), ['2026-12-08', '2026-12-05']);          // 12/7 밤 출발 → 12/8 휴진
});

test('prices.json 형식', () => {
  const d = JSON.parse(readFileSync(new URL('../web/data/prices.json', import.meta.url)));
  for (const dose of d.doses) assert.ok(d.domestic[dose] > 0, `국내가 ${dose}`);
  for (const t of Object.values(d.trips)) assert.ok(d.clinics.some(c => c.dest === t.dest) && t.label && t.tag, t.label);
  for (const c of d.clinics) {
    assert.ok(c.name && c.url && c.area && Object.values(d.trips).some(t => t.dest === c.dest), c.id);
    for (const k of Object.keys(c.prices)) assert.ok(d.doses.includes(k), `${c.id} ${k}`);
  }
});
