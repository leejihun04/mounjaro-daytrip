import { drugYen, domesticCost, domesticTotal, localItems, plans, addDays } from './calc.js';

const $ = id => document.getElementById(id);
const won = n => `${Math.round(n).toLocaleString('ko-KR')}원`;
const yen = n => `¥${n.toLocaleString()}`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dayLabel = d => `${+d.slice(5, 7)}/${+d.slice(8)}(${'일월화수목금토'[new Date(d).getUTCDay()]})`;
const link = (url, text, cls = '') => `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const diff = s => `<span class="${s > 0 ? 'good' : 'bad'}">${won(Math.abs(s))} ${s > 0 ? '싸요' : '비싸요'}</span>`;

const load = url => fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
const [data, fares] = await Promise.all([load('data/prices.json'), load('data/fares.json')]);
if (!data || !fares) {
  $('answer').innerHTML = '<p>가격 자료를 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.</p>';
  throw new Error('data load failed');
}
let rate = data.fallbackRate, rateDate = data.fallbackRateDate;
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const picked = {}; // 경로별로 직접 고른 날짜. 없으면 가장 싼 날

$('dose').innerHTML = data.doses.map(d => `<option value="${d}">${d}mg</option>`).join('');
$('sources').innerHTML = data.sources.map(s => `<li>${link(s.url, s.label)}</li>`).join('');
$('form').onchange = render;
$('cards').onchange = e => {
  const key = e.target.dataset.route;
  picked[key] = e.target.value;
  render();
  document.querySelector(`select[data-route="${key}"]`).focus(); // 다시 그려도 키보드 위치 유지
};

function render() {
  const dose = $('dose').value, months = +$('months').value;
  const cost = domesticCost(data.domestic[dose], fares.domestic, dose, months);
  const domestic = domesticTotal(cost, $('cashback').checked ? 25 : 0);
  const routes = Object.entries(data.trips).map(([key, trip]) => {
    const list = plans(fares, data, key, dose, months, rate, domestic, today);
    return { key, trip, list, plan: list.find(p => p.date === picked[key]) ?? list[0] };
  });
  // 당일치기 먼저, 그 안에서 싼 순. 갈 수 있는 날이 없는 방법은 맨 뒤
  const order = r => (r.plan ? (r.trip.overnight ? 1e9 : 0) + r.list[0].total : Infinity);
  routes.sort((a, b) => (order(a) < order(b) ? -1 : 1));

  const top = routes[0].list[0];
  $('answer').innerHTML = `<p class="kr">${cost.auto ? '부산 최저가 약국' : '국내 예상가'} <b>${won(domestic)}</b></p>` + (top
    ? `<p class="big">${top.saving > 0
        ? `${dayLabel(top.date)} ${esc(routes[0].trip.label)} 다녀오면<br><strong class="good">${won(top.saving)} 싸요</strong>`
        : `<strong>국내에서 사는 게 더 싸요</strong><br>일본은 가장 싼 날도 ${won(-top.saving)} 더 듭니다`}</p>`
    : '<p class="big">지금 다녀올 수 있는 일정이 없습니다</p>');

  const open = new Set([...document.querySelectorAll('#cards details[open]')].map(d => d.id));
  $('cards').innerHTML = routes.map(r => card(r, { dose, months, cost, domestic })).join('');
  open.forEach(id => { if ($(id)) $(id).open = true; });

  $('rate').textContent = `환율 1엔 = ${rate.toFixed(2)}원(${rateDate}) · 클리닉 가격 ${data.updatedAt} · 교통편·국내가 ${fares.updatedAt.slice(0, 16).replace('T', ' ')} 수집`;
}

function card({ key, trip, list, plan }, ctx) {
  const head = `<h2>${esc(trip.label)} <small>${esc(trip.tag)}</small></h2>`;
  if (!plan) return `<article class="card empty">${head}<p>앞으로 45일 안에 약을 받아 올 수 있는 날이 없습니다.</p></article>`;
  const { opt, clinic: c, date } = plan;
  const visit = trip.overnight ? addDays(date, 1) : date;
  const at = opt.pickup?.match(/\d\d:\d\d–.*?\d\d:\d\d/)?.[0];
  const leg = s => esc(s.replace('→', ' 출발 → ') + (s.includes('→') ? ' 도착' : ''));
  return `<article class="card">
    ${head}
    <p class="price"><strong>${won(plan.total)}</strong> ${diff(plan.saving)}</p>
    <label class="when">출발일
      <select data-route="${key}">${list.map((p, i) =>
        `<option value="${p.date}"${p === plan ? ' selected' : ''}>${dayLabel(p.date)} · ${won(p.total)}${i ? '' : ' · 가장 쌈'}</option>`).join('')}</select>
    </label>
    <ol>
      ${c.leadDays ? `<li><b>${dayLabel(addDays(date, -c.leadDays))}까지</b> ${esc(c.name)} 진료 예약</li>` : ''}
      <li>${leg(opt.out)}${opt.port === '하카타' ? '' : ` <span class="muted">${esc(opt.port)}</span>`}</li>
      ${opt.port === '히타카츠' ? '<li><b>렌터카로 편도 약 1시간 30분</b> 이동 (국제운전면허 필요)</li>' : ''}
      <li><b>${at ? `${esc(at)} 사이` : dayLabel(visit)}</b> ${c.leadDays ? '미쓰시마 야마토 영업소' : esc(c.name)}에서 수령</li>
      <li>${leg(opt.back)}</li>
    </ol>
    <p class="actions">${link(c.url, '1. 클리닉 예약', 'btn')} ${link(opt.url, '2. 표 예약', 'btn')}
      ${trip.search ? link(trip.search.replaceAll('{d}', date.replaceAll('-', '')), '네이버에서 왕복가 비교') : ''}</p>
    <p class="caution">${esc(trip.caution)}</p>
    <details id="bd-${key}"><summary>계산 내역</summary>${breakdown(trip, plan, ctx)}</details>
    ${plan.clinics.length > 1 ? `<details id="cl-${key}"><summary>다른 클리닉 ${plan.clinics.length - 1}곳</summary><ul class="clinics">${
      plan.clinics.slice(1).map(r => `<li>${link(r.clinic.url, r.clinic.name)} <b>${won(r.total)}</b><small>${esc(r.clinic.note)}</small></li>`).join('')}</ul></details>` : ''}
  </article>`;
}

function breakdown(trip, { opt, clinic: c, total }, { dose, months, cost, domestic }) {
  const row = (name, note, amount) => `<tr><th scope="row">${esc(name)}${note ? `<small>${esc(note)}</small>` : ''}</th><td>${amount}</td></tr>`;
  const yrow = (name, note, y) => (y ? row(name, [yen(y), note].filter(Boolean).join(' · '), won(y * rate)) : '');
  const sum = (name, n) => `<tr class="sum"><th scope="row">${name}</th><td>${won(n)}</td></tr>`;
  const pens = months * 4, off = cost.drug + cost.consult - domestic;
  return `<table><caption>일본</caption>
    ${yrow(`약값 ${dose}mg ${pens}펜`, c.name, drugYen(c, dose, months))}
    ${yrow('진료·사무 수수료', '', c.consult)}
    ${yrow('약 배송비', '', c.shipping)}
    ${row('왕복 교통', [opt.op, opt.fare, opt.seats != null && `잔여 ${opt.seats}석`].filter(Boolean).join(' · '), won(opt.total))}
    ${localItems(trip, opt.port).map(x => yrow(x.item, x.estimate ? '추정' : '', x.yen)).join('')}
    ${sum('합계', total)}</table>
  <table><caption>국내</caption>
    ${row(`약값 ${dose}mg ${pens}펜`, cost.auto ? `닥터나우 부산 최저가 · 평균 ${won(cost.drugAvg)}` : '참고값', won(cost.drug))}
    ${row('진료비', cost.auto ? `부산 최저 · 평균 ${won(cost.consultAvg)}` : '부산 최저', won(cost.consult))}
    ${off ? row('25% 적립', '', `−${won(off)}`) : ''}
    ${sum('합계', domestic)}</table>`;
}

render();

// 실시간 환율(ECB, 영업일 갱신). 실패하면 고정값 유지
const fx = await load('https://api.frankfurter.dev/v1/latest?from=JPY&to=KRW');
if (fx?.rates?.KRW > 0) { rate = fx.rates.KRW; rateDate = fx.date; render(); }
