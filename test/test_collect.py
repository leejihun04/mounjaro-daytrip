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


class Flights(unittest.TestCase):
    def test_legs_grouped_by_kst_date(self):
        data = [{"departure_at": "2026-12-05T08:00:00+09:00", "duration_to": 55, "price": 45000, "airline": "BX",
                 "flight_number": "142", "link": "/s"}]
        legs = c.flight_legs(data)
        self.assertEqual(legs["2026-12-05"][0]["arr"], "08:55")
        self.assertEqual(legs["2026-12-05"][0]["price"], 45000)


if __name__ == "__main__":
    unittest.main()
