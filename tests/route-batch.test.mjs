import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// Run the actual standalone app's model functions without starting the DOM UI.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const script = html.split('<script>')[1].split('</script>')[0]
const boundary = script.indexOf("const modal=$('modal')")
assert.ok(boundary > 0)
const api = new Function(script.slice(0, boundary) + '\nreturn {parseRouteBatch,looksLikeRouteBatch,batchReady,key,validate,evaluate,fieldsWithParams,field,registrationPlan,newRegistration,mergeEndpoint,parseSpec,endpointDraft,draftPairs,controllerSamples,registrationPairs,quickPayload,checkQuickChanges,canRegisterNow,draftSelection}')()
const parse = (text, rows = []) => api.parseRouteBatch(text, rows)
const fresh = items => items.filter(api.batchReady).map(item => item.ep)

test('여러 줄을 독립된 엔드포인트로 반영하고 필드는 만들지 않는다', () => {
  const text = ' get\t/orders  \r\n\r\nPOST /orders\r\nPATCH  /orders/:id\nDELETE /orders/{id}'
  assert.equal(api.looksLikeRouteBatch(text), true)
  const endpoints = fresh(parse(text))
  assert.deepEqual(endpoints.map(api.key), ['GET /orders','POST /orders','PATCH /orders/{id}','DELETE /orders/{id}'])
  assert.ok(endpoints.every(e => e.fields.length === 0))
  const diff = api.evaluate({revision: 2, endpoints: []}, {baseRevision: 2, endpoints, deleteIds: []})
  assert.deepEqual(diff.map(d => d.after.id), endpoints.map(e => e.id))
  assert.ok(diff.every(d => d.kind === 'create'))
})

test('기존 리소스와 입력 내 중복을 제외하되 메서드가 다르면 허용한다', () => {
  const existing = fresh(parse('GET /orders/{id}'))
  existing[0].fields = api.fieldsWithParams(existing[0], [api.field({pointer:'/email', sensitive:true})])
  const before = structuredClone(existing)
  const items = parse('GET /orders/:orderId\n\nDELETE /orders/{id}\ndelete /orders/:no', existing)
  assert.equal(items[0].skip, '이미 등록됨')
  assert.equal(items[2].skip, '3행과 중복')
  assert.deepEqual(fresh(items).map(api.key), ['DELETE /orders/{id}'])
  assert.deepEqual(existing, before)
  assert.equal(fresh(parse('GET /orders/{id}')).length, 1)
})

test('오류의 실제 줄 번호와 원인을 보존한다', () => {
  const items = parse('GET /\n\nCOPY /a\nPOST\nGET https://example.com\nGET /a?q=1\nGET /a#b\nGET /{id\nGET /a extra')
  assert.deepEqual(items.filter(x => x.error).map(x => x.line), [3,4,5,6,7,8,9])
  assert.deepEqual(fresh(items).map(api.key), ['GET /'])
  assert.deepEqual(parse(' \n\t'), [])
})

test('한 번에 최대 500개까지 허용한다', () => {
  const sample = Array.from({length:500}, (_,i) => 'GET /items/' + i).join('\n')
  assert.equal(fresh(parse(sample)).length, 500)
  assert.throws(() => parse(sample + '\nPOST /items'), /500/)
  assert.throws(() => parse(' '.repeat(200001)), /20만/)
})

test('첫 필드 추가부터 경로 변수의 필수 조건을 검증한다', () => {
  const [ep] = fresh(parse('GET /users/:uid/orders/{id}'))
  const body = api.field({pointer:'/price'})
  assert.throws(() => api.validate([{...ep,fields:[body]}]), /경로 변수/)
  const fields = api.fieldsWithParams(ep, [body])
  api.validate([{...ep,fields}])
  assert.deepEqual(fields.filter(f => f.required && f.location === 'path').map(f => f.pointer), ['/uid','/id'])
  assert.deepEqual(api.fieldsWithParams(ep, fields), fields)
  assert.deepEqual(ep.fields, [])
})

test('단건, 코드, HTTP 요청은 여러 줄 경로로 오인하지 않는다', () => {
  for (const source of ['GET /orders/{id}', 'GET /orders HTTP/1.1\nHost: example.com',
    'curl https://example.com/orders\n-H "Accept: application/json"', '@Get("/orders")\nlist() {}',
    'GET /orders 목록\nPOST /orders 등록']) {
    assert.equal(api.looksLikeRouteBatch(source), false)
  }
  const plan = api.registrationPlan(api.newRegistration('GET /orders/{id}'))
  assert.equal(plan.items[0].ep.fields[0].pointer, '/id')
  assert.equal(plan.waiting.length, 2)
})

test('동일한 경로를 명세로 보완할 때 엔드포인트 ID를 유지한다', () => {
  const [ep] = fresh(parse('GET /orders/{id}'))
  const spec = {openapi:'3.0.3',paths:{[ep.path]:{get:{responses:{200:{description:'OK'}}}}}}
  const incoming = api.parseSpec(JSON.stringify(spec)).rows[0]
  const merged = api.mergeEndpoint(ep, incoming)
  api.validate([merged])
  assert.equal(merged.id, ep.id)
  assert.equal(merged.fields[0].pointer, '/id')
})

const draft = (text, existing = [], method = 'GET') => api.endpointDraft(text, method, existing)

test('같은 입력에서 단건과 여러 줄 모두 경로 변수 포함 필드 0개로 시작한다', () => {
  const single = draft('PATCH /orders/:id')
  const list = draft('/items\nGET /users\nPATCH /orders/{id}\nGG /bad', single.rows, 'POST')
  assert.equal(single.rows[0].fields.length, 0)
  assert.equal(list.version, '경로 목록')
  assert.deepEqual(list.rows.map(api.key), ['POST /items','GET /users'])
  assert.equal(list.skipped.length, 1)
  assert.equal(list.issues[0].line, 4)
  assert.equal(list.missing.length, 0)
})

test('모델이 없어도 초안부터 만들고 보완할 선언을 분리한다', () => {
  const source = '@PostMapping("/orders")\nfun add(@RequestBody request: CreateOrderRequest): OrderResponse'
  const result = draft(source)
  assert.deepEqual(result.rows.map(api.key), ['POST /orders'])
  assert.deepEqual(result.missing.map(t => t.model), ['CreateOrderRequest','OrderResponse'])
  const full = draft(source + '\ndata class CreateOrderRequest(val sku: String)\ndata class OrderResponse(val id: Long)')
  assert.equal(full.missing.length, 0)
  assert.deepEqual(full.rows[0].fields.map(f => f.pointer), ['/sku','/id'])
})

test('프레임워크 예시와 HTTP 요청, cURL을 공통 초안으로 변환한다', () => {
  for (const text of Object.values(api.controllerSamples)) {
    const d = draft(text)
    assert.ok(d.rows.length > 0)
    api.validate(d.rows)
  }
  const req = draft('POST /events HTTP/1.1\nContent-Type: application/json\n\n{"message":"test"}')
  assert.equal(req.rows[0].fields[0].pointer, '/message')
  assert.equal(draft('curl https://example.com/items?page=2').rows[0].fields[0].pointer, '/page')
})

test('OpenAPI 원문과 JSON 파일은 동일한 초안을 만들고 동일 명세는 재등록하지 않는다', () => {
  const text = readFileSync(new URL('../docs/openapi.json',import.meta.url),'utf8')
  const pasted = draft(text)
  const file = api.endpointDraft('', 'GET', [], [{name:'openapi.json',text}])
  assert.equal(file.rows.length, 7)
  assert.equal(pasted.spec, true)
  assert.deepEqual(file.rows.map(api.key), pasted.rows.map(api.key))
  assert.ok(api.draftPairs(file, pasted.rows, false).every(v => !v.diff.length))
  assert.throws(() => draft('{"openapi":'), /JSON/)
})

test('Swagger 병합 시 기존 ID를 지키고 변수명 충돌과 삭제 후보를 구분한다', () => {
  const text = JSON.stringify({swagger:'2.0',paths:{'/orders/{id}':{get:{responses:{200:{description:'OK'}}}}}})
  const spec = draft(text)
  assert.equal(spec.version,'Swagger 2.0')
  const [old] = draft('GET /orders/{id}').rows
  old.fields = api.fieldsWithParams(old,[api.field({pointer:'/note',sensitive:true})])
  const [keep] = api.draftPairs(spec,[old],false)
  assert.equal(keep.next.id,old.id)
  assert.ok(keep.next.fields.some(f => f.sensitive))
  assert.ok(api.draftPairs(spec,[old],true)[0].diff.some(c => c.kind === 'delete'))
  const [conflict] = api.draftPairs(spec,draft('GET /orders/{other}').rows,false)
  assert.ok(conflict.conflict)
  assert.deepEqual(conflict.diff,[])
})

test('같은 원본을 빠른 등록과 Advanced로 전환해도 원본 및 ID가 유지된다', () => {
  const spec = readFileSync(new URL('../docs/openapi.json',import.meta.url),'utf8')
  for (const input of [spec, ...Object.values(api.controllerSamples),
      'GET /items/{id}?page=1', 'POST /notes HTTP/1.1\n\n{"body":"test"}']) {
    const d = draft(input)
    const original = structuredClone(d.rows)
    const quick = api.registrationPairs(d, [], false).map(v => v.next)
    assert.deepEqual(quick.map(api.key), original.map(api.key))
    assert.deepEqual(quick.map(e => e.id), original.map(e => e.id))
    assert.ok(quick.every(e => e.fields.length === 0 && !e.summary && !e.operationId))
    assert.deepEqual(api.registrationPairs(d, [], true).map(v => v.next), original)
    assert.deepEqual(d.rows, original)
  }
})

test('빠른 등록은 명세에 등장한 기존 엔드포인트와 민감 필드를 변경하지 않는다', () => {
  const [old] = draft('GET /users/{id}').rows
  old.fields = api.fieldsWithParams(old, [api.field({pointer:'/phone',sensitive:true})])
  const saved = {revision:5,endpoints:[old]}
  const snapshot = structuredClone(saved)
  const operation = {summary:'새 이름',responses:{204:{description:'OK'}}}
  const source = JSON.stringify({openapi:'3.0.3',paths:{'/users/{id}':{get:operation,delete:operation}}})
  const d = draft(source,saved.endpoints)
  d.prune = true
  const pairs = api.registrationPairs(d,saved.endpoints,false)
  const additions = pairs.filter(v => v.diff.length).map(v => v.next)
  assert.deepEqual(additions.map(api.key), ['DELETE /users/{id}'])
  const body = api.quickPayload(saved, additions)
  const diff = api.evaluate(saved,body)
  assert.equal(diff.length,1)
  api.checkQuickChanges(diff,additions)
  assert.deepEqual(body.endpoints[0],snapshot.endpoints[0])
  assert.deepEqual(saved,snapshot)
  assert.throws(() => api.evaluate({...saved,revision:6},body))
  const renamed = draft(source.replaceAll('{id}','{other}'))
  assert.equal(api.registrationPairs(renamed,[old],false).find(v => v.x.method === 'GET').diff.length,0)
})

test('바로 등록은 신규 엔드포인트만 허용하고 다른 변경과 잘못된 미리보기를 거절한다', () => {
  const additions = draft('GET /items\nPOST /items').rows
  const saved = {revision:1,endpoints:[]}
  const diff = api.evaluate(saved,api.quickPayload(saved,additions))
  api.checkQuickChanges(diff,additions)
  assert.throws(() => api.checkQuickChanges(diff.slice(1),additions))
  assert.throws(() => api.checkQuickChanges([diff[0],diff[0]],additions))
  assert.throws(() => api.checkQuickChanges([{...diff[0],kind:'update'},diff[1]],additions))
  assert.throws(() => api.quickPayload(saved,[]))
  assert.throws(() => api.quickPayload(saved,[{...additions[0],fields:[api.field()]}]))
  assert.equal(api.canRegisterNow({},0),true)
  assert.equal(api.canRegisterNow({advanced:true},0),false)
  assert.equal(api.canRegisterNow({example:true},0),false)
  assert.equal(api.canRegisterNow({},1),false)
})

test('빠른 입력과 모드 전환에서 생략한 메서드와 명시한 메서드를 구별한다', () => {
  const input = '/orders\nPATCH /orders/{id}\n/returns'
  const draft = api.endpointDraft(input, 'POST', [])
  const selected = api.draftSelection(draft)
  for (const advanced of [false,true,false]) {
    const pairs = api.registrationPairs(draft, [], advanced)
    assert.deepEqual(pairs.map(p => api.key(p.next)), ['POST /orders','PATCH /orders/{id}','POST /returns'])
    assert.deepEqual(pairs.map(p => p.x.id), [...selected])
    assert.ok(pairs.every(p => p.next.fields.length === 0))
  }
})

test('입력 중 순서를 바꾸거나 새 경로를 붙여도 직접 제외한 경로를 다시 선택하지 않는다', () => {
  const previous = api.endpointDraft('/a\nPOST /b', 'GET', [])
  previous.selected = api.draftSelection(previous)
  previous.selected.delete(previous.rows[1].id)
  const draft = api.endpointDraft('POST /b\nGET /a\nDELETE /b', 'GET', [])
  const selected = api.draftSelection(draft, previous)
  assert.deepEqual(draft.rows.filter(x => selected.has(x.id)).map(api.key), ['GET /a','DELETE /b'])
})

test('빠른 등록은 혼합 목록을 한 줄씩 자동 변환하고 정규화 후 중복을 제외한다', () => {
  const raw = '/orders\r\npost\t/orders\r\n\nPATCH /orders/:id\npatch /orders/{id}'
  const draft = api.endpointDraft(raw, 'GET', [])
  const routes = api.registrationPairs(draft, [], false).map(p => p.next)
  assert.deepEqual(routes.map(api.key), ['GET /orders','POST /orders','PATCH /orders/{id}'])
  assert.equal(draft.skipped.length, 1)
  assert.equal(draft.issues.length, 0)
  assert.ok(routes.every(route => route.fields.length === 0))
})
