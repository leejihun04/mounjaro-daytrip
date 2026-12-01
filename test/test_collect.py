import os
import sys
import unittest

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

    def test_return_leg_airport_name_with_space(self):
        page = ('<li aria-label="최저가는 104000 대한민국 원입니다. 에어부산의 직항 항공편입니다. 수요일, 12월 16 오후 7:30에 '
                '후쿠오카 공항에서 출발하여 수요일, 12월 16 오후 8:25에 김해국제공항에 도착합니다." >')
        self.assertEqual([(l["dep"], l["arr"], l["price"]) for l in c.gf_legs(page)], [("19:30", "20:25", 104000)])


class Doctornow(unittest.TestCase):
    MD = """기준: 2026-12-01 · 닥터나우 등록 가격
**마운자로 처방 진료비 비교**
| 구분 | 4펜 처방 | 8펜 처방 | 12펜 처방 |
|---|---|---|---|
| 닥터나우 | 2,900원 | 5,000원 | 5,000원 |
| 부산 평균 | 21,200원 | 41,000원 | 48,630원 |
**마운자로 약 값 비교**
| 구분 | 4 펜 처방 | 8 펜 처방 | 12 펜 처방 |
|---|---|---|---|
| 닥터나우 | 275,500원 | 552,000원 | 828,000원 |
| 부산 평균 | 293,720원 | 587,240원 | 872,960원 |
"""

    def test_parse(self):
        d = c.parse_doctornow(self.MD)
        self.assertEqual(d["date"], "2026-12-01")
        self.assertEqual(d["drug"], {"min": [275500, 552000, 828000], "avg": [293720, 587240, 872960]})
        self.assertEqual(d["consult"]["avg"], [21200, 41000, 48630])

    def test_format_change_raises(self):
        with self.assertRaises(Exception):
            c.parse_doctornow(self.MD.replace("| 부산 평균 | 293,720원 | 587,240원 | 872,960원 |", ""))


if __name__ == "__main__":
    unittest.main()
