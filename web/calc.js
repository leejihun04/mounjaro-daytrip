// 순수 계산 함수 — 브라우저(app.js)와 테스트(test/calc.test.mjs)가 같이 쓴다.

// 일본 클리닉 약값(엔). 3개월 묶음가가 있으면 그걸 쓴다.
export function drugYen(clinic, dose, months) {
  const bundle = clinic.price3m?.[dose];
  if (months === 3 && bundle != null) return bundle;
  const unit = clinic.prices[dose];
  return unit == null ? null : unit * months;
}

// 일본 총액(원) = (약값 + 초진료 + 배송비) × 환율 + 왕복 교통 + 현지 경비
export function japanTotal(clinic, dose, months, rate, trip) {
  const yen = drugYen(clinic, dose, months);
  if (yen == null) return null;
  return Math.round((yen + (clinic.consult ?? 0) + (clinic.shipping ?? 0)) * rate + trip.transport + trip.misc);
}

// 국내 총액(원). cashbackPct: 동백전+페이스사인 같은 적립률(%)
export function domesticTotal(pricePerMonth, months, cashbackPct = 0) {
  return Math.round(pricePerMonth * months * (1 - cashbackPct / 100));
}

// fares.json에서 그 날짜·경로의 교통편을 원화 총액 싼 순으로. 엔화 부가요금은 환율로 환산
export function liveOptions(fares, route, date, rate) {
  return Object.values(fares?.bySource ?? {})
    .filter(s => s.route === route)
    .flatMap(s => s.days?.[date] ?? [])
    .map(o => ({ ...o, total: Math.round(o.krw + o.yen * rate) }))
    .sort((a, b) => a.total - b.total);
}

// 수집된 날짜 목록 (정렬)
export function fareDates(fares) {
  return [...new Set(Object.values(fares?.bySource ?? {}).flatMap(s => Object.keys(s.days ?? {})))].sort();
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
