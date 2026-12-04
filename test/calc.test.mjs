import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drugYen, japanTotal, domesticCost, cheapestWeek, localKrw, rank, liveOptions, clinicOpen, plans,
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

test('국내는 월 1팩 진료비와 가맹점 캐시백을 매달 계산한다', () => {
  const dn = { byDose: { '2.5': { drug: 275500, consult: 4500 }, '5': { drug: 369000, consult: 10000 }, '7.5': { drug: 521000, consult: 15000 } } };
  const data = { cashback: { pct: 10, cap: 500000 }, domesticBoards: [
    { id: 'local', cashback: true, per4: { '5': 373000, '7.5': 527000 } },
    { id: 'seoul', per4: { '5': 368000 } },
    { id: 'included', withConsult: true, per4: { '5': 390000 } },
  ] };
  assert.deepEqual(domesticCost('pharmacy', data, dn, '2.5', 3, true),
    { month: 280000, drug: 275500, consult: 4500, cashback: 0, total: 840000 });
  assert.equal(domesticCost('local', data, dn, '5', 3, true).total, 1037100);
  assert.equal(domesticCost('local', data, dn, '7.5', 3, true).cashback, 50000);
  assert.equal(domesticCost('seoul', data, dn, '5', 3, true).cashback, 0);
  assert.equal(domesticCost('included', data, null, '5', 3).total, 1170000);
  assert.equal(domesticCost('seoul', data, dn, '15', 3), null);
  assert.equal(domesticCost('pharmacy', data, null, '5', 3), null);
});

test('호텔은 다음 날 귀국하고 도착 후 예약 가능한 클리닉과 요일 숙박비를 계산한다', () => {
  const leg = (dep, arr, price) => ({ dep, arr, price, name: 'A' });
  const outbound = '2026-12-05', back = '2026-12-06';
  const fares = { bySource: { google: { legs: {
    out: { [outbound]: [leg('16:00', '17:00', 1), leg('14:00', '15:00', 2), leg('08:00', '09:00', 50)] },
    back: { [outbound]: [leg('09:00', '10:00', 1)], [back]: [leg('18:00', '19:00', 10), leg('09:00', '10:00', 80)] },
  } } } };
  const trip = { stay: 'hotel', dest: 'fukuoka', backBy: '23:59', search: 'https://example.com/{out}/{back}' };
  const data = { trips: { hotel: trip }, clinics: [
    { dest: 'fukuoka', prices: { '5': 100 }, slots: { [outbound]: ['10:00', '11:00'] } },
    { dest: 'fukuoka', prices: { '5': 400 } },
  ] };
  const search = f => plans(f, data, 'hotel', '5', 3, 10, 20000, '2026-12-03', { yen: 100, weekend: { 6: 2.3 } });
  const [plan] = search(fares);
  assert.equal(plan.total, 5360);
  assert.equal(plan.opt.out, '08:00→09:00');
  assert.equal(plan.opt.backDate, back);
  assert.equal(plan.opt.url, 'https://example.com/20261205/20261206');
  assert.deepEqual(plan.slots, ['11:00']);
  trip.backBy = '09:59';
  assert.equal(search(fares)[0].total, 5430);
  assert.deepEqual(search({ bySource: { google: { days: {} } } }), []);
});

test('저렴한 주는 출발 가능일의 중간값으로 고른다', () => {
  const list = [['2026-12-06', 1], ['2026-12-07', 10], ['2026-12-08', 20], ['2026-12-09', 30], ['2026-12-10', 40]]
    .map(([date, total]) => ({ date, total }));
  assert.equal(cheapestWeek(list).median, 25);
  assert.equal(cheapestWeek([]), null);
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

test('대마도는 선사·항구별로 나누고 수령할 수 있는 편만 계산한다', () => {
  const opt = (port, krw, pickup = '영업소 11:20–13:10') => ({ port, krw, yen: 0, pickup });
  const d = '2026-12-12';
  const fares = { bySource: {
    daea: { route: 'tsu', days: { [d]: [opt('히타카츠', 100), opt('히타카츠', 1, null), opt('이즈하라', 50)] } },
    nova: { route: 'tsu', days: { [d]: [opt('히타카츠', 10)] } },
  } };
  const trip = { dest: 't', fareRoute: 'tsu', source: 'daea', port: '히타카츠' };
  const data = { trips: { a: trip, b: { ...trip, source: 'panstar' } }, clinics: [{ dest: 't', prices: { '5': 0 } }] };
  const run = key => plans(fares, data, key, '5', 3, 10, null, '2026-12-03').map(p => p.total);
  assert.deepEqual(run('a'), [100]);
  assert.deepEqual(run('b'), []);
});

test('뉴카멜리아는 낮 귀국편과 오전 진료가 가능한 클리닉만 계산한다', () => {
  const opt = back => [{ port: '하카타', krw: 100, yen: 0, out: '20:00', back, pickup: null }];
  const fares = { bySource: { camellia: { route: 'f', days: {
    '2026-12-17': opt('12:30'), '2026-12-18': opt('20:00'), '2026-12-21': opt('12-22 낮 하카타 출항') } } } };
  const data = { trips: { f: { dest: 'f', overnight: true, boarding: { returnDepart: '12:30', visitAt: '10:00', visitBy: '11:00' } } },
    clinics: [{ id: 'far', dest: 'f', prices: { '5': 1 } }, { id: 'near', dest: 'f', prices: { '5': 2 }, hakataMorning: true }] };
  assert.deepEqual(plans(fares, data, 'f', '5', 3, 10, null, '2026-12-03').map(p => [p.date, p.clinic.id]), [['2026-12-17', 'near']]);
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
  // 국내 가격은 모든 용량에 있고, 가격표는 손으로 적거나 수집한 값 중 하나가 있다
  for (const dose of d.doses) assert.ok(Number.isFinite(domesticCost('pharmacy', d, f.domestic, dose, 3)?.drug), dose);
  for (const b of d.domesticBoards) assert.ok((b.per4 ?? f.boards?.[b.id]?.per4)?.[d.defaultDose] && (b.asOf ?? f.boards[b.id].asOf), b.id);
});
