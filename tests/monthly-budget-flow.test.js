const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),Module=require('node:module'),path=require('node:path');
const React=require('react');
const output=require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../src/budget/MonthlyBuilder.jsx')],bundle:true,write:false,platform:'node',format:'cjs',external:['react','react-dom/client'],jsx:'automatic'}).outputFiles[0].text;
const componentModule=new Module(__filename,module);componentModule.filename=__filename;componentModule.paths=module.paths;componentModule._compile(output,__filename);
async function fixture(overPay=false,fresh=false){
 const {JSDOM}=await import('jsdom');
 const dom=new JSDOM('<div id="root"></div>',{url:'https://sample.invalid/demo/budgets.html',runScripts:'outside-only'}),w=dom.window,old=new Map();
 const set=(key,value)=>{old.set(key,Object.getOwnPropertyDescriptor(global,key));Object.defineProperty(global,key,{value,writable:true,configurable:true});};
 for(const [key,value] of Object.entries({window:w,document:w.document,navigator:w.navigator,HTMLElement:w.HTMLElement,Event:w.Event,IS_REACT_ACT_ENVIRONMENT:true}))set(key,value);
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
 w.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');this.dispatchEvent(new w.Event('close'));};
 const c=vm.createContext({Date,crypto:require('node:crypto')});
 for(const name of ['planning-data','product-data','growth-data','bill-data','money-data','budget-data','monthly-budget-data'])vm.runInContext(fs.readFileSync(__dirname+'/../js/'+name+'.js','utf8'),c);
 const planning=c.defaultFlowPlanning();
 if(overPay){const growth=c.flowEnableGrowth(planning);growth.version=2;growth.budgetGuide={excludedKeys:[],includedKeys:[],incomeCents:10000,savingsCents:2500,savingsPercent:25};}
 const tx=(id,date,amount,category)=>({id,name:id,type:amount<0?'Expense':'Income',amount,date,category,source:'manual'});
 let snapshot={clientSchemaVersion:2,transactions:fresh?[]:[tx('start','2026-07-01',0,'Income'),tx('fuel','2026-10-10',-132,'Transport'),tx('lunch','2026-10-15',-87,'Food'),tx('misc','2026-10-31',-159,'Other')],bankAccounts:[],budgets:[],budgetsByMonth:{'2026-10':overPay?[{id:'old',category:'Other',limit:500}]:[]},categoryRules:[],recurringItems:[],flowPlanning:planning},closed=false,writes=0;
 for(const key of Object.keys(c).filter(k=>typeof c[k]==='function'))set(key,c[key]);
 set('flowToday',()=> '2026-10-31');set('flowDemoMode',true);set('flowStorage',{getItem:()=> 'sample-owner'});set('getFlowSnapshot',()=>structuredClone(snapshot));set('replaceFlowSnapshot',next=>{assert.equal(c.validFlowPlanning(next.flowPlanning),true);snapshot=structuredClone(next);writes++;});set('flowDataChanged',()=>{});
 const {createRoot}=require('react-dom/client'),root=createRoot(w.document.querySelector('#root'));
 await React.act(async()=>root.render(React.createElement(componentModule.exports.MonthlyBuilder,{month:'2026-10',onClose:()=>closed=true})));
 const click=async(el)=>{assert.ok(el,'Control is present');await React.act(async()=>el.click());};
 const button=text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);
 const checkbox=name=>[...w.document.querySelectorAll('.rb-pick')].find(l=>l.textContent.trim()===name)?.querySelector('input');
 const input=name=>w.document.querySelector('[aria-label="'+name+'"]');
 const fill=async(el,value)=>{await React.act(async()=>{Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new w.Event('input',{bubbles:true}));});};
 return {w,c,click,button,checkbox,input,fill,get snapshot(){return snapshot;},get writes(){return writes;},get closed(){return closed;},async arrive(){snapshot.transactions.push(tx('new fuel','2026-10-31',-20,'Transport'));await React.act(async()=>w.document.dispatchEvent(new w.Event('flow-transaction-updated')));},async cleanup(){await React.act(async()=>root.unmount());w.close();for(const [key,descriptor]of [...old].reverse())if(descriptor)Object.defineProperty(global,key,descriptor);else delete global[key];}};
}
test('an existing budget keeps its choices and edited limits when the new one-screen builder saves',async()=>{
 const f=await fixture(true);try{
  assert.match(f.w.document.body.textContent,/Pick your categories/);
  assert.equal(f.input('Other monthly limit').value,'500.00');
  await f.click(f.checkbox('Transport'));
  assert.equal(f.input('Transport monthly limit').value,'135.00');
  await f.click(f.checkbox('Other'));
  const before=JSON.stringify(f.snapshot.transactions);
  await f.click(f.button('Save budget'));
  assert.equal(f.closed,true);assert.equal(f.writes,1);
  assert.deepEqual(f.snapshot.budgetsByMonth['2026-10'].map(b=>b.category),['Transport']);
  assert.equal(JSON.stringify(f.snapshot.transactions),before);
 }finally{await f.cleanup();}
});
test('a first budget can use editable examples and save selected categories without history, income or a bank',async()=>{
 const f=await fixture(false,true);try{
  assert.match(f.w.document.body.textContent,/too little history/);
  assert.match(f.w.document.body.textContent,/editable example/);
  assert.equal(f.input('Food monthly limit').value,'100.00');
  await f.click(f.checkbox('Transport'));await f.fill(f.input('Food monthly limit'),'75');
  await f.click(f.button('Save budget'));
  assert.equal(f.closed,true);assert.deepEqual(f.snapshot.budgetsByMonth['2026-10'].map(b=>[b.category,b.limit]),[['Food',75]]);
  assert.equal(f.snapshot.flowPlanning.setup.completed,false);
 }finally{await f.cleanup();}
});
test('empty choices or amounts produce a clear message instead of an unexplained disabled save',async()=>{
 const f=await fixture();try{
  await f.click(f.checkbox('Food'));await f.click(f.checkbox('Transport'));await f.click(f.button('Save budget'));
  assert.match(f.w.document.querySelector('[role="alert"]').textContent,/Choose a category/);
  await f.click(f.checkbox('Transport'));await f.fill(f.input('Transport monthly limit'),'');await f.click(f.button('Save budget'));
  assert.match(f.w.document.querySelector('[role="alert"]').textContent,/above zero/);assert.equal(f.writes,0);
 }finally{await f.cleanup();}
});
test('new activity updates suggestions automatically while preserving a typed limit and new transactions',async()=>{
 const f=await fixture();try{
  await f.fill(f.input('Transport monthly limit'),'150');await f.arrive();
  assert.equal(f.input('Transport monthly limit').value,'150');
  assert.equal(f.button('Refresh amounts'),undefined);
  await f.click(f.button('Save budget'));
  assert.equal(f.closed,true);assert.equal(f.snapshot.transactions.some(t=>t.id==='new fuel'),true);
  assert.equal(f.snapshot.budgetsByMonth['2026-10'].find(b=>b.category==='Transport').limit,150);
 }finally{await f.cleanup();}
});
