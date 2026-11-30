"""부산 출발 교통편(배·항공) 운임·잔여석 수집 → web/data/fares.json

GitHub Actions에서 하루 1회 실행. 표준 라이브러리만 사용.
- 대아고속(씨플라워): daea.com 예약 페이지가 쓰는 JSON API
- 팬스타(쓰시마링크): panstarcruise.com Next.js server action (action id는 매번 JS 번들에서 찾음)
- 고려훼리(뉴카멜리아): koreaferry.co.kr 예약 화면 HTML
- 항공(김해↔후쿠오카): Travelpayouts Data API (TRAVELPAYOUTS_TOKEN 없으면 건너뜀)
수집 실패한 출처는 직전 fares.json 값을 그대로 유지한다.
"""
import datetime as dt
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
MIN_STAY_H = 3  # 현지에서 약을 받을 최소 체류 시간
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


def pairs(outs, backs):
    """같은 항구에서 MIN_STAY_H 이상 머물 수 있는 (가는 편, 오는 편) 조합. 잔여석 0은 제외.
    각 편: {dep, arr, port, seats, ...}"""
    res = []
    for o in outs:
        for b in backs:
            if o["seats"] > 0 and b["seats"] > 0 and o["port"] == b["port"]:
                stay = hours(o["arr"], b["dep"])
                if stay >= MIN_STAY_H:
                    res.append((o, b, stay))
    return res


def option(op, o, b, stay, krw, yen=0, fare="", url=""):
    return {"op": op, "port": o["port"], "out": f'{o["dep"]}→{o["arr"]}', "back": f'{b["dep"]}→{b["arr"]}',
            "stayH": round(stay, 1), "seats": min(o["seats"], b["seats"]), "krw": int(krw), "yen": int(yen),
            "fare": fare, "url": url}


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
                    "url": "https://koreaferry.kr/"}]
    return days


# ---------- 항공 (Travelpayouts) ----------

def flight_legs(data):
    """Travelpayouts prices_for_dates 결과 → {날짜: [편]}"""
    out = {}
    for x in data:
        dep = dt.datetime.fromisoformat(x["departure_at"])
        arr = dep + dt.timedelta(minutes=int(x.get("duration_to") or x.get("duration") or 60))
        out.setdefault(dep.date().isoformat(), []).append({"dep": dep.strftime("%H:%M"), "arr": arr.strftime("%H:%M"),
            "port": "후쿠오카", "seats": 1, "price": int(x["price"]), "name": f'{x.get("airline", "")}{x.get("flight_number", "")}',
            "link": x.get("link", "")})
    return out


def flights(dates):
    token = os.environ.get("TRAVELPAYOUTS_TOKEN")
    if not token:
        raise RuntimeError("TRAVELPAYOUTS_TOKEN 없음")
    months = sorted({d[:7] for d in dates})

    def fetch(a, b):
        res = []
        for m in months:
            q = urllib.parse.urlencode({"origin": a, "destination": b, "departure_at": m, "one_way": "true",
                                        "direct": "true", "currency": "krw", "sorting": "price", "limit": 1000, "token": token})
            body = json.loads(request("https://api.travelpayouts.com/aviasales/v3/prices_for_dates?" + q))
            res += body.get("data") or []
        return flight_legs(res)

    outs, backs = fetch("PUS", "FUK"), fetch("FUK", "PUS")
    for name, legs in (("PUS→FUK", outs), ("FUK→PUS", backs)):  # 캐시 데이터가 얼마나 있는지 로그로 남김
        print(f"[flight] {name}: {sum(map(len, legs.values()))}편 / {len(legs)}일 "
              f"{sorted((d, x['dep'], x['price']) for d, v in legs.items() for x in v)[:6]}", file=sys.stderr)
    days = {}
    for d in dates:
        ok = pairs(outs.get(d, []), backs.get(d, []))
        if ok:
            o, b, stay = min(ok, key=lambda t: (t[0]["price"] + t[1]["price"], -t[2]))
            days[d] = [option(f'항공 {o["name"]}/{b["name"]}', o, b, stay, o["price"] + b["price"], 0, "캐시된 최저가",
                              "https://www.aviasales.com" + o["link"] if o["link"] else "https://www.aviasales.com/")]
    return days


# ---------- 실행 ----------

SOURCES = [  # (출처 id, 경로 키, 함수)
    ("daea", "busan-ferry-tsu", daea),
    ("panstar", "busan-ferry-tsu", panstar),
    ("camellia", "busan-ferry-fuk", camellia),
    ("flight", "busan-air", flights),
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
    out = {"updatedAt": dt.datetime.now(KST).isoformat(timespec="minutes"), "status": status, "bySource": by_source}
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(json.dumps(status, ensure_ascii=False))


if __name__ == "__main__":
    main()
