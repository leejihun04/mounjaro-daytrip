import { domesticTotal, rank, liveOptions, fareDates } from './calc.js';

const $ = id => document.getElementById(id);
const won = n => `${Math.round(n).toLocaleString('ko-KR')}원`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const diff = s => `<span class="${s > 0 ? 'good' : 'bad'}">${s > 0 ? `${won(s)} 절약` : `${won(-s)} 손해`}</span>`;
const dayLabel = d => `${+d.slice(5, 7)}/${+d.slice(8)}(${'일월화수목금토'[new Date(d + 'T00:00:00+09:00').getDay()]})`;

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
$('date').innerHTML = `<option value="">날짜 미정 (참고 교통비)</option>` +
  dates.map(d => `<option value="${d}">${dayLabel(d)}</option>`).join('');
$('date').value = dates[0] ?? '';
$('sources').innerHTML = data.sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a></li>`).join('');
$('misc').value = data.misc;
$('domestic').value = data.domestic['2.5'];

// 경로·날짜의 교통비: 실시간 최저가 → 없으면 (실시간 경로는 null=편 없음 / 아니면 참고값)
function transportOf(key) {
  const date = $('date').value;
  const best = date ? liveOptions(fares, key, date, rate)[0] : null;
  if (best) return { amount: best.total, live: best };
  if (date && liveRoutes.has(key)) return { amount: null };
  return { amount: data.trips[key].transport };
}
const resetTransport = () => { $('transport').value = transportOf($('origin').value).amount ?? ''; };

const pickRoute = key => { $('origin').value = key; resetTransport(); render(); };
$('dose').onchange = () => { $('domestic').value = data.domestic[$('dose').value]; render(); };
$('origin').onchange = () => pickRoute($('origin').value);
$('date').onchange = () => { resetTransport(); render(); };
$('routes').onclick = $('routes').onkeydown = e => {
  const tr = e.target.closest('tr[data-key]');
  if (tr && (e.type === 'click' || e.key === 'Enter')) pickRoute(tr.dataset.key);
};
$('form').oninput = e => { if (!['date', 'origin', 'dose'].includes(e.target.id)) render(); };

function render() {
  const dose = $('dose').value, months = +$('months').value, sel = $('origin').value, date = $('date').value;
  const misc = +$('misc').value || 0;
  const domestic = domesticTotal(+$('domestic').value || 0, months, $('cashback').checked ? 25 : 0);
  const tripOf = key => {
    const t = key === sel && $('transport').value !== '' ? +$('transport').value : transportOf(key).amount;
    return t == null ? null : { transport: t, misc };
  };
  const rowsOf = key => {
    const trip = tripOf(key);
    return trip ? rank(data.clinics.filter(c => c.dest === data.trips[key].dest), dose, months, rate, trip, domestic) : [];
  };

  $('rate').textContent = `환율 1엔 = ${rate.toFixed(2)}원 (${rateDate}) · 클리닉 가격 ${data.updatedAt} 기준` +
    (fares ? ` · 교통편 ${fares.updatedAt.replace('T', ' ')} 수집` : '');

  const live = date ? liveOptions(fares, sel, date, rate) : [];
  $('tripNote').innerHTML = [
    esc(data.trips[sel].note),
    esc(data.dests[data.trips[sel].dest]),
    ...(date && data.trips[sel].search
      ? [`<a href="${esc(data.trips[sel].search.replaceAll('{d}', date.replaceAll('-', '')))}" target="_blank" rel="noopener">네이버 항공권에서 ${dayLabel(date)} 당일 왕복 보기</a>`] : []),
    ...live.map(o => `<b>${esc(o.op)}</b> · ${esc(o.port)} · 가는 편 ${esc(o.out)} / 오는 편 ${esc(o.back)}` +
      (o.stayH != null ? ` · 현지 ${o.stayH}시간` : '') + (o.seats != null ? ` · 잔여 ${o.seats}석` : '') +
      ` · ${esc(o.fare)} · <b>${won(o.total)}</b>` + (o.yen ? ` (¥${o.yen.toLocaleString()} 현지 납부 포함)` : '') +
      ` · <a href="${esc(o.url)}" target="_blank" rel="noopener">예약</a>` +
      (o.port === '히타카츠' && data.trips[sel].dest === 'tsushima' ? ' · ⚠️ 히타카츠↔미쓰시마 영업소 차로 약 1시간 30분' : '')),
  ].join('<br>');

  $('routes').innerHTML = `
    <tr><th>국내 약국 (${months * 4}펜)</th><td></td><td><strong>${won(domestic)}</strong></td><td></td></tr>
    ${tripKeys.map(key => {
      const t = transportOf(key), trip = tripOf(key), best = rowsOf(key)[0];
      const tag = t.live ? `${esc(t.live.op)}` : t.amount == null ? '' : '참고값';
      return `<tr data-key="${key}" class="${key === sel ? 'sel' : ''}" tabindex="0">
        <th>${esc(data.trips[key].label)}</th>
        <td class="muted">${trip ? `교통 ${won(trip.transport)}<br><small>${tag}</small>` : '예약 가능 편 없음'}</td>
        <td><strong>${best?.total != null ? won(best.total) : trip ? '가격 없음' : '-'}</strong></td>
        <td>${best?.total != null ? diff(best.saving) : ''}</td></tr>`;
    }).join('')}`;

  const rows = rowsOf(sel);
  $('list').innerHTML = rows.length ? rows.map(({ clinic: c, total, saving }) => `
    <article class="card${total == null ? ' dim' : ''}">
      <div class="row">
        <a class="name" href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.name)}</a>
        <span class="area">${esc(c.area)}</span>
      </div>
      <div class="row">
        ${total == null
          ? `<span class="muted">${dose}mg ${months}개월분 가격 미공개 · 문의 필요</span>`
          : `<strong class="total">${won(total)}</strong> ${diff(saving)}`}
      </div>
      <p class="muted small">
        4펜 ${c.prices[dose] != null ? `¥${c.prices[dose].toLocaleString()}` : '-'}
        ${c.price3m?.[dose] != null ? ` · 12펜 묶음 ¥${c.price3m[dose].toLocaleString()}` : ''}
        · 초진료 ${c.consult == null ? '미확인' : `¥${c.consult.toLocaleString()}`}
        ${c.shipping ? ` · 배송 ¥${c.shipping.toLocaleString()}` : ''}
      </p>
      <p class="note">${esc(c.note)}</p>
    </article>`).join('')
    : `<p class="panel muted">${date ? dayLabel(date) : ''} 이 경로는 예약 가능한 편이 없습니다. 다른 날짜나 경로를 골라 보세요.</p>`;
}

resetTransport();
render();

// 실시간 환율(ECB 기준, 영업일 갱신). 실패하면 고정값 유지.
try {
  const r = await (await fetch('https://api.frankfurter.dev/v1/latest?from=JPY&to=KRW')).json();
  if (r.rates?.KRW > 0) {
    rate = r.rates.KRW; rateDate = `${r.date} ECB`;
    resetTransport(); render();
  }
} catch { /* 고정 환율로 계속 */ }
