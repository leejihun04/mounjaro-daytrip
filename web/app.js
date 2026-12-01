import { drugYen, domesticCost, domesticTotal, localKrw, rank, liveOptions, fareDates } from './calc.js';

const $ = id => document.getElementById(id);
const won = n => `${Math.round(n).toLocaleString('ko-KR')}원`;
const yen = n => `¥${n.toLocaleString()}`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const diff = s => `<span class="${s > 0 ? 'good' : 'bad'}">${s > 0 ? `${won(s)} 절약` : `${won(-s)} 손해`}</span>`;
const dayLabel = d => `${+d.slice(5, 7)}/${+d.slice(8)}(${'일월화수목금토'[new Date(d + 'T00:00:00+09:00').getDay()]})`;
const link = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;

const data = await (await fetch('data/prices.json')).json();
// 운임 수집 결과가 없으면(첫 배포 전 등) 참고 교통비로만 계산
const fares = await fetch('data/fares.json').then(r => (r.ok ? r.json() : null)).catch(() => null);
let rate = data.fallbackRate, rateDate = `${data.fallbackRateDate} 기준 고정값`;
const tripKeys = Object.keys(data.trips);
const dates = fareDates(fares);
// 실시간 수집 출처가 있는 경로: 그날 편이 없으면 '예약 가능 편 없음'
const liveRoutes = new Set(Object.values(fares?.bySource ?? {}).map(s => s.route));

$('dose').innerHTML = data.doses.map(d => `<option value="${d}">${d}mg</option>`).join('');
$('origin').innerHTML = tripKeys.map(k => `<option value="${k}">${data.trips[k].label}</option>`).join('');
// 선택한 경로로 실제 수령이 가능한 날짜만 고를 수 있게 한다. 실시간 자료가 없는 경로는 참고값(날짜 미정)
function fillDates() {
  const key = $('origin').value, prev = $('date').value;
  const ok = liveRoutes.has(key) ? dates.filter(d => liveOptions(fares, key, d, rate).length) : [];
  $('date').innerHTML = ok.length
    ? ok.map(d => `<option value="${d}">${dayLabel(d)} · 교통 ${won(liveOptions(fares, key, d, rate)[0].total)}</option>`).join('')
    : `<option value="">${liveRoutes.has(key) ? '수령 가능한 날짜 없음' : '날짜 미정 (참고 교통비)'}</option>`;
  $('date').value = ok.includes(prev) ? prev : (ok[0] ?? '');
}
// 첫 화면: 가능한 날짜가 있는 첫 경로
$('origin').value = tripKeys.find(k => dates.some(d => liveOptions(fares, k, d, rate).length)) ?? tripKeys[0];
fillDates();
$('sources').innerHTML = data.sources.map(s => `<li>${link(s.url, s.label)}</li>`).join('');

// 경로·날짜의 왕복 교통: 실시간 최저가 → 없으면 (실시간 경로는 null=편 없음 / 아니면 참고값)
function transportOf(key, date) {
  const best = date ? liveOptions(fares, key, date, rate)[0] : null;
  if (best) return { amount: best.total, live: best };
  if (date && liveRoutes.has(key)) return { amount: null };
  return { amount: data.trips[key].transport };
}

$('routes').onclick = $('routes').onkeydown = e => {
  const tr = e.target.closest('tr[data-key]');
  if (tr && (e.type === 'click' || e.key === 'Enter')) { $('origin').value = tr.dataset.key; fillDates(); render(); }
};
$('origin').onchange = () => { fillDates(); render(); };
$('form').oninput = e => { if (e.target.id !== 'origin') render(); };

function render() {
  const dose = $('dose').value, months = +$('months').value, sel = $('origin').value, date = $('date').value;
  const cashback = $('cashback').checked ? 25 : 0;
  const dCost = domesticCost(data.domestic[dose], fares?.domestic, dose, months);
  const domestic = domesticTotal(dCost, cashback);
  const tripOf = key => {
    const t = transportOf(key, date);
    return t.amount == null ? null : { transport: t.amount, misc: localKrw(data.trips[key], rate), live: t.live };
  };
  const rowsOf = key => {
    const trip = tripOf(key);
    return trip ? rank(data.clinics.filter(c => c.dest === data.trips[key].dest), dose, months, rate, trip, domestic) : [];
  };

  $('rate').textContent = `환율 1엔 = ${rate.toFixed(2)}원 (${rateDate}) · 클리닉 가격 ${data.updatedAt} 기준` +
    (fares ? ` · 교통편·국내가 ${fares.updatedAt.replace('T', ' ')} 수집` : '');

  const trip = data.trips[sel];
  $('tripNote').innerHTML = [
    esc(trip.note), esc(data.dests[trip.dest]),
    ...(date && trip.search ? [link(trip.search.replaceAll('{d}', date.replaceAll('-', '')), `네이버 항공권에서 ${dayLabel(date)} 당일 왕복 보기`)] : []),
  ].join('<br>');

  $('routes').innerHTML = `
    <tr><th>국내 약국 (${months * 4}펜)</th><td></td><td><strong>${won(domestic)}</strong></td><td></td></tr>
    ${tripKeys.map(key => {
      const t = tripOf(key), best = rowsOf(key)[0];
      return `<tr data-key="${key}" class="${key === sel ? 'sel' : ''}" tabindex="0">
        <th>${esc(data.trips[key].label)}</th>
        <td class="muted">${t ? `교통 ${won(t.transport)}<br><small>${t.live ? esc(t.live.op) + (t.live.pickup ? `<br>수령 ${esc(t.live.pickup.replace(/^.* (?=\d)/, ''))}` : '') : '참고값'}</small>` : '예약 가능 편 없음'}</td>
        <td><strong>${best?.total != null ? won(best.total) : t ? '가격 없음' : '-'}</strong></td>
        <td>${best?.total != null ? diff(best.saving) : ''}</td></tr>`;
    }).join('')}`;

  const rows = rowsOf(sel), t = tripOf(sel), best = rows.find(r => r.total != null);
  $('breakdown').innerHTML = breakdown({ dose, months, cashback, dCost, domestic, trip, t, best, date });

  $('list').innerHTML = rows.length ? rows.map(({ clinic: c, total, saving }) => `
    <article class="card${total == null ? ' dim' : ''}">
      <div class="row">
        ${link(c.url, c.name).replace('<a ', '<a class="name" ')}
        <span class="area">${esc(c.area)}</span>
      </div>
      <div class="row">
        ${total == null
          ? `<span class="muted">${dose}mg ${months}개월분 가격 미공개 · 문의 필요</span>`
          : `<strong class="total">${won(total)}</strong> ${diff(saving)}`}
      </div>
      <p class="muted small">
        4펜 ${c.prices[dose] != null ? yen(c.prices[dose]) : '-'}
        ${c.price3m?.[dose] != null ? ` · 12펜 묶음 ${yen(c.price3m[dose])}` : ''}
        · 초진료 ${c.consult == null ? '미확인' : yen(c.consult)}
        ${c.shipping ? ` · 배송 ${yen(c.shipping)}` : ''}
      </p>
      <p class="note">${esc(c.note)}</p>
    </article>`).join('')
    : `<p class="panel muted">${date ? dayLabel(date) : ''} 이 경로는 예약 가능한 편이 없습니다. 다른 날짜나 경로를 골라 보세요.</p>`;
}

// 선택한 경로의 최저가 클리닉 기준으로 일본 총액·국내 총액을 항목별로 풀어 보여 준다
function breakdown({ dose, months, cashback, dCost, domestic, trip, t, best, date }) {
  const pens = months * 4;
  const row = (name, note, amount) => `<tr><th>${name}${note ? `<small>${note}</small>` : ''}</th><td>${amount}</td></tr>`;
  const dn = fares?.domestic;
  const kr = `<table class="bd"><caption>국내 (부산 약국)</caption>
    ${row(`약값 ${dose}mg ${pens}펜`, dCost.auto
      ? `닥터나우 부산 최저가 (${dn.date}) · 부산 평균 ${won(dCost.drugAvg)}`
      : `참고값 4펜 ${won(data.domestic[dose])} × ${months}개월 · 닥터나우는 2.5mg 가격만 공개`, won(dCost.drug))}
    ${row('진료비', dn ? `닥터나우 부산 최저 · 부산 평균 ${won(dn.consult.avg[months - 1])}` : '자료 없음', won(dCost.consult))}
    ${cashback ? row('동백전+페이스사인 적립', '-25%', `-${won(dCost.drug + dCost.consult - domestic)}`) : ''}
    <tr class="sum"><th>국내 합계</th><td>${won(domestic)}</td></tr></table>`;
  if (!t || !best) return kr + `<p class="muted">${date ? dayLabel(date) : ''} 이 경로는 계산할 수 있는 클리닉·교통편이 없습니다.</p>`;
  const c = best.clinic, dy = drugYen(c, dose, months);
  const bundle = months === 3 && c.price3m?.[dose] != null;
  const yrow = (name, note, y) => row(name, note, y ? `${yen(y)} = ${won(y * rate)}` : '0원');
  const lv = t.live;
  const jp = `<table class="bd"><caption>일본 (${esc(trip.label)} · ${esc(c.name)})</caption>
    ${yrow(`약값 ${dose}mg ${pens}펜`, bundle ? '12펜 묶음가' : `4펜 ${yen(c.prices[dose])} × ${months}개월`, dy)}
    ${yrow('초진료', c.consult == null ? '미확인 (0으로 계산)' : '', c.consult ?? 0)}
    ${c.shipping ? yrow('배송비', '대마도 영업소 냉장 배송', c.shipping) : ''}
    ${row('왕복 교통', lv
      ? `${esc(lv.op)} · ${esc(lv.port)} · 가는 편 ${esc(lv.out)} / 오는 편 ${esc(lv.back)}` +
        (lv.stayH != null ? ` · 현지 ${lv.stayH}시간` : '') + (lv.pickup ? ` · <b>수령 가능 ${esc(lv.pickup)}</b>` : '') + (lv.seats != null ? ` · 잔여 ${lv.seats}석` : '') +
        ` · ${esc(lv.fare)}` + (lv.yen ? ` · 현지 납부 ${yen(lv.yen)} 포함` : '') + ` · ${link(lv.url, '예약')}` +
        (lv.port === '히타카츠' && trip.dest === 'tsushima' ? ' · ⚠️ 히타카츠↔미쓰시마 영업소 차로 약 1시간 30분' : '')
      : '날짜 미정: 참고값', won(t.transport))}
    ${(trip.local ?? []).map(x => yrow(x.item, x.estimate ? '추정 (공식 요금 미확인)' : '', x.yen)).join('')}
    <tr class="sum"><th>일본 합계</th><td>${won(best.total)}</td></tr></table>`;
  return kr + jp + `<p><b>차액: ${diff(best.saving)}</b> <span class="muted">(국내 ${won(domestic)} − 일본 ${won(best.total)})</span></p>`;
}

render();

// 실시간 환율(ECB 기준, 영업일 갱신). 실패하면 고정값 유지.
try {
  const r = await (await fetch('https://api.frankfurter.dev/v1/latest?from=JPY&to=KRW')).json();
  if (r.rates?.KRW > 0) { rate = r.rates.KRW; rateDate = `${r.date} ECB`; fillDates(); render(); }
} catch { /* 고정 환율로 계속 */ }
