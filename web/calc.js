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

// 가격 있는 클리닉은 싼 순, 가격 없는 클리닉은 뒤로
export function rank(clinics, dose, months, rate, trip, domestic) {
  return clinics
    .map(c => {
      const total = japanTotal(c, dose, months, rate, trip);
      return { clinic: c, total, saving: total == null ? null : domestic - total };
    })
    .sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
}
