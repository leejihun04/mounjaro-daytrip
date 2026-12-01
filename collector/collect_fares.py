"""부산 출발 교통편(배·항공) 운임·잔여석 수집 → web/data/fares.json

GitHub Actions에서 하루 1회 실행. 표준 라이브러리만 사용.
- 대아고속(씨플라워): daea.com 예약 페이지가 쓰는 JSON API
- 팬스타(쓰시마링크): panstarcruise.com Next.js server action (action id는 매번 JS 번들에서 찾음)
- 고려훼리(뉴카멜리아): koreaferry.co.kr 예약 화면 HTML
- 항공(김해↔후쿠오카): Google Flights 편도 검색 결과 페이지 (직항, 원화)
- 국내 약값·진료비(2.5mg, 부산): 닥터나우 공개 페이지 마크다운
수집 실패한 출처는 직전 fares.json 값을 그대로 유지한다.
"""
import datetime as dt
import html
import http.cookiejar
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

KST = dt.timezone(dt.timedelta(hours=9))
DAYS = int(os.environ.get("FARE_DAYS", "45"))
# 도착지별 수령 일정 기준 (시간). to: 도착 후 수령지까지, back: 수령지를 떠나 출발편까지,
# need: 수령지에서 필요한 시간, open/close: 수령지 운영 시간
PICKUP = {
    "후쿠오카": {"to": 1.25, "back": 2.0, "need": 1.0, "open": "10:00", "close": "18:00",
             "where": "텐진·하카타 클리닉"},  # 입국심사 45분+버스 30분 / 버스 30분+출발 1.5시간 전 공항
    "이즈하라": {"to": 0.75, "back": 1.25, "need": 1.5, "open": "08:00", "close": "20:00",
             "where": "미쓰시마 야마토 영업소"},  # 입국 30분+차 20분 / 차 20분+출항 1시간 전 / 수령 대기줄
    "히타카츠": {"to": 2.0, "back": 2.5, "need": 1.5, "open": "08:00", "close": "20:00",
             "where": "미쓰시마 야마토 영업소"},  # 섬 북쪽 항구라 영업소까지 차로 1시간 30분
}
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web", "data", "fares.json")
UA = "Mozilla/5.0 (compatible; fare-check/1.0)"


# ---------- 공통 ----------

def request(url, data=None, headers=None, opener=None, tries=3):
    h = {"User-Agent": UA, **(headers or {})}
    if isinstance(data, (dict, list)) and h.get("Content-Type", "").startswith("application/json"):
        data = json.dumps(data).encode()
    elif isinstance(data, dict):
        data = urllib.parse.urlencode(data).encode()
    elif isinstance(data, str):
        data = data.encode()
    for i in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=h, method="POST" if data is not None else "GET")
            with (opener or urllib.request.build_opener()).open(req, timeout=25) as r:
                body = r.read().decode("utf-8", "replace")
            time.sleep(0.3)  # 선사 서버 부담 줄이기
            return body
        except Exception:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))


def hours(a, b):
    """'HH:MM' a → b 사이 시간(시간 단위)"""
    (ah, am), (bh, bm) = (map(int, a.split(":")), map(int, b.split(":")))
    return (bh * 60 + bm - ah * 60 - am) / 60


def minutes(hm):
    h, m = map(int, hm.split(":"))
    return h * 60 + m


def pickup_window(o, b):
    """수령지에 도착할 수 있는 시각~떠나야 하는 시각 (분). 수령에 필요한 시간이 안 되면 None"""
    r = PICKUP.get(o["port"])
    if not r:
        return None
    start = max(minutes(o["arr"]) + r["to"] * 60, minutes(r["open"]))
    end = min(minutes(b["dep"]) - r["back"] * 60, minutes(r["close"]))
    return (int(start), int(end)) if end - start >= r["need"] * 60 else None


def pairs(outs, backs):
    """같은 항구로 가고 오면서 그 사이에 실제로 약을 받을 수 있는 (가는 편, 오는 편, 체류시간) 조합. 잔여석 0은 제외.
    각 편: {dep, arr, port, seats, ...}"""
    return [(o, b, hours(o["arr"], b["dep"])) for o in outs for b in backs
            if o["seats"] > 0 and b["seats"] > 0 and o["port"] == b["port"] and pickup_window(o, b)]


def option(op, o, b, stay, krw, yen=0, fare="", url=""):
    return {"op": op, "port": o["port"], "out": f'{o["dep"]}→{o["arr"]}', "back": f'{b["dep"]}→{b["arr"]}',
            "stayH": round(stay, 1), "seats": min(o["seats"], b["seats"]), "krw": int(krw), "yen": int(yen),
            "fare": fare, "url": url, "pickup": pickup_text(o, b)}


def pickup_text(o, b):
    w = pickup_window(o, b)
    hm = lambda x: f"{x // 60:02d}:{x % 60:02d}"
    return f'{PICKUP[o["port"]]["where"]} {hm(w[0])}–{hm(w[1])}' if w else None


# ---------- 대아고속 ----------

def daea(dates):
    base = "https://www.daea.com/api"
    hdr = {"Content-Type": "application/json", "Referer": "https://www.daea.com/booking/regist/step1"}
    post = lambda p, body: json.loads(request(base + p, body, hdr))
    get = lambda p: json.loads(request(base + p, headers=hdr))
    fee_krw = int(get("/priceApi/termPrice/KB01")["adult"]) + int(get("/priceApi/deptaxPrice/KB01")["adult"])
    fee_yen = int(get("/priceApi/termPrice/JIZ01")["adult"]) + 3000  # 일본 출국세: 예약 페이지도 3,000엔 고정값 사용
    days = {}
    for d in dates:
        promos = post("/bookingApi/promotionList", {"Start_Day": d, "Return_Day": d, "Start_Code": "KB01",
                      "Return_Code": "JIZ01", "Plan": "0", "Travel": "", "Hangcha": "", "PromotionCode": ""})
        # 낚시승선권(C)은 일반 여행객 대상이 아님
        ps = [p for p in promos.get("promotionList") or [] if p.get("travelType") != "C" and p.get("canDayReturn")]
        if not ps:
            continue
        p = min(ps, key=lambda p: int(p["RoundPrice_kr"]))
        common = {"Route_Code": p["OpeRouteCode"], "Pmo_Code": p["Code"], "Pmo_Cross": "True", "Term_Name": "", "Hangcha": ""}
        leg = lambda x, port: {"dep": x["OpeStime"], "arr": x["OpeEtime"], "port": port, "seats": int(x["RemainCnt"]), "term": x["TermCode"]}
        outs = [leg(x, x["TermNameR2"]) for x in post("/bookingApi/planList", {"Start_Date": d, "Return_Date": d,
                "Start_Code": "KB01", "End_Code": "JIZ01", "Plan": 0, **common})["data"]]
        backs = [leg(x, x["TermNameS2"]) for x in post("/bookingApi/planList", {"Start_Date": d, "Return_Date": d,
                 "Start_Code": "JIZ01", "End_Code": "KB01", "Plan": 1, **common})["data"]]
        ok = pairs(outs, backs)
        if not ok:
            continue
        o, b, stay = max(ok, key=lambda t: t[2])  # 운임이 편과 무관하니 가장 오래 머무는 조합
        gas = lambda s, e: int(post("/priceApi/gasPrice", {"Start_Date": d, "Ship_Code": p["OpeShipCode"],
                               "Route_Code": p["OpeRouteCode"], "TCode_S2": s, "TCode_R2": e})["gas_price"])
        krw = int(p["RoundPrice_kr"]) + gas("KB01", o["term"]) + gas(b["term"], "KB01") + fee_krw
        days[d] = [option("대아고속 씨플라워", o, b, stay, krw, fee_yen, p["Name_kr"], "https://www.daea.com/")]
    return days


# ---------- 팬스타 ----------

PS = "https://www.panstarcruise.com"
PS_PORTS = {"히타카츠": 3271, "이즈하라": 1633}
PS_BUSAN, PS_SHIP, PS_ROUTE = 1777, 236, 5


def panstar_actions():
    home = request(PS + "/")
    ids = {}
    for c in sorted(set(re.findall(r"/_next/static/chunks/[\w.-]+\.js", home))):
        for i, name in re.findall(r'createServerReference\)\("([0-9a-f]+)",[^"]*?"(\w+)"\)', request(PS + c)):
            ids[name] = i
    need = {"fetchScheduleList", "fetchAvailableGradeList"}
    if not need <= ids.keys():
        raise RuntimeError(f"팬스타 action id 못 찾음: {need - ids.keys()}")
    return ids


def rsc_data(body):
    """server action 응답(RSC)에서 '1:' 줄의 JSON"""
    for line in body.splitlines():
        if line.startswith("1:"):
            return json.loads(line[2:])
    raise ValueError("RSC 응답에 데이터 줄 없음")


def adult(items, key="price"):
    """나이 구간 목록에서 성인(30세) 값"""
    for x in items:
        if x["ageFrom"] <= 30 and (x["ageTo"] is None or x["ageTo"] > 30):
            return x[key]
    return 0


def cheapest_grade(grades):
    """잔여석 있는 가장 싼 승선권 (운임 + 세금·유류·터미널, 원). 없으면 None"""
    best = None
    for g in grades:
        for pt in g.get("passTypes") or []:
            if pt.get("availableCabinCount", 0) <= 0:
                continue
            price = adult(pt["pricesByAge"]) + sum(adult(t["taxesByAge"]) for t in pt.get("taxes") or [])
            if best is None or price < best[0]:
                best = (price, pt["name"], pt["availableCabinCount"])
    return best


def panstar(dates):
    ids = panstar_actions()

    def act(name, arg):
        body = request(PS + "/", json.dumps([arg, "ko"]), {"Next-Action": ids[name], "Accept": "text/x-component",
                       "Content-Type": "text/plain;charset=UTF-8"})
        return rsc_data(body).get("data")

    start = f"{dates[0]}T00:00:00+09:00"
    sched = lambda a, b: act("fetchScheduleList", {"transporterId": PS_SHIP, "routeId": PS_ROUTE,
                             "departureTransportNodeId": a, "arrivalTransportNodeId": b, "startDate": start}) or []
    grade_cache = {}

    def fare(s, a, b):
        sid = s["departureSchedule"]["id"]
        if sid not in grade_cache:
            data = act("fetchAvailableGradeList", {"journeyInformations": [{"transporterId": PS_SHIP, "routeId": PS_ROUTE,
                       "departureTransportNodeId": a, "arrivalTransportNodeId": b,
                       "departureSchedule": {"id": sid, "etd": s["departureSchedule"]["etd"]}}],
                       "passengerCountsPerCabin": [{"adult": 1, "child": 0, "infant": 0}]})
            grade_cache[sid] = cheapest_grade((data or {}).get("0") or [])
        return grade_cache[sid]

    legs = lambda lst, port, a, b: [{"dep": s["departureSchedule"]["etd"][11:16], "arr": s["arrivalSchedule"]["eta"][11:16],
                                     "date": s["departureSchedule"]["etd"][:10], "port": port, "seats": 1, "s": s,
                                     "a": a, "b": b} for s in lst if not s.get("isClosed")]
    days = {}
    for port, node in PS_PORTS.items():
        outs = legs(sched(PS_BUSAN, node), port, PS_BUSAN, node)
        backs = legs(sched(node, PS_BUSAN), port, node, PS_BUSAN)
        for d in dates:
            best = None
            for o, b, stay in pairs([x for x in outs if x["date"] == d], [x for x in backs if x["date"] == d]):
                fo, fb = fare(o["s"], o["a"], o["b"]), fare(b["s"], b["a"], b["b"])
                if not fo or not fb:
                    continue
                o2, b2 = {**o, "seats": fo[2]}, {**b, "seats": fb[2]}
                opt = option("팬스타 쓰시마링크", o2, b2, stay, fo[0] + fb[0], 0, f"{fo[1]}/{fb[1]}", PS + "/")
                if best is None or (opt["krw"], -stay) < (best["krw"], -best["stayH"]):
                    best = opt
            if best:
                days.setdefault(d, []).append(best)
    return days


# ---------- 고려훼리 (뉴카멜리아, 부산 밤 출항 → 다음 날 하카타 낮 출항) ----------

def camellia_rows(section):
    """예약 화면의 한 방향(plan-ow/plan-rt) HTML → 1인 성인이 예약 가능한 [(이름, 운임)]"""
    rows = []
    for tr in section.split('<tr class="plan')[1:]:
        name = re.search(r'class="plan-name">([^<]+)', tr)
        fare = re.search(r'data-kbnname="성인" data-fare="(\d+)"', tr)  # 성인 입력칸은 예약 가능한 행에만 있음
        if name and fare and "매진" not in tr:
            rows.append((name.group(1).strip(), int(fare.group(1))))
    return rows


def camellia_fees(page):
    """예약 화면에 노출된 시스템 설정값에서 부가요금. 못 찾으면 고려훼리 공개 운임표 값"""
    def v(key, default):
        m = re.search(r"\[" + key + r"\] => (\d+)", page)
        return int(m.group(1)) if m else default
    krw = v("SystFuelKr", 14000) + v("SystDepTax", 6000) + v("SystFund", 1000)
    yen = v("SystFuelJp", 1400) + v("SystTermJpAdult", 500) + v("SystDepTaxJp", 3000)
    return krw, yen


def camellia(dates):
    days = {}
    for d in dates:
        nxt = (dt.date.fromisoformat(d) + dt.timedelta(days=1)).isoformat()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        page = request("https://www.koreaferry.co.kr/rs/idv/reservation/index_post",
                       {"country": "2", "oufuku": "2", "ow": "2", "rt": "1", "ow_date": d, "rt_date": nxt, "number": "1"},
                       opener=opener)
        i, j = page.find('id="plan-ow"'), page.find('id="plan-rt"')
        if i < 0 or j < 0:
            continue
        ow, rt = camellia_rows(page[i:j]), camellia_rows(page[j:])
        if not ow or not rt:
            continue
        (on, of), (rn, rf) = min(ow, key=lambda r: r[1]), min(rt, key=lambda r: r[1])
        krw, yen = camellia_fees(page)
        days[d] = [{"op": "고려훼리 뉴카멜리아", "port": "하카타", "out": f"{d[5:]} 밤 부산 출항", "back": f"{nxt[5:]} 낮 하카타 출항",
                    "stayH": None, "seats": None, "krw": of + rf + krw, "yen": yen, "fare": f"{on} / {rn}",
                    "url": "https://koreaferry.kr/",
                    # 운항 시각은 수집하지 않아 추정: 하카타 아침 입항 → 12시대 출항, 체크인 1시간 전
                    "pickup": "텐진 클리닉 10:00–약 11:10 (추정·빠듯함, 10시 진료 예약 필수)"}]
    return days


# ---------- 항공 (Google Flights 검색 결과 페이지) ----------

GF_LABEL = re.compile(r"(\d+) 대한민국 원입니다\. (.+?)의 직항 항공편입니다\..*?(오전|오후) (\d+):(\d+)에 [^.]*?에서 출발하여"
                      r".*?(오전|오후) (\d+):(\d+)에")
# 모르는 User-Agent는 '지원하지 않는 브라우저' 페이지로 보내므로 일반 크롬 UA로 요청
GF_HEADERS = {"Accept-Language": "ko-KR,ko;q=0.9", "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
              "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"}


def hhmm(ampm, h, m):
    return f"{int(h) % 12 + (12 if ampm == '오후' else 0):02d}:{m}"


def gf_legs(page):
    """Google Flights 편도 검색 결과 HTML → 직항 편 목록 (편마다 aria-label 문장에 가격·항공사·시각이 있음)"""
    seen, legs = set(), []
    for label in re.findall(r'aria-label="([^"]*대한민국 원입니다[^"]*)"', page):
        m = GF_LABEL.search(html.unescape(label))
        if m:
            leg = {"dep": hhmm(*m.group(3, 4, 5)), "arr": hhmm(*m.group(6, 7, 8)), "port": "후쿠오카", "seats": 1,
                   "price": int(m.group(1)), "name": m.group(2)}
            key = (leg["dep"], leg["name"], leg["price"])
            if key not in seen:
                seen.add(key)
                legs.append(leg)
    return legs


def gf_url(a, b, d, back=None):
    q = f"Flights to {b} from {a} on {d}" + (f" through {back}" if back else " oneway nonstop")
    return "https://www.google.com/travel/flights?" + urllib.parse.urlencode({"q": q, "curr": "KRW", "hl": "ko", "gl": "kr"})


def google_flights(dates):
    days, empty = {}, 0
    for d in dates:
        outs = gf_legs(request(gf_url("PUS", "FUK", d), headers=GF_HEADERS))
        backs = gf_legs(request(gf_url("FUK", "PUS", d), headers=GF_HEADERS))
        empty += not outs
        ok = pairs(outs, backs)
        if ok:
            o, b, stay = min(ok, key=lambda t: (t[0]["price"] + t[1]["price"], -t[2]))
            opt = option(f'{o["name"]} / {b["name"]}', o, b, stay, o["price"] + b["price"], 0, "편도 2장 합계",
                         gf_url("PUS", "FUK", d, d))
            opt["seats"] = None  # 검색 결과에 잔여석 정보 없음
            days[d] = [opt]
    if empty == len(dates):  # 한 날짜도 결과가 없으면 페이지 구조가 바뀐 것으로 보고 직전 값 유지
        raise RuntimeError("Google Flights 결과를 하나도 읽지 못함 (페이지 구조 변경?)")
    return days


# ---------- 국내 가격 (닥터나우 부산 페이지, 2.5mg) ----------

DN_URL = "https://doctornow.co.kr/non-benefit/%EB%B9%84%EB%A7%8C/%EB%A7%88%EC%9A%B4%EC%9E%90%EB%A1%9C/%EB%B6%80%EC%82%B0"


def parse_doctornow(md):
    """닥터나우 마크다운 → {drug|consult: {min|avg: [4펜, 8펜, 12펜]}, date}. 표 행: | 닥터나우 | 2,900원 | ... |"""
    out = {"date": (re.search(r"기준: (\d{4}-\d{2}-\d{2})", md) or [None, None])[1]}
    for key, title in (("consult", "진료비 비교"), ("drug", "약 값 비교")):
        sec = md[md.index(title):]
        row = lambda name: [int(x.replace(",", "")) for x in
                            re.search(r"\| " + name + r" \|([^\n]+)", sec).group(1).replace("원", "").split("|") if x.strip()]
        out[key] = {"min": row("닥터나우"), "avg": row("부산 평균")}
        if len(out[key]["min"]) != 3 or len(out[key]["avg"]) != 3:
            raise ValueError(f"닥터나우 {title} 표 형식 변경")
    return out


# ---------- 실행 ----------

SOURCES = [  # (출처 id, 경로 키, 함수)
    ("daea", "busan-ferry-tsu", daea),
    ("panstar", "busan-ferry-tsu", panstar),
    ("camellia", "busan-ferry-fuk", camellia),
    ("google", "busan-air", google_flights),
]


def main():
    today = dt.datetime.now(KST).date()
    dates = [(today + dt.timedelta(days=i)).isoformat() for i in range(1, DAYS + 1)]
    try:
        old = json.load(open(OUT, encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        old = {"bySource": {}, "status": {}}
    by_source, status = {}, {}
    for sid, route, fn in SOURCES:
        try:
            by_source[sid] = {"route": route, "days": fn(dates)}
            status[sid] = {"ok": True, "at": dt.datetime.now(KST).isoformat(timespec="minutes"),
                           "days": len(by_source[sid]["days"])}
        except Exception as e:  # 한 출처가 실패해도 나머지는 갱신, 실패한 출처는 직전 값 유지
            print(f"[{sid}] 실패: {e!r}", file=sys.stderr)
            if sid in old.get("bySource", {}):
                by_source[sid] = old["bySource"][sid]
            status[sid] = {**old.get("status", {}).get(sid, {}), "ok": False, "error": str(e)[:200]}
    try:  # 국내 가격(날짜와 무관)도 같은 방식: 실패하면 직전 값 유지
        domestic = parse_doctornow(request(DN_URL + "/index.md"))
        status["doctornow"] = {"ok": True, "at": dt.datetime.now(KST).isoformat(timespec="minutes")}
    except Exception as e:
        print(f"[doctornow] 실패: {e!r}", file=sys.stderr)
        domestic = old.get("domestic")
        status["doctornow"] = {**old.get("status", {}).get("doctornow", {}), "ok": False, "error": str(e)[:200]}
    out = {"updatedAt": dt.datetime.now(KST).isoformat(timespec="minutes"), "status": status, "bySource": by_source,
           "domestic": domestic}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(json.dumps(status, ensure_ascii=False))


if __name__ == "__main__":
    main()
