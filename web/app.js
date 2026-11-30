import { domesticTotal, rank } from './calc.js';

const $ = id => document.getElementById(id);
const won = n => `${Math.round(n).toLocaleString('ko-KR')}원`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const diff = s => `<span class="${s > 0 ? 'good' : 'bad'}">${s > 0 ? `${won(s)} 절약` : `${won(-s)} 손해`}</span>`;

const data = await (await fetch('data/prices.json')).json();
let rate = data.fallbackRate, rateDate = `${data.fallbackRateDate} 기준 고정값`;
const firstTrip = Object.keys(data.trips)[0];

$('dose').innerHTML = data.doses.map(d => `<option value="${d}">${d}mg</option>`).join('');
$('origin').innerHTML = Object.entries(data.trips).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('');
$('sources').innerHTML = data.sources.map(s => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a></li>`).join('');
$('transport').value = data.trips[firstTrip].transport;
$('misc').value = data.misc;
$('domestic').value = data.domestic['2.5'];

const pickRoute = key => { $('origin').value = key; $('transport').value = data.trips[key].transport; render(); };
$('dose').onchange = () => { $('domestic').value = data.domestic[$('dose').value]; render(); };
$('origin').onchange = () => pickRoute($('origin').value);
$('routes').onclick = $('routes').onkeydown = e => {
  const tr = e.target.closest('tr[data-key]');
  if (tr && (e.type === 'click' || e.key === 'Enter')) pickRoute(tr.dataset.key);
};
$('form').oninput = render;

function render() {
  const dose = $('dose').value, months = +$('months').value, sel = $('origin').value;
  const misc = +$('misc').value || 0;
  const domestic = domesticTotal(+$('domestic').value || 0, months, $('cashback').checked ? 25 : 0);
  // 선택한 경로는 입력한 교통비, 나머지는 기본값으로 비교
  const tripOf = key => ({ transport: key === sel ? +$('transport').value || 0 : data.trips[key].transport, misc });
  const rowsOf = key => rank(data.clinics.filter(c => c.dest === data.trips[key].dest), dose, months, rate, tripOf(key), domestic);

  $('rate').textContent = `환율 1엔 = ${rate.toFixed(2)}원 (${rateDate}) · 가격 자료 ${data.updatedAt} 기준`;
  $('tripNote').innerHTML = `${esc(data.trips[sel].note)}<br>${esc(data.dests[data.trips[sel].dest])}`;

  $('routes').innerHTML = `
    <tr><th>국내 약국 (${months * 4}펜)</th><td></td><td><strong>${won(domestic)}</strong></td><td></td></tr>
    ${Object.entries(data.trips).map(([key, t]) => {
      const best = rowsOf(key)[0];
      return `<tr data-key="${key}" class="${key === sel ? 'sel' : ''}" tabindex="0">
        <th>${esc(t.label)}</th>
        <td class="muted">교통 ${won(tripOf(key).transport)}</td>
        <td><strong>${best?.total != null ? won(best.total) : '가격 없음'}</strong></td>
        <td>${best?.total != null ? diff(best.saving) : ''}</td></tr>`;
    }).join('')}`;

  $('list').innerHTML = rowsOf(sel).map(({ clinic: c, total, saving }) => `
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
    </article>`).join('');
}

render();

// 실시간 환율(ECB 기준, 영업일 갱신). 실패하면 고정값 유지.
try {
  const r = await (await fetch('https://api.frankfurter.dev/v1/latest?from=JPY&to=KRW')).json();
  if (r.rates?.KRW > 0) { rate = r.rates.KRW; rateDate = `${r.date} ECB`; render(); }
} catch { /* 고정 환율로 계속 */ }
