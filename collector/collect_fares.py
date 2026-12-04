"""교통편 운임·잔여석, 클리닉 가격, 국내 가격 수집 → web/data/fares.json

GitHub Actions에서 6시간마다 실행. 18시간 안에 성공한 출처는 건너뛰므로 출처마다 하루 한 번쯤 조회한다. 표준 라이브러리만 사용.
- 대아고속(씨플라워): daea.com 예약 페이지가 쓰는 JSON API
- 팬스타(쓰시마링크): panstarcruise.com Next.js server action (action id는 매번 JS 번들에서 찾음)
- 스타라인(노바): 공식 예약 화면의 승선편, 상품 및 가격 조회
- 고려훼리(뉴카멜리아): koreaferry.co.kr 예약 화면 HTML
- 항공(김해↔후쿠오카): Google Flights 편도 검색 결과 페이지 (직항, 원화). 당일 왕복 최저 조합과 날짜별 편 목록(1박 일정용)
- 국내 약값·진료비: 닥터나우 부산 페이지의 용량별 최저가, 병원 가격표 2곳(GLP-1 위키, 메디시세)
- 일본 클리닉 가격·휴진·사전 예약 기한: 각 클리닉 공식 페이지 (CLINICS)
- 일본 공휴일: holidays-jp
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


def same_day_pairs(outs, backs):
    """잔여석이 있는 동일 항구 당일 왕복."""
    return [(o, b, hours(o["arr"], b["dep"])) for o in outs for b in backs
            if o["seats"] > 0 and b["seats"] > 0 and o["port"] == b["port"] and o["arr"] < b["dep"]]


def pairs(outs, backs):
    """왕복 중에 수령 시간도 확보할 수 있는 편."""
    return [(o, b, stay) for o, b, stay in same_day_pairs(outs, backs) if pickup_window(o, b)]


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
    terminal_yen = {}
    days = {}
    for d in dates:
        promos = post("/bookingApi/promotionList", {"Start_Day": d, "Return_Day": d, "Start_Code": "KB01",
                      "Return_Code": "JIZ01", "Plan": "0", "Travel": "", "Hangcha": "", "PromotionCode": ""})
        # 낚시승선권(C)은 일반 여행객 대상이 아님
        ps = [p for p in promos.get("promotionList") or [] if p.get("travelType") != "C" and p.get("canDayReturn")]
        leg = lambda x, port: {"dep": x["OpeStime"], "arr": x["OpeEtime"], "port": port, "seats": int(x["RemainCnt"]), "term": x["TermCode"]}
        prices, best = {}, {}
        for p in ps:
            common = {"Route_Code": p["OpeRouteCode"], "Pmo_Code": p["Code"], "Pmo_Cross": "True", "Term_Name": "", "Hangcha": ""}
            outs = [leg(x, x["TermNameR2"]) for x in post("/bookingApi/planList", {"Start_Date": d, "Return_Date": d,
                    "Start_Code": "KB01", "End_Code": "JIZ01", "Plan": 0, **common})["data"]]
            backs = [leg(x, x["TermNameS2"]) for x in post("/bookingApi/planList", {"Start_Date": d, "Return_Date": d,
                     "Start_Code": "JIZ01", "End_Code": "KB01", "Plan": 1, **common})["data"]]
            for o, b, stay in same_day_pairs(outs, backs):
                term = b["term"]
                if term not in terminal_yen:
                    terminal_yen[term] = int(get(f"/priceApi/termPrice/{term}")["adult"])
                gas_key = (p["OpeShipCode"], p["OpeRouteCode"], o["term"], term)
                if gas_key not in prices:
                    prices[gas_key] = sum(int(post("/priceApi/gasPrice", {"Start_Date": d, "Ship_Code": gas_key[0],
                        "Route_Code": gas_key[1], "TCode_S2": s, "TCode_R2": e})["gas_price"])
                        for s, e in (("KB01", o["term"]), (term, "KB01")))
                krw = int(p["RoundPrice_kr"]) + prices[gas_key] + fee_krw
                opt = option("대아고속 씨플라워", o, b, stay, krw, terminal_yen[term] + 3000, p["Name_kr"], "https://www.daea.com/")
                key = (o["port"], bool(opt["pickup"]))
                if key not in best or (krw, -stay) < (best[key]["krw"], -best[key]["stayH"]):
                    best[key] = opt
        if best:
            days[d] = list(best.values())
    return {"days": days}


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
        key = (sid, a, b)
        if key not in grade_cache:
            data = act("fetchAvailableGradeList", {"journeyInformations": [{"transporterId": PS_SHIP, "routeId": PS_ROUTE,
                       "departureTransportNodeId": a, "arrivalTransportNodeId": b,
                       "departureSchedule": {"id": sid, "etd": s["departureSchedule"]["etd"]}}],
                       "passengerCountsPerCabin": [{"adult": 1, "child": 0, "infant": 0}]})
            grade_cache[key] = cheapest_grade((data or {}).get("0") or [])
        return grade_cache[key]

    legs = lambda lst, port, a, b: [{"dep": s["departureSchedule"]["etd"][11:16], "arr": s["arrivalSchedule"]["eta"][11:16],
                                     "date": s["departureSchedule"]["etd"][:10], "port": port, "seats": 1, "s": s,
                                     "a": a, "b": b} for s in lst if not s.get("isClosed")]
    days = {}
    for port, node in PS_PORTS.items():
        outs = legs(sched(PS_BUSAN, node), port, PS_BUSAN, node)
        backs = legs(sched(node, PS_BUSAN), port, node, PS_BUSAN)
        for d in dates:
            best = {}
            for o, b, stay in same_day_pairs([x for x in outs if x["date"] == d], [x for x in backs if x["date"] == d]):
                fo, fb = fare(o["s"], o["a"], o["b"]), fare(b["s"], b["a"], b["b"])
                if not fo or not fb:
                    continue
                o2, b2 = {**o, "seats": fo[2]}, {**b, "seats": fb[2]}
                opt = option("팬스타 쓰시마링크", o2, b2, stay, fo[0] + fb[0], 0, f"{fo[1]}/{fb[1]}", PS + "/")
                key = bool(opt["pickup"])
                if key not in best or (opt["krw"], -stay) < (best[key]["krw"], -best[key]["stayH"]):
                    best[key] = opt
            if best:
                days.setdefault(d, []).extend(best.values())
    return {"days": days}


# ---------- 스타라인 ----------

NOVA = "https://www.thestarline.co.kr"
NOVA_PORTS = {"HTK": "히타카츠", "IZH": "이즈하라"}


def nova_total(cost, code):
    base = sum(int(cost[f"{code}_{way}"].split("|")[0]) for way in ("s", "e"))
    if base <= 0:
        raise ValueError("스타라인 성인 왕복 운임 없음")
    # 선사 가격표의 원화 운임·부산 터미널료와 귀국편 현지 결제분을 구분한다.
    krw = base + int(cost[f"{code}_oil_s"]) + int(cost[f"{code}_tmn_s"])
    yen = 3000  # 일본 국제관광여객세
    for charge in ("oil", "tmn"):
        value = int(cost[f"{code}_{charge}_e"])
        if int(cost[f"{code}_{charge}req_e"]):
            krw += value
        else:
            yen += value
    return krw, yen


def nova(dates):
    headers = {"Referer": NOVA + "/html/?pcode=24", "X-Requested-With": "XMLHttpRequest"}

    def post(page, body):
        return request(f"{NOVA}/Web-App/KShipProd/search_{page}.asp", body, headers)

    days = {}
    for date in dates:
        legs = []
        for direction, port_key in (("s", "dest_cd"), ("e", "orgn_cd")):
            rows = json.loads(post("ship", {"s_route": "T", "s_dir": direction, "s_date": date,
                                           "tot_mem": 1, "to_cd": "TSU"}))["shipData"]
            legs.append([{"dep": x["dpt_time_str"], "arr": x["arv_time_str"], "port": NOVA_PORTS[x[port_key]],
                          "code": x[port_key], "seats": int(x["avail_seat_cnt"]), "products": x["prod_cnt"],
                          "ship": html.unescape(re.sub(r"<[^>]+>", "", x["SHIP_CDNAME"])).strip()}
                         for x in rows or [] if x[port_key] in NOVA_PORTS])
        choices = same_day_pairs(*legs)
        if not choices:
            continue
        page = post("prod", {"trvDayPlan": "R", "trvPlanFrPlace": "PUS", "trvPlanToPlace": "TSU",
                            "trvPlanSdate": date, "trvPlanEdate": date, "trvMem1": 1, "trvMem2": 0, "trvMem3": 0})
        products = {}
        for code, row in re.findall(r'<li id="sProdList(\d+)"[^>]*>(.*?)</li>', page, re.S):
            name = re.search(r'<span class="ptit">(.*?)</span>', row, re.S)
            if name:
                products[f"P{code}"] = html.unescape(re.sub(r"<[^>]+>", "", name[1])).strip()
        if not products and 'name="trvDayPlan"' not in page:
            raise ValueError("스타라인 왕복 상품 화면 형식 변경")
        costs, best = {}, {}
        for o, b, stay in choices:
            for product, name in products.items():
                seats = min(int(o["products"].get(product, 0)), int(b["products"].get(product, 0)))
                if seats <= 0:
                    continue
                if product not in costs:
                    costs[product] = json.loads(post("price", {"s_date": date, "e_date": date,
                                                             "prod_cd": product[1:], "s_route": "T", "trip_type": "R"}))
                krw, yen = nova_total(costs[product], o["code"])
                ship = o["ship"] if o["ship"] == b["ship"] else f'{o["ship"]} / {b["ship"]}'
                opt = option(f"스타라인 {ship}", {**o, "seats": seats}, {**b, "seats": seats},
                             stay, krw, yen, name, NOVA + "/html/?pcode=24")
                key = (o["port"], ship, bool(opt["pickup"]))
                # 엔화 부가금은 상품과 무관하며 항구별로 같으므로 원화 운임으로 상품을 비교한다.
                if key not in best or (krw, -stay) < (best[key]["krw"], -best[key]["stayH"]):
                    best[key] = opt
        if best:
            days[date] = list(best.values())
    return {"days": days}


# ---------- 고려훼리 (뉴카멜리아, 부산 밤 출항 → 다음 날 하카타 출항) ----------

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


def camellia_times(page):
    """예약 화면 제목에 나오는 그 날짜의 (부산 출항, 하카타 출항) 시각. 하카타발은 낮 12:30이 아닌 야간편도 있다"""
    times = re.findall(r'class="title-dtime">\s*(\d\d:\d\d)', page)
    if len(times) != 2:
        raise ValueError("고려훼리 출항 시각 형식 변경")
    return times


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
        out, back = camellia_times(page)
        days[d] = [{"op": "고려훼리 뉴카멜리아", "port": "하카타", "out": out, "back": back,
                    "stayH": None, "seats": None, "krw": of + rf + krw, "yen": yen, "fare": f"{on} / {rn}",
                    "url": "https://koreaferry.kr/", "pickup": None}]
    return {"days": days}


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
    days, legs = {}, {"out": {}, "back": {}}
    for d in dates:
        outs = gf_legs(request(gf_url("PUS", "FUK", d), headers=GF_HEADERS))
        backs = gf_legs(request(gf_url("FUK", "PUS", d), headers=GF_HEADERS))
        if outs:
            legs["out"][d] = outs
        if backs:
            legs["back"][d] = backs
        ok = pairs(outs, backs)
        if ok:
            o, b, stay = min(ok, key=lambda t: (t[0]["price"] + t[1]["price"], -t[2]))
            opt = option(f'{o["name"]} / {b["name"]}', o, b, stay, o["price"] + b["price"], 0, "편도 2장 합계",
                         gf_url("PUS", "FUK", d, d))
            opt["seats"] = None  # 검색 결과에 잔여석 정보 없음
            days[d] = [opt]
    if not legs["out"] or not legs["back"]:
        raise RuntimeError("Google Flights 결과를 하나도 읽지 못함 (페이지 구조 변경?)")
    return {"days": days, "legs": legs}


# ---------- 국내 가격 ----------

DN_URL = "https://doctornow.co.kr/non-benefit/%EB%B9%84%EB%A7%8C/%EB%A7%88%EC%9A%B4%EC%9E%90%EB%A1%9C/%EB%B6%80%EC%82%B0"


def check_domestic(drug):
    """용량별 4펜 값이 모두 있고, 용량이 오르면 싸지지 않으며, 4펜 값으로 볼 만한 금액이어야 한다"""
    vals = [drug.get(d) for d in DOSES]
    if set(drug) != set(DOSES) or vals != sorted(vals) or not 150000 <= vals[0] <= vals[-1] <= 1500000:
        raise ValueError(f"국내 가격이 이상함: {drug}")
    return drug


def parse_doctornow(text):
    """닥터나우 부산 페이지에서 용량을 고를 때 쓰는 variants.json → 용량마다 부산 최저가 약국(4펜)과 최저 진료비 병원"""
    v = json.loads(text)
    out = {}
    for x in v["variants"].values():
        if x["u"] == "4펜":
            pharmacy, clinic = min(x["ph"], key=lambda r: r[1]), min(x["d"], key=lambda r: r[1])
            out[x["s"].removesuffix("mg")] = {"drug": pharmacy[1], "pharmacy": v["pharmacies"][pharmacy[0]][1],
                                              "consult": clinic[1], "clinic": v["doctors"][clinic[0]][1]}
    check_domestic({d: r["drug"] for d, r in out.items()})
    if not all(0 < r["consult"] <= 100000 for r in out.values()):
        raise ValueError(f"국내 진료비가 이상함: {out}")
    return {"byDose": out}


def domestic():
    return parse_doctornow(request(DN_URL + "/variants.json"))


def board(rows, section, as_of):
    """병원 가격표 페이지 → {per4: {용량: 원}, asOf}"""
    def parse(t):
        sec = t[t.index(section):]
        per4 = {d: int(p.replace(",", "")) for d, p in re.findall(rows, sec)}
        return {"per4": check_domestic(per4), "asOf": "-".join(x.zfill(2) for x in re.search(as_of, t).groups())}
    return parse


BOARDS = {  # prices.json domesticBoards의 id → (페이지, 파서)
    "glp1": ("https://glp1.co.kr/price/compare",
             board(r"마운자로 ([\d.]+)mg \| 4펜 \| ([\d,]+)원", "용량별 가격 비교 | 전국", r"기준일 (\d{4})-(\d+)-(\d+)")),
    "busan": ("https://medisise.co.kr/mounjaro/busan",
              board(r"([\d.]+) \| mg \| 상세 → \| ([\d,]+)원", "용량별 가격표", r"기준: \| (\d{4})년 (\d+)월")),
}


# ---------- 일본 클리닉 공식 페이지 ----------
# 반환: prices(4펜), price2m·price3m(8·12펜 합계가 따로 있을 때), consult, shipping, 이용할 수 없는 날 정보. 모두 세금 포함 엔

DOSES = ["2.5", "5", "7.5", "10", "12.5", "15"]


def page_text(page):
    """HTML → 태그 자리를 ' | '로 바꾼 한 줄 텍스트"""
    t = re.sub(r"(?is)<(script|style|noscript).*?</\1>", " ", page)
    t = html.unescape(re.sub(r"<[^>]+>", "|", t))
    return re.sub(r"\s+", " ", re.sub(r"[\s|]*\|[\s|]*", " | ", t))


def num(pattern, text):
    m = re.search(pattern, text)
    if not m:
        raise ValueError(f"페이지에서 못 찾음: {pattern}")
    return int(m[1].replace(",", "")) if m.groups() else 0


def table(pattern, text, *mult):
    """(용량, 금액…) 행 → 금액 열마다 {용량: 금액 × mult}"""
    rows = [(r[0].removesuffix(".0"), r[1:]) for r in re.findall(pattern, text)]
    return [{d: int(v[i].replace(",", "")) * m for d, v in reversed(rows)} for i, m in enumerate(mult)]


def slim(t, today):
    sec = t[t.index("2~5개월 (월 가격)"):]
    p1, p2 = table(r"([\d.]+)mg \| ([\d,]+)엔 \| ([\d,]+)엔", sec[:sec.index("총액은")], 1, 1)
    return {"prices": p1, "price2m": {d: v * 2 for d, v in p2.items()}, "price3m": {d: v * 3 for d, v in p2.items()},
            "consult": num(r"진찰료 \(처방이 결정된 경우\) \| ([\d,]+)엔", t)}


def mirai(t, today):
    return {"prices": table(r"마운자로 ([\d.]+)mg 4펜\(1개월분\) \| ([\d,]+)円", t, 1)[0], "consult": num(r"초회 상담료 \| ([\d,]+)円", t)}


BABA_RSV = "https://select-type.com/rsv/"


def baba(t, today):
    sec = t[t.index("マンジャロ注射（"):]
    cal = request(BABA_RSV + "?id=kMqp7M4u8eM")
    # 다음 달 달력은 같은 폼에 ym을 바꿔 POST해야 볼 수 있다. 코스 id와 ym 값은 이번 달 화면에서 읽는다
    cid, nym = (re.search(p, cal)[1] for p in (r'name="c_id"[^>]*value="(\d+)"', r'id="link_nym_id" value="([^"]+)"'))
    nxt = request(BABA_RSV + "index.php", {"id": "kMqp7M4u8eM", "c_id": cid, "mode": "1", "ym": nym, "pl": "cal_area"})
    first = today.replace(day=1)
    after = (first + dt.timedelta(days=62)).replace(day=1)  # 다음 달이 끝나는 날의 다음 날
    return {"prices": table(r"マンジャロ皮下注([\d.]+)mg（1箱2本組） \| ([\d,]+)円", sec, 2)[0],
            "consult": num(r"初診 \| ([\d,]+)円", sec), "slots": baba_slots([cal, nxt]),
            "slotsRange": [first.isoformat(), (after - dt.timedelta(days=1)).isoformat()]}


def baba_slots(pages):
    """예약 달력 HTML 목록 → {날짜: [예약 가능한 시각]}. 달력에 칸이 하나도 없으면 형식이 바뀐 것"""
    cells = [c for page in pages for c in
             re.findall(r'rl_\d+_(\d{10})"[^>]*>.*?res-label-seats">(.*?)</span>', page, re.S)]
    if not cells:
        raise ValueError("바바 예약 달력 형식 변경")
    out = {}
    for ts, state in cells:
        if "受付中" in state or "残りわずか" in state:
            d = dt.datetime.fromtimestamp(int(ts), KST)
            out.setdefault(d.date().isoformat(), []).append(d.strftime("%H:%M"))
    return out


def mbcf(t, today):
    return {"prices": table(r"([\d.]+)mg \| 1本あたり (?:(?!1本あたり).)*?1か月分（4本） \| [\d,]+(?: \|)? ?円 \| ([\d,]+)円", t, 1)[0],
            "consult": num("ご購入頂いた場合は診察料は不要", t)}


def nanairo(t, today):
    p1, p3 = table(r"([\d.]+) ?mg ([\d,]+)엔[／/]([\d,]+)엔", t, 4, 1)
    days = re.search(r"([月火水木金土日祝]+)はお休み", t)
    if not days:
        raise ValueError("나나이로 휴진일 문구 변경")
    return {"prices": p1, "price3m": p3, "consult": num("진료비는 무료", t),
            "closedDays": ["日月火水木金土".index(x) for x in days[1] if x != "祝"], "closedHolidays": "祝" in days[1]}


def fontana(t, today):
    p1, p3 = table(r"([\d.]+)mg \| ¥([\d,]+) \| ¥([\d,]+) \|", t, 1, 1)
    return {"prices": p1, "price3m": p3, "consult": num(r"초진료·재진료 \| 무료", t)}


def cococell(t, today):
    return {"prices": table(r"마운자로 ([\d.]+)mg \| 4개\(4주분\) \| ¥([\d,]+)", t, 1)[0], "consult": num(r"진찰료 \| — \| 무료", t)}


def ub(t, today):
    base = num(r"쿨배송료 ¥([\d,]+)를 포함한 총액", t)  # 표의 총액에는 간토 배송비가 들어 있어 뺀다
    by = {}
    for pens, dose, total in re.findall(r"(\d+)개 / ([\d.]+)mg×\d+ \| ¥([\d,]+)", t):
        by.setdefault(pens, {})[dose] = int(total.replace(",", "")) - base
    out = {"prices": by["4"], "price2m": by["8"], "price3m": by["12"], "consult": num(r"해외 거주 ¥([\d,]+)", t),
           "shipping": num(r"규슈・오키나와¥([\d,]+)", t), "leadDays": num(r"수령 희망일 (\d+)일 이상 전", t)}
    m = re.search(r"(\d+)월 (\d+)일\(.\)~(\d+)월 (\d+)일\(.\)은 연말연시로 휴진", t)
    if m:  # 휴진이 끝나고 규슈까지 배송되는 3일 뒤까지 받을 수 없다
        y = today.year - (today.month == 1)
        end = dt.date(y + (int(m[3]) < int(m[1])), int(m[3]), int(m[4])) + dt.timedelta(days=3)
        out["skip"] = [dt.date(y, int(m[1]), int(m[2])).isoformat(), end.isoformat()]
    return out


CLINICS = {
    "slim": ("https://kr.slim-clinic.beauty/articles/mounjaro-guide/", slim),
    "mirai": ("https://miraimedical.com/treatment/online/diet/kr/", mirai),
    "baba": ("https://baba-totalcareclinic.com/private-practice/", baba),
    "mbcf": ("https://www.mbcf.jp/treatmentmenu/glp-1-%e3%83%a1%e3%83%87%e3%82%a3%e3%82%ab%e3%83%ab%e3%83%80%e3%82%a4%e3%82%a8%e3%83%83%e3%83%88"
             "%e3%80%80%e3%80%80%ef%bc%9c%e3%82%aa%e3%83%b3%e3%83%a9%e3%82%a4%e3%83%b3%e8%a8%ba%e7%99%82%e5%af%be/", mbcf),
    "nanairo": ("https://nana.clinic/?p=5027", nanairo),
    "fontana": ("https://fontana-clinic.jp/kr/", fontana),
    "cococell": ("https://cococell-clinic.or.jp/mounjaro-ko/", cococell),
    "ub": ("https://ubclinic-online.netlify.app/ko/", ub),
}


def check_prices(rec, prev=None):
    """엉뚱한 숫자를 가격으로 읽었으면 예외. 용량이 오르면 비싸지고, 직전 값의 절반~두 배 안이어야 한다"""
    p = rec["prices"]
    vals = [p[d] for d in DOSES if d in p]
    if "2.5" not in p or vals != sorted(vals) or not all(3000 <= v <= 200000 for v in vals):
        raise ValueError(f"가격이 이상함: {p}")
    for key, months in (("price2m", 2), ("price3m", 3)):
        if any(not 0.6 * p[d] * months <= v <= p[d] * months for d, v in rec.get(key, {}).items()):
            raise ValueError(f"{key}가 이상함: {rec[key]}")
    for d, v in p.items():
        if prev and d in prev["prices"] and not 0.5 <= v / prev["prices"][d] <= 2:
            raise ValueError(f"{d}mg 가격이 급변: {prev['prices'][d]} → {v}")
    return rec


def holidays():
    return sorted(json.loads(request("https://holidays-jp.github.io/api/v1/date.json")))


# ---------- 실행 ----------

SOURCES = [  # (출처 id, 경로 키, 함수)
    ("daea", "busan-ferry-tsu", daea),
    ("panstar", "busan-ferry-tsu", panstar),
    ("nova", "busan-ferry-tsu", nova),
    ("camellia", "busan-ferry-fuk", camellia),
    ("google", "busan-air", google_flights),
]
FRESH_H, ALERT_H = 18, 48  # 이 시간 안에 성공했으면 다시 조회하지 않음 / 이만큼 실패가 이어지면 알림
# 저장 형식이 바뀐 출처는 최근 값이라도 다시 조회한다
VALID = {"google": lambda r: "legs" in r,
         "camellia": lambda r: all(re.fullmatch(r"\d\d:\d\d", o["back"]) for opts in r["days"].values() for o in opts)}


def age_h(st, now):
    return (now - dt.datetime.fromisoformat(st["at"])).total_seconds() / 3600 if st.get("at") else float("inf")


def collect(key, fn, prev, old_status, status, now, force=False, valid=lambda v: True):
    """한 출처 수집. 최근에 성공했거나(직전 값이 저장 형식에 맞을 때) 이번에 실패하면 직전 값을 그대로 쓴다"""
    st = old_status.get(key, {})
    if prev is not None and not force and st.get("ok") and age_h(st, now) < FRESH_H and valid(prev):
        status[key] = st
        return prev
    try:
        value = fn()
        status[key] = {"ok": True, "at": now.isoformat(timespec="minutes")}
        return value
    except Exception as e:
        print(f"[{key}] 실패: {e!r}", file=sys.stderr)
        status[key] = {**st, "ok": False, "error": str(e)[:200]}
        return prev


def main():
    now = dt.datetime.now(KST)
    try:
        old = json.load(open(OUT, encoding="utf-8"))
    except (FileNotFoundError, ValueError):
        old = {}
    if "--check" in sys.argv:  # 워크플로의 마지막 단계: 오래 실패한 출처가 있으면 실패로 알린다
        late = {k: st.get("error") for k, st in old.get("status", {}).items() if age_h(st, now) > ALERT_H}
        sys.exit(f"{ALERT_H}시간 넘게 갱신되지 않은 출처: {late}" if late else 0)

    dates = [(now.date() + dt.timedelta(days=i)).isoformat() for i in range(1, DAYS + 1)]
    status, old_status, force = {}, old.get("status", {}), "--force" in sys.argv
    run = lambda key, fn, prev, valid=lambda v: True: collect(key, fn, prev, old_status, status, now, force, valid)
    old_src, old_clinics = old.get("bySource", {}), old.get("clinics", {})
    out = {
        "bySource": {sid: {"route": route, **(run(sid, lambda: fn(dates), old_src.get(sid), VALID.get(sid, lambda r: True))
                                      or {"days": {}})}
                     for sid, route, fn in SOURCES},
        "clinics": {cid: run(f"clinic:{cid}", lambda: check_prices(fn(page_text(request(url)), now.date()), old_clinics.get(cid)),
                             old_clinics.get(cid)) for cid, (url, fn) in CLINICS.items()},
        "domestic": run("doctornow", domestic, old.get("domestic"), lambda d: isinstance(d["byDose"].get("2.5"), dict)),
        "boards": {bid: run(f"board:{bid}", lambda: fn(page_text(request(url))), old.get("boards", {}).get(bid))
                   for bid, (url, fn) in BOARDS.items()},
        "holidays": run("holidays", holidays, old.get("holidays")),
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"updatedAt": now.isoformat(timespec="minutes"), "status": status, **out}, f, ensure_ascii=False, indent=1)
    print(json.dumps(status, ensure_ascii=False))


if __name__ == "__main__":
    main()
