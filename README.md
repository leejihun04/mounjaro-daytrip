# 마운자로 일본 당일치기 계산기 (후쿠오카·대마도)

**서비스 주소: https://leejihun04.github.io/mounjaro-daytrip/**

마운자로를 **국내 약국에서 살 때**와 **부산에서 후쿠오카·대마도 당일치기(항공·배)로 사 올 때**의 총비용을 경로별·클리닉별로 비교하는 정적 웹 페이지입니다.
[busan-25-pharmacy-map](https://github.com/leejihun04/busan-25-pharmacy-map)의 후속으로, 국내가에 부산 25% 적립(동백전 + 페이스사인)을 반영해 비교할 수도 있습니다.

> ⚠️ 비공식 참고용입니다. 가격·예약·반입 규정은 바뀔 수 있으니 출발 전에 클리닉과 관세청에 직접 확인하세요.

## 비교하는 경로 (부산 출발)

| 경로 | 받는 방식 | 교통비 출처 |
|---|---|---|
| 김해 → 후쿠오카 · 항공 당일 | 후쿠오카 클리닉 대면 진료 | Travelpayouts 캐시 최저가 (토큰 없으면 참고값 15만 원) |
| 부산항 → 후쿠오카 · 배(뉴카멜리아) | 〃 (선내 1박, 당일 불가) | 고려훼리 예약 화면 |
| 부산항 → 대마도 · 배 당일 | 일본 클리닉 온라인 진료 → 미쓰시마 야마토 영업소 수령 | 대아고속 씨플라워 · 팬스타 쓰시마링크 예약 시스템 |

## 운임 자동 수집

`collector/collect_fares.py`가 매일 05:00(KST)에 GitHub Actions에서 실행됩니다. 향후 45일의 운임·잔여석을 `web/data/fares.json`에 저장하고 커밋한 뒤 Pages를 다시 배포합니다.

- 배편은 같은 날 갔다가 돌아올 수 있고 현지에 3시간 이상 머무는 조합만 남깁니다. 잔여석이 0인 편은 뺍니다.
- 출처 하나가 실패하면 그 출처만 직전 값을 유지합니다. 실패 여부는 `fares.json`의 `status`에 기록됩니다.
- 항공권은 저장소 Secret `TRAVELPAYOUTS_TOKEN`이 있어야 수집합니다. [Travelpayouts](https://www.travelpayouts.com/)에 가입하고 Aviasales 프로그램을 연결한 뒤 API 토큰을 Settings → Secrets → Actions에 등록하세요.
- 스타라인 노바호는 공식 온라인 예약이 없어서 빠져 있습니다.
- 수동 실행: Actions → Pages → Run workflow, 또는 로컬에서 `python3 collector/collect_fares.py` (약 6분).

## 계산식

- 일본 총액 = (클리닉 약값 × 개월 + 초진료 + 배송비) × 엔화 환율 + 왕복 교통비 + 현지 경비
  - 3개월(12펜) 묶음가가 있으면 묶음가를 씁니다.
- 국내 총액 = 국내 4펜 가격 × 개월 × (1 − 적립률)
- 수량은 최대 3개월(12펜)입니다. 2026-11-12부터 시행된 자가치료용 의약품 휴대 반입 한도를 따랐습니다.
- 환율은 [Frankfurter](https://frankfurter.dev)(ECB 기준)에서 실시간으로 받아옵니다. 실패하면 `prices.json`의 고정값을 씁니다.

## 구조

```
web/
├── index.html
├── app.js            # 화면
├── calc.js           # 순수 계산 함수 (테스트 대상)
├── style.css
└── data/
    ├── prices.json   # 경로·클리닉·국내가·출처 (수동 갱신)
    └── fares.json    # 교통편 운임·잔여석 (매일 자동 수집)
collector/collect_fares.py
test/calc.test.mjs, test/test_collect.py
.github/workflows/pages.yml  # main에 push → 테스트 → GitHub Pages 배포
```

## 실행 · 테스트

```bash
cd web && python3 -m http.server 8080   # http://localhost:8080
node --test test/calc.test.mjs
python3 -m unittest discover -s test -p 'test_*.py'
```

배포는 GitHub Pages입니다. `main`에 push하거나 매일 수집이 끝나면 Actions가 테스트를 돌리고 통과하면 `web/`을 배포합니다. 테스트가 실패하면 배포되지 않습니다.

## 데이터 갱신

`web/data/prices.json`을 직접 고칩니다. 클리닉 가격은 Weblio ケア와 메디시스 비교 글을, 국내가는 닥터나우와 데일리팜 기사를 근거로 했습니다. 출처 목록은 파일 안 `sources`에 있습니다. 가격을 바꾸면 `updatedAt`도 함께 바꾸세요.
