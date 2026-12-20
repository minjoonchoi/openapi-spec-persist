# openapi-spec-persist

OpenAPI·Swagger JSON이나 백엔드 코드에서 엔드포인트와 요청·응답 필드를 추출하고, 접근 제어에 사용할 리소스 ID를 관리하는 단일 HTML 앱입니다.

## 실행

[index.html](index.html)을 내려받아 JavaScript와 브라우저 저장소를 허용한 최신 브라우저에서 엽니다. 설치나 빌드가 필요 없습니다. GitHub 파일 화면에서는 소스만 보이므로 **Download raw file**로 저장하세요.

같은 주소에서 반복해서 사용하려면 저장소 루트에서 다음 명령을 실행하고 [서비스 목록](http://127.0.0.1:8080/)을 엽니다.

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

## 첫 엔드포인트 등록

1. **서비스 등록**을 선택하거나 `S`를 누릅니다. 코드에 `order-api`, 이름에 `주문 서비스`를 입력합니다.
2. **등록 후 빠른 등록**을 선택하고 아래 코드를 한 번에 붙여넣습니다.
3. 요청 필드 두 개와 응답 필드 두 개를 확인합니다. 응답의 `email`을 민감 필드로 지정하고 **등록**을 선택합니다.
4. 서비스 목록으로 돌아가 `주문 서비스`에서 엔드포인트 수와 민감 필드 수가 각각 1인지 확인합니다.

```kotlin
@PostMapping("/orders")
fun create(@RequestBody body: CreateOrderRequest): OrderResponse

data class CreateOrderRequest(val sku: String, val qty: Int)
data class OrderResponse(val orderId: Long, val email: String)
```

같은 예시에서 메서드만 붙여넣으면 빠진 DTO 선언을 차례로 요청합니다. JSON 가져오기를 시험하려면 별도 서비스에서 **명세 가져오기**를 열고 [openapi.json](docs/openapi.json)을 선택하세요. 관리 API 7개가 표시됩니다.

## 필드 없이 경로만 일괄 등록

서비스를 선택하고 **경로 일괄 등록**(`B`)을 엽니다. 아래처럼 한 줄씩 입력하거나, 서비스 개요에서 입력창 밖에 포커스를 두고 여러 줄을 바로 붙여넣습니다.

```text
GET /v1/orders
POST /v1/orders
PATCH /v1/orders/{id}
DELETE /v1/orders/{id}
```

신규 경로가 모두 선택됩니다. 중복은 자동으로 제외됩니다. 오류가 있으면 해당 행을 눌러 수정하세요. **초안에 추가**(`Ctrl+Enter` 또는 `⌘+Enter`) → **변경 검토** → **로컬에 반영** 순서로 저장합니다.

위 예시를 빈 서비스에 반영하면 엔드포인트 4개, 요청·응답 필드 각각 0개가 됩니다. 이후 상세에서 첫 필드를 추가하면 경로의 `{id}`도 필수 요청 필드로 추가됩니다.

## 문서

| 파일 | 내용 |
| --- | --- |
| [기능 명세서](docs/functional-spec.md) | 데이터 모델, 입력 형식, 파싱, 중복 판정, 병합, 변경 반영, 검증 조건 |
| [UI/UX 명세서](docs/ui-ux-spec.md) | 화면 구성, 등록 동선, 키보드와 포커스, 오류 처리, 사용자 시나리오 |
| [관리 API 계약](docs/openapi.json) | OpenAPI 3.0.3 형식의 요청·응답 스키마와 오류 코드 |

## 저장 범위

- 이 저장소의 HTML은 반영한 데이터를 현재 브라우저의 `localStorage`에 저장합니다. 주소, 브라우저 프로필, 로컬 파일 위치가 달라지면 이전 데이터가 보이지 않을 수 있습니다.
- 초안은 현재 탭에서만 유지됩니다. 탭을 닫기 전에 **변경 검토**에서 반영하거나 요청 JSON을 내려받으세요.
- API 계약은 서버 구현용입니다. 이 저장소에는 DB 서버와 권한 집행기가 포함되지 않습니다. 민감 표시는 정책 작성에 쓰이는 메타데이터입니다.
- 예시에는 가상의 데이터를 사용하세요. 실제 식별자가 들어간 URL 경로와 명세의 설명은 저장될 수 있습니다.

## 검증

Node.js 22 이상에서 `node --test tests/route-batch.test.mjs`로 일괄 등록과 기존 등록 방식의 동작을 확인합니다.
