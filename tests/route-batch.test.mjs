import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// Run the actual standalone app's model functions without starting the DOM UI.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const script = html.split('<script>')[1].split('</script>')[0]
const boundary = script.indexOf("const modal=$('modal')")
assert.ok(boundary > 0)
const api = new Function(script.slice(0, boundary) + '\nreturn {parseRouteBatch,looksLikeRouteBatch,batchReady,key,validate,evaluate,fieldsWithParams,field,registrationPlan,newRegistration,mergeEndpoint,parseSpec}')()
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

test('단건, 코드, HTTP 요청은 일반 빠른 등록에서 처리한다', () => {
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
