// 순수 계산 함수 — 브라우저(app.js)와 테스트(test/calc.test.mjs)가 같이 쓴다.

export const minBy = (xs, f) => xs.reduce((a, b) => (f(b) < f(a) ? b : a));
export const addDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
export const dayLabel = d => `${+d.slice(5, 7)}/${+d.slice(8)}(${'일월화수목금토'[new Date(d).getUTCDay()]})`;
const within = (range, date) => !!range && date >= range[0] && date <= range[1];
const hm = t => +t.slice(0, 2) * 60 + +t.slice(3);
const median = xs => {
  const s = [...xs].sort((a, b) => a - b), mid = (s.length - 1) / 2;
  return (s[Math.floor(mid)] + s[Math.ceil(mid)]) / 2;
};

// ---------- 일본 클리닉 ----------

// 일본 클리닉 약값(엔). 2·3개월 묶음가가 있으면 그걸 쓴다.
export function drugYen(clinic, dose, months) {
  const bundle = (months === 3 ? clinic.price3m : months === 2 ? clinic.price2m : null)?.[dose];
  if (bundle != null) return bundle;
  const unit = clinic.prices?.[dose];
  return unit == null ? null : unit * months;
}

// 일본 총액의 항목별 금액(원). 항목별로 반올림해 더해야 화면의 계산 내역 합과 정확히 맞는다.
// cost: {transport(원), stay(원), misc(원)} = 왕복 교통, 숙박, 현지 식비·교통
export function parts(clinic, dose, months, rate, cost) {
  const drug = drugYen(clinic, dose, months);
  if (drug == null) return null;
  return { drug: Math.round(drug * rate), fees: Math.round((clinic.consult ?? 0) * rate) + Math.round((clinic.shipping ?? 0) * rate),
    transport: cost.transport, stay: cost.stay ?? 0, misc: cost.misc };
}

// 일본 총액(원) = (약값 + 진료·수수료 + 배송비) × 환율 + 왕복 교통 + 숙박 + 현지 경비
export function japanTotal(clinic, dose, months, rate, cost) {
  const p = parts(clinic, dose, months, rate, cost);
  return p && p.drug + p.fees + p.transport + p.stay + p.misc;
}

// 가격 있는 클리닉은 싼 순, 가격 없는 클리닉은 뒤로
export function rank(clinics, dose, months, rate, cost, domestic) {
  return clinics
    .map(c => {
      const total = japanTotal(c, dose, months, rate, cost);
      return { clinic: c, total, saving: total == null || domestic == null ? null : domestic - total };
    })
    .sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
}

// ---------- 국내 ----------

// 국내에서 months개월 동안 매달 1팩씩 살 때의 금액(원). 진료비·캐시백은 매달 적용한다.
// base 'pharmacy': 닥터나우 수집값(dn)의 최저가 약국 + 부산 최저 진료비. 'board': 가격표 모음(data.domesticBoards) 중 가장 싼 곳
export function domesticCost(base, data, dn, dose, months, cashbackOn = false) {
  const visit = dn?.consult?.min?.[0]; // 한 번 처방받을 때마다 드는 진료비
  let drug, consult;
  const board = data.domesticBoards?.find(b => b.id === base);
  if (board) {
    drug = board.per4?.[dose];
    consult = board.withConsult ? 0 : visit;
  } else {
    // 2.5mg은 부산 페이지 값과 전국 용량별 표 중 싼 쪽, 그 밖의 용량은 전국 용량별 최저가
    drug = dose === '2.5' ? Math.min(dn?.drug?.min?.[0] ?? Infinity, dn?.byDose?.['2.5'] ?? Infinity) : dn?.byDose?.[dose];
    consult = visit;
  }
  if (!Number.isFinite(drug) || !Number.isFinite(consult)) return null;
  const month = drug + consult;
  const cb = data.cashback ?? { pct: 0, cap: Infinity };
  const cashback = cashbackOn && board?.cashback
    ? Math.round(Math.min(board.withConsult ? month : drug, cb.cap) * cb.pct / 100)
    : 0;
  return { month, drug, consult, cashback, total: (month - cashback) * months };
}

// ---------- 일정 ----------

// 경로의 현지 교통·식비 항목. port가 붙은 항목은 그 항구로 갈 때만 든다
export const localItems = (trip, port) => (trip.local ?? []).filter(x => !x.port || x.port === port);
export const localKrw = (trip, port, rate) => localItems(trip, port).reduce((s, x) => s + Math.round(x.yen * rate), 0);

// fares.json에서 그 날짜·경로의 교통편을 원화 총액 싼 순으로. 엔화 부가요금은 환율로 환산
export function liveOptions(fares, route, date, rate, { source, port } = {}) {
  return Object.entries(fares?.bySource ?? {})
    .filter(([id, s]) => s.route === route && (!source || id === source))
    .flatMap(([, s]) => (s.days?.[date] ?? []).filter(opt => !port || opt.port === port))
    .map(o => ({ ...o, total: Math.round(o.krw + o.yen * rate) }))
    .sort((a, b) => a.total - b.total);
}

// prices.json의 클리닉(이름·링크·메모)에 fares.json의 수집값(가격·휴진·예약 달력)을 합친다. 수집값이 없는 클리닉은 가격이 없어 화면에 나오지 않는다
export const mergeClinics = (data, fares) => data.clinics.map(c => ({ ...fares?.clinics?.[c.id], ...c }));

// 그 날짜에 실제로 약을 받을 수 있는 클리닉인지: 정기 휴진·공휴일, 연말연시, 사전 진료 기한, 예약 달력에 자리가 있는지.
// slotsRange(달력을 읽은 기간) 안에서는 slots(예약 가능한 날짜)에 있는 날만 되고, 밖의 날은 다른 조건으로만 판단한다
export function clinicOpen(c, visit, today, skip, holidays = []) {
  return !c.closedDays?.includes(new Date(visit).getUTCDay()) && !(c.closedHolidays && holidays.includes(visit))
    && !within(skip, visit) && !within(c.skip, visit) && addDays(today, c.leadDays ?? 0) <= visit
    && !(within(c.slotsRange, visit) && !c.slots?.[visit]);
}

// 공항 도착 후 텐진 클리닉까지 1시간 15분, 18시 마감 1시간 전까지는 있어야 하니 가는 편은 이 시각까지 도착해야 한다
export const ARRIVE_BY = '15:45';

// 숙박비(엔): 기본가 × 그날 밤의 요일 배율(금·토·일 밤은 비싸다)
export function stayYen(stay, date) {
  return Math.round((stay?.yen ?? 0) * (stay?.weekend?.[new Date(date).getUTCDay()] ?? 1));
}

function visitTimes(clinic, date, start, end) {
  const slots = clinic.slots?.[date];
  return slots?.filter(slot => hm(slot) >= start && hm(slot) + 60 <= end);
}

// 1박 일정(비행기): 가는 날 클리닉 방문 → 시내 숙박 → 다음 날 귀국편(trip.backBy 이전 출발편만)
function airStay(fares, data, trip, dose, months, rate, domestic, today, stay) {
  const legs = fares?.bySource?.google?.legs;
  if (!legs) return [];
  return Object.keys(legs.out ?? {}).filter(d => d > today).flatMap(date => {
    const outs = legs.out[date].filter(l => l.arr >= l.dep && l.arr <= ARRIVE_BY);
    const backDate = addDays(date, 1);
    const backs = (legs.back[backDate] ?? []).filter(l => hm(l.dep) <= hm(trip.backBy));
    if (!outs.length || !backs.length) return [];
    const open = data.clinics.filter(c => c.dest === trip.dest && clinicOpen(c, date, today, data.skip, fares?.holidays ?? []));
    const b = minBy(backs, l => l.price);
    const search = trip.search?.replaceAll('{out}', date.replaceAll('-', '')).replaceAll('{back}', backDate.replaceAll('-', ''));
    const candidates = outs.flatMap(o => {
      const start = Math.max(600, hm(o.arr) + 75), end = 1080;
      const transport = o.price + b.price;
      const cost = { transport, stay: Math.round(stayYen(stay, date) * rate), misc: localKrw(trip, '후쿠오카', rate) };
      const clinics = rank(open.filter(c => (visitTimes(c, date, start, end)?.length ?? 1) > 0),
        dose, months, rate, cost, domestic).filter(r => r.total != null);
      if (!clinics.length) return [];
      return [{ date, clinics, ...clinics[0], slots: visitTimes(clinics[0].clinic, date, start, end), opt: {
        op: `${o.name} / ${b.name}`, port: '후쿠오카', out: `${o.dep}→${o.arr}`, back: `${b.dep}→${b.arr}`, backDate,
        fare: '편도 2장 합계', seats: null, total: transport, url: search } }];
    });
    return candidates.length ? [minBy(candidates, p => p.total)] : [];
  }).sort((a, b) => a.total - b.total || a.date.localeCompare(b.date));
}

// 한 경로에서 갈 수 있는 날짜별 일정. 총액이 싼 순. stay: 1박 일정의 숙소 {yen, weekend}
export function plans(fares, data, key, dose, months, rate, domestic, today, stay = null) {
  const trip = data.trips[key], holidays = fares?.holidays ?? [];
  if (trip.stay) return airStay(fares, data, trip, dose, months, rate, domestic, today, stay);
  const route = trip.fareRoute ?? key;
  const dates = new Set(Object.values(fares?.bySource ?? {}).filter(s => s.route === route).flatMap(s => Object.keys(s.days ?? {})));
  return [...dates].filter(d => d > today).flatMap(date => {
    const visit = trip.overnight ? addDays(date, 1) : date;
    const open = data.clinics.filter(c => c.dest === trip.dest && (!trip.boarding || c.hakataMorning) &&
      clinicOpen(c, visit, today, data.skip, holidays));
    const search = trip.search?.replaceAll('{out}', date.replaceAll('-', '')).replaceAll('{back}', date.replaceAll('-', ''));
    // 1박 배편의 진료 조건은 낮 귀국편 기준이라 하카타 야간 출항편은 뺀다
    const usable = opt => trip.boarding ? opt.back === trip.boarding.returnDepart : !trip.port || opt.pickup;
    return liveOptions(fares, route, date, rate, trip).filter(usable).map(opt => {
      const pickup = opt.pickup?.match(/(\d\d:\d\d)–(\d\d:\d\d)/);
      const times = c => trip.boarding ? visitTimes(c, visit, hm(trip.boarding.visitAt), hm(trip.boarding.visitBy))
        : pickup ? visitTimes(c, visit, hm(pickup[1]), hm(pickup[2])) : c.slots?.[visit];
      const cost = { transport: opt.total, misc: localKrw(trip, opt.port, rate) };
      const clinics = rank(open.filter(c => (times(c)?.length ?? 1) > 0), dose, months, rate, cost, domestic)
        .filter(r => r.total != null);
      return { date, opt, search, clinics, ...clinics[0], slots: clinics.length ? times(clinics[0].clinic) : undefined };
    }).filter(p => p.clinics.length);
  }).sort((a, b) => a.total - b.total || a.date.localeCompare(b.date))
    .filter((p, i, all) => all.findIndex(other => other.date === p.date) === i);
}

// ---------- 기간 ----------

// 날짜별 일정을 월요일 시작 주로 묶는다. 각 주의 가장 싼 날을 best로
export function weekBuckets(list) {
  const by = new Map();
  for (const p of list) {
    const mon = addDays(p.date, -((new Date(p.date).getUTCDay() + 6) % 7));
    by.set(mon, [...(by.get(mon) ?? []), p]);
  }
  return [...by].map(([mon, plans]) => ({ mon, sun: addDays(mon, 6), plans, best: minBy(plans, p => p.total) }))
    .sort((a, b) => a.mon.localeCompare(b.mon));
}

// 전반적으로 가장 싼 주: 주간 총액의 중간값이 가장 낮은 주. 날짜가 3일 이상 있는 주 가운데 고른다
export function cheapestWeek(list) {
  const weeks = weekBuckets(list).map(w => ({ ...w, median: median(w.plans.map(p => p.total)) }));
  const full = weeks.filter(w => w.plans.length >= 3);
  return weeks.length ? minBy(full.length ? full : weeks, w => w.median) : null;
}

// 달력 색 단계(1~5). 그 방법의 날짜별 총액을 싼 순으로 나눠 1이 가장 싼 날이다
export function level(total, totals) {
  const sorted = [...totals].sort((a, b) => a - b);
  return Math.min(4, Math.floor(sorted.indexOf(total) * 5 / sorted.length)) + 1;
}
