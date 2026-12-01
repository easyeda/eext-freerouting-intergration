const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const { join } = require('node:path');
const root = join(__dirname, '..');
const valid = fs.readFileSync(join(__dirname, 'fixtures', 'locked-trace.ses'), 'utf8');
const enc = s => Buffer.from(s).toString('base64');
function wire(actions){
  return { getAllPrimitiveId: async () => ['fixture-id'], delete: async () => actions.push('delete') };
}
function load(filename, environment, mocks){
  const converted = ts.transpileModule(fs.readFileSync(join(root, filename),'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022}}).outputText;
  const exp = {};
  vm.runInNewContext(converted, { ...environment, exports:exp, require:name => {if (!(name in mocks)) throw Error(name); return mocks[name];} }, {filename});
  return exp;
}
async function run({final, preview}){
  const actions=[];
  let polls=0;
  const doc={startCalculatingRatline:async()=>actions.push('ratline'),importAutoRouteSesFile:async file=>{
    actions.push('import');
    return Buffer.from(valid).equals(Buffer.from(file.data, 'base64'));
  }};
  const env={atob, console:{log(){},error(){},warn(){}},setTimeout,clearTimeout,Date,eda:{
    pcb_Document:doc,pcb_PrimitiveLine:wire(actions),pcb_PrimitiveArc:wire(actions),pcb_PrimitiveVia:wire(actions),
    pcb_ManufactureData:{getDsnFile:async()=>({name:'locked-trace.dsn'})},
    pcb_Drc:{check:async()=>actions.push('drc')},sys_LoadingAndProgressBar:{destroyProgressBar(){}}
  }};
  const api={
    createSession:async()=>({id:'1'}),enqueueJob:async()=>({id:'2'}),updateSettings:async()=>{},submitInput:async()=>{},startJob:async()=>{},
    getJobStatus:async()=>({state:preview!==undefined && !polls++?'RUNNING':'COMPLETED'}),getJobLogs:async()=>[],
    getJobOutput:async()=>final===null?null:{data:final,filename:'routed.ses'},
    getJobOutputPartial:async()=>({data:preview})
  };
  const importer=load('src/importer/SESImporter.ts',env,{'../utils/base64':{base64ToFile:(data)=>({data})}});
  const { FreeRoutingRouter }=load('src/router/FreeRoutingRouter.ts',env,{'../api/FreeRoutingAPI':{FreeRoutingAPI:api},'../importer/SESImporter':importer,'../types':{POLL_INTERVAL:1, PREVIEW_INTERVAL:0},'../utils/toast':{t:x=>x},'../utils/base64':{fileToBase64:async()=>''}});
  const result=await new FreeRoutingRouter().route({maxPasses:10});
  return {result,actions};
}
for(const [name,buf] of [['invalid base64','%%%'],['non-SES',enc('<html/>')],['truncated SES',enc(valid.slice(0,valid.lastIndexOf(')')))],['not a session token',enc('(sessionish file)')],['multiple sessions',enc(valid + valid)],['empty', ''],['missing response', null]]) {
  test('final '+name+' leaves every primitive untouched',async()=>{
    const {result,actions}=await run({final:buf});
    assert.equal(result.success,false);
    assert.deepEqual(actions,[]);
  });
}
test('bad partial is ignored before the successful final result',async()=>{
  const {result,actions}=await run({preview:enc('<html/>'),final:enc(valid)});
  assert.equal(result.success,true);
  assert.deepEqual(actions,['ratline','delete','delete','delete','import','drc']);
});
test('valid partial and final SES each import; DRC runs once',async()=>{
  const {result,actions}=await run({preview:enc(valid),final:enc(valid)});
  assert.equal(result.success,true);
  assert.deepEqual(actions,['delete','delete','delete','import','ratline','delete','delete','delete','import','drc']);
});

