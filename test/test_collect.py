import contextlib
import datetime as dt
import io
import json
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "collector"))
import collect_fares as c  # noqa: E402


def leg(dep, arr, port="이즈하라", seats=5):
    return {"dep": dep, "arr": arr, "port": port, "seats": seats}


class Pairs(unittest.TestCase):
    def test_stay_port_and_seats(self):
        outs = [leg("08:40", "10:00"), leg("09:40", "11:10", "히타카츠")]
        backs = [leg("12:00", "13:20"), leg("15:30", "17:50"), leg("16:20", "17:50", "히타카츠", 0)]
        got = [(o["dep"], b["dep"], s) for o, b, s in c.pairs(outs, backs)]
        # 12:00 귀국편은 체류 2시간이라 제외, 히타카츠 귀국편은 잔여석 0이라 제외
        self.assertEqual(got, [("08:40", "15:30", 5.5)])

    def test_fukuoka_clinic_window(self):
        f = lambda dep, arr: leg(dep, arr, "후쿠오카")
        early, late = f("07:00", "07:55"), f("15:55", "16:55")
        backs = [f("11:00", "11:55"), f("16:00", "17:00"), f("21:05", "22:05")]
        got = [(o["arr"], b["dep"]) for o, b, _ in c.pairs([early, late], backs)]
        # 07:55 도착→11:00 출발: 텐진 도착 10:00(개원), 공항으로 09:00에 떠나야 해서 불가
        # 16:55 도착→21:05 출발: 텐진 18:10 도착인데 18:00 마감이라 불가
        self.assertEqual(got, [("07:55", "16:00"), ("07:55", "21:05")])
        self.assertEqual(c.pickup_text(early, backs[1]), "텐진·하카타 클리닉 10:00–14:00")
        self.assertIsNone(c.pickup_text(late, backs[2]))


class Camellia(unittest.TestCase):
    ROW = '<tr class="plan class-40"><span class="plan-name">{n} <br>x</span><b class="lead">{p}</b>{inp}{sold}</tr>'

    def row(self, n, p, bookable=True, sold=False):
        inp = f'<input data-kbn="1" data-kbnname="성인" data-fare="{p}">' if bookable else "입력하신 인원으로는 예약 하실 수 없습니다."
        return self.ROW.format(n=n, p=p, inp=inp, sold="매진" if sold else "")

    def test_rows(self):
        html = self.row("2등 일반실", 60000) + self.row("2등 침대실", 75000, sold=True) + self.row("1등 2인실", 90000, bookable=False)
        self.assertEqual(c.camellia_rows("<table>" + html), [("2등 일반실", 60000)])

    def test_fees_from_page_and_default(self):
        page = "[SystFuelKr] => 15000 [SystDepTax] => 6000 [SystFund] => 1000 [SystFuelJp] => 1500"
        self.assertEqual(c.camellia_fees(page), (22000, 1500 + 500 + 3000))
        self.assertEqual(c.camellia_fees(""), (21000, 4900))

    def test_times_per_date_and_old_format_is_refetched(self):
        page = '<span class="title-dtime">\r\n\t20:00 출항\t</span> <span class="title-dtime">\r\n\t12:30\t</span>'
        self.assertEqual(c.camellia_times(page), ["20:00", "12:30"])
        with self.assertRaises(ValueError):
            c.camellia_times("<html></html>")
        valid = c.VALID["camellia"]
        self.assertTrue(valid({"days": {"2026-12-21": [{"back": "12:30"}]}}))
        self.assertFalse(valid({"days": {"2026-12-21": [{"back": "12-22 낮 하카타 출항"}]}}))


class Nova(unittest.TestCase):
    # 선사 search_price.asp 응답 형식 (히타카츠 부분)
    COST = {"HTK_s": "40000|40000|40000", "HTK_e": "40000|40000|40000", "HTK_oil_s": 13000, "HTK_tmn_s": 7000,
            "HTK_oil_e": 13000, "HTK_oilreq_e": 1, "HTK_tmn_e": 500, "HTK_tmnreq_e": 0}

    def test_total_splits_won_and_yen(self):
        self.assertEqual(c.nova_total(self.COST, "HTK"), (113000, 3500))
        with self.assertRaises(ValueError):
            c.nova_total({**self.COST, "HTK_s": "0|0|0", "HTK_e": "0|0|0"}, "HTK")

    def test_product_needs_seats_both_ways(self):
        ship = lambda dep, arr, frm, to, seats: {"dpt_time_str": dep, "arv_time_str": arr, "orgn_cd": frm, "dest_cd": to,
            "avail_seat_cnt": 40, "SHIP_CDNAME": "<font>NOVA</font>", "prod_cnt": seats}
        prices = []

        def request(url, body, headers):
            if "search_ship" in url:
                return json.dumps({"shipData": [ship("09:10", "10:20", "PUS", "HTK", {"P001": 9, "P002": 5})] if body["s_dir"] == "s"
                                   else [ship("15:50", "17:20", "HTK", "PUS", {"P001": 0, "P002": 3})]})
            if "search_prod" in url:
                return "".join(f'<li id="sProdList{n}"><span class="ptit">상품{n}</span></li>' for n in ("001", "002"))
            prices.append(body["prod_cd"])
            return json.dumps(self.COST)

        with mock.patch.object(c, "request", request):
            [opt] = c.nova(["2026-12-13"])["days"]["2026-12-13"]
        self.assertEqual(prices, ["002"])  # 001은 귀국편 잔여석이 없다
        self.assertEqual((opt["op"], opt["port"], opt["fare"], opt["seats"], opt["krw"], opt["yen"]),
                         ("스타라인 NOVA", "히타카츠", "상품002", 3, 113000, 3500))
        self.assertIsNone(opt["pickup"])  # 미쓰시마 왕복 이동을 빼면 1시간뿐이라 배값만 보여 준다


class Panstar(unittest.TestCase):
    def test_cheapest_grade_skips_sold_out_and_adds_taxes(self):
        age = lambda p: [{"ageFrom": 12, "ageTo": None, "price": p}, {"ageFrom": 2, "ageTo": 12, "price": 1}]
        grades = [{"passTypes": [
            {"name": "특가", "availableCabinCount": 0, "pricesByAge": age(19500), "taxes": []},
            {"name": "일반", "availableCabinCount": 27, "pricesByAge": age(90000),
             "taxes": [{"taxesByAge": age(13600)}, {"taxesByAge": age(25500)}]},
        ]}]
        self.assertEqual(c.cheapest_grade(grades), (90000 + 13600 + 25500, "일반", 27))
        self.assertIsNone(c.cheapest_grade([]))

    def test_rsc_data(self):
        self.assertEqual(c.rsc_data('0:{"a":"$@1"}\n1:{"code":1,"data":[1]}'), {"code": 1, "data": [1]})


class GoogleFlights(unittest.TestCase):
    def label(self, price, air, dep, arr):
        return (f'<li aria-label="최저가는 {price} 대한민국 원입니다. {air}의 직항 항공편입니다. 수요일, 12월 16 {dep}에 '
                f'김해국제공항에서 출발하여 수요일, 12월 16 {arr}에 후쿠오카 공항에 도착합니다. 총 비행 시간은 1시간입니다." >')

    def test_legs_parse_ampm_and_dedupe(self):
        page = (self.label(92987, "이스타항공", "오후 4:00", "오후 5:05") * 2
                + self.label(149811, "이스타항공", "오전 9:40", "오전 10:55")
                + self.label(1, "X", "오후 12:30", "오전 12:05") + '<b aria-label="92987 대한민국 원">')
        self.assertEqual([(l["dep"], l["arr"], l["price"], l["name"]) for l in c.gf_legs(page)],
                         [("16:00", "17:05", 92987, "이스타항공"), ("09:40", "10:55", 149811, "이스타항공"),
                          ("12:30", "00:05", 1, "X")])

    def test_empty_flight_day_does_not_discard_other_dates(self):
        dates = ["2026-12-16", "2026-12-17"]
        page = self.label(90000, "A", "오전 8:00", "오전 9:00")
        with mock.patch.object(c, "request", side_effect=["", page, page, ""]):
            result = c.google_flights(dates)
        self.assertEqual(list(result["legs"]["out"]), [dates[1]])
        self.assertEqual(list(result["legs"]["back"]), [dates[0]])
        with mock.patch.object(c, "request", side_effect=[page, ""]):
            with self.assertRaises(RuntimeError):
                c.google_flights(dates[:1])

    def test_return_leg_airport_name_with_space(self):
        page = ('<li aria-label="최저가는 104000 대한민국 원입니다. 에어부산의 직항 항공편입니다. 수요일, 12월 16 오후 7:30에 '
                '후쿠오카 공항에서 출발하여 수요일, 12월 16 오후 8:25에 김해국제공항에 도착합니다." >')
        self.assertEqual([(l["dep"], l["arr"], l["price"]) for l in c.gf_legs(page)], [("19:30", "20:25", 104000)])


class Domestic(unittest.TestCase):
    PRICES = {"2.5": 275500, "5": 369000, "7.5": 521000, "10": 521000, "12.5": 675000, "15": 675000}

    def variants(self, **prices):
        rows = {f"185|{d}": {"u": "4펜", "s": f"{d}mg", "ph": [["1", p], ["2", p - 500]], "d": [["8", 15000, None], ["9", 10000, 299000]]}
                for d, p in {**self.PRICES, **prices}.items() if p}
        rows["186|2.5"] = {"u": "8펜", "s": "2.5mg", "ph": [["1", 1]], "d": []}
        return json.dumps({"variants": rows, "pharmacies": {"1": ["가", "금정구"], "2": ["나", "북구"]},
                           "doctors": {"8": ["다", "부산진구"], "9": ["라", "해운대구"]}})

    def test_busan_lowest_per_dose(self):
        got = c.parse_doctornow(self.variants())["byDose"]
        self.assertEqual(got["5"], {"drug": 368500, "pharmacy": "북구", "consult": 10000, "clinic": "해운대구"})
        self.assertEqual(set(got), set(c.DOSES))
        for bad in ({"15": None}, {"15": 590000}, {"2.5": 2900}):  # 용량 누락, 용량이 큰데 더 쌈, 약값이 아닌 숫자
            with self.assertRaises(ValueError):
                c.parse_doctornow(self.variants(**bad))

    def test_boards(self):
        won = {d: f"{p:,}" for d, p in self.PRICES.items()}
        glp1 = "기준일 2026-11-26 | 용량별 가격 비교 | 전국에서 | " + " | ".join(
            f"마운자로 {d}mg | 4펜 | {p}원 | 999,000원 | 마운자로 {d}mg | 8펜 | 1,999,000원" for d, p in won.items())
        self.assertEqual(c.BOARDS["glp1"][1](glp1), {"per4": self.PRICES, "asOf": "2026-11-26"})
        medi = "용량별 가격표 | 기준: | 2026년 8월 | " + " | ".join(f"{d} | mg | 상세 → | {p}원 | 999,000원" for d, p in won.items())
        self.assertEqual(c.BOARDS["busan"][1](medi), {"per4": self.PRICES, "asOf": "2026-08"})
        with self.assertRaises(ValueError):
            c.BOARDS["busan"][1](medi.replace("15 | mg", "15 mg"))


class ClinicPages(unittest.TestCase):
    def test_page_text_and_table(self):
        page = "<p>마운자로 <b>2.5mg</b> 4펜(1개월분)</p><table><tr><td>12,000</td><td>円</td></tr></table><script>x()</script>"
        t = c.page_text(page)
        self.assertEqual(t.strip(), "| 마운자로 | 2.5mg | 4펜(1개월분) | 12,000 | 円 |")  # 태그 자리마다 구분자
        self.assertEqual(c.table(r"([\d.]+)mg \| 4펜\(1개월분\) \| ([\d,]+) \| 円", t, 2), [{"2.5": 24000}])
        self.assertEqual(c.num(r"초진 \| ([\d,]+)엔", "초진 | 2,200엔"), 2200)
        self.assertEqual(c.num("진료비는 무료", "진료비는 무료"), 0)
        with self.assertRaises(ValueError):
            c.num(r"초진 \| ([\d,]+)엔", "초진 | 무료")

    def test_check_prices_rejects_odd_values(self):
        rec = {"prices": {"2.5": 10000, "5": 20000}, "price3m": {"2.5": 27000}}
        self.assertIs(c.check_prices(rec), rec)
        self.assertIs(c.check_prices(rec, rec), rec)
        for bad in ({"prices": {"5": 20000}},                                 # 2.5mg이 없음
                    {"prices": {"2.5": 20000, "5": 10000}},                   # 용량이 커지는데 싸짐
                    {"prices": {"2.5": 10000}, "price3m": {"2.5": 1000}},     # 묶음가가 너무 싸짐
                    {"prices": {"2.5": 30000}}):                              # 직전 값의 세 배
            with self.assertRaises(ValueError, msg=bad):
                c.check_prices(bad, rec)
        grown = {"prices": {"2.5": 15000}}
        self.assertIs(c.check_prices(grown, rec), grown)  # 1.5배 오른 정상 변동은 받는다

    def test_baba_slots_keep_open_slots_only(self):
        at = lambda h: int(dt.datetime(2026, 12, 4, h, tzinfo=c.KST).timestamp())
        cell = lambda h, state: f'<a class="rl_9_{at(h)}"><div><span class="res-label-seats">{state}</span></div></a>'
        page = cell(10, "受付中") + cell(12, "残りわずか") + cell(15, "受付締切")
        self.assertEqual(c.baba_slots(["<html></html>", page]), {"2026-12-04": ["10:00", "12:00"]})
        with self.assertRaises(ValueError):  # 달력에 칸이 하나도 없으면 페이지가 바뀐 것
            c.baba_slots(["<html></html>"])


class Collect(unittest.TestCase):
    def test_recent_success_is_skipped_and_failure_keeps_previous_value(self):
        now = dt.datetime(2026, 12, 3, 18, tzinfo=c.KST)
        self.assertEqual(c.age_h({"at": "2026-12-03T10:00+09:00"}, now), 8)
        self.assertEqual(c.age_h({}, now), float("inf"))
        old = {"fresh": {"ok": True, "at": "2026-12-03T10:00+09:00"}, "stale": {"ok": True, "at": "2026-12-01T10:00+09:00"}}
        status, calls = {}, []
        ok = lambda: (calls.append(1), "new")[1]
        bad = lambda: (_ for _ in ()).throw(ValueError("페이지 형식 변경"))
        run = lambda key, fn, prev, **kw: c.collect(key, fn, prev, old, status, now, **kw)

        self.assertEqual(run("fresh", ok, "old"), "old")            # 18시간 안에 성공했으면 다시 조회하지 않는다
        self.assertEqual(run("stale", ok, "old"), "new")            # 오래됐으면 다시 조회
        self.assertEqual(run("stale", bad, "old"), "old")           # 실패하면 직전 값
        self.assertEqual(run("none", bad, None), None)              # 직전 값도 없으면 없음
        self.assertEqual(calls, [1])
        self.assertEqual(status["fresh"], old["fresh"])
        self.assertEqual(status["stale"], {"ok": False, "at": "2026-12-01T10:00+09:00", "error": "페이지 형식 변경"})
        self.assertEqual(status["none"], {"ok": False, "error": "페이지 형식 변경"})
        self.assertEqual(run("fresh", ok, "old", force=True), "new")                      # --force
        self.assertEqual(run("fresh", ok, "old", valid=lambda v: v == "new"), "new")      # 직전 값이 옛 저장 형식
        self.assertEqual(calls, [1, 1, 1])


class Main(unittest.TestCase):
    """main() 줄기: 처음엔 전부 조회, 18시간 안에 다시 실행하면 건너뜀, 실패하면 직전 값 유지, --check는 오래 실패한 출처만 알림"""

    def test_main(self):
        calls = []

        def fn(name, value):
            def f(*args):
                calls.append(name)
                if name in failing:
                    raise ValueError("페이지 형식 변경")
                return value
            return f

        failing = set()
        legs = {"out": {"2027-01-01": [{"dep": "07:00", "arr": "07:55", "price": 1, "name": "A"}]}, "back": {}}
        src = [("daea", "busan-ferry-tsu", fn("daea", {"days": {"2027-01-01": [{"krw": 1}]}})),
               ("google", "busan-air", fn("google", {"days": {}, "legs": legs}))]
        clinics = {"slim": ("u", fn("slim", {"prices": {"2.5": 10000}})), "ub": ("u", fn("ub", {"prices": {"2.5": 9000}}))}
        patches = lambda argv: [mock.patch.object(c, "OUT", path), mock.patch.object(c, "SOURCES", src),
                                mock.patch.object(c, "request", lambda url, *a, **kw: "<html></html>"),  # 네트워크 없음
                                mock.patch.object(c, "CLINICS", clinics), mock.patch.object(c, "BOARDS", {}), mock.patch.object(c, "domestic", fn("doctornow", {"byDose": {"2.5": {}}})),
                                mock.patch.object(c, "holidays", fn("holidays", ["2027-01-11"])),
                                mock.patch.object(c.sys, "argv", ["collect_fares.py", *argv]),
                                contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO())]
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "fares.json")

            def run(*argv, **kw):
                failing.clear(), failing.update(kw.pop("fail", ()))
                with contextlib.ExitStack() as stack:
                    for p in patches(argv):
                        stack.enter_context(p)
                    try:
                        c.main()
                    except SystemExit as e:
                        return e.code
                with open(path) as f:
                    return json.load(f)

            first = run()
            self.assertEqual(sorted(calls), ["daea", "doctornow", "google", "holidays", "slim", "ub"])
            self.assertEqual(first["bySource"]["google"]["legs"], legs)
            self.assertEqual(list(first), ["updatedAt", "status", "bySource", "clinics", "domestic", "boards", "holidays"])
            self.assertEqual(first["bySource"]["daea"], {"route": "busan-ferry-tsu", "days": {"2027-01-01": [{"krw": 1}]}})
            self.assertTrue(all(st["ok"] for st in first["status"].values()))

            run()  # 직전 성공이 18시간 안이라 아무것도 조회하지 않는다
            self.assertEqual(len(calls), 6)

            forced = run("--force", fail={"google", "slim"})
            self.assertEqual(len(calls), 12)
            self.assertFalse(forced["status"]["google"]["ok"])
            self.assertIn("형식 변경", forced["status"]["clinic:slim"]["error"])
            self.assertTrue(forced["status"]["daea"]["ok"])
            self.assertEqual(forced["clinics"]["slim"], first["clinics"]["slim"])  # 실패해도 직전 값
            # 옛 저장 형식(편 목록 없음)의 항공값은 최근에 성공했더라도 다시 조회한다
            with open(path) as f:
                old = json.load(f)
            old["bySource"]["google"] = {"route": "busan-air", "days": {}}
            old["status"]["google"] = {"ok": True, "at": "2026-12-03T17:00+09:00"}
            with open(path, "w") as f:
                json.dump(old, f)
            calls.clear()
            self.assertEqual(run()["bySource"]["google"]["legs"], legs)
            self.assertEqual(calls, ["google", "slim"])  # slim은 직전 실행에서 실패해 재시도, 나머지는 건너뜀
            self.assertEqual(forced["clinics"]["ub"], first["clinics"]["ub"])
            self.assertEqual(run("--check"), 0)                                    # 아직 48시간이 지나지 않았다

            with open(path) as f:
                stale = json.load(f)
            stale["status"]["google"]["at"] = "2026-11-01T00:00+09:00"
            with open(path, "w") as f:
                json.dump(stale, f)
            self.assertIn("google", run("--check"))                                # 오래 실패한 출처만 알린다


if __name__ == "__main__":
    unittest.main()
