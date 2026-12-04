import { addDays, cheapestWeek, dayLabel, drugYen, domesticCost, level, localItems, mergeClinics, plans, stayYen, weekBuckets } from './calc.js';

const $ = id => document.getElementById(id);
const won = n => `${Math.round(n).toLocaleString('ko-KR')}원`;
const yen = n => `¥${n.toLocaleString('ko-KR')}`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const link = (url, label, cls = '') => /^https:\/\//.test(url ?? '')
  ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>` : '';
const diff = s => s == null ? '' : s === 0 ? '<span>국내와 같음</span>'
  : `<span class="${s > 0 ? 'good' : 'bad'}">${won(Math.abs(s))} ${s > 0 ? '절약' : '추가'}</span>`;
const stamp = t => t?.slice(5, 16).replace('T', ' ') ?? '기록 없음';

const load = url => fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
const [prices, fares] = await Promise.all([load('data/prices.json'), load('data/fares.json')]);
if (!prices || !fares) {
  $('answer').textContent = '가격 자료를 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.';
  throw new Error('data load failed');
}

const hotel = prices.trips['busan-air-hotel'];
const { 'busan-ferry-tsu': tsushima, ...trips } = prices.trips;
const islandRoutes = prices.tsushimaFerries.flatMap(ferry => Object.entries({ hitakatsu: '히타카츠', izuhara: '이즈하라' })
  .map(([portId, port]) => [`${ferry.source}-${portId}`, { ...tsushima, ...ferry, port, fareRoute: 'busan-ferry-tsu',
    label: `${port} · ${ferry.label}`, short: `${port} · ${ferry.label}` }]));
const data = { ...prices, clinics: mergeClinics(prices, fares),
  domesticBoards: prices.domesticBoards.map(b => ({ ...b, ...fares.boards?.[b.id] })), trips: {
  ...trips, ...Object.fromEntries(islandRoutes),
  'busan-air-early': { ...hotel, label: '호텔 1박 · 이른 귀국', short: '이른 귀국', backBy: '09:59',
    caution: '오전 10시 전 출발편입니다. 공항에 제시간에 도착할 수 있도록 첫차·택시 요금을 확인하세요.' },
} };
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const months = 3;
const picked = {};
let rate = data.fallbackRate, rateDate = data.fallbackRateDate;
let routes = [];
const sources = { daea: '대아고속 배편', panstar: '팬스타 배편', nova: '스타라인 배편', camellia: '고려훼리 배편', google: '항공권',
  doctornow: '국내 약값', 'board:glp1': 'GLP-1 위키 가격표', 'board:busan': '메디시세 가격표', holidays: '일본 공휴일' };

$('doses').innerHTML = data.doses.map(d =>
  `<label><input type="radio" name="dose" value="${d}"${d === data.defaultDose ? ' checked' : ''}><span>${d}mg</span></label>`).join('');
$('base').innerHTML = '<option value="pharmacy">닥터나우 · 부산 최저가</option>' + data.domesticBoards.map(b =>
  `<option value="${b.id}">${esc(b.label)}</option>`).join('');
$('hotel').value = data.stay.hotel.yen;
$('sources').innerHTML = data.sources.map(s => `<li>${link(s.url, s.label)}</li>`).join('');
$('calendar-route').innerHTML = Object.entries(data.trips).map(([key, trip]) =>
  `<option value="${key}">${esc(trip.label)}</option>`).join('');
$('calendar-route').onchange = calendar;
document.querySelector('.controls').onchange = render;

$('cards').onchange = event => {
  const { route } = event.target.dataset;
  if (!route) return;
  picked[route] = event.target.value;
  $('calendar-route').value = route;
  render();
  document.querySelector(`select[data-route="${route}"]`)?.focus();
};
$('cal').onclick = event => {
  const date = event.target.closest('button[data-date]')?.dataset.date;
  if (!date) return;
  const key = $('calendar-route').value;
  picked[key] = date;
  render();
  const current = $('cal').querySelector(`[data-date="${date}"]`);
  current?.focus();
};

function render() {
  const dose = document.querySelector('[name="dose"]:checked').value;
  const base = $('base').value;
  const board = data.domesticBoards.find(b => b.id === base);
  $('cashback').disabled = !board?.cashback;
  $('cashback-note').textContent = board?.cashback ? data.cashback.note : '부산 10% 가맹점에서 결제하는 경우에 적용할 수 있습니다.';
  const cost = domesticCost(base, data, fares.domestic, dose, months, $('cashback').checked);
  const hotelInput = $('hotel');
  if (!hotelInput.validity.valid || hotelInput.value === '') hotelInput.value = data.stay.hotel.yen;
  const stay = { ...data.stay.hotel, yen: hotelInput.valueAsNumber };
  const firstRender = !routes.length;
  routes = Object.entries(data.trips).map(([key, trip]) => {
    const list = plans(fares, data, key, dose, months, rate, cost?.total ?? null, today, stay);
    return { key, trip, list, plan: list.find(p => p.date === picked[key]) ?? list[0] };
  });
  const ranked = routes.filter(r => r.list.length).sort((a, b) => a.list[0].total - b.list[0].total);
  const best = ranked[0], cheapest = best?.list[0];
  const comparison = cheapest && cost ? diff(cheapest.saving) : '';
  $('answer').innerHTML = `<div class="answer-heading"><h2>${dose}mg · 3개월 총비용 비교</h2>
    <p>${!cheapest ? '조회된 일본 일정이 없습니다.' : !cost ? '일본 최저가 기준' :
      cheapest.saving > 0 ? '일본에서 사 오는 비용이 더 낮습니다' :
      cheapest.saving === 0 ? '국내와 일본 최저 총액이 같습니다' : '국내에서 매달 사는 비용이 더 낮습니다'}</p></div>
    <div class="summary-grid">
      <div><span>국내 월 1팩</span><strong>${cost ? won(cost.month - cost.cashback) : '가격 없음'}</strong>
        <small>${esc(board?.label ?? '닥터나우 부산 최저가')}${cost?.cashback ? ' · 캐시백 적용' : ''}</small></div>
      <div><span>국내 3개월 합계</span><strong>${cost ? won(cost.total) : '가격 없음'}</strong><small>매달 4펜씩 3회 구매</small></div>
      <div><span>일본 3개월 최저</span><strong>${cheapest ? won(cheapest.total) : '일정 없음'}</strong>
        <small>${cheapest ? `${dayLabel(cheapest.date)} · ${esc(best.trip.short)} ${comparison}${best.trip.boarding ? ` <span>${best.trip.boarding.visitAt} 진료 예약 필수</span>` : ''}` : ''}</small></div>
    </div>${cost ? `<p class="board-note">월 1팩 ${won(cost.drug)}${cost.consult ? ` + 진료비 ${won(cost.consult)}` : ' (진료비 포함)'}${cost.cashback ? ` − 캐시백 ${won(cost.cashback)}` : ''}</p>` : ''}
    ${!board && cost ? `<p class="board-note">약국 ${esc(fares.domestic.byDose[dose].pharmacy)} · 병원 ${esc(fares.domestic.byDose[dose].clinic)} 기준</p>` : ''}
    ${board ? `<p class="board-note">${esc(board.asOf)} 기준 · ${esc(board.note)} ${link(board.url, '원문')}</p>` : ''}`;

  const open = [...document.querySelectorAll('#cards details[open]')].map(d => d.id);
  $('cards').innerHTML = [...ranked, ...routes.filter(r => !r.list.length)].map(r => card(r, dose, stay)).join('');
  open.forEach(id => { if ($(id)) $(id).open = true; });

  $('weeks').innerHTML = routes.map(({ key, trip, list }) => {
    const week = cheapestWeek(list);
    return `<div><span>${esc(trip.short)}${trip.boarding ? ` · ${trip.boarding.visitAt} 예약 필수` : ''}</span><strong>${week ? `${dayLabel(week.mon)}–${dayLabel(week.sun)}` : '조회된 일정 없음'}</strong>
      ${week ? `<small>주간 중간값 ${won(week.median)} · 최저 ${won(week.best.total)}</small>
        <button type="button" data-week-route="${key}" data-date="${week.best.date}">달력에서 보기</button>` : ''}</div>`;
  }).join('');
  if (best && (firstRender || !routes.find(r => r.key === $('calendar-route').value)?.list.length)) $('calendar-route').value = best.key;
  calendar();
  $('rate').innerHTML = `환율 1엔 = ${rate.toFixed(2)}원 (${esc(rateDate)}) · 가격·운임 ${esc(stamp(fares.updatedAt))} (한국 시간)` + freshness();
}

$('weeks').onclick = event => {
  const button = event.target.closest('button[data-week-route]');
  if (!button) return;
  const { weekRoute, date } = button.dataset;
  $('calendar-route').value = weekRoute;
  picked[weekRoute] = date;
  render();
  $('cal').querySelector(`[data-date="${date}"]`)?.focus();
};

function calendar() {
  const key = $('calendar-route').value;
  const { list, plan } = routes.find(r => r.key === key);
  const totals = list.map(p => p.total);
  const byDay = new Map(list.map(p => [p.date, p]));
  $('weekBest').textContent = !list.length ? '이 방법으로 조회된 일정이 없습니다.'
    : `가장 싼 날 ${dayLabel(list[0].date)} · ${won(list[0].total)}`;
  const weeks = weekBuckets(list);
  if (!weeks.length) {
    $('cal').innerHTML = '';
    return;
  }
  const range = [];
  for (let date = weeks[0].mon; date <= weeks.at(-1).sun; date = addDays(date, 1)) {
    const p = byDay.get(date);
    const day = `<time datetime="${date}">${+date.slice(5, 7)}/${+date.slice(8)}</time>`;
    range.push(p ? `<button type="button" class="day level-${level(p.total, totals)}" data-date="${date}" aria-pressed="${p === plan}"
      aria-label="${dayLabel(date)} ${won(p.total)}" title="${won(p.total)}">${day}
      <small class="full-price">${won(p.total)}</small><small class="compact-price">${(p.total / 10000).toFixed(1)}만</small></button>`
      : `<div class="day off">${day}<small>—</small></div>`);
  }
  $('cal').innerHTML = `<div class="calendar">${[...'월화수목금토일'].map(s => `<span class="weekday">${s}</span>`).join('')}${range.join('')}</div>
    <p class="cal-caption">진한 초록일수록 저렴 · 날짜를 누르면 해당 경로의 일정과 비용을 선택합니다.</p>
    ${plan ? `<a href="#route-${key}">${dayLabel(plan.date)} 선택 일정 보기</a>` : ''}`;
}

function freshness() {
  // 정상이면 18시간 뒤 첫 실행(6시간 간격)에서 갱신되니 36시간이 넘으면 자동 갱신이 멈춘 것
  const late = Object.entries(fares.status ?? {}).filter(([, s]) => !s.ok || Date.now() - Date.parse(s.at) > 36 * 3600e3);
  return late.length ? `<br>갱신 지연 · ${late.map(([k, s]) =>
    `${esc(sources[k] ?? data.clinics.find(c => `clinic:${c.id}` === k)?.name ?? k)} (${esc(s.at ? stamp(s.at) : '저장값 없음')})`).join(', ')}` : '';
}

function card({ key, trip, list, plan }, dose, stay) {
  const head = `<h3>${esc(trip.label)} <small>${esc(trip.tag)}</small></h3>`;
  const booking = trip.boarding;
  const source = trip.source ?? (booking ? 'camellia' : null);
  const status = fares.status?.[source];
  const checked = status?.at ? `<p class="board-note">배편 운임 ${esc(stamp(status.at))} 조회${status.ok ? '' : ' · 갱신 실패로 이전 값 사용'}</p>` : '';
  const checkedFares = Object.entries(fares.bySource?.[trip.source]?.days ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([date, opts]) => date > today ? opts.filter(o => o.port === trip.port).map(opt => ({ date, opt })) : []);
  const transport = checkedFares.length ? `<details id="ferry-${key}"><summary>수집된 왕복편 · 배값만</summary><ul class="clinics">${checkedFares.map(({ date, opt }) =>
    `<li><b>${dayLabel(date)} · ${esc(opt.op)}</b> ${won(opt.krw + opt.yen * rate)}
      <small>가는 편 ${esc(opt.out)} · 오는 편 ${esc(opt.back)}${opt.pickup ? '' : ' · 수령 시간 부족'}</small></li>`).join('')}</ul></details>` : '';
  if (!plan) return `<article class="card empty" id="route-${key}">${head}<p>${trip.stay && !fares.bySource?.google?.legs
    ? '다음 항공권 수집 후 1박 일정이 표시됩니다.' : checkedFares.length
      ? '왕복 배편은 조회됐으나 수령 조건과 맞는 일정이 없습니다.'
      : '조회된 일정이 없습니다.'}</p>${link(trip.url, '선사 예약 확인')}${checked}${transport}</article>`;
  const { opt, clinic: c, date } = plan;
  const visit = trip.overnight ? addDays(date, 1) : date;
  const back = opt.backDate ?? visit;
  const at = opt.pickup?.match(/\d\d:\d\d–.*?\d\d:\d\d/)?.[0];
  const slots = plan.slots ?? c.slots?.[visit];
  const when = [dayLabel(visit), slots?.join(' · ') || at].filter(Boolean).join(' ');
  const leg = (s, to = '') => esc(s.replace('→', ` 출발 → ${to}`) + (s.includes('→') ? ' 도착' : ''));
  const outbound = booking ? `${dayLabel(date)} 부산 ${esc(opt.out)} 출항 → ${dayLabel(visit)} 하카타 ${booking.arrive} 하선 시작`
    : opt.out.includes('→') && trip.port ? `부산 ${leg(opt.out, `${opt.port} `)}` : leg(opt.out);
  const inbound = booking ? `${dayLabel(back)} 하카타 ${esc(opt.back)} 출항 → 부산 ${booking.returnArrive} 도착 예정`
    : trip.port ? `${esc(opt.port)} ${leg(opt.back, '부산 ')}` : leg(opt.back);
  const hotelUrl = trip.hotelSearch?.replace('{out}', date).replace('{back}', back);
  return `<article class="card" id="route-${key}">
    ${head}
    <p class="price"><strong>${won(plan.total)}</strong> ${diff(plan.saving)}</p>
    <label class="when">출발일
      <select data-route="${key}">${list.map((p, i) =>
        `<option value="${p.date}"${p === plan ? ' selected' : ''}>${dayLabel(p.date)} · ${won(p.total)}${i ? '' : ' · 최저가'}</option>`).join('')}</select>
    </label>
    <ol>
      ${c.leadDays ? `<li><b>${dayLabel(addDays(visit, -c.leadDays))}까지</b> ${esc(c.name)} 사전 진료</li>` : ''}
      <li>${outbound}${trip.port || booking ? '' : opt.out.includes('→') ? ' ' + esc(opt.port) : ''}</li>
      ${opt.port === '히타카츠' ? '<li>미쓰시마까지 렌터카 편도 약 1시간 30분</li>' : ''}
      <li><b>${esc(booking ? `${dayLabel(visit)} ${booking.visitAt} 진료 (예약 필수)` : when)}</b> ${esc(c.leadDays ? '미쓰시마 야마토 영업소에서 수령' : c.name)}</li>
      ${booking ? `<li>하카타항 <b>${booking.checkInBy}</b>까지 승선 수속 완료</li>` : ''}
      ${trip.stay ? `<li>후쿠오카 호텔 1박 · ${yen(stayYen(stay, date))} 추정</li>` : ''}
      <li>${opt.backDate ? `<b>${dayLabel(back)}</b> ` : ''}${inbound}</li>
    </ol>
    <p class="actions">${link(c.url, '클리닉 확인', 'btn')} ${link(booking ? trip.url : opt.url, trip.dest === 'fukuoka' && trip.search ? '항공권 검색' : '배편 확인', 'btn')}
      ${hotelUrl ? link(hotelUrl, '하카타·텐진 호텔 검색') : link(plan.search, '네이버 왕복가')}</p>
    <p class="caution">${esc(trip.caution)}</p>
    ${checked}
    <details id="bd-${key}"><summary>비용 내역</summary>${breakdown(trip, plan, dose, stay)}</details>
    ${transport}
    ${plan.clinics.length > 1 ? `<details id="cl-${key}"><summary>다른 클리닉 ${plan.clinics.length - 1}곳</summary><ul class="clinics">${
      plan.clinics.slice(1).map(r => `<li>${link(r.clinic.url, r.clinic.name)} <b>${won(r.total)}</b><small>${esc(r.clinic.note)}</small></li>`).join('')}</ul></details>` : ''}
  </article>`;
}

function breakdown(trip, { opt, clinic: c, total, date }, dose, stay) {
  const row = (name, note, amount) => `<tr><th scope="row">${esc(name)}${note ? `<small>${esc(note)}</small>` : ''}</th><td>${amount}</td></tr>`;
  const yrow = (name, note, amount) => amount ? row(name, [yen(amount), note].filter(Boolean).join(' · '), won(amount * rate)) : '';
  return `<table><tbody>
    ${yrow(`약값 ${dose}mg · 12펜`, c.name, drugYen(c, dose, months))}
    ${yrow('진료·사무 수수료', '', c.consult)}
    ${yrow('약 배송비', '', c.shipping)}
    ${row('왕복 교통', [opt.op, opt.fare, opt.seats != null && `잔여 ${opt.seats}석`].filter(Boolean).join(' · '), won(opt.total))}
    ${trip.stay ? yrow('호텔 1박', '요일 할증 반영 추정', stayYen(stay, date)) : ''}
    ${localItems(trip, opt.port).map(x => yrow(x.item, x.estimate ? '추정' : '', x.yen)).join('')}
    <tr class="sum"><th scope="row">합계</th><td>${won(total)}</td></tr>
  </tbody></table>`;
}

render();
const fx = await load('https://api.frankfurter.dev/v1/latest?from=JPY&to=KRW');
if (fx?.rates?.KRW > 0) { rate = fx.rates.KRW; rateDate = fx.date; render(); }
