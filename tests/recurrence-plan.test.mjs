import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
const require=createRequire(import.meta.url),ts=require('typescript'),prior=require.extensions['.ts'];
require.extensions['.ts']=(mod,filename)=>mod._compile(ts.transpileModule(readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const {planRecurringExpense,recurrenceFingerprint}=require('../src/expenses/recurrencePlan.ts');
if(prior)require.extensions['.ts']=prior;else delete require.extensions['.ts'];
const template={id:'rent',title:'Rent',amount:100,category:'rent',note:'',recurrence:'monthly',startDate:new Date('2026-01-31T09:00:00Z')};
test('recurring expense previews deterministically and skips existing occurrences',()=>{
 const plan=planRecurringExpense(template,new Set(['rent_20260228']),new Date('2026-04-30T09:00:00Z'));
 assert.deepEqual(plan.pending.map(row=>row.id),['rent_20260331','rent_20260430']);
 assert.equal(plan.hasMore,false);
 assert.notEqual(recurrenceFingerprint(template),recurrenceFingerprint({...template,amount:101}));
});
test('recurrence preview bounds each confirmed operation and never silently truncates',()=>{
 const plan=planRecurringExpense({...template,recurrence:'daily'},new Set(),new Date('2026-12-01T09:00:00Z'));
 assert.equal(plan.pending.length,60);assert.equal(plan.hasMore,true);
 assert.throws(()=>planRecurringExpense({...template,recurrence:'custom',intervalDays:0},new Set()));
});
