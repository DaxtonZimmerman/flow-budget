const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {bankFeedTime,bankFeedDate,bankFeedState,bankFeedSummary,bankFeedNeedsAction}=require('../js/bank-status.js');
const now=Date.parse('2026-10-24T18:00:00Z'),feed='2026-10-23T17:00:00.000Z';
function app(){const saved=new Map([['flow_user_id','dax']]),events=[];let clock=now,blocked=false;class Clock extends Date{constructor(...v){super(...(v.length?v:[clock]));}static now(){return clock;}}
 const c=vm.createContext({Date:Clock,Event,flowStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>{if(blocked)throw Error('full');saved.set(k,v);}},document:{addEventListener:()=>{},dispatchEvent:e=>events.push(e.type)},window:{addEventListener:()=>{}}});for(const file of ['planning-data','bank-status'])vm.runInContext(fs.readFileSync(__dirname+'/../js/'+file+'.js','utf8'),c);return {c,saved,events,block:()=>blocked=true,advance:n=>clock+=n};}
const connection=(over={})=>({id:'bank',institution_name:'Sample Bank',needs_reconnect:false,transaction_status:{last_successful_update:feed,last_failed_update:null},...over});
test('bank timing stays dated even when Flow checks now; missing and future values cannot become fresh',()=>{
 assert.equal(bankFeedTime(feed,now),feed);for(const value of [null,undefined,0,'',now,'no date','2035-01-01T00:00:00Z'])assert.equal(bankFeedTime(value,now),null);
 assert.equal(bankFeedState({bankCheckedAt:feed,flowCheckedAt:new Date(now).toISOString()},now).kind,'waiting');assert.equal(bankFeedState({flowCheckedAt:new Date(now).toISOString()},now).kind,'unknown');assert.equal(bankFeedDate(new Date(now).toISOString(),now).startsWith('Today,'),true);assert.equal(bankFeedDate(null,now),'Not supplied');
});
test('only a later failed bank attempt is delayed, while reconnection takes priority',()=>{
 const at='2026-10-24T17:00:00Z';assert.equal(bankFeedState({bankCheckedAt:at,lastFailedAt:feed},now).kind,'connected');assert.equal(bankFeedState({bankCheckedAt:feed,lastFailedAt:at},now).kind,'delayed');assert.equal(bankFeedState({bankCheckedAt:at,needsReconnect:true},now).kind,'reconnect');
 assert.equal(bankFeedSummary([], 'reconnect').kind,'reconnect');assert.equal(bankFeedSummary([], 'offline').kind,'offline');assert.equal(bankFeedSummary([], 'error').kind,'retrying');assert.equal(bankFeedSummary([]).kind,'unknown');
});
test('an old failed feed stays delayed through background checks and a verified reconnect takes precedence',()=>{
 const old='2026-10-20T17:00:00Z',failed='2026-10-21T17:00:00Z';
 const row={bankCheckedAt:old,lastFailedAt:failed};
 assert.equal(bankFeedState(row,now).kind,'delayed');
 assert.equal(bankFeedSummary([row],'checking').title,'Bank transactions delayed');
 assert.equal(bankFeedSummary([{...row,needsReconnect:true}],'checking').title,'Reconnect your bank');
 assert.equal(bankFeedState({bankCheckedAt:old},now).kind,'waiting');
 assert.equal(bankFeedState({bankCheckedAt:old,lastFailedAt:old},now).kind,'waiting');
 assert.equal(bankFeedState({bankCheckedAt:old,lastFailedAt:failed,needsReconnect:true},now).kind,'reconnect');
 assert.equal(bankFeedState({bankCheckedAt:new Date(now-72*3600000).toISOString(),lastFailedAt:feed},now).kind,'delayed');
 assert.equal(bankFeedState({bankCheckedAt:old,lastFailedAt:failed},now).bankAt,'2026-10-20T17:00:00.000Z');
 assert.equal(bankFeedState({lastFailedAt:failed},now).kind,'delayed');
});
test('status snapshots allow only timing and bank labels, and never cross signed-in accounts',()=>{
 const a=app();a.c.rememberBankFeedConnections([connection({access_token:'never-store',transaction_status:{last_successful_update:feed,last_failed_update:null,secret:'private'}})],'dax',now);const raw=a.saved.get('flow_bank_feed:dax');assert.equal(raw.includes('never-store'),false);assert.equal(raw.includes('private'),false);assert.equal(raw.includes('access_token'),false);
 assert.equal(a.c.loadBankFeedStatus('dax').length,1);a.saved.set('flow_user_id','other');assert.equal(a.c.loadBankFeedStatus('dax').length,0);a.c.rememberBankFeedConnections([connection()],'dax',now+1);assert.equal(a.saved.has('flow_bank_feed:other'),false);assert.equal(a.saved.get('flow_bank_feed:dax'),raw);
});
test('checking a feed never marks its transactions imported; only successful application advances the watermark',()=>{
 const a=app();a.c.rememberBankFeedConnections([connection()],'dax',now);assert.equal(a.c.bankFeedNeedsImport('bank','dax'),true);a.c.markBankFeedApplied('bank',{},'dax');assert.equal(a.c.bankFeedNeedsImport('bank','dax'),true);a.c.markBankFeedApplied('bank',{last_successful_update:feed},'dax');assert.equal(a.c.bankFeedNeedsImport('bank','dax'),false);
 a.advance(1000);a.c.rememberBankFeedConnections([connection({transaction_status:{last_successful_update:'2026-10-24T17:00:00Z'}})],'dax',now+1000);assert.equal(a.c.bankFeedNeedsImport('bank','dax'),true);a.c.markBankFeedApplied('bank',{last_successful_update:feed},'dax');assert.equal(a.c.bankFeedNeedsImport('bank','dax'),true);
});
test('overlapping checks and late imports cannot move the bank feed backwards or resurrect disconnections',()=>{
 const a=app();a.c.rememberBankFeedConnections([connection()],'dax',now);a.advance(2000);a.c.rememberBankFeedConnections([connection({transaction_status:{last_successful_update:'2026-10-24T17:00:00Z'}})],'dax',now+2000);a.c.rememberBankFeedConnections([connection()],'dax',now+1000);assert.equal(a.c.loadBankFeedStatus()[0].bankCheckedAt,'2026-10-24T17:00:00.000Z');
 a.advance(1000);a.c.forgetBankFeedConnection('bank','dax');a.c.markBankFeedApplied('bank',{last_successful_update:feed},'dax');a.c.rememberBankFeedConnections([connection()],'dax',now);assert.equal(a.c.loadBankFeedStatus().length,0);
});
test('malformed and blocked status storage cannot write financial account data',()=>{
 const a=app();a.saved.set('flow_bank_feed:dax','invalid');assert.equal(a.c.loadBankFeedStatus().length,0);a.block();assert.doesNotThrow(()=>a.c.rememberBankFeedConnections([connection()],'dax',now));assert.equal(a.saved.has('transactions'),false);assert.equal(a.saved.has('bankAccounts'),false);assert.equal(a.saved.has('flowPlanning'),false);
});
test('recent posted transactions can explain an old Plaid timestamp without clearing a reconnect or another bank’s delay',()=>{
 const {c}=app(), stale={id:'bank',bankCheckedAt:'2026-09-08T18:00:00Z',lastFailedAt:'2026-10-20T18:00:00Z'};
 const bankRow={source:'bank',status:'posted',bankConnectionId:'bank',date:'2026-10-23'};
 const dates=c.bankTransactionDates([
  bankRow,{...bankRow,date:'2026-10-24',status:'pending'},
  {...bankRow,date:'2026-10-24',source:'manual'},{...bankRow,date:'2026-10-25'},
  {...bankRow,date:'2026-02-30'},
  {...bankRow,date:'2026-10-24',bankConnectionId:'other'}
 ]);
 assert.equal(dates.get('bank'),'2026-10-23');
 assert.equal(c.bankFeedSummary([stale],'ready',dates).title,'Latest bank transaction: Oct 23');
 assert.equal(c.bankFeedSummary([stale],'checking',dates).kind,'activity');
 assert.equal(c.bankFeedSummary([{...stale,needsReconnect:true}],'ready',dates).kind,'reconnect');
 assert.equal(c.bankFeedSummary([stale,{...stale,id:'different-bank'}],'ready',dates).kind,'delayed');
 assert.equal(c.bankFeedSummary([stale],'ready',dates,now+5*86400000).kind,'delayed');
 assert.equal(stale.bankCheckedAt,'2026-09-08T18:00:00Z');
});
test('only bank login and recovery states require a notice outside Account',()=>{
 for(const kind of ['connected','activity','checking','delayed','waiting','unknown','retrying','offline']) {
  assert.equal(bankFeedNeedsAction({kind}),false,kind);
 }
 assert.equal(bankFeedNeedsAction(null),false);
 for(const phase of ['reconnect','recovery','signin']) {
  assert.equal(bankFeedNeedsAction(bankFeedSummary([],phase)),true,phase);
 }
});
