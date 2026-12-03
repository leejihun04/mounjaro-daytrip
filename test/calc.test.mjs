import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drugYen, japanTotal, domesticCost, domesticTotal, localKrw, rank, liveOptions, clinicOpen, plans,
  mergeClinics } from '../web/calc.js';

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

test('2·3개월은 묶음가, 아니면 단가×개월', () => {
  assert.equal(drugYen(a, '2.5', 1), 10000);
  assert.equal(drugYen(a, '2.5', 2), 20000); // 2개월 묶음가이 없으면 단가×2
  assert.equal(drugYen(a, '2.5', 3), 27000);
  const two = { prices: { '2.5': 10000 }, price2m: { '2.5': 19000 } };
  assert.equal(drugYen(two, '2.5', 2), 19000);
  assert.equal(drugYen(two, '2.5', 3), 30000);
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

test('국내: 2.5mg은 부산 최저가, 다른 용량은 전국 최저가 × 개월 + 부산 진료비', () => {
  const dn = { drug: { min: [275500, 552000, 828000], avg: [293720, 587240, 872960] },
               consult: { min: [2900, 5000, 5000], avg: [21200, 41000, 48630] },
               byDose: { '2.5': 272000, '5': 360000 } };
  const c25 = domesticCost(dn, '2.5', 3);
  assert.deepEqual([c25.drug, c25.consult, c25.drugAvg, c25.consultAvg], [828000, 5000, 872960, 48630]);
  const c5 = domesticCost(dn, '5', 2);
  assert.deepEqual([c5.drug, c5.consult, c5.drugAvg], [720000, 5000, undefined]);
  assert.equal(domesticCost(dn, '7.5', 1), null);      // 그 용량의 가격을 받아 오지 못했으면
  assert.equal(domesticCost(null, '5', 1), null);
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
  assert.equal(open({ closedDays: [0, 4] }, '2026-12-06'), false);           // 일요일 휴진
  assert.equal(open({ leadDays: 7 }, '2026-12-09'), false);                  // 6일 뒤라 사전 진료 불가
  assert.equal(open({ leadDays: 7 }, '2026-12-10'), true);
  const hol = (c, visit) => clinicOpen(c, visit, '2026-12-03', null, ['2027-01-11']);
  assert.equal(hol({ closedHolidays: true }, '2027-01-11'), false);          // 일본 공휴일(성인의 날) 휴진
  assert.equal(hol({ closedHolidays: true }, '2027-01-12'), true);
  assert.equal(hol({}, '2027-01-11'), true);
  // 예약 달력을 읽은 기간 안에서는 자리가 있는 날만, 밖의 날은 다른 조건으로만 판단
  const cal = { slots: { '2027-01-14': ['10:00'] }, slotsRange: ['2026-12-01', '2027-01-31'] };
  assert.equal(open(cal, '2027-01-14'), true);
  assert.equal(open(cal, '2027-01-15'), false);
  assert.equal(open(cal, '2027-02-01'), true);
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
  data.trips.r.overnight = false;
  data.clinics[0].closedHolidays = true;
  assert.deepEqual(plans({ ...fares, holidays: ['2026-12-07'] }, data, 'r', '5', 1, 10, 1000, '2026-12-03').map(p => p.date),
                   ['2026-12-05']);                                               // 일본 공휴일에는 닫는 클리닉
});

test('클리닉 정적 정보에 수집값을 합친다. 수집값이 없으면 가격 없는 클리닉', () => {
  const data = { clinics: [{ id: 'a', name: 'A', url: 'info' }, { id: 'b', name: 'B' }] };
  const fares = { clinics: { a: { prices: { '2.5': 100 }, consult: 0, url: 'ignored' } } };
  const [a, b] = mergeClinics(data, fares);
  assert.deepEqual(a, { id: 'a', name: 'A', url: 'info', prices: { '2.5': 100 }, consult: 0 }); // 정적 정보가 우선
  assert.deepEqual(b, { id: 'b', name: 'B' });
  assert.deepEqual(mergeClinics(data, null), data.clinics);
});

test('prices.json · fares.json 형식', () => {
  const read = f => JSON.parse(readFileSync(new URL(`../web/data/${f}`, import.meta.url)));
  const d = read('prices.json'), f = read('fares.json');
  assert.equal(new Set(d.clinics.map(c => c.id)).size, d.clinics.length);
  for (const t of Object.values(d.trips)) assert.ok(d.clinics.some(c => c.dest === t.dest) && t.label && t.tag, t.label);
  for (const c of d.clinics) {
    assert.ok(c.name && c.url && c.area && Object.values(d.trips).some(t => t.dest === c.dest), c.id);
    assert.equal('prices' in c, false, `${c.id}에 손으로 적은 가격이 남아 있음`); // 가격은 수집기만 넣는다
  }
  // 수집값은 prices.json에 있는 클리닉·용량만 가리킨다
  for (const [id, rec] of Object.entries(f.clinics ?? {})) {
    assert.ok(d.clinics.some(c => c.id === id), id);
    for (const k of Object.keys(rec.prices)) assert.ok(d.doses.includes(k), `${id} ${k}`);
  }
  assert.ok(Number.isFinite(domesticCost(f.domestic, d.doses[0], 1)?.drug));
});
