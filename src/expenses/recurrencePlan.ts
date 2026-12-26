import { baghdadDateKey } from '../finance/reporting';
import { nextExpenseDue, type ExpenseRecurrence } from './expensePeriod';

export type RecurrenceTemplate = { id: string; title: string; amount: number; category: string; note: string;
  recurrence: ExpenseRecurrence; intervalDays?: number; startDate: Date };
export type RecurrenceOccurrence = { id: string; step: number; date: string };
export type RecurrencePlan = { template: RecurrenceTemplate; pending: RecurrenceOccurrence[]; hasMore: boolean };
export function recurrenceFingerprint(template: RecurrenceTemplate): string {
  return JSON.stringify([template.id,template.title,template.amount,template.category,template.note,
    template.recurrence,template.intervalDays??null,template.startDate.toISOString()]);
}
/** Dates are a pure read-only preview; never generate entries while opening a page. */
export function planRecurringExpense(template: RecurrenceTemplate, existing: ReadonlySet<string>, now = new Date()): RecurrencePlan {
  if (template.recurrence === 'once' || !Number.isSafeInteger(template.amount) || template.amount <= 0 ||
      !Number.isFinite(template.startDate.getTime()) || (template.recurrence==='custom' && (!Number.isSafeInteger(template.intervalDays)||(template.intervalDays??0)<1))) {
    throw new Error('إعداد المصروف المتكرر غير مكتمل.');
  }
  const pending: RecurrenceOccurrence[] = [];
  const today=baghdadDateKey(now);
  for(let step=1;step<=10000;step++) {
    const date=baghdadDateKey(nextExpenseDue(template.startDate,template.recurrence,template.intervalDays??0,step));
    if(date>today) return {template,pending,hasMore:false};
    const id=template.id+'_'+date.replace(/-/g,'');
    if(existing.has(id))continue;
    if(pending.length===60) return {template,pending,hasMore:true};
    pending.push({id,date,step});
  }
  throw new Error('مدة التكرار طويلة جداً وتحتاج مراجعة يدوية.');
}
