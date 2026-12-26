import data from './players.json';

const P = data.players.map((p) => ({ ...p, tags: { ...p.tags } }));
const DIED = data.died || {};
const age = (p) => DIED[p.n] || 2026 - p.y;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z一-鿿]/g, '');
// 搜索用的名字：中文名、英文名，加上别名（如「伦纳德」对应「莱昂纳德」、vj 对应 VJ埃奇库姆）
const searchNames = (p) => [p.n, p.e, ...(p.al || [])].map(norm);
const matchesSearch = (p, v) => searchNames(p).some((s) => s.includes(v));
Object.assign(window, { P });

let ac;
function tone(f,at,len,type='sine',vol=.2){try{ac=ac||new(window.AudioContext||window.webkitAudioContext)();if(ac.state=='suspended')ac.resume();
  const o=ac.createOscillator(),g=ac.createGain(),s=ac.currentTime+at;o.type=type;o.frequency.value=f;g.gain.setValueAtTime(vol,s);g.gain.exponentialRampToValueAtTime(.001,s+len);o.connect(g).connect(ac.destination);o.start(s);o.stop(s+len)}catch(e){}}
const sndClick=()=>tone(700,0,.07,'triangle');
const sndRight=()=>[523,659,784,1047].forEach((f,i)=>tone(f,i*.11,.3,'triangle'));
const sndWrong=()=>{tone(220,0,.18,'square',.08);tone(160,.14,.28,'square',.08)};
document.addEventListener('click',e=>{const b=e.target.closest('button');if(b&&b.parentNode.id!='sug')sndClick()},true);
const $=id=>document.getElementById(id);let MAX=15;let target,tries,done;
const TAGS=['全明星','名人堂','21世纪','现役','退役','国际球员','后卫','前锋','中锋','20年代','10年代','00年代','90年代','东部','西部','总冠军球员'];
const sel=new Set();let phase='setup';
let pool=P;
const refreshPool=()=>{pool=P.filter(p=>[...sel].every(t=>p.tags[t]))};
function setup(msg){phase='setup';refreshPool();tries=[];done=false;target=null;$('list').innerHTML=$('end').textContent=$('q').value=$('sug').innerHTML='';
  $('q').disabled=true;$('new').disabled=$('show').disabled=true;$('go').hidden=false;$('go').disabled=!pool.length;note(msg);info()}
function start(){phase='play';refreshPool();tries=[];done=false;$('go').hidden=true;$('list').innerHTML=$('end').textContent=$('q').value=$('sug').innerHTML='';
  if(!pool.length){target=null;done=true;$('q').disabled=true;$('new').disabled=$('show').disabled=true;info();return}
  if(!pool.length){setup('');return}
  $('new').disabled=$('show').disabled=false;$('q').disabled=false;
  target=pool[Math.random()*pool.length|0];info()}
function info(){if(!pool.length){$('info').textContent='当前筛选（'+[...sel].join('+')+'）下没有球员，请取消部分标签或点「清除」';return}
  const f=sel.size?'（筛选：'+[...sel].join('+')+'）':'';
  if(phase=='setup'){$('info').textContent='球员库 '+pool.length+' 人'+f+'。先选好筛选，再点「开始游戏」，目标球员会从这个范围里抽取';return}
  $('info').textContent='球员库 '+pool.length+' 人'+f+'，'+(MAX==Infinity?'已猜 '+tries.length+' 次，不限次数':'还能猜 '+(MAX-tries.length)+' 次')+'。绿色相同，黄色接近，箭头指向答案'}
function note(s){$('note').textContent=s||''}
function renderTags(){[...$('tags').children].forEach(b=>{const on=sel.has(b.dataset.t);b.className=on?'on':'';b.setAttribute('aria-pressed',on)});$('clr').hidden=!sel.size}
function applyFilter(msg){setup(msg+(phase=='play'?'，筛选已改变，请点「开始游戏」重新抽取目标球员':''))}
TAGS.forEach(t=>{const b=document.createElement('button');b.type='button';b.textContent=t;b.dataset.t=t;b.onclick=()=>{sel.has(t)?sel.delete(t):sel.add(t);renderTags();applyFilter(sel.size?'已选择 '+[...sel].join(' + '):'已取消全部筛选')};$('tags').append(b)});
$('clr').onclick=()=>{if(!sel.size)return;sel.clear();renderTags();applyFilter('已清除筛选')};
renderTags();
function cell(k,v,cls){return `<div class="${cls}"><small>${k}</small>${v}</div>`}
const num=(k,a,b,near,unit='')=>cell(k,a+unit+(a<b?' ↑':a>b?' ↓':''),a==b?'y':Math.abs(a-b)<=near?'n':'');
const same=(k,a,b)=>cell(k,a,a==b?'y':'');
function guess(p){
  if(done||tries.includes(p))return;tries.push(p);
  const t=target,el=document.createElement('div');el.className='g';
  el.innerHTML='<b>'+p.n+' · '+p.e+'</b><div class="c">'+same('国籍',p.c,t.c)+same('状态',p.on?'现役':'非现役',t.on?'现役':'非现役')+same('球队',p.t,t.t)+same('位置',p.p,t.p)+num('年龄',age(p),age(t),2,DIED[p.n]?'（享年）':'岁')+num('号码',p.no,t.no,3)+num('身高',p.h,t.h,4,'cm')+'</div>';
  $('list').prepend(el);p==target?sndRight():sndWrong();$('q').value=$('sug').innerHTML='';info();
  if(p==t)finish('猜中了！用了 '+tries.length+' 次');else if(tries.length==MAX)finish('没猜到，答案是 '+target.n)
}
function finish(msg){const t=target;done=true;$('q').disabled=true;$('q').value=$('sug').innerHTML='';$('end').textContent=msg;$('end').insertAdjacentHTML('beforeend',`<div class="card"><b>${t.no}</b>${t.n}<br>${t.e}</div>`);if(msg.indexOf('猜中了')===0)recordWin(tries.length);reportSolo(msg)}
// 单机每局结束时后台静默上报一次（猜中 win / 用完次数 loss / 猜过至少 1 次后揭晓答案 giveup）。
// 不影响本机排行榜；上报失败（离线、GitHub Pages 等）一律忽略，不提示、不阻塞。
let soloRound=0,soloReported=false;
function newSoloRound(){soloRound++;soloReported=false}
const _setup=setup,_start=start;
setup=function(msg){newSoloRound();return _setup(msg)};
start=function(){newSoloRound();return _start()};
function reportSolo(msg){
  if(soloReported||!target)return;
  let result;
  if(msg.indexOf('猜中了')===0)result='win';
  else if(msg.indexOf('没猜到')===0)result='loss';
  else if(msg.indexOf('答案是')===0){if(!tries.length)return;result='giveup'}
  else return;
  soloReported=true;
  const difficulty=MAX==Infinity?'free':MAX==30?'easy':MAX==15?'medium':'hard';
  const rec={roundId:Date.now().toString(36)+'-'+soloRound+'-'+Math.random().toString(36).slice(2,10),difficulty,maxTries:MAX==Infinity?null:MAX,result,tries:tries.length,answerName:target.n,answerEn:target.e||'',filters:[...sel]};
  try{const p=window.reportSoloGame?.(rec);if(p&&p.catch)p.catch(()=>{})}catch(e){}
}
$('show').onclick=()=>{if(!done&&target)finish('答案是 '+target.n)};
$('q').oninput=()=>{const v=norm($('q').value);$('sug').innerHTML='';if(!v)return;pool.filter(p=>matchesSearch(p,v)).slice(0,6).forEach(p=>{const b=document.createElement('button');b.textContent=p.n+'  '+p.e;b.onclick=()=>guess(p);$('sug').append(b)})};
$('new').onclick=()=>{note('');start()};
$('go').onclick=()=>{note('');start()};
[['体验',Infinity],['简单',30],['中等',15],['困难',8]].forEach(([name,n])=>{const b=document.createElement('button');b.textContent=name+(n==Infinity?' 无限':' '+n+'次');b.onclick=()=>{MAX=n;mark(b);note('');phase=='setup'?setup(''):start()};$('lv').append(b);if(n==MAX)mark(b)});
function mark(b){[...$('lv').children].forEach(x=>x.className=x==b?'on':'')}
const LB_KEY='guessnba_lb_v1';
function loadLB(){try{return JSON.parse(localStorage.getItem(LB_KEY)||'[]')}catch(e){return []}}
function saveLB(rows){try{localStorage.setItem(LB_KEY,JSON.stringify(rows.slice(0,50)))}catch(e){}}
function recordWin(triesCount){
  const diff=MAX==Infinity?'体验':MAX==30?'简单':MAX==15?'中等':'困难';
  const rows=loadLB();
  rows.unshift({t:Date.now(),n:target?target.n:'',e:target?target.e:'',tries:triesCount,diff,filters:[...sel]});
  saveLB(rows);
}
function renderLB(){
  const el=$('lb');const rows=loadLB();
  if(!rows.length){el.innerHTML='<div class="empty">还没有本机成绩。去「开始游戏」猜中一局就会出现在这里。</div>';return}
  el.innerHTML='<ol>'+rows.map((r,i)=>{
    const d=new Date(r.t);const ds=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
    const f=r.filters&&r.filters.length?' · '+r.filters.join('+'):'';
    return '<li><span><b>#'+(i+1)+'</b> '+r.n+' <small>'+r.diff+' · '+r.tries+' 次'+f+'</small></span><small>'+ds+'</small></li>';
  }).join('')+'</ol>';
}
function showPanel(id){
  ['panel-home','panel-setup','panel-lb','panel-online','panel-match'].forEach(p=>{
    const el=$(p); if(el) el.classList.toggle('on', p===id);
  });
  if(id==='panel-lb'){renderLB();window.refreshRecords?.();}
  if(id==='panel-setup' || id==='panel-home'){ window.scrollTo(0,0); }
}
$('btn-start').onclick=()=>{showPanel('panel-setup'); if(phase!='play') setup('');};
$('btn-lb').onclick=()=>showPanel('panel-lb');
// btn-online wired in multiplayer.js
// btn-match wired in multiplayer.js
['back-home1','back-home2','back-home3','back-home4'].forEach(id=>{$(id).onclick=()=>showPanel('panel-home')});
let lbTab='solo';
function setLbTab(t){lbTab=t;[...$('lb-tabs').children].forEach(b=>b.classList.toggle('on',b.dataset.tab===t));
  ['solo','points','records'].forEach(k=>$('lb-pane-'+k).classList.toggle('on',k===t));
  if(t==='solo')renderLB(); else window.refreshRecords?.();}
[...$('lb-tabs').children].forEach(b=>b.onclick=()=>setLbTab(b.dataset.tab));
$('lb-clear').onclick=()=>{if(confirm('确定清空本机排行榜？')){saveLB([]);renderLB()}};
// hotseat removed

setup('');
showPanel('panel-home');


export function syncGlobals() {
  window.showPanel = showPanel;
  window.setup = setup;
  window.start = start;
  window.$ = $;
  window.TAGS = TAGS;
  window.getSel = () => sel;
  window.getMAX = () => MAX;
  window.setMAX = (n) => { MAX = n; };
  window.getPhase = () => phase;
  window.getPool = () => pool;
  window.getTarget = () => target;
  window.renderTags = renderTags;
  window.info = info;
  window.note = note;
}
syncGlobals();
