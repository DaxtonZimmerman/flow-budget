const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const root=__dirname+'/../';
async function screen(t,state={status:'none',is_owner:false},connections=[],feed=[]) {
 const {JSDOM}=await import('jsdom'),dom=new JSDOM(fs.readFileSync(root+'account.html','utf8'),{url:'https://flow.example/account.html',runScripts:'outside-only'}),w=dom.window;
 t.after(()=>w.close());w.localStorage.setItem('flow_user_id','signed-in-user');
 w.getFlowClient=()=>({auth:{getUser:async()=>({data:{user:{id:'signed-in-user'}}})}});
 const calls=[];let current=state;
 w.loadBankFeedStatus=()=>feed;
 w.loadBankTransactionDates=()=>new Map();
 w.bankFeedState=require('../js/bank-status.js').bankFeedState;
 w.bankRequest=async(action,body)=>{
  calls.push({action,body});
  if(action==='request-bank-access') {current={status:'pending',is_owner:false};return current;}
  if(action==='decide-bank-access') {current={...current,requests:current.requests.map(r=>({...r,status:body.decision}))};return {saved:true};}
  if(action==='bank-access')return current;
  if(action==='connections')return {connections,new_connection_environment:current.status==='approved'?'production':null};
  if(action==='reconnect')return {link_token:'sample-repair-token'};
  throw new Error('Unexpected bank action');
 };
 w.eval(fs.readFileSync(root+'js/bank-connections.js','utf8'));
 await new Promise(resolve=>setTimeout(resolve,10));
 return {w,calls,dom};
}
test('request first, pending disables Link, no bank credentials or Plaid opened',async t=>{
 const {w,calls}=await screen(t),button=w.document.querySelector('#connect-bank');
 assert.equal(button.textContent,'Request bank access');assert.equal(button.disabled,false);
 button.click();await new Promise(r=>setTimeout(r,10));
 assert.equal(button.textContent,'Request sent');assert.equal(button.disabled,true);
 assert.equal(calls.filter(c=>c.action==='request-bank-access').length,1);
 assert.equal(calls.some(c=>c.action==='create-link-token'),false);
 assert.equal(w.document.querySelector('#bank-access-admin').hidden,true);
});
test('a stalled transaction feed still allows sync without prompting another bank sign-in',async t=>{
 const connection={id:'saved-bank',institution_name:'Sample Bank',environment:'production',needs_reconnect:false};
 const {w,calls}=await screen(t,{status:'owner',is_owner:true},[connection],[{id:'saved-bank',bankCheckedAt:'2026-10-01T12:00:00Z',lastFailedAt:'2026-10-02T12:00:00Z'}]);
 const bank=w.document.querySelector('#connected-banks');
 assert.match(bank.textContent,/Bank transactions delayed/);
 assert.doesNotMatch(bank.textContent,/Repair connection|Reconnect/);
 assert.equal([...bank.querySelectorAll('button')].find(b=>b.textContent==='Sync').disabled,false);
 assert.equal(calls.some(c=>c.action==='reconnect'),false);
});
test('a confirmed bank login requirement opens the existing connection without creating a new Item',async t=>{
 const connection={id:'saved-bank',institution_name:'Sample Bank',environment:'production',needs_reconnect:true};
 const {w,calls}=await screen(t,{status:'owner',is_owner:true},[connection],[{id:'saved-bank',needsReconnect:true}]);
 let opened=false;
 w.Plaid={create:options=>{assert.equal(options.token,'sample-repair-token');return {open:()=>opened=true};}};
 const button=[...w.document.querySelectorAll('button')].find(b=>b.textContent==='Reconnect');
 assert.ok(button);button.click();await new Promise(r=>setTimeout(r,10));
 assert.equal(opened,true);
 assert.deepEqual(calls.filter(c=>c.action==='reconnect').map(c=>c.body.connection_id),['saved-bank']);
 assert.equal(calls.some(c=>['create-link-token','exchange-public-token','request-bank-access'].includes(c.action)),false);
});
test('owner sees safe request identity and can approve the selected person',async t=>{
 const {w,calls}=await screen(t,{status:'owner',is_owner:true,requests:[{user_id:'person',email:'<img src=x onerror=bad()>',status:'pending'}]});
 const panel=w.document.querySelector('#bank-access-admin');assert.equal(panel.hidden,false);assert.equal(panel.querySelector('img'),null);
 const approve=[...panel.querySelectorAll('button')].find(b=>b.textContent==='Approve');approve.click();await new Promise(r=>setTimeout(r,10));
 assert.equal(calls.find(c=>c.action==='decide-bank-access').body.user_id,'person');
 assert.match(panel.textContent,/Approved · one connection/);assert.match(panel.textContent,/Cancel approval/);
});
test('approved user sees Connect my bank; denied and used approvals do not enable new linking',async t=>{
 for(const status of ['approved','denied','connected']) {
  const {w}=await screen(t,{status,is_owner:false}),button=w.document.querySelector('#connect-bank');
  if(status==='approved') {assert.equal(button.textContent,'Connect my bank');assert.equal(button.disabled,false);}
  else assert.ok(button.disabled||button.hidden);
 }
});
