import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// Run the actual standalone app's model functions without starting the DOM UI.
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
const script = html.split('<script>')[1].split('</script>')[0]
const boundary = script.indexOf("const modal=$('modal')")
assert.ok(boundary > 0)
const api = new Function(script.slice(0, boundary) + '\nreturn {parseMethodPath,parseRouteBatch,looksLikeRouteBatch,batchReady,key,validate,evaluate,fieldsWithParams,field,registrationPlan,newRegistration,mergeEndpoint,parseSpec,endpointDraft,draftPairs,controllerSamples,registrationPairs,quickPayload,checkQuickChanges,canRegisterNow,draftSelection,needsReview,updateCandidate,proposedRows,reviewPayload,groupChanges,togglePart,swaggerCopySample,loadSwagger}')()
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

test('코드·명세와 HTTP 입력은 빠른 등록에서도 전체 필드를 유지하고 즉시 저장하지 않는다', () => {
  const spec = readFileSync(new URL('../docs/openapi.json',import.meta.url),'utf8')
  for (const input of [spec, ...Object.values(api.controllerSamples),
      'GET /items/{id}?page=1', 'POST /notes HTTP/1.1\n\n{"body":"test"}']) {
    const d = draft(input)
    const original = structuredClone(d.rows)
    assert.equal(api.needsReview(d),true)
    assert.equal(api.canRegisterNow({draft:d},0),false)
    for (const advanced of [false,true]) {
      assert.deepEqual(api.registrationPairs(d, [], advanced).map(v => v.next), original)
    }
    assert.deepEqual(d.rows, original)
  }
})

test('목록의 설명은 저장하되 해시 단독 행은 건너뛰고 원문 행 번호와 설명 내 해시는 유지한다', () => {
  const raw = '# 주문\n/orders # 목록 조회\npost /orders\t#생성 #1\nPATCH /orders/:id # 주문 변경'
  const d = draft(raw)
  assert.equal(api.canRegisterNow({draft:d},0),true)
  const endpoints = api.registrationPairs(d,[],false).map(v => v.next)
  assert.deepEqual(endpoints.map(e => e.summary), ['목록 조회','생성 #1','주문 변경'])
  assert.deepEqual(endpoints.map(api.key), ['GET /orders','POST /orders','PATCH /orders/{id}'])
  const saved = {revision:1,endpoints:[]}
  const changes = api.evaluate(saved,api.quickPayload(saved,endpoints))
  api.checkQuickChanges(changes,endpoints)
  assert.equal(changes[2].after.summary,'주문 변경')
  assert.equal(draft(raw+'\nGG /wrong # 잘못된 메서드').issues[0].line,5)
  assert.ok(endpoints.every(e => e.fields.length===0))
})

test('경로별 선택적 필드 추가 및 경로 수정 시 다른 경로의 설명과 0개 필드를 유지한다', () => {
  const d = draft('GET /orders # 목록\nPATCH /orders/:id # 수정')
  d.base=[]; d.pairs=api.registrationPairs(d,[],true); d.selected=api.draftSelection(d); d.focusIndex=1
  const e = d.pairs[1].next
  assert.throws(()=>api.updateCandidate(d,{...e,method:'GET',path:'/orders'}),/초안/)
  api.updateCandidate(d,{...e,path:'/v2/orders/{id}',fields:api.fieldsWithParams(e,[api.field({pointer:'/note'})])})
  const [a,b]=api.registrationPairs(d,[],true)
  assert.equal(a.next.summary,'목록')
  assert.deepEqual(a.next.fields,[])
  assert.equal(b.next.path,'/v2/orders/{id}')
  assert.deepEqual(b.next.fields.map(f=>f.pointer),['/id','/note'])
  assert.equal(api.canRegisterNow({draft:d},0),false)
  assert.deepEqual(d.rows[1].fields,[])
})

test('명세 검토 중 경로와 민감 필드를 수정해도 기존 리소스 ID와 원본을 보호한다', () => {
  const [old] = draft('GET /users/{id}').rows
  old.fields = api.fieldsWithParams(old, [api.field({pointer:'/phone',sensitive:true})])
  const snapshot=structuredClone(old)
  const operation = {summary:'회원 #1',responses:{204:{description:'OK'}}}
  const d = draft(JSON.stringify({openapi:'3.0.3',paths:{'/users/{id}':{get:operation}}}),[old])
  d.base=[old];d.pairs=api.registrationPairs(d,d.base,true);d.selected=api.draftSelection(d);d.focusIndex=0
  const merged=d.pairs[0].next
  assert.equal(merged.summary,'회원 #1')
  assert.equal(merged.fields[1].sensitive,true)
  api.updateCandidate(d,{...merged,path:'/members/{id}',fields:merged.fields.map(f=>f.pointer==='/phone'?{...f,pointer:'/mobile'}:f)})
  const [edited]=api.registrationPairs(d,d.base,true)
  assert.equal(edited.next.id,old.id)
  assert.equal(edited.next.fields[1].id,old.fields[1].id)
  assert.equal(edited.next.fields[1].pointer,'/mobile')
  assert.deepEqual(old,snapshot)
  assert.ok(edited.diff.every(v=>v.kind==='update'))
})

test('이미 등록한 경로에 코드로 필드를 추가할 때 설명과 ID 유지', () => {
  const [old] = draft('POST /orders # 주문 생성').rows
  const d = draft('@PostMapping("/orders")\nfun add(@RequestBody request: CreateOrderRequest): OrderResponse\ndata class CreateOrderRequest(val sku: String)\ndata class OrderResponse(val id: Long)',[old])
  const [pair]=api.registrationPairs(d,[old],true)
  assert.equal(pair.next.id,old.id)
  assert.equal(pair.next.summary,old.summary)
  assert.deepEqual(pair.next.fields.map(f=>f.pointer),['/sku','/id'])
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

test('한 줄 편집은 기존 메서드를 보존하고 명시한 메서드만 바꾼다', () => {
  assert.deepEqual(api.parseMethodPath('/new', 'POST','POST'), {method:'POST', path:'/new'})
  assert.deepEqual(api.parseMethodPath(' patch  /orders/:id ', 'POST','POST'), {method:'PATCH', path:'/orders/{id}'})
  assert.deepEqual(api.parseMethodPath('PROPFIND /items','PROPFIND','PROPFIND'), {method:'PROPFIND',path:'/items'})
  assert.throws(()=>api.parseMethodPath('WRONG /items','POST','POST'), /메서드/)
  assert.throws(()=>api.parseMethodPath('GET /a /b','POST','POST'), /한 줄/)
})

test('등록 화면은 한글 모드 이름을 사용하고 메서드 선택기를 만들지 않는다', () => {
  assert.match(html, /고급 등록/)
  assert.doesNotMatch(html, /Advanced|select\('(wm|em)'/)
})

function compareSpec(base,paths,extra={openapi:'3.0.3'}){
  const d=draft(JSON.stringify({...extra,paths}),base)
  d.base=base
  d.selected=api.draftSelection(d)
  d.pairs=api.registrationPairs(d,base)
  return d
}
const operationWith=properties=>({get:{summary:'목록',responses:{200:{description:'ok',content:{'application/json':{schema:{type:'object',properties}}}}}}})

test('부분 명세에서 추가·변경·동일·삭제 후보를 구분하고 제외한 내용은 검토에 나타나지 않는다',()=>{
  const base=compareSpec([],{
    '/a':operationWith({id:{type:'integer'},note:{type:'string'}}),
    '/b':operationWith({name:{type:'string'}}),
    '/c':operationWith({code:{type:'string'}})
  }).rows
  base[0].fields[0].sensitive=true
  const original=structuredClone(base)
  const d=compareSpec(base,{
    '/a':operationWith({id:{type:'string'},page:{type:'integer'}}),
    '/b':operationWith({name:{type:'string'}}),
    '/new':operationWith({label:{type:'string'}})
  })
  const [edit,same,added,gone]=d.pairs
  assert.deepEqual(d.pairs.map(v=>v.kind),['update','same','create','delete'])
  const saved={revision:9,endpoints:base}
  assert.deepEqual(api.reviewPayload(saved,api.proposedRows(d)).deleteIds,[])
  assert.equal(api.proposedRows(d)[0].fields[0].sensitive,true)
  assert.equal(api.proposedRows(d)[0].fields[0].id,base[0].fields[0].id)
  d.selected.delete(added.x.id)
  api.togglePart(d,edit,edit.diff.find(c=>c.kind==='create'),false)
  const after=api.proposedRows(d)
  assert.deepEqual(after[1],same.p)
  assert.equal(after[0].fields.length,2)
  const diff=api.evaluate(saved,api.reviewPayload(saved,after))
  assert.equal(diff.length,1)
  assert.equal(diff[0].before.type,'integer')
  assert.equal(diff[0].after.type,'string')
  assert.equal(api.groupChanges(diff)[0].kind,'update')
  d.selected.delete(edit.x.id)
  assert.deepEqual(api.proposedRows(d),original)
  d.selected.add(gone.x.id)
  const payload=api.reviewPayload(saved,api.proposedRows(d))
  assert.deepEqual(payload.deleteIds,[base[2].id,base[2].fields[0].id])
  assert.deepEqual(api.groupChanges(api.evaluate(saved,payload)).map(g=>g.kind),['delete'])
  assert.deepEqual(base,original)
})

test('누락된 상위 필드 삭제와 하위 필드 복구는 동일 응답 범위에만 연동한다',()=>{
  const profile={type:'object',properties:{name:{type:'string'},phone:{type:'string'}}}
  const base=compareSpec([],{'/m':operationWith({profile})}).rows
  const d=compareSpec(base,{'/m':operationWith({})})
  const pair=d.pairs[0]
  assert.equal(pair.kind,'update')
  assert.deepEqual(api.proposedRows(d),base)
  const select=(pointer,on)=>api.togglePart(d,pair,pair.diff.find(c=>c.before.pointer===pointer),on)
  select('/profile',true)
  assert.equal(api.proposedRows(d)[0].fields.length,0)
  select('/profile/name',false)
  const result=api.proposedRows(d)
  assert.deepEqual(result[0].fields.map(f=>f.pointer),['/profile','/profile/name'])
  assert.deepEqual(api.reviewPayload({revision:1,endpoints:base},result).deleteIds,[base[0].fields[2].id])
})

test('신규 객체 제외와 자식 선택, 엔드포인트 정보만 제외',()=>{
  const base=fresh(parse('GET /m # 기존 목록'))
  const profile={type:'object',properties:{name:{type:'string'},phone:{type:'string'}}}
  const d=compareSpec(base,{'/m':operationWith({profile})}),pair=d.pairs[0]
  api.togglePart(d,pair,pair.diff.find(c=>c.kind==='update'),false)
  api.togglePart(d,pair,pair.diff.find(c=>c.after.pointer==='/profile'),false)
  assert.deepEqual(api.proposedRows(d),base)
  api.togglePart(d,pair,pair.diff.find(c=>c.after.pointer==='/profile/name'),true)
  const after=api.proposedRows(d)
  assert.equal(after[0].summary,'기존 목록')
  assert.deepEqual(after[0].fields.map(f=>f.pointer),['/profile','/profile/name'])
})

test('Swagger 빈 paths는 삭제만 제안하고 변수명 충돌은 중복 삭제로 표시하지 않는다',()=>{
  const base=fresh(parse('GET /members/{id}'))
  const d=compareSpec(base,{},{swagger:'2.0'})
  assert.deepEqual(api.proposedRows(d),base)
  d.selected.add(d.pairs[0].x.id)
  assert.deepEqual(api.proposedRows(d),[])
  const conflict=compareSpec(base,{'/members/{uid}':{get:{responses:{200:{description:'ok'}}}}},{swagger:'2.0'})
  assert.deepEqual(conflict.pairs.map(v=>v.kind),['conflict'])
  assert.deepEqual(api.proposedRows(conflict),base)
})

test('기존 초안까지 포함한 최종 검토와 삭제 ID, 리비전 일치 검증',()=>{
  const base=compareSpec([],{'/a':operationWith({id:{type:'integer'}})}).rows
  const saved={revision:3,endpoints:base}
  const pending=[...base,...fresh(parse('GET /draft'))]
  const d=compareSpec(pending,{'/a':operationWith({})})
  const pair=d.pairs[0]
  api.togglePart(d,pair,pair.diff[0],true)
  const body=api.reviewPayload(saved,api.proposedRows(d))
  assert.deepEqual(api.evaluate(saved,body).map(c=>c.kind),['create','delete'])
  assert.throws(()=>api.evaluate(saved,{...body,deleteIds:[]}),/삭제 대상/)
  assert.throws(()=>api.evaluate({...saved,revision:4},body),/다른 변경/)
})

test('필드만 삭제하면 기존 경로의 변경 1건이고 경로 삭제는 0건이다',()=>{
  const base=compareSpec([],{'/orders':operationWith({qty:{type:'integer'}})}).rows
  const d=compareSpec(base,{'/orders':operationWith({})})
  assert.deepEqual(d.pairs.map(p=>p.kind),['update'])
  const pair=d.pairs[0]
  api.togglePart(d,pair,pair.diff[0],true)
  const saved={revision:2,endpoints:base}
  const after=api.proposedRows(d)
  const result=api.evaluate(saved,api.reviewPayload(saved,after))
  assert.deepEqual(result.map(c=>c.kind),['delete'])
  assert.equal(result[0].before.endpointId,base[0].id)
  assert.deepEqual(api.groupChanges(result).map(g=>g.kind),['update'])
  assert.equal(after[0].id,base[0].id)
  assert.equal(after[0].fields.length,0)
})

test('Swagger 전체 복사는 중복 경로를 합치고 요청·응답 예시와 경로 변수를 분리한다',()=>{
 const d=draft(api.swaggerCopySample+'\nGET\n/v1/members\n회원 조회')
 assert.equal(d.partial,true)
 assert.deepEqual(d.rows.map(api.key),['GET /v1/members','POST /v1/invitations','DELETE /v1/invitations/{id}'])
 assert.ok(d.rows[0].fields.some(f=>f.location==='query'&&f.pointer==='/page'&&f.type==='integer'))
 assert.ok(d.rows[0].fields.some(f=>f.pointer==='/items/*/grade'&&f.status==='200'))
 assert.deepEqual(d.rows[1].fields.map(f=>[f.pointer,f.direction,f.status]),[['/email','request',''],['/teamId','request',''],['/invitationId','response','201']])
 assert.equal(d.rows[2].fields[0].required,true)
 assert.equal(d.rows[2].fields[0].location,'path')
})
test('부분 화면 복사본은 빠진 경로와 기존 필드의 타입, ID, 필수 및 민감 상태를 유지한다',()=>{
 const base=compareSpec([],{'/members':operationWith({id:{type:'integer'},email:{type:'string'}}),'/other':operationWith({})}).rows
 Object.assign(base[0].fields[0],{sensitive:true,required:true})
 const d=draft('Swagger UI\nGET /members\n회원 목록\nResponses\n200\nExample Value\n{\n"id":"1","name":"test"\n}',base)
 d.base=base;d.pairs=api.registrationPairs(d,base);d.selected=api.draftSelection(d)
 assert.deepEqual(d.pairs.map(v=>v.kind),['update'])
 const next=api.proposedRows(d)
 assert.deepEqual(next[1],base[1])
 assert.deepEqual(next[0].fields.slice(0,2),base[0].fields)
 assert.equal(next[0].fields[2].pointer,'/name')
 assert.deepEqual(api.reviewPayload({revision:1,endpoints:base},next).deleteIds,[])
})
test('화면 헤더가 없는 복사본과 수동 경로, 실행 결과를 구분한다',()=>{
 assert.equal(draft('GET /orders\n주문 조회\nPOST /orders\n주문 생성').partial,true)
 assert.equal(draft('GET /orders # 주문 조회\nPOST /orders').version,'경로 목록')
 const d=draft('Swagger UI\nGET\n/orders 주문 조회\nResponses\n200\nServer response\nResponse body\n{"token":"secret"}')
 assert.equal(d.rows[0].summary,'주문 조회')
 assert.equal(d.rows[0].fields.length,0)
})
const remote=(files,visited=[])=>async(url,options)=>{
 assert.equal(options.credentials,'same-origin')
 visited.push(url)
 return new Response(files[url]||'missing',{status:files[url]?200:404})
}
test('URL 예시의 HTML 설정을 읽어 상대 경로에서 실제 명세를 찾는다',async()=>{
 const base='https://example.test/swagger-demo/'
 const read=name=>readFileSync(new URL('../swagger-demo/'+name,import.meta.url),'utf8')
 const source=await api.loadSwagger(base+'index.html#/users',undefined,remote({[base+'index.html']:read('index.html'),[base+'openapi.json']:read('openapi.json')}))
 assert.deepEqual(draft(source.text).rows.map(api.key),['GET /v1/members','POST /v1/invitations'])
})
test('Swagger 초기화 스크립트와 configUrl을 따라가고 복수 그룹은 선택 전에 요청하지 않는다',async()=>{
 const base='https://example.test',visited=[]
 const files={
  [base+'/ui/']:'<script src="./swagger-initializer.js"></script>',
  [base+'/ui/swagger-initializer.js']:'SwaggerUIBundle({url:"/unused",configUrl:"/config"})',
  [base+'/config']:JSON.stringify({urls:[{name:'주문',url:'/orders.json'},{name:'회원',url:'/members.json'}]})
 }
 const result=await api.loadSwagger(base+'/ui/',undefined,remote(files,visited))
 assert.deepEqual(result.groups,[{name:'주문',url:base+'/orders.json'},{name:'회원',url:base+'/members.json'}])
 assert.equal(visited.length,3)
})
test('직접 JSON 주소, 잘못된 주소, 순환 설정, 다른 출처와 접근 실패를 구분한다',async()=>{
 const url='https://example.test/api-docs'
 const json=JSON.stringify({swagger:'2.0',paths:{'/orders':{get:{responses:{200:{description:'ok'}}}}}})
 assert.equal((await api.loadSwagger(url,undefined,remote({[url]:json}))).text,json)
 await assert.rejects(api.loadSwagger('file:///tmp/test',undefined,remote({})),/HTTPS/)
 await assert.rejects(api.loadSwagger(url,undefined,remote({[url]:'{"url":"/api-docs"}'})),/반복/)
 await assert.rejects(api.loadSwagger(url,undefined,remote({[url]:'{"url":"https://other.test/api"}'})),/다른 출처/)
 await assert.rejects(api.loadSwagger(url,undefined,remote({})),/404/)
 await assert.rejects(api.loadSwagger(url,undefined,async()=>{throw new TypeError()}),/CORS/)
})
