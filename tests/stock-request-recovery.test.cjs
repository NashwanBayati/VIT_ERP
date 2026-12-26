// Run actual compiled commandClient with synthetic auth, journal and network.
const test=require('node:test');const assert=require('node:assert/strict');const ts=require('typescript');const fs=require('node:fs');const vm=require('node:vm');
const source=ts.transpileModule(fs.readFileSync('src/finance/commandClient.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
test('lost response from reused durable request exposes original id even if recovery clears journal',async()=>{
 let record={scope:'fixture-project/shop/user',createdAt:1,command:{companyId:'shop',requestId:'original-request-0001',kind:'transferStock',items:[{productId:'p',quantity:1}]}};let sends=[];let fail=true;
 const module={exports:{}};const fake={
 '../firebase':{getFirebaseAuth:()=>({currentUser:{uid:'user',getIdToken:async()=> 'synthetic-token'}})},
 './requestJournalModel':{safeFinanceScope:(...args)=>args.join('/')},
 './requestJournal':{reserveFinanceRequest:async(scope,cmd)=>{const reused=!!record;record=record??{scope,command:cmd,createdAt:Date.now()};return {pending:record,reused}},readFinanceRequest:async()=>record,clearFinanceRequest:async()=>{record=null;}}
 };const context={exports:module.exports,module,require:name=>fake[name],process:{env:{EXPO_PUBLIC_FIREBASE_PROJECT_ID:'fixture-project'}},setTimeout,clearTimeout,AbortController,fetch:async(url,request)=>{const payload=JSON.parse(request.body).data;sends.push(payload);if(fail)throw Error('lost response');return {ok:true,json:async()=>({result:{operationId:payload.requestId}})};}};
 vm.runInNewContext(source,context);const {executeFinanceCommand,FinanceCommandError}=module.exports;
 const candidate={...record.command,requestId:'candidate-request-0002'};let recoveredId;
 await assert.rejects(executeFinanceCommand(candidate),error=>{assert.ok(error instanceof FinanceCommandError);assert.equal(error.uncertain,true);recoveredId=error.requestId;return true;});assert.equal(recoveredId,'original-request-0001');
 // A separate recovery cleared the journal after confirming original commit.
 record=null;fail=false;const result=await executeFinanceCommand({...candidate,requestId:recoveredId});assert.equal(result.operationId,recoveredId);assert.deepEqual(sends[0],sends[1]);
});
