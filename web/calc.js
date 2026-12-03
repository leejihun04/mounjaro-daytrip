// 순수 계산 함수 — 브라우저(app.js)와 테스트(test/calc.test.mjs)가 같이 쓴다.

// 일본 클리닉 약값(엔). 2·3개월 묶음가가 있으면 그걸 쓴다.
export function drugYen(clinic, dose, months) {
  const bundle = (months === 3 ? clinic.price3m : months === 2 ? clinic.price2m : null)?.[dose];
  if (bundle != null) return bundle;
  const unit = clinic.prices?.[dose];
  return unit == null ? null : unit * months;
}

// 일본 총액(원) = (약값 + 초진료 + 배송비) × 환율 + 왕복 교통 + 현지 경비
export function japanTotal(clinic, dose, months, rate, trip) {
  const yen = drugYen(clinic, dose, months);
  if (yen == null) return null;
  // 항목별로 반올림해 더해야 화면의 계산 내역 합과 정확히 맞는다
  return [yen, clinic.consult ?? 0, clinic.shipping ?? 0].reduce((s, y) => s + Math.round(y * rate), 0) + trip.transport + trip.misc;
}

// 국내 약값·진료비(원). dn: fares.json의 domestic (닥터나우 자동 수집)
// {drug|consult: {min|avg: [4, 8, 12펜] 부산 최저·평균}, byDose: {용량: 4펜 전국 최저가}}
// 2.5mg은 부산 최저가, 다른 용량은 전국 최저가 × 개월. 진료비는 용량과 무관하니 부산 최저가. 못 받아 온 값이 있으면 null
export function domesticCost(dn, dose, months) {
  if (!dn) return null;
  const i = months - 1, busan = dose === '2.5';
  const drug = busan ? dn.drug?.min?.[i] : dn.byDose?.[dose] * months;
  const consult = dn.consult?.min?.[i];
  if (!Number.isFinite(drug) || !Number.isFinite(consult)) return null;
  return { drug, consult, ...(busan ? { drugAvg: dn.drug.avg[i], consultAvg: dn.consult.avg[i] } : {}) };
}

// 국내 총액(원). cashbackPct: 동백전+페이스사인 같은 적립률(%)
export function domesticTotal(cost, cashbackPct = 0) {
  return Math.round((cost.drug + cost.consult) * (1 - cashbackPct / 100));
}

// prices.json의 클리닉(이름·링크·메모)에 fares.json의 수집값(가격·휴진·예약 달력)을 합친다. 수집값이 없는 클리닉은 가격이 없어 화면에 나오지 않는다
export const mergeClinics = (data, fares) => data.clinics.map(c => ({ ...fares?.clinics?.[c.id], ...c }));

// 경로의 현지 교통·식비 항목. port가 붙은 항목은 그 항구로 갈 때만 든다
export const localItems = (trip, port) => (trip.local ?? []).filter(x => !x.port || x.port === port);
export const localKrw = (trip, port, rate) => localItems(trip, port).reduce((s, x) => s + Math.round(x.yen * rate), 0);

// fares.json에서 그 날짜·경로의 교통편을 원화 총액 싼 순으로. 엔화 부가요금은 환율로 환산
export function liveOptions(fares, route, date, rate) {
  return Object.values(fares?.bySource ?? {})
    .filter(s => s.route === route)
    .flatMap(s => s.days?.[date] ?? [])
    .map(o => ({ ...o, total: Math.round(o.krw + o.yen * rate) }))
    .sort((a, b) => a.total - b.total);
}

export const addDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);
const within = (range, date) => !!range && date >= range[0] && date <= range[1];

// 그 날짜에 실제로 약을 받을 수 있는 클리닉인지: 정기 휴진·공휴일, 연말연시, 사전 진료 기한, 예약 달력에 자리가 있는지.
// slotsRange(달력을 읽은 기간) 안에서는 slots(예약 가능한 날짜)에 있는 날만 되고, 밖의 날은 다른 조건으로만 판단한다
export function clinicOpen(c, visit, today, skip, holidays = []) {
  return !c.closedDays?.includes(new Date(visit).getUTCDay()) && !(c.closedHolidays && holidays.includes(visit))
    && !within(skip, visit) && !within(c.skip, visit) && addDays(today, c.leadDays ?? 0) <= visit
    && !(within(c.slotsRange, visit) && !c.slots?.[visit]);
}

// 한 경로에서 갈 수 있는 날짜별 최저 일정. 총액이 싼 순
export function plans(fares, data, key, dose, months, rate, domestic, today) {
  const trip = data.trips[key];
  const dates = new Set(Object.values(fares?.bySource ?? {}).filter(s => s.route === key).flatMap(s => Object.keys(s.days ?? {})));
  const holidays = fares?.holidays ?? [];
  return [...dates].filter(d => d > today).flatMap(date => {
    const visit = trip.overnight ? addDays(date, 1) : date;
    const open = data.clinics.filter(c => c.dest === trip.dest && clinicOpen(c, visit, today, data.skip, holidays));
    return liveOptions(fares, key, date, rate).map(opt => {
      const cost = { transport: opt.total, misc: localKrw(trip, opt.port, rate) };
      const clinics = rank(open, dose, months, rate, cost, domestic).filter(r => r.total != null);
      return { date, opt, clinics, ...clinics[0] };
    }).filter(p => p.clinics.length).sort((a, b) => a.total - b.total).slice(0, 1);
  }).sort((a, b) => a.total - b.total || a.date.localeCompare(b.date));
}

// 가격 있는 클리닉은 싼 순, 가격 없는 클리닉은 뒤로
export function rank(clinics, dose, months, rate, trip, domestic) {
  return clinics
    .map(c => {
      const total = japanTotal(c, dose, months, rate, trip);
      return { clinic: c, total, saving: total == null ? null : domestic - total };
    })
    .sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
}
