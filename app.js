"use strict";
/* Mock View — vanilla JS PWA. No framework, no SDK: fast on weak networks.
   Modes: Cloud (Supabase Auth + REST + RLS) when config.js is filled,
          Local (login + data on this device) until then. Same UI either way. */
const CFG = (typeof window !== "undefined" && window.APP_CONFIG) || {};
const CLOUD = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY);
const ADMIN_EMAIL = (CFG.ADMIN_EMAIL || "").toLowerCase();

/* ---------------- pure helpers (unit-tested) ---------------- */
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
function uid(){return (typeof crypto!=="undefined"&&crypto.randomUUID)?crypto.randomUUID():"id-"+Date.now()+"-"+Math.random().toString(16).slice(2);}
function shuffle(a){a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
function fmtTime(sec){sec=Math.max(0,Math.round(sec));const m=Math.floor(sec/60),s=sec%60;return m+":"+String(s).padStart(2,"0");}
/* Bulk import format, one question per block:
   Question text (may span lines)
   A) option  B) option  C) option  D) option   (each on its own line)
   Ans: B
   Explanation: optional (may span lines)
   <blank line>                                            */
function parseImport(text){
  const out=[],errors=[];
  const blocks=String(text||"").replace(/\r\n?/g,"\n").split(/\n\s*\n/).map(b=>b.trim()).filter(Boolean);
  blocks.forEach((block,bi)=>{
    const lines=block.split("\n").map(l=>l.trim()).filter(Boolean);
    const opts={};let ans=-1,exp="",tag="",source="",qLines=[],mode="q";
    for(const line of lines){
      const om=line.match(/^([A-Da-d])\s*[).:\-]\s*(.+)$/);
      const am=line.match(/^(?:ans(?:wer)?|correct)\s*[:\-]?\s*([A-Da-d])\b/i);
      const em=line.match(/^(?:explanation|exp|solution)\s*[:\-]\s*(.*)$/i);
      if(am){ans="ABCD".indexOf(am[1].toUpperCase());mode="a";}
      else if(em){exp=em[1];mode="e";}
      else if(/^tag\s*[:\-]\s*(.+)$/i.test(line)){tag=line.match(/^tag\s*[:\-]\s*(.+)$/i)[1].trim();}
      else if(/^source\s*[:\-]\s*(.+)$/i.test(line)){source=line.match(/^source\s*[:\-]\s*(.+)$/i)[1].trim();}
      else if(om&&mode!=="e"){opts[om[1].toUpperCase()]=om[2].trim();mode="o";}
      else if(mode==="e"){exp+=(exp?"\n":"")+line;}
      else if(mode==="q"){qLines.push(line);}
      else{errors.push("Block "+(bi+1)+": unexpected line \""+line.slice(0,40)+"\"");}
    }
    const options=["A","B","C","D"].map(k=>opts[k]||"");
    if(!qLines.length||options.some(o=>!o)||ans<0){errors.push("Block "+(bi+1)+": incomplete (needs question, A-D options and Ans) — skipped.");return;}
    out.push({question:qLines.join("\n"),options,answer:ans,explanation:exp.trim(),topic_tag:tag,source});
  });
  return {questions:out,errors};
}
function scoreTest(questions,answers,negMark,marksPerQ){
  let correct=0,wrong=0,skipped=0;
  const review=questions.map((q,i)=>{
    const picked=(answers&&answers[i]!=null)?answers[i]:-1;
    if(picked<0)skipped++;else if(picked===q.answer)correct++;else wrong++;
    return {question:q.question,options:q.options,answer:q.answer,picked,explanation:q.explanation||"",questionId:q.id||null,topic_tag:q.topic_tag||""};
  });
  const total=questions.length;
  const attempted=correct+wrong;
  const mpq=marksPerQ||1;const marks=Math.round((correct*mpq-wrong*(negMark||0))*100)/100;
  return {total,correct,wrong,skipped,marks,maxMarks:total*mpq,negMark:negMark||0,marksPerQ:mpq,
    accuracy:attempted?Math.round(correct/attempted*100):0,
    scorePct:total?Math.round(correct/total*100):0,review};
}
if(typeof module!=="undefined"&&module.exports){module.exports={parseImport,scoreTest,esc,fmtTime};}

/* ---------------- local storage (IndexedDB) ---------------- */
const idb={
  db:null,
  open(){return new Promise((res,rej)=>{
    if(idb.db)return res(idb.db);
    const r=indexedDB.open("govt-mock-test",1);
    r.onupgradeneeded=()=>r.result.createObjectStore("kv");
    r.onsuccess=()=>{idb.db=r.result;res(idb.db);};
    r.onerror=()=>rej(r.error);
  });},
  async get(k){const db=await idb.open();return new Promise((res,rej)=>{
    const q=db.transaction("kv").objectStore("kv").get(k);
    q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});},
  async set(k,v){const db=await idb.open();return new Promise((res,rej)=>{
    const q=db.transaction("kv","readwrite").objectStore("kv").put(v,k);
    q.onsuccess=()=>res();q.onerror=()=>rej(q.error);});}
};

/* ---------------- app state ---------------- */
let me=null;                 // {email, id}
let content={publications:[],sections:[],topics:[],questions:[]};
let mine={attempts:[],bookmarks:[]};   // bookmarks: question ids
let view={name:"home"};
let test=null, timerInt=null, deferredInstall=null, resumeSnap=null;
const isAdmin=()=>!!me&&me.email.toLowerCase()===ADMIN_EMAIL;
const $=s=>document.querySelector(s);
const sectionById=id=>content.sections.find(s=>s.id===id);
const topicById=id=>content.topics.find(t=>t.id===id);
const topicsOf=sid=>content.topics.filter(t=>t.section_id===sid);
const questionsOf=tid=>content.questions.filter(q=>q.topic_id===tid);
const sectionQCount=sid=>topicsOf(sid).reduce((n,t)=>n+questionsOf(t.id).length,0);

const CATEGORIES=[
 {slug:"ssc",name:"SSC",icon:"landmark",cls:"ex-ssc",exams:["SSC CGL","SSC CHSL","SSC MTS","SSC GD","SSC CPO","SSC Stenographer"]},
 {slug:"railway",name:"Railway",icon:"train",cls:"ex-rail",exams:["NTPC","Group D","ALP","Technician"]},
 {slug:"banking",name:"Banking",icon:"award",cls:"ex-bank",exams:["IBPS PO","IBPS Clerk","SBI PO","SBI Clerk","RRB"]},
 {slug:"defence",name:"Defence",icon:"shield",cls:"ex-def",exams:["NDA","CDS","AFCAT","Agniveer"]},
 {slug:"police",name:"Police",icon:"shield",cls:"ex-police",exams:["SSC GD","State Police","Bihar Police","SI Examinations"]},
 {slug:"upsc",name:"UPSC",icon:"globe",cls:"ex-upsc",exams:["Civil Services","CAPF","CDS"]},
 {slug:"state-psc",name:"State PSC",icon:"layers",cls:"ex-psc",exams:["BPSC","UPPSC","MPPSC","Other State PSC"]},
 {slug:"teaching",name:"Teaching",icon:"book",cls:"ex-teach",exams:["CTET","State TET","Other Teaching"]}
];
const catMeta=name=>CATEGORIES.find(c=>c.name===name)||{icon:"target",cls:"ex-book"};
const categories=()=>content.sections.filter(x=>x.kind==="category");
const examsOf=catId=>content.sections.filter(x=>x.kind==="job"&&x.parent_id===catId);
const slugify=n=>n.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
/* Add missing categories/sub-exams (structure only, no invented content)
   and attach legacy SSC/Railway/Bihar Police sections to their category.
   Idempotent; existing subjects/questions/attempts are untouched. */
/* Merge duplicate sections (same kind + parent + name, or a legacy
   parent-less job that also exists under its category — e.g. Bihar Police
   seeded once and created again as exam-police-bihar-police). Topics and
   questions are moved, never dropped; attempts key on names, so history
   is untouched. Returns true if anything changed. */
function dedupeSections(){
  let changed=false;
  const norm=n=>String(n||"").trim().toLowerCase();
  const score=sec=>topicsOf(sec.id).length*100+sectionQCount(sec.id);
  const groups=new Map();
  for(const sec of content.sections){
    const key=sec.kind+"|"+(sec.parent_id||"")+"|"+norm(sec.name);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(sec);
  }
  // legacy parent-less job vs same-named job under a category
  for(const sec of content.sections){
    if(sec.kind!=="job"||sec.parent_id)continue;
    const twin=content.sections.find(x=>x.kind==="job"&&x.parent_id&&norm(x.name)===norm(sec.name));
    if(twin){
      const key="job|"+twin.parent_id+"|"+norm(sec.name);
      if(!groups.get(key).includes(sec))groups.get(key).push(sec);
      groups.delete("job||"+norm(sec.name));
    }
  }
  for(const group of groups.values()){
    if(group.length<2)continue;
    group.sort((a,b)=>score(b)-score(a));
    const keep=group[0];
    if(!keep.parent_id){const twin=group.find(x=>x.parent_id);if(twin)keep.parent_id=twin.parent_id;}
    for(const dup of group.slice(1)){
      for(const t of topicsOf(dup.id)){
        const same=content.topics.find(x=>x.section_id===keep.id&&norm(x.name)===norm(t.name));
        if(same){
          for(const q of questionsOf(t.id))q.topic_id=same.id;
          content.topics=content.topics.filter(x=>x.id!==t.id);
        }else t.section_id=keep.id;
      }
      content.sections=content.sections.filter(x=>x.id!==dup.id);
      changed=true;
    }
  }
  return changed;
}
function ensureCategories(){
  let changed=dedupeSections();
  for(const cat of CATEGORIES){
    let c=content.sections.find(x=>x.kind==="category"&&x.name===cat.name);
    if(!c){c={id:"cat-"+cat.slug,kind:"category",name:cat.name,publication_id:null,parent_id:null};
      content.sections.push(c);changed=true;}
    for(const ex of cat.exams){
      const exists=content.sections.some(x=>x.kind==="job"&&x.parent_id===c.id&&x.name===ex);
      const legacy=content.sections.find(x=>x.kind==="job"&&!x.parent_id&&x.name===ex);
      if(!exists&&legacy){legacy.parent_id=c.id;changed=true;}
      else if(!exists){content.sections.push({id:"exam-"+cat.slug+"-"+slugify(ex),kind:"job",name:ex,
        publication_id:null,parent_id:c.id});changed=true;}
    }
  }
  const legacy={SSC:"SSC",Railway:"Railway","Bihar Police":"Police"};
  for(const [name,catName] of Object.entries(legacy)){
    const sec=content.sections.find(x=>x.kind==="job"&&x.name===name&&!x.parent_id);
    const cat=content.sections.find(x=>x.kind==="category"&&x.name===catName);
    if(sec&&cat){sec.parent_id=cat.id;changed=true;}
  }
  if(dedupeSections())changed=true;
  return changed;
}
function seedContent(){
  const pubs=[{id:uid(),name:"Khan Sir Publication"}];
  const subjects=["Maths","Reasoning","English","GK / GS"];
  const sections=[],topics=[];
  for(const job of ["SSC","Railway","Bihar Police"]){
    const s={id:uid(),kind:"job",name:job,publication_id:null,parent_id:null};sections.push(s);
    for(const sub of subjects)topics.push({id:uid(),section_id:s.id,name:sub});
  }
  const c={publications:pubs,sections,topics,questions:[]};
  const keep=content;content=c;ensureCategories();content=keep;
  return c;
}

/* ---------------- Supabase REST (cloud mode) ---------------- */
async function sb(path,opts={}){
  const sess=JSON.parse(localStorage.getItem("sb-session")||"null");
  const headers={"apikey":CFG.SUPABASE_ANON_KEY,"Content-Type":"application/json",...(opts.headers||{})};
  if(sess&&sess.access_token)headers.Authorization="Bearer "+sess.access_token;
  let r=await fetch(CFG.SUPABASE_URL+path,{...opts,headers});
  if(r.status===401&&!path.includes("/auth/")&&await sbRefresh()){
    const s2=JSON.parse(localStorage.getItem("sb-session")||"null");
    if(s2)headers.Authorization="Bearer "+s2.access_token;
    r=await fetch(CFG.SUPABASE_URL+path,{...opts,headers});
  }
  const text=await r.text();
  let data=null;try{data=text?JSON.parse(text):null;}catch(_){data=text;}
  if(!r.ok)throw new Error((data&&(data.msg||data.message||data.error_description||data.hint))||("Request failed ("+r.status+")"));
  return data;
}
async function sbRefresh(){
  const sess=JSON.parse(localStorage.getItem("sb-session")||"null");
  if(!sess||!sess.refresh_token)return false;
  try{
    const d=await sb("/auth/v1/token?grant_type=refresh_token",{method:"POST",body:JSON.stringify({refresh_token:sess.refresh_token})});
    localStorage.setItem("sb-session",JSON.stringify(d));return true;
  }catch(_){localStorage.removeItem("sb-session");return false;}
}
const cloud={
  async signUp(email,password,name){
    const d=await sb("/auth/v1/signup?redirect_to="+encodeURIComponent(location.origin+location.pathname),
      {method:"POST",body:JSON.stringify({email,password,data:{name:name||"",full_name:name||""}})});
    if(d&&d.access_token){localStorage.setItem("sb-session",JSON.stringify(d));return {user:d.user};}
    return {needsConfirm:true};
  },
  async signIn(email,password){
    const d=await sb("/auth/v1/token?grant_type=password",{method:"POST",body:JSON.stringify({email,password})});
    localStorage.setItem("sb-session",JSON.stringify(d));return {user:d.user};
  },
  async reset(email){
    await sb("/auth/v1/recover",{method:"POST",body:JSON.stringify({email}),
      headers:{}}).catch(()=>{});
    // redirect target is set via query param on recover in newer GoTrue:
    return true;
  },
  async signOut(){try{await sb("/auth/v1/logout",{method:"POST"});}catch(_){}localStorage.removeItem("sb-session");},
  async loadAll(){
    const [publications,sections,topics,questions,attempts,bookmarks]=await Promise.all([
      sb("/rest/v1/publications?select=*&order=created_at&limit=1000"),
      sb("/rest/v1/sections?select=*&order=created_at&limit=1000"),
      sb("/rest/v1/topics?select=*&order=created_at&limit=5000"),
      isAdmin()
        ? sb("/rest/v1/questions?select=*&order=created_at&limit=20000")
        : sb("/rest/v1/rpc/list_questions",{method:"POST",body:"{}"}),
      sb("/rest/v1/attempts?select=*&order=created_at.desc&limit=500"),
      sb("/rest/v1/bookmarks?select=question_id&limit=5000")
    ]);
    content={publications,sections,topics,questions};
    dedupeSections();
    mine={attempts:attempts.filter(a=>a.status==='submitted'),bookmarks:bookmarks.map(b=>b.question_id)};
  },
  async upsert(table,row){
    await sb("/rest/v1/"+table,{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(row)});
  },
  async remove(table,id){
    await sb("/rest/v1/"+table+"?id=eq."+encodeURIComponent(id),{method:"DELETE",headers:{Prefer:"return=minimal"}});
  }
};

/* ---------------- local auth + data (local mode) ---------------- */
async function hashPw(password,saltHex){
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",enc.encode(password),"PBKDF2",false,["deriveBits"]);
  const salt=saltHex?Uint8Array.from(saltHex.match(/../g).map(h=>parseInt(h,16))):crypto.getRandomValues(new Uint8Array(16));
  const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt,iterations:150000,hash:"SHA-256"},key,256);
  const hex=a=>[...new Uint8Array(a)].map(b=>b.toString(16).padStart(2,"0")).join("");
  return {salt:hex(salt),hash:hex(bits)};
}
const local={
  async users(){return (await idb.get("users"))||{};},
  async signUp(email,password,name){
    const users=await local.users();
    if(users[email])throw new Error("Account already exists. Please sign in.");
    users[email]={...(await hashPw(password)),name:(name||"").trim()};
    await idb.set("users",users);
    return local.startSession(email,users[email].name);
  },
  async signIn(email,password){
    const users=await local.users();
    const u=users[email];
    if(!u)throw new Error("No account with this email. Please create an account first.");
    const h=await hashPw(password,u.salt);
    if(h.hash!==u.hash)throw new Error("Wrong password. Please try again.");
    return local.startSession(email,u.name||"");
  },
  startSession(email,name){
    const clean=(name||"").trim();
    localStorage.setItem("local-session",JSON.stringify({email,name:clean,exp:Date.now()+30*864e5}));
    return {user:{email,id:email,name:clean}};
  },
  async loadAll(){
    content=(await idb.get("content"))||null;
    if(!content){content=seedContent();await idb.set("content",content);}
    else if(ensureCategories())await idb.set("content",content);
    mine=(await idb.get("mine:"+me.email))||{attempts:[],bookmarks:[]};
  },
  async saveContent(){await idb.set("content",content);},
  async saveMine(){await idb.set("mine:"+me.email,mine);}
};

/* ---------------- persistence ops (mode-agnostic) ---------------- */
async function saveEntity(table,row){
  if(CLOUD)await cloud.upsert(table,row);else await local.saveContent();
}
async function deleteEntity(table,id){
  if(CLOUD)await cloud.remove(table,id);else await local.saveContent();
}
async function saveMine(){
  if(!CLOUD)return local.saveMine();
  // cloud: attempts/bookmarks are written at action time (see submit/bookmark)
}
function toast(msg){
  const t=document.createElement("div");t.className="toast";t.textContent=msg;
  $("#toastRoot").innerHTML="";$("#toastRoot").appendChild(t);
  setTimeout(()=>{t.classList.add("toast-out");setTimeout(()=>t.remove(),280);},2600);
}
function modal(html){$("#modalRoot").innerHTML='<div class="modal-bg" data-act="modal-bg"><div class="modal">'+html+"</div></div>";}
function closeModal(){$("#modalRoot").innerHTML="";}
function confirmBox(title,body,okLabel){
  return new Promise(res=>{
    modal("<h3>"+esc(title)+"</h3><p class='muted'>"+esc(body)+"</p>"+
      "<div class='row' style='margin-top:20px'><button class='btn btn-ghost' id='cfNo' style='flex:1'>Cancel</button>"+
      "<button class='btn btn-accent' id='cfYes' style='flex:1'>"+esc(okLabel||"Yes")+"</button></div>");
    $("#cfNo").onclick=()=>{closeModal();res(false);};
    $("#cfYes").onclick=()=>{closeModal();res(true);};
  });
}
/* ---- inline SVG icon set: one family, one stroke weight ---- */
const PATHS={
 home:'<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
 history:'<path d="M3.5 12a8.5 8.5 0 1 1 2.5 6"/><path d="M3.5 12H8M3.5 12l-.5-4.5"/><path d="M12 7.5V12l3 2"/>',
 bookmark:'<path d="M6.5 3.5h11V21L12 16.5 6.5 21z"/>',
 settings:'<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1"/>',
 bell:'<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>',
 search:'<circle cx="11" cy="11" r="7"/><path d="m20.5 20.5-4.6-4.6"/>',
 target:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
 book:'<path d="M5 3.5h13A1.5 1.5 0 0 1 19.5 5v15.5H7A2.5 2.5 0 0 1 4.5 18V5A1.5 1.5 0 0 1 5 3.5z"/><path d="M4.5 18A2.5 2.5 0 0 1 7 15.5h12.5"/>',
 train:'<rect x="5" y="3" width="14" height="13" rx="3"/><path d="M5 10h14"/><circle cx="9" cy="13.2" r=".6" fill="currentColor"/><circle cx="15" cy="13.2" r=".6" fill="currentColor"/><path d="m8 20-2.5 2M16 20l2.5 2M8.5 16 7 20h10l-1.5-4"/>',
 shield:'<path d="M12 3 5 5.5v5c0 4.8 3 8.3 7 10 4-1.7 7-5.2 7-10v-5z"/><path d="m9 11.5 2.2 2.2L15.5 9.5"/>',
 landmark:'<path d="M3 21h18M4.5 18h15M12 3 3.5 8h17z"/><path d="M6 11v5M10 11v5M14 11v5M18 11v5"/>',
 calc:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8.5 7h7"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 15.5h.01M12 15.5h.01M15.5 15.5h.01" stroke-width="2.6"/>',
 puzzle:'<path d="M9 4a2.5 2.5 0 1 1 5 0h4v5a2.5 2.5 0 1 0 0 5v6h-5a2.5 2.5 0 1 1-5 0H4v-5a2.5 2.5 0 1 0 0-5V4z"/>',
 lang:'<path d="M4 6h9M8.5 4v2c0 4-2.5 7.5-5.5 9.5M6 10c1.5 2.8 4 5 7 6"/><path d="m13 20 4.5-9L22 20M14.8 16.5h5.4"/>',
 globe:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.7 2.6 4 5.7 4 9s-1.3 6.4-4 9c-2.7-2.6-4-5.7-4-9s1.3-6.4 4-9z"/>',
 play:'<path d="M7 4.5v15l13-7.5z"/>',
 check:'<path d="m4.5 12.5 5 5L19.5 7"/>',
 x:'<path d="M6 6l12 12M18 6 6 18"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
 chart:'<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
 flame:'<path d="M12 3c1 3.5-3.5 5-3.5 9a3.5 3.5 0 0 0 7 0c0-1.5-.8-2.5-1.5-3.5 2 1.2 3.5 3.2 3.5 5.5a5.5 5.5 0 0 1-11 0C6.5 8.5 11 6.5 12 3z"/>',
 trophy:'<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 5H4a3 3 0 0 0 3.2 4M17 5h3a3 3 0 0 1-3.2 4M12 14v3M8.5 20h7M10 17h4l.7 3H9.3z"/>',
 note:'<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h6M9 16h6"/>',
 logout:'<path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3"/><path d="m16 17 5-5-5-5M21 12H9"/>',
 download:'<path d="M12 4v11m0 0 4.5-4.5M12 15 7.5 10.5M4.5 20h15"/>',
 chevR:'<path d="m9 5 7 7-7 7"/>',
 chevL:'<path d="m15 5-7 7 7 7"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',
 zap:'<path d="M13 2.5 4.5 13.5H11L9.5 21.5 19 10h-6.5z"/>',
 layers:'<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
 calendar:'<rect x="3.5" y="5" width="17" height="16" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
 award:'<circle cx="12" cy="9" r="6"/><path d="m8.5 14-2 7 5.5-3 5.5 3-2-7"/>',
 flag:'<path d="M5 21V4"/><path d="M5 4.5c4-2 7 2 12 0v8c-5 2-8-2-12 0"/>',
 eye:'<path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
 user:'<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c1.4-3.4 4.2-5 7.5-5s6.1 1.6 7.5 5"/>',
 mail:'<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m4 7 8 6 8-6"/>',
 moon:'<path d="M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z"/>',
 help:'<circle cx="12" cy="12" r="9"/><path d="M9.5 9.3A2.6 2.6 0 1 1 12 12.6V14"/><path d="M12 17.2h.01" stroke-width="2.8"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6h.01" stroke-width="2.8"/>',
 list:'<path d="M8.5 6h12M8.5 12h12M8.5 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="2.8"/>',
 sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5 5l1.8 1.8M17.2 17.2 19 19M19 5l-1.8 1.8M6.8 17.2 5 19"/>'
};
const ic=(n,cls)=>'<svg class="ic '+(cls||"")+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+(PATHS[n]||PATHS.book)+"</svg>";
const EXAM_META={SSC:{icon:"landmark",cls:"ex-ssc"},Railway:{icon:"train",cls:"ex-rail"},"Bihar Police":{icon:"shield",cls:"ex-police"}};
const SUBJECT_META={Maths:{icon:"calc",cls:"sb-maths"},Reasoning:{icon:"puzzle",cls:"sb-reason"},English:{icon:"lang",cls:"sb-eng"},"GK / GS":{icon:"globe",cls:"sb-gk"}};
const iconFor=name=>(EXAM_META[name]?ic(EXAM_META[name].icon):ic("book"));
const examCls=name=>(EXAM_META[name]||{}).cls||"ex-book";

/* ---- theme: system preference first time, then saved choice ---- */
function currentTheme(){
  try{const saved=localStorage.getItem("mv-theme");
    if(saved==="dark"||saved==="light")return saved;}catch(_){}
  return (typeof matchMedia!=="undefined"&&matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light";
}
function applyTheme(t){
  if(typeof document==="undefined")return;
  document.documentElement.dataset.theme=t;
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute("content",t==="dark"?"#061631":"#072a63");
}
function setTheme(t){
  try{localStorage.setItem("mv-theme",t);}catch(_){}
  applyTheme(t);
}
if(typeof document!=="undefined")applyTheme(currentTheme());
/* Warm inline-SVG illustration for empty states (no generic boxes). */
function emptyArt(icon){
  return '<svg class="empty-art" viewBox="0 0 160 104" fill="none" aria-hidden="true">'+
   '<circle cx="80" cy="52" r="40" class="ea-ring"/><circle cx="80" cy="52" r="29" class="ea-ring2"/>'+
   '<circle cx="34" cy="30" r="3" class="ea-dot"/><circle cx="128" cy="24" r="4" class="ea-dot2"/>'+
   '<circle cx="122" cy="82" r="3" class="ea-dot"/><path d="M22 88h116" class="ea-ground"/>'+
   '<g class="ea-ic" transform="translate(62,34) scale(1.5)">'+(PATHS[icon]||PATHS.book)+'</g></svg>';
}
const prettyName=()=>{
  const saved=me&&typeof me.name==="string"?me.name.trim():"";
  if(saved)return saved.length>24?saved.slice(0,24)+"…":saved;
  if(me&&me.email.toLowerCase()===ADMIN_EMAIL)return "Ashutosh";
  const p=(me.email||"").split("@")[0].replace(/[0-9]+$/,"").replace(/(jpg|jpeg|png)$/i,"").replace(/[._-]+/g," ").trim();
  const name=p?p.split(" ").map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(" "):"विद्यार्थी";
  return name.length>16?name.slice(0,16)+"…":name;};
function countUps(root){(root||document).querySelectorAll("[data-count]").forEach(el=>{
  const target=parseFloat(el.dataset.count)||0,suf=el.dataset.suffix||"";
  if(matchMedia("(prefers-reduced-motion: reduce)").matches){el.textContent=target+suf;return;}
  const t0=performance.now(),dur=750;
  const step=t=>{const k=Math.min(1,(t-t0)/dur),e=1-Math.pow(1-k,3);
    el.textContent=Math.round(target*e)+suf;if(k<1)requestAnimationFrame(step);};
  requestAnimationFrame(step);});}
const pubName=id=>{const p=content.publications.find(x=>x.id===id);return p?p.name:"";};
function prepPct(sectionName){
  const a=mine.attempts.filter(x=>x.section_name===sectionName);
  return a.length?Math.round(a.reduce((n,x)=>n+(x.score_pct||0),0)/a.length):0;
}
function weekStrip(){
  const days=[];const today=new Date();today.setHours(0,0,0,0);
  const dayNames=["रवि","सोम","मंगल","बुध","गुरु","शुक्र","शनि"];
  for(let i=6;i>=0;i--){
    const d=new Date(today);d.setDate(today.getDate()-i);
    const done=mine.attempts.some(a=>{const t=new Date(a.created_at||a.date);t.setHours(0,0,0,0);return t.getTime()===d.getTime();});
    days.push('<div class="wday'+(done?" done":"")+(i===0?" today":"")+'"'+(i===0?' aria-label="आज" title="आज"':"")+'><span>'+
      dayNames[d.getDay()]+"</span><b>"+d.getDate()+"</b>"+(i===0?'<small class="wday-today">आज</small>':"")+"</div>");
  }
  return '<div class="weekstrip">'+days.join("")+"</div>";
}

/* ---------------- auth screen ---------------- */
let authMode="in";
const authDraft={name:"",email:""};
function renderAuth(msg,ok){
  document.title=CFG.APP_NAME||"Mock Test";
  $("#app").innerHTML=
  '<div class="auth"><div class="auth-hero"><div class="auth-brand"><img class="logo" src="icon.svg" alt="">'+
  "<div><h1>"+esc(CFG.APP_NAME||"Mock View")+"</h1>"+
  '<div class="tag">'+esc(CFG.TAGLINE||"")+"</div></div></div>"+
   '<div class="auth-points">'+
  '<div>'+ic("target")+'<div><b>All Government Exams</b><span>SSC, Railway, Banking, Defence, Police, UPSC, State PSC, Teaching</span></div></div>'+
  '<div>'+ic("book")+'<div><b>Book-wise Practice</b><span>Publication → Book → Chapter</span></div></div>'+
  '<div>'+ic("chart")+'<div><b>Result Analysis</b><span>Accuracy, गलतियों की Copy, history</span></div></div></div></div>'+
  '<div class="auth-main"><div class="auth-card"><h2>'+(authMode==="in"?"Welcome back":authMode==="up"?"Create your account":"Reset password")+"</h2>"+
  '<p class="muted small" style="margin:4px 0 0">'+(authMode==="in"?"Sign in to continue your preparation.":authMode==="up"?"One account for your tests, history and bookmarks.":"Enter your email and we will send a reset link.")+"</p>"+
  (authMode==="up"?'<label>Full Name</label><div class="field">'+ic("user")+'<input id="auName" type="text" autocomplete="name" placeholder="Your full name" value="'+esc(authDraft.name)+'"></div>':"")+
  '<label>Email</label><div class="field">'+ic("mail")+'<input id="auEmail" type="email" autocomplete="email" placeholder="you@example.com" value="'+esc(authDraft.email)+'"></div>'+
  (authMode==="reset"?"":'<label>Password</label><div class="field">'+ic("shield")+'<input id="auPass" type="password" autocomplete="'+(authMode==="in"?"current-password":"new-password")+'" placeholder="••••••••"></div>')+
  (msg?'<div class="'+(ok?"okmsg":"err")+'">'+esc(msg)+"</div>":"")+
  '<button class="btn btn-primary block" id="auGo" style="margin-top:22px">'+(authMode==="in"?"Sign In":authMode==="up"?"Create Account":"Send Reset Link")+"</button>"+
  (authMode==="in"?'<div class="auth-switch"><button id="auForgot">Forgot password?</button></div>':"")+
  (CFG.ALLOW_SIGNUP!==false?'<div class="auth-switch">'+(authMode==="in"?'New here? <button id="auSwitch">Create account</button>':'Already have an account? <button id="auSwitch">Sign in</button>')+"</div>":"")+
  '<div class="note">'+(CLOUD?"Your data is stored securely in the cloud and synced across devices.":"Local Mode: your account and data are stored on this device until cloud setup is complete.")+"</div>"+
  "</div></div></div>";
  const rememberDraft=()=>{
    const emailEl=$("#auEmail"),nameEl=$("#auName");
    if(emailEl)authDraft.email=emailEl.value;
    if(nameEl)authDraft.name=nameEl.value;
  };
  $("#app").querySelectorAll("#auEmail,#auName").forEach(i=>i.addEventListener("input",rememberDraft));
  const go=async()=>{
    rememberDraft();
    const name=authDraft.name.trim().replace(/\s+/g," ");
    const email=authDraft.email.trim().toLowerCase();
    authDraft.email=email;
    const pass=authMode==="reset"?"":$("#auPass").value;
    if(authMode==="up"&&name.length<2)return renderAuth("Please enter your full name.");
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return renderAuth("Please enter a valid email address.");
    if(authMode!=="reset"&&pass.length<6)return renderAuth("Password must be at least 6 characters.");
    const btn=$("#auGo");btn.disabled=true;btn.innerHTML='<span class="spinner"></span> Please wait…';
    try{
      if(authMode==="reset"){
        if(!CLOUD)throw new Error("Password reset by email needs cloud setup. In Local Mode, sign in on this device or create a new account.");
        await sb("/auth/v1/recover?redirect_to="+encodeURIComponent(location.origin+location.pathname),
          {method:"POST",body:JSON.stringify({email})});
        authMode="in";return renderAuth("Reset link sent. Please check your email inbox.",true);
      }
      const r=authMode==="in"
        ?(CLOUD?await cloud.signIn(email,pass):await local.signIn(email,pass))
        :(CLOUD?await cloud.signUp(email,pass,name):await local.signUp(email,pass,name));
      if(r.needsConfirm){authMode="in";return renderAuth("Account created. Please confirm your email, then sign in.",true);}
      const meta=(r.user&&r.user.user_metadata)||{};
      me={email,id:r.user.id||email,name:(r.user&&r.user.name)||meta.name||meta.full_name||(authMode==="up"?name:"")};
      await loadData();view={name:"home"};render();
      toast("Welcome, "+prettyName()+"!");
    }catch(e){renderAuth(e.message||"Something went wrong. Please try again.");}
  };
  $("#auGo").onclick=go;
  $("#app").querySelectorAll("input").forEach(i=>i.addEventListener("keydown",e=>{if(e.key==="Enter")go();}));
  const sw=$("#auSwitch");if(sw)sw.onclick=()=>{rememberDraft();authMode=authMode==="in"?"up":"in";renderAuth();};
  const fg=$("#auForgot");if(fg)fg.onclick=()=>{rememberDraft();authMode="reset";renderAuth();};
}
async function loadData(){if(CLOUD)await cloud.loadAll();else await local.loadAll();}
async function signOut(){
  if(CLOUD)await cloud.signOut();else localStorage.removeItem("local-session");
  me=null;test=null;authMode="in";renderAuth();
}

/* ---------------- shell ---------------- */
function shell(inner,nav){
  const admin=isAdmin();
  const navItems=[["home","home","Home"],["exams","target","Exams"],["practice","zap","Practice"],["history","chart","Analysis"],["settings","user","Profile"]];
  const initial=prettyName().charAt(0).toUpperCase();
  return '<aside class="sidebar"><div class="side-brand"><img src="icon.svg" alt=""><div><div class="t">'+esc(CFG.APP_NAME||"Mock View")+'</div>'+
    '<div class="s">by Target Academy</div></div></div>'+
    '<nav class="side-nav">'+navItems.map(([n,icn,lb])=>'<button data-act="nav" data-v="'+n+'" class="'+(nav===n?"on":"")+'">'+ic(icn)+"<span>"+lb+"</span></button>").join("")+"</nav>"+
    '<div class="side-foot"><div class="avatar">'+esc(initial)+'</div><div class="side-user"><b>'+esc(prettyName())+"</b><span>"+esc(me.email)+(admin?" • Admin":"")+"</span></div>"+
    '<button class="iconbtn light" data-act="logout" title="Sign out">'+ic("logout")+"</button></div></aside>"+
    '<div class="topbar"><div class="topbar-in"><img src="icon.svg" alt="">'+
    '<div class="topbar-t"><div class="t">'+esc(CFG.APP_NAME||"Mock View")+'</div>'+
    '<div class="s">'+(CLOUD?"All Government Exams":"Local Mode • All Government Exams")+"</div></div>"+
    '<div class="sp"></div>'+
    (deferredInstall?'<button class="iconbtn" data-act="install" title="Install app">'+ic("download")+"</button>":"")+
    '<button class="iconbtn" data-act="nav" data-v="history" title="Notifications">'+ic("bell")+(mine.attempts.length?'<i class="dot"></i>':"")+"</button>"+
    '<button class="avatar" data-act="nav" data-v="settings" title="Profile">'+esc(initial)+"</button></div></div>"+
    '<main class="wrap view-enter">'+inner+"</main>"+
    '<nav class="bottomnav"><div class="bottomnav-in">'+
    navItems.map(([n,icn,lb])=>'<button data-act="nav" data-v="'+n+'" class="'+(nav===n?"on":"")+'"><span class="nav-ic">'+ic(icn)+"</span>"+lb+"</button>").join("")+
    "</div></nav>";
}
function render(){
  clearInterval(timerInt);
  if(!me)return renderAuth();
  const v=view.name;
  if(v==="home")$("#app").innerHTML=shell(homeHTML(),"home");
  else if(v==="exams")$("#app").innerHTML=shell(examsHTML(),"exams");
  else if(v==="practice")$("#app").innerHTML=shell(practiceHTML(),"practice");
  else if(v==="category")$("#app").innerHTML=shell(categoryHTML(view.id),"exams");
  else if(v==="section")$("#app").innerHTML=shell(sectionHTML(view.id),"exams");
  else if(v==="topic")$("#app").innerHTML=shell(topicHTML(view.id),"exams");
  else if(v==="history")$("#app").innerHTML=shell(historyHTML(),"history");
  else if(v==="bookmarks")$("#app").innerHTML=shell(bookmarksHTML(),"practice");
  else if(v==="mistakes")$("#app").innerHTML=shell(mistakesHTML(),"practice");
  else if(v==="settings")$("#app").innerHTML=shell(settingsHTML(),"settings");
  else if(v==="attempt")$("#app").innerHTML=shell(attemptHTML(view.id),"history");
  else if(v==="test")return renderTest();
  else if(v==="result")$("#app").innerHTML=shell(resultHTML(view.attempt),"history");
  window.scrollTo(0,0);countUps();startBanner();
}

let bannerInt=null;
function startBanner(){
  clearInterval(bannerInt);
  const track=document.querySelector(".banner-track");if(!track)return;
  if(matchMedia("(prefers-reduced-motion: reduce)").matches)return;
  let i=0;const n=track.children.length;
  bannerInt=setInterval(()=>{if(!document.body.contains(track))return clearInterval(bannerInt);
    i=(i+1)%n;track.scrollTo({left:i*track.clientWidth,behavior:"smooth"});
    document.querySelectorAll(".banner-dots i").forEach((d,j)=>d.classList.toggle("on",j===i));},4200);
}
/* ---------------- home ---------------- */
function sectionCard(s,i){
  const topics=topicsOf(s.id).length,qs=sectionQCount(s.id),pct=prepPct(s.name);
  const parent=sectionById(s.parent_id);
  const cls=s.kind==="book"?"ex-book":parent?catMeta(parent.name).cls:examCls(s.name);
  const icon=s.kind==="book"?ic("book"):parent?ic(catMeta(parent.name).icon):iconFor(s.name);
  return '<button class="card exam-card '+(s.kind==="book"?"book-card ":"")+cls+'" style="--i:'+(i||0)+'" data-act="open-section" data-id="'+s.id+'">'+
    '<span class="exam-ic">'+icon+'</span>'+
    '<span class="exam-main"><b>'+esc(s.name)+"</b>"+
    '<span class="exam-sub">'+(s.kind==="book"?esc(pubName(s.publication_id)):(sectionById(s.parent_id)?esc(sectionById(s.parent_id).name)+" • ":"")+"Subject-wise mock tests")+"</span>"+
    '<span class="meta"><span class="chip">'+topics+(s.kind==="book"?" Chapters":" Subjects")+'</span>'+
    (qs?'<span class="chip chip-accent">'+qs+' Questions</span>':'<span class="chip">Tests जल्द आएँगे</span>')+"</span></span>"+
    (pct?'<span class="ring" style="--p:'+pct+'"><span>'+pct+'%</span></span>':'<span class="exam-go">'+ic("chevR")+'</span>')+
    '<span class="exam-chev">'+ic("chevR")+"</span></button>";
}
function subjectTiles(){
  const names=[...new Set(content.topics.filter(t=>{const s=sectionById(t.section_id);return s&&s.kind==="job";}).map(t=>t.name))];
  if(!names.length)return "";
  return '<div class="sec-head"><h2>Subjects</h2></div><div class="subject-grid">'+
    names.map((n,i)=>{const meta=SUBJECT_META[n]||{icon:"book",cls:"sb-gk"};
      const qs=content.topics.filter(t=>t.name===n).reduce((a,t)=>a+questionsOf(t.id).length,0);
      return '<button class="subject-tile '+meta.cls+'" style="--i:'+i+'" data-act="subject-tile" data-name="'+esc(n)+'">'+
        '<span class="subject-ic">'+ic(meta.icon)+"</span><b>"+esc(n)+"</b><span>"+qs+" questions</span></button>";}).join("")+"</div>";
}

function streakDays(){
  const days=new Set(mine.attempts.map(a=>{const d=new Date(a.created_at||a.date);d.setHours(0,0,0,0);return d.getTime();}));
  const today=new Date();today.setHours(0,0,0,0);
  let cur=today.getTime();
  if(!days.has(cur))cur-=864e5;
  let n=0;while(days.has(cur)){n++;cur-=864e5;}
  return n;
}
function levelLabel(){
  const n=mine.attempts.length;
  return n>=25?"Advanced Learner":n>=10?"Regular Learner":n>=3?"Growing Learner":"Beginner Learner";
}
/* Recommended = real topics that actually have questions, weakest first
   (attempted topics by lowest score, then untouched topics). */
function recommendedTopics(){
  const rows=[];
  for(const t of content.topics){
    const sec=sectionById(t.section_id);
    if(!sec||sec.kind!=="job")continue;
    const qs=questionsOf(t.id).length;if(!qs)continue;
    const atts=mine.attempts.filter(a=>a.section_name===sec.name&&a.topic_name===t.name);
    const pct=atts.length?Math.round(atts.reduce((n,a)=>n+(a.score_pct||0),0)/atts.length):null;
    rows.push({t,sec,qs,pct});
  }
  rows.sort((a,b)=>{
    if(a.pct!=null&&b.pct!=null)return a.pct-b.pct;
    if(a.pct!=null)return -1;
    if(b.pct!=null)return 1;
    return b.qs-a.qs;
  });
  return rows;
}
function homeHTML(){
  const books=content.sections.filter(s=>s.kind==="book");
  const wrong=wrongQuestions().length;
  const acc=mine.attempts.length?Math.round(mine.attempts.reduce((n,a)=>n+(a.accuracy!=null?a.accuracy:(a.score_pct||0)),0)/mine.attempts.length):0;
  const today=new Date();today.setHours(0,0,0,0);
  const doneToday=mine.attempts.some(a=>{const t=new Date(a.created_at||a.date);t.setHours(0,0,0,0);return t.getTime()===today.getTime();});
  const rec=recommendedTopics();
  const feat=rec[0]||null;
  let h="";
  if(resumeSnap)h+='<div class="resume-card vf"><div class="resume-ic">'+ic("play")+'</div><div class="resume-main"><b>Resume where you left</b>'+
    '<span>'+esc(resumeSnap.sectionName)+" • "+esc(resumeSnap.topicName)+" • "+
    Object.keys(resumeSnap.answers||{}).length+"/"+resumeSnap.questions.length+" answered</span></div>"+
    '<div class="resume-btns"><button class="btn btn-primary sm" data-act="resume">Resume</button>'+
    '<button class="btn btn-ghost sm" data-act="discard-resume">Discard</button></div></div>';
  /* One hero only: greeting + goal + the single primary action.
     "Start Now" appears only when a real test sits behind it. */
  h+='<div class="featured hero-one"><div class="featured-main">'+
    '<span class="featured-kicker">'+ic("target")+" Government Job Mock Tests</span>"+
    "<h2>Hello, "+esc(prettyName())+"!</h2>"+
    "<p>"+(doneToday?"आज का mock test पूरा हुआ — बढ़िया! लक्ष्य के साथ आगे बढ़ो।":"आज का लक्ष्य: 1 mock test — SSC, Railway, Banking, Defence, Police, UPSC, State PSC और Teaching।")+"</p>";
  if(feat){
    h+="<p class='hero-feat'>"+esc(feat.sec.name)+" • "+esc(feat.t.name)+" • "+feat.qs+" questions ready"+
      (feat.pct!=null?" • आपका score "+feat.pct+"% — इसे बेहतर करो":"")+"</p>"+
      '<div class="hero-cta"><button class="btn btn-accent" data-act="start-setup" data-id="'+feat.sec.id+'" data-topic="'+feat.t.id+'">Start Now '+ic("chevR")+"</button>"+
      '<button class="btn btn-hero-ghost" data-act="scroll-books">'+ic("book")+" Books</button></div>";
  }else{
    h+="<p class='hero-feat'>Tests जल्द आ रहे हैं — तब तक exam categories और Books देखिए।</p>"+
      '<div class="hero-cta"><button class="btn btn-accent" data-act="scroll-jobs">Browse Categories '+ic("chevR")+"</button>"+
      '<button class="btn btn-hero-ghost" data-act="scroll-books">'+ic("book")+" Books</button></div>";
  }
  h+='</div><img class="featured-logo" src="icon.svg" alt=""></div>';
  h+='<div class="searchbar" style="margin-top:16px">'+ic("search")+'<input id="homeSearch" placeholder="Search exam, subject, book…" autocomplete="off"></div>'+
     '<div id="searchResults"></div><div id="homeBody">';
  h+='<div class="sec-head"><h2>Your Preparation</h2></div><div class="prep-grid">'+
    '<div class="prep-card"><b class="'+(acc>=60?"prep-good":"prep-navy")+'" data-count="'+acc+'" data-suffix="%">0%</b><span>Accuracy</span></div>'+
    '<div class="prep-card"><b class="prep-navy" data-count="'+mine.attempts.length+'">0</b><span>Tests Given</span></div>'+
    '<button class="prep-card" data-act="open-mistakes"><b class="prep-navy" data-count="'+wrong+'">0</b><span>Mistakes Pending</span></button>'+
    '<div class="prep-card"><b class="prep-navy">'+streakDays()+' <small>Days</small></b><span>Streak</span></div></div>';
  if(rec.length){
    h+='<div class="sec-head"><h2>Recommended Tests</h2><div class="sp"></div>'+
       '<button class="btn btn-ghost sm" data-act="nav" data-v="exams">See All</button></div>';
    h+='<div class="list">'+rec.slice(0,3).map(r=>
      '<div class="list-item rec-item"><span class="exam-ic sm '+catMeta((sectionById(r.sec.parent_id)||{}).name).cls+'">'+ic(catMeta((sectionById(r.sec.parent_id)||{}).name).icon)+"</span>"+
      '<span class="attempt-main"><b>'+esc(r.sec.name)+'</b><span>'+esc(r.t.name)+" • "+r.qs+" questions"+
      (r.pct!=null?" • आपका score "+r.pct+"%":"")+'</span></span>'+
      '<button class="btn btn-primary sm" data-act="start-setup" data-id="'+r.sec.id+'" data-topic="'+r.t.id+'">Start Test</button></div>').join("")+"</div>";
  }else{
    h+='<div class="slim-empty">'+ic("target")+'<span><b>Recommended Tests</b> — questions आते ही यहाँ आपके लिए test दिखेंगे।</span></div>';
  }
  h+='<div class="sec-head" id="jobsAnchor"><h2>Exam Categories</h2><div class="sp"></div>'+
     '<button class="btn btn-ghost sm" data-act="nav" data-v="exams">View All</button></div>';
  h+='<div class="category-grid">'+categories().map((c,i)=>categoryCard(c,i)).join("")+"</div>";
  h+=subjectTiles();
  h+='<div class="sec-head" id="booksAnchor"><h2>Books</h2><div class="sp"></div>'+
     (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-publication">'+ic("plus")+' Publication</button><button class="btn btn-ghost sm" data-act="add-book">'+ic("plus")+" Add Book</button>":"")+"</div>";
  for(const pub of content.publications){
    const pb=books.filter(b=>b.publication_id===pub.id);
    h+='<div class="pub-head"><span class="pub-ic">'+ic("layers")+"</span><h3>"+esc(pub.name)+'</h3><span class="chip">'+pb.length+" Books</span>"+
       (isAdmin()?'<div class="sp"></div><button class="btn btn-danger sm" data-act="del-publication" data-id="'+pub.id+'">Delete</button>':"")+"</div>";
    h+=pb.length?'<div class="book-shelf">'+pb.map((s,i)=>sectionCard(s,i)).join("")+"</div>"
      :'<div class="empty">'+emptyArt("book")+'<b>अभी कोई book नहीं है</b><span>'+(isAdmin()?"पहली book जोड़ने के लिए + Add Book दबाइए।":"Books जल्द यहाँ दिखेंगी।")+'</span></div>';
  }
  if(!content.publications.length)h+='<div class="empty">'+emptyArt("book")+'<b>अभी कोई publication नहीं है</b></div>';
  if(mine.attempts.length){
    h+='<div class="sec-head"><h2>Recent Tests</h2><div class="sp"></div><button class="btn btn-ghost sm" data-act="nav" data-v="history">View All</button></div><div class="list">'+
      mine.attempts.slice(0,3).map(attemptItem).join("")+"</div>";
  }
  return h+"</div>";
}

function attemptItem(a){
  const d=new Date(a.created_at||a.date);
  const pct=a.score_pct||0;
  return '<button class="list-item attempt-item" data-act="open-attempt" data-id="'+a.id+'">'+
    '<span class="ring ring-sm '+(pct>=60?"ring-good":pct>=40?"ring-mid":"ring-bad")+'" style="--p:'+pct+'"><span>'+pct+'%</span></span>'+
    '<span class="attempt-main"><b>'+esc(a.section_name)+'</b><span>'+esc(a.topic_name)+" • "+
    d.toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"})+" • "+
    a.correct+"/"+a.total+" correct • "+fmtTime(a.time_sec||0)+"</span></span>"+
    '<span class="exam-chev">'+ic("chevR")+"</span></button>";
}
function categoryCard(c,i){
  const meta=catMeta(c.name),exams=examsOf(c.id);
  const qs=exams.reduce((n,e)=>n+sectionQCount(e.id),0);
  const names=exams.slice(0,3).map(e=>e.name.replace(/^SSC /,""));
  return '<button class="category-card '+meta.cls+'" style="--i:'+(i||0)+'" data-act="open-category" data-id="'+c.id+'" data-name="'+esc(c.name.toLowerCase())+'">'+
    '<span class="cat-top"><span class="exam-ic">'+ic(meta.icon)+'</span><span class="cat-count">'+exams.length+" exam types</span></span><b>"+esc(c.name)+"</b>"+
    '<span class="cat-names">'+names.map(n=>"<i>"+esc(n)+"</i>").join("")+(exams.length>3?"<i>+"+(exams.length-3)+"</i>":"")+"</span>"+
    "<span>"+(qs?qs+" questions ready":"Tests coming soon")+"</span></button>";
}
function categoryHTML(id){
  const c=sectionById(id);if(!c||c.kind!=="category"){view={name:"exams"};return examsHTML();}
  const meta=catMeta(c.name),exams=examsOf(id);
  let h='<button class="back" data-act="nav" data-v="exams">'+ic("chevL")+' Exams</button>'+
    '<div class="section-hero '+meta.cls+'"><span class="section-ic">'+ic(meta.icon)+'</span>'+
    '<div class="section-hero-main"><h2>'+esc(c.name)+"</h2><p>Practice शुरू करने के लिए अपना exam चुनिए।</p>"+
    '<div class="meta"><span class="chip chip-light">'+exams.length+' Exams</span>'+
    '<span class="chip chip-light">'+exams.reduce((n,e)=>n+sectionQCount(e.id),0)+' Questions</span></div></div></div>';
  h+='<div class="sec-head"><h2>Exams</h2><div class="sp"></div>'+
     (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-job" data-parent="'+id+'">'+ic("plus")+" Add Exam</button>":"")+"</div>";
  h+=exams.length?'<div class="jobstrip">'+exams.map((e,i)=>sectionCard(e,i)).join("")+"</div>"
    :'<div class="empty">'+emptyArt("target")+'<b>अभी कोई exam नहीं है</b><span>Exams यहाँ दिखेंगे।</span></div>';
  return h;
}
function examsHTML(){
  const books=content.sections.filter(x=>x.kind==="book");
  let h='<div class="page-head"><span class="page-ic">'+ic("target")+"</span><div><h2>Exams</h2><p>सभी सरकारी exam categories और book-wise practice एक जगह।</p></div></div>";
  h+='<div class="searchbar" style="margin-bottom:16px">'+ic("search")+'<input id="examSearch" placeholder="Search category or exam…" autocomplete="off"></div><div id="examSearchResults"></div><div id="examsBody">';
  h+='<div class="sec-head" style="margin-top:6px"><h2>Government Exams</h2></div>';
  h+='<div class="category-grid">'+categories().map((c,i)=>categoryCard(c,i)).join("")+"</div>";
  h+='<div class="sec-head"><h2>Books</h2><div class="sp"></div>'+
     (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-publication">'+ic("plus")+' Publication</button><button class="btn btn-ghost sm" data-act="add-book">'+ic("plus")+" Add Book</button>":"")+"</div>";
  for(const pub of content.publications){
    const pb=books.filter(b=>b.publication_id===pub.id);
    h+='<div class="pub-head"><span class="pub-ic">'+ic("layers")+"</span><h3>"+esc(pub.name)+'</h3><span class="chip">'+pb.length+" Books</span>"+
       (isAdmin()?'<div class="sp"></div><button class="btn btn-danger sm" data-act="del-publication" data-id="'+pub.id+'">Delete</button>':"")+"</div>";
    h+=pb.length?'<div class="book-shelf">'+pb.map((x,i)=>sectionCard(x,i)).join("")+"</div>"
      :'<div class="empty">'+emptyArt("book")+'<b>अभी कोई book नहीं है</b><span>'+(isAdmin()?"पहली book जोड़ने के लिए + Add Book दबाइए।":"Books जल्द यहाँ दिखेंगी।")+'</span></div>';
  }
  return h+"</div>";
}
function practiceHTML(){
  const wrong=wrongQuestions().length;
  const bm=mine.bookmarks.length;
  let h='<div class="page-head"><span class="page-ic">'+ic("zap")+"</span><div><h2>Practice</h2><p>Revision, bookmarks और subject-wise practice।</p></div></div>";
  h+='<div class="practice-grid">'+
    '<button class="practice-card" data-act="open-mistakes"><span class="stat-ic st-3">'+ic("note")+"</span><b>गलतियों की Copy</b><span>"+(wrong?wrong+" गलत सवाल revision के लिए":"अभी कोई गलत सवाल नहीं है")+"</span></button>"+
    '<button class="practice-card" data-act="nav" data-v="bookmarks"><span class="stat-ic st-2">'+ic("bookmark")+"</span><b>Bookmarks</b><span>"+bm+" saved questions</span></button></div>";
  h+=subjectTiles();
  h+='<div class="sec-head"><h2>Exam-wise Practice</h2></div><div class="chips-row" style="padding-top:2px">'+
    categories().map(c=>'<button class="exam-chip '+catMeta(c.name).cls+'" data-act="open-category" data-id="'+c.id+'">'+ic(catMeta(c.name).icon)+esc(c.name)+"</button>").join("")+"</div>";
  return h;
}
/* ---------------- section / topic ---------------- */
function sectionHTML(id){
  const s=sectionById(id);if(!s){view={name:"home"};return homeHTML();}
  const topics=topicsOf(id);
  let h=(s.parent_id?'<button class="back" data-act="open-category" data-id="'+s.parent_id+'">'+ic("chevL")+" "+esc(sectionById(s.parent_id)?sectionById(s.parent_id).name:"Back")+"</button>"
    :'<button class="back" data-act="nav" data-v="home">'+ic("chevL")+' Back</button>')+
    '<div class="section-hero '+examCls(s.name)+'"><span class="section-ic">'+iconFor(s.name)+'</span>'+
    '<div class="section-hero-main"><h2>'+esc(s.name)+"</h2><p>"+
    (s.kind==="book"?esc(pubName(s.publication_id))+" • Chapter-wise MCQ practice":"Subject-wise MCQ mock tests")+"</p>"+
    '<div class="meta"><span class="chip chip-light">'+topics.length+" "+(s.kind==="book"?"Chapters":"Subjects")+'</span>'+
    '<span class="chip chip-light">'+sectionQCount(id)+' Questions</span>'+
    '<span class="chip chip-light">'+prepPct(s.name)+'% preparation</span></div></div></div>';
  if(sectionQCount(id)>0)
    h+='<button class="btn btn-accent block btn-lg" style="margin-top:16px" data-act="start-setup" data-id="'+id+'" data-topic="">'+ic("play")+' Start Full Mock Test</button>';
  h+='<div class="sec-head"><h2>'+(s.kind==="book"?"Chapters":"Subjects")+'</h2><div class="sp"></div>'+
     (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-topic" data-id="'+id+'">'+ic("plus")+" Add "+(s.kind==="book"?"Chapter":"Subject")+"</button>":"")+"</div>";
  h+=topics.length?'<div class="topic-grid">'+topics.map((t,i)=>{
      const n=questionsOf(t.id).length;
      const meta=SUBJECT_META[t.name]||{icon:s.kind==="book"?"book":"layers",cls:"sb-gk"};
      return '<div class="topic-card '+meta.cls+'" style="--i:'+i+'"><button class="topic-main" data-act="open-topic" data-id="'+t.id+'">'+
        '<span class="subject-ic">'+ic(meta.icon)+'</span><span class="topic-text"><b>'+esc(t.name)+"</b><span>"+n+" questions</span></span></button>"+
        '<div class="topic-actions">'+(n?'<button class="btn btn-primary sm" data-act="start-setup" data-id="'+id+'" data-topic="'+t.id+'">'+ic("play")+' Test</button>':"")+
        (isAdmin()?'<button class="btn btn-danger sm" data-act="del-topic" data-id="'+t.id+'">Delete</button>':"")+"</div></div>";
    }).join("")+"</div>"
    :'<div class="empty">'+emptyArt("layers")+'<b>अभी कोई test नहीं है</b><span>'+(isAdmin()?"इस exam को शुरू करने के लिए subjects/chapters और questions जोड़िए।":"इस exam का content जल्द आ रहा है।")+'</span></div>';
  if(isAdmin())
    h+='<div style="margin-top:26px;text-align:center"><button class="btn btn-danger sm" data-act="del-section" data-id="'+id+'">Delete this '+(s.kind==="book"?"book":"job section")+"</button></div>";
  return h;
}
function topicHTML(id){
  const t=topicById(id);if(!t){view={name:"home"};return homeHTML();}
  const s=sectionById(t.section_id);
  const qs=questionsOf(id);
  const meta=SUBJECT_META[t.name]||{icon:"book",cls:"sb-gk"};
  let h='<button class="back" data-act="open-section" data-id="'+t.section_id+'">'+ic("chevL")+" "+esc(s?s.name:"Back")+"</button>"+
    '<div class="topic-hero '+meta.cls+'"><span class="subject-ic lg">'+ic(meta.icon)+'</span><div><h2>'+esc(t.name)+"</h2>"+
    '<p>'+esc(s?s.name:"")+" • "+qs.length+" questions</p></div></div>";
  if(qs.length)
    h+='<button class="btn btn-accent block" style="margin-top:16px" data-act="start-setup" data-id="'+t.section_id+'" data-topic="'+id+'">'+ic("play")+' Start Mock Test</button>';
  if(isAdmin())
    h+='<div class="row" style="margin-top:12px"><button class="btn btn-ghost" style="flex:1" data-act="add-question" data-id="'+id+'">'+ic("plus")+' Add Question</button>'+
       '<button class="btn btn-ghost" style="flex:1" data-act="import" data-id="'+id+'">'+ic("download")+' Bulk Import</button></div>';
  h+='<div class="sec-head"><h2>Questions</h2></div>';
  if(!qs.length)
    h+='<div class="empty">'+emptyArt("note")+'<b>अभी कोई सवाल नहीं है</b><span>'+(isAdmin()?"सवाल एक-एक करके जोड़िए या bulk import कीजिए।":"Content जल्द यहाँ दिखेगा।")+'</span></div>';
  else
    h+='<div class="searchbar" style="margin-bottom:14px">'+ic("search")+'<input id="qSearch" placeholder="Search questions…"></div><div class="list" id="qList">'+
       qs.map((q,i)=>questionItem(q,i)).join("")+"</div>";
  return h;
}
function questionItem(q,i){
  const bm=mine.bookmarks.includes(q.id);
  return '<div class="qcard" data-q="'+esc(q.question.toLowerCase())+'"><div class="row"><span class="chip">Q'+(i+1)+"</span>"+
    '<div class="sp"></div><button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" title="Bookmark">'+ic("bookmark")+"</button>"+
    (isAdmin()?'<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">Edit</button>'+
               '<button class="btn btn-danger sm" data-act="del-question" data-id="'+q.id+'">Delete</button>':"")+"</div>"+
    '<div class="qtext" style="margin-top:10px">'+esc(q.question)+"</div>"+
    q.options.map((o,oi)=>'<div class="opt'+(isAdmin()&&oi===q.answer?" right":"")+'"><span class="k">'+"ABCD"[oi]+"</span><span>"+esc(o)+"</span></div>").join("")+
    (q.topic_tag||q.source?'<div class="meta" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">'+
      (q.topic_tag?'<span class="chip">'+ic("flag")+' '+esc(q.topic_tag)+"</span>":"")+
      (q.source?'<span class="chip chip-accent">'+ic("book")+' '+esc(q.source)+"</span>":"")+"</div>":"")+
    (isAdmin()&&q.explanation?'<div class="exp"><b>Explanation:</b> '+esc(q.explanation)+"</div>":"")+
    '<div style="margin-top:10px"><button class="btn btn-ghost sm" data-act="report" data-id="'+q.id+'">'+ic("flag")+' Report question</button></div></div>';
}

/* ---------------- history / bookmarks / settings ---------------- */
function historyHTML(){
  let h='<div class="page-head"><span class="page-ic">'+ic("history")+"</span><div><h2>Analysis</h2><p>आपके पिछले mock tests, हफ़्ते की practice और पूरा review।</p></div></div>";
  h+='<div class="sec-head" style="margin-top:4px"><h2>इस हफ़्ते की Practice</h2></div>'+weekStrip();
  if(!mine.attempts.length)return h+'<div class="empty" style="margin-top:18px">'+emptyArt("history")+'<b>अभी कोई test नहीं दिया है</b><span>पहला mock test Home से शुरू कीजिए — result और analysis यहाँ दिखेगा।</span></div>';
  // subject-wise performance
  const byTopic={};
  for(const a of mine.attempts){
    const k=a.section_name+" • "+a.topic_name;
    byTopic[k]=byTopic[k]||{n:0,sum:0};byTopic[k].n++;byTopic[k].sum+=a.score_pct||0;
  }
  h+='<div class="qcard perf-card" style="margin-bottom:16px"><h3>'+ic("chart")+' Subject Performance</h3>'+
    Object.entries(byTopic).map(([k,v])=>{const p=Math.round(v.sum/v.n);
      return '<div style="margin-top:12px"><div class="row"><span style="flex:1;min-width:0"><b>'+esc(k)+'</b> <span class="muted small">('+v.n+' tests)</span></span><b>'+p+'%</b></div>'+
      '<div class="progress"><i class="'+(p>=60?"bar-good":p>=40?"bar-mid":"bar-bad")+'" style="--w:'+p+'%"></i></div></div>';}).join("")+"</div>";
  return h+'<div class="list">'+mine.attempts.map(attemptItem).join("")+"</div>";
}
function mistakesHTML(){
  const qs=wrongQuestions();
  let h='<div class="page-head"><span class="page-ic">'+ic("note")+"</span><div><h2>गलतियों की Copy</h2><p>गलत हुए सवाल यहाँ जमा होते हैं — इन्हीं का revision सबसे ज़्यादा काम आता है।</p></div></div>";
  if(qs.length)h+='<button class="btn btn-accent block" data-act="start-wrong" style="margin-bottom:16px">'+ic("play")+' Revise Mistakes ('+qs.length+")</button>";
  return h+(qs.length?'<div class="list">'+qs.map((q,i)=>questionItem(q,i)).join("")+"</div>"
    :'<div class="empty">'+emptyArt("note")+'<b>अभी कोई गलत सवाल नहीं है</b><span>Mock test देने के बाद गलत हुए सवाल अपने-आप यहाँ आ जाएँगे, फिर आप उनका revision कर सकेंगे।</span>'+
     '<button class="btn btn-accent" style="margin-top:16px" data-act="nav" data-v="exams">Browse Exams</button></div>');
}
function bookmarksHTML(){
  const qs=content.questions.filter(q=>mine.bookmarks.includes(q.id));
  let h='<div class="page-head"><span class="page-ic">'+ic("bookmark")+"</span><div><h2>Bookmarks</h2><p>तुरंत revision के लिए बचाए हुए सवाल।</p></div></div>";
  if(qs.length)h+='<button class="btn btn-accent block" data-act="start-bookmarks" style="margin-bottom:16px">'+ic("play")+' Practice Bookmarked Questions</button>';
  return h+(qs.length?'<div class="list">'+qs.map((q,i)=>questionItem(q,i)).join("")+"</div>"
    :'<div class="empty">'+emptyArt("bookmark")+'<b>अभी कोई bookmark नहीं है</b><span>किसी सवाल पर bookmark icon दबाइए, वो यहाँ बच जाएगा।</span></div>');
}
function wrongQuestions(){
  const seen=new Map();
  for(const a of mine.attempts)for(const r of (a.review||[]))
    if(r.picked>=0&&r.picked!==r.answer&&r.questionId)seen.set(r.questionId,true);
  return content.questions.filter(q=>seen.has(q.id));
}
function settingsHTML(){
  const wrong=wrongQuestions().length;
  const acc=mine.attempts.length?Math.round(mine.attempts.reduce((n,a)=>n+(a.accuracy!=null?a.accuracy:(a.score_pct||0)),0)/mine.attempts.length):0;
  const dark=currentTheme()==="dark";
  const row=(icon,label,act,extra,cls)=>'<button class="menu-row '+(cls||"")+'" data-act="'+act+'" '+(extra||"")+'>'+
    '<span class="menu-ic">'+ic(icon)+'</span><span class="menu-label">'+label+'</span>'+ic("chevR")+"</button>";
  return '<div class="profile-head"><div class="profile-id"><div class="avatar avatar-lg">'+esc(prettyName().charAt(0).toUpperCase())+"</div>"+
  '<div class="profile-main"><h2>'+esc(prettyName())+"</h2><p>"+levelLabel()+(isAdmin()?" • Admin":"")+"</p>"+
  '<p class="profile-email">'+esc(me.email)+"</p></div></div>"+
  '<div class="profile-stats"><div><span>Tests</span><b>'+mine.attempts.length+"</b></div>"+
  '<div><span>Accuracy</span><b>'+acc+'%</b></div>'+
  '<div><span>Mistakes</span><b>'+wrong+"</b></div></div></div>"+
  '<div class="menu-card">'+
  row("list","My Attempts","nav",'data-v="history"')+
  row("bookmark","Bookmarks","nav",'data-v="bookmarks"')+
  row("note","गलतियों की Copy"+(wrong?' <span class="menu-badge">'+wrong+"</span>":""),"open-mistakes")+
  '<div class="menu-row menu-static"><span class="menu-ic">'+ic("moon")+'</span><span class="menu-label">Dark Mode</span>'+
  '<button class="switch '+(dark?"on":"")+'" data-act="theme-toggle" role="switch" aria-checked="'+dark+'" aria-label="Dark mode"><i></i></button></div>'+
  (deferredInstall?row("download","Install App","install"):"")+
  row("help","Help & Support","help")+
  row("info","About App","about")+
  row("logout","Logout","logout","","menu-danger")+
  "</div>"+
  '<div class="qcard" style="margin-top:14px"><h3>Account</h3>'+
  '<p class="muted small" style="margin:6px 0 0">'+
  (CLOUD?"Cloud Mode — data syncs across devices.":"Local Mode — data is stored on this device. Cloud setup will enable sync.")+"</p></div>"+
  (isAdmin()?'<div class="qcard" style="margin-top:14px"><h3>Content Backup</h3>'+
  '<p class="muted small" style="margin:6px 0 0">Export or import all content (publications, sections, topics, questions) as JSON.</p>'+
  '<div class="row" style="margin-top:14px"><button class="btn btn-ghost" style="flex:1" data-act="export">'+ic("download")+' Export</button>'+
  '<button class="btn btn-ghost" style="flex:1" data-act="import-backup">'+ic("download")+' Import</button></div>'+
  '<input type="file" id="backupFile" accept="application/json" style="display:none"></div>':"")+
  '<div class="qcard" style="margin-top:14px"><h3>Install App</h3>'+
  '<p class="muted small" style="margin:6px 0 0">Install this app on your phone home screen for one-tap access.</p>'+
  (deferredInstall?'<button class="btn btn-accent block" data-act="install" style="margin-top:14px">'+ic("download")+' Install App</button>'
    :'<p class="small" style="margin-top:10px">In Chrome, tap <b>⋮ menu → Install app</b> (or Add to Home screen).</p>')+"</div>"+
  '<p class="muted small" style="text-align:center;margin-top:22px">'+esc(CFG.APP_NAME||"")+" • v"+esc(CFG.VERSION||"1.0.0")+"</p>";
}

function reviewHTML(review){
  return '<div class="list" style="margin-top:16px">'+review.map((r,i)=>{
    const st=r.picked<0?["Skipped","gold"]:r.picked===r.answer?["Correct","green"]:["Wrong","red"];
    return '<div class="qcard"><div class="row"><span class="chip">Q'+(i+1)+'</span><span class="chip '+st[1]+'">'+st[0]+"</span>"+
      (r.time_sec!=null?'<span class="chip">'+ic("clock")+" "+r.time_sec+"s</span>":"")+"</div>"+
      '<div class="qtext" style="margin-top:10px">'+esc(r.question)+"</div>"+
      r.options.map((o,oi)=>'<div class="opt'+(oi===r.answer?" right":oi===r.picked?" wrong":"")+'"><span class="k">'+"ABCD"[oi]+"</span><span>"+esc(o)+"</span></div>").join("")+
      (r.explanation?'<div class="exp"><b>Explanation:</b> '+esc(r.explanation)+"</div>":"")+"</div>";
  }).join("")+"</div>";
}
function resultHTML(a){
  if(!a)return homeHTML();
  const pct=a.score_pct||0;
  const verdict=pct>=80?"Excellent!":pct>=60?"Very Good!":pct>=40?"Good, keep going":"Keep Practicing";
  const sub=pct>=80?"You have successfully completed the test.":pct>=40?"गलतियों की copy से revision करो, score और बढ़ेगा।":"हर test सीख देता है — गलत सवाल फिर से practice करो।";
  // subject-wise bars from real review data (topic tag when present)
  const groups={};
  for(const r of (a.review||[])){
    const k=r.topic_tag||a.topic_name||"Overall";
    groups[k]=groups[k]||{n:0,c:0};groups[k].n++;if(r.picked===r.answer)groups[k].c++;
  }
  const bars=Object.entries(groups).map(([k,v])=>({k,p:Math.round(v.c/v.n*100)}));
  return '<div class="result-hero"><div class="result-check">'+ic("check")+"</div>"+
    "<h2>"+verdict+"</h2><p>"+sub+"</p>"+
    '<p class="result-exam">'+esc(a.section_name)+" • "+esc(a.topic_name)+"</p>"+
    '<div class="result-tiles">'+
    '<div><span>Score</span><b>'+(a.marks!=null?a.marks:a.correct)+"/"+(a.max_marks||a.total)+"</b></div>"+
    '<div><span>Accuracy</span><b>'+(a.accuracy!=null?a.accuracy:pct)+"%</b></div>"+
    '<div><span>Mistakes</span><b>'+a.wrong+"</b></div></div>"+
    '<button class="btn btn-primary block btn-lg" data-act="scroll-analysis">View Detailed Analysis</button>'+
    '<div class="result-stats">'+
    '<div><span class="rs-ic rs-good">'+ic("check")+'</span><b data-count="'+a.correct+'">0</b><span>Correct</span></div>'+
    '<div><span class="rs-ic rs-bad">'+ic("x")+'</span><b data-count="'+a.wrong+'">0</b><span>Wrong</span></div>'+
    '<div><span class="rs-ic rs-mid">'+ic("flag")+'</span><b data-count="'+a.skipped+'">0</b><span>Skipped</span></div>'+
    '<div><span class="rs-ic rs-time">'+ic("clock")+'</span><b>'+fmtTime(a.time_sec||0)+"</b><span>Time Taken</span></div></div>"+
    '<div class="result-chips">'+
    (a.total?'<span class="chip">'+ic("zap")+" Avg "+Math.round((a.time_sec||0)/a.total)+"s/question</span>":"")+
    '<span class="chip">'+ic("target")+" "+pct+"% score</span></div></div>"+
    '<div class="qcard perf-card" id="analysisAnchor" style="margin-top:16px"><h3>'+ic("chart")+' Subject-wise Performance</h3>'+
    (bars.length?bars.map((b,i)=>'<div style="margin-top:13px"><div class="row"><span style="flex:1;min-width:0"><b>'+esc(b.k)+'</b></span><b>'+b.p+'%</b></div>'+
      '<div class="progress"><i class="bar-c'+(i%5)+'" style="--w:'+b.p+'%"></i></div></div>').join("")
      :'<p class="muted small" style="margin-top:8px">No review data for this attempt.</p>')+"</div>"+
    '<button class="btn btn-ghost block btn-lg" style="margin-top:16px" data-act="nav" data-v="exams">Try Another Test</button>'+
    ((a.review||[]).some(r=>r.picked>=0&&r.picked!==r.answer)
      ?"<div class='sec-head'><h2>गलतियों की Copy</h2><div class='sp'></div>"+
       "<button class='btn btn-accent sm' data-act='start-wrong'>"+ic("play")+" Revise Mistakes</button></div>"+
       reviewHTML((a.review||[]).filter(r=>r.picked>=0&&r.picked!==r.answer)):"")+
    "<div class='sec-head'><h2>Full Review</h2></div>"+reviewHTML(a.review||[]);
}

function attemptHTML(id){
  const a=mine.attempts.find(x=>x.id===id);
  if(!a)return historyHTML();
  return '<button class="back" data-act="nav" data-v="history">'+ic("chevL")+' History</button>'+resultHTML(a);
}

/* ---------------- mock test engine ---------------- */
function startSetup(sectionId,topicId,custom){
  let pool,sectionName,topicName;
  if(custom){pool=custom.questions;sectionName=custom.sectionName;topicName=custom.topicName;}
  else{
    const s=sectionById(sectionId);
    pool=topicId?questionsOf(topicId):topicsOf(sectionId).flatMap(t=>questionsOf(t.id));
    sectionName=s?s.name:"";topicName=topicId?(topicById(topicId)||{}).name:"Full Mock";
  }
  if(!pool.length)return toast("No questions available yet.");
  const def=Math.min(25,pool.length);
  modal("<div class='admit vf'><div class='admit-head'>"+ic("calendar")+" ADMIT CARD</div>"+
    "<div class='admit-row'><span>Exam</span><b>"+esc(sectionName)+"</b></div>"+
    "<div class='admit-row'><span>Subject</span><b>"+esc(topicName)+"</b></div>"+
    "<div class='admit-row'><span>Questions available</span><b>"+pool.length+"</b></div></div>"+
    "<label>Number of questions</label><input id='tsCount' type='number' min='1' max='"+pool.length+"' value='"+def+"'>"+
    "<label>Time limit (minutes)</label><input id='tsMins' type='number' min='1' max='300' value='"+def+"'>"+
    "<label>Mode</label><select id='tsMode'><option value='exam'>Exam Mode — result after submit</option>"+
    "<option value='practice'>Practice Mode — check each question instantly</option></select>"+
    "<label>Marks per question</label><input id='tsMpq' type='number' min='0.5' step='0.5' max='10' value='1'>"+
    "<label>Negative marking (per wrong answer)</label><select id='tsNeg'>"+
    "<option value='0'>No negative marking</option><option value='0.25'>-0.25 marks</option>"+
    "<option value='0.5'>-0.50 marks</option><option value='1'>-1 mark</option></select>"+
    "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
    "<button class='btn btn-accent' id='tsGo' style='flex:1'>Start Test</button></div>");
  $("#tsGo").onclick=()=>{
    const count=Math.min(pool.length,Math.max(1,parseInt($("#tsCount").value)||def));
    const mins=Math.min(300,Math.max(1,parseInt($("#tsMins").value)||def));
    const neg=parseFloat($("#tsNeg").value)||0;const mode=$("#tsMode").value;const mpq=parseFloat($("#tsMpq").value)||1;
    closeModal();
    test={questions:shuffle(pool).slice(0,count),answers:{},marked:{},visited:{0:true},cur:0,times:{},curSince:Date.now(),
          negMark:neg,mode,marksPerQ:mpq,checked:{},
          sectionName,topicName,endsAt:Date.now()+mins*60000,startedAt:Date.now()};
    view={name:"test"};persistTest();renderTest();
  };
}
async function persistTest(){
  if(!test||submitting)return;
  const snap={...test,questions:test.questions.map(q=>({...q}))};
  try{
    if(CLOUD){
      if(!test.attemptId){
        const row=await sb("/rest/v1/rpc/start_attempt",{method:"POST",body:JSON.stringify({
          p_section_name:test.sectionName,p_topic_name:test.topicName,
          p_question_ids:test.questions.map(q=>q.id),p_minutes:Math.round((test.endsAt-test.startedAt)/60000),
          p_neg_mark:test.negMark,p_marks_per_q:test.marksPerQ,p_mode:test.mode})});
        test.attemptId=row&&row.id;
      }else{
        await sb("/rest/v1/rpc/save_answer",{method:"POST",body:JSON.stringify({
          p_attempt_id:test.attemptId,
          p_answers:test.questions.map((_,i)=>test.answers[i]!=null?test.answers[i]:-1)})});
      }
      await idb.set("inprogress:"+me.email,snap);
    }else await idb.set("inprogress:"+me.email,snap);
  }catch(e){/* autosave is best-effort; timer keeps running */}
}
async function clearPersisted(){try{await idb.set("inprogress:"+me.email,null);}catch(_){}}
function bankTime(){if(!test||!test.curSince)return;const now=Date.now();
  test.times[test.cur]=(test.times[test.cur]||0)+Math.round((now-test.curSince)/1000);test.curSince=now;}
function renderTest(){
  if(!test){view={name:"home"};return render();}
  test.visited=test.visited||{};test.visited[test.cur]=true;
  const q=test.questions[test.cur],n=test.questions.length;
  const answered=Object.keys(test.answers).length;
  $("#app").innerHTML='<div class="testbar"><div class="testbar-in">'+
    '<div class="testbar-main"><div class="testbar-title">'+esc(test.sectionName)+" — Mock Test</div>"+
    '<div class="testbar-sub">'+esc(test.topicName)+" • "+answered+"/"+n+" answered • "+(test.mode==="practice"?"Practice":"Exam")+" Mode</div></div>"+
    '<div class="timer" id="timer">--:--</div>'+
    '<button class="flag-btn'+(test.marked[test.cur]?" on":"")+'" data-act="mark" title="Mark for review">'+ic("flag")+"<span>Flag</span></button></div>"+
    '<div class="test-progress"><i style="width:'+Math.round(answered/n*100)+'%"></i></div></div>'+
    '<div class="wrap testwrap">'+
    '<div class="qcard"><div class="row"><span class="chip chip-q">Q. '+(test.cur+1)+" / "+n+"</span></div>"+
    '<div class="qtext" style="margin-top:14px">'+esc(q.question)+"</div>"+
    q.options.map((o,oi)=>{
      let cls=test.answers[test.cur]===oi?" sel":"";
      if(test.checked[test.cur])cls=oi===q.answer?" right":(test.answers[test.cur]===oi?" wrong":"");
      return '<button class="opt'+cls+'" data-act="pick" data-i="'+oi+'"><span class="k">'+"ABCD"[oi]+"</span><span>"+esc(o)+"</span></button>";}).join("")+
    (test.mode==="practice"&&!test.checked[test.cur]
      ?'<button class="btn btn-accent block" style="margin-top:14px" data-act="check" '+(test.answers[test.cur]==null?"disabled":"")+'>Check Answer</button>':"")+
    (test.checked[test.cur]&&q.explanation?'<div class="exp"><b>Explanation:</b> '+esc(q.explanation)+"</div>":"")+
    '<div class="mark-row"><button class="mark-check'+(test.marked[test.cur]?" on":"")+'" data-act="mark" aria-pressed="'+!!test.marked[test.cur]+'"><span class="box">'+(test.marked[test.cur]?ic("check"):"")+"</span> Mark for Review</button>"+
    '<button class="btn btn-ghost sm" data-act="clear" '+(test.answers[test.cur]==null||test.checked[test.cur]?"disabled":"")+'>Clear Response</button></div></div>'+
    '<div class="test-actions"><button class="btn btn-ghost" data-act="prev" '+(test.cur===0?"disabled":"")+'>'+ic("chevL")+' Previous</button>'+
    '<button class="btn btn-clear" data-act="clear" '+(test.answers[test.cur]==null||test.checked[test.cur]?"disabled":"")+'>Clear</button>'+
    (test.cur<n-1?'<button class="btn btn-primary" data-act="next">Next '+ic("chevR")+"</button>"
                 :'<button class="btn btn-accent" data-act="submit">'+ic("check")+' Submit</button>')+"</div>"+
    (test.cur<n-1?'<button class="btn btn-accent block" style="margin-top:12px" data-act="submit">'+ic("check")+' Submit Test</button>':"")+
    '<div class="sec-head"><h2>Question Palette</h2></div><div class="palette">'+
    test.questions.map((_,i)=>{
      const st=test.answers[i]!=null?(test.marked[i]?"ansmark":"ans"):test.marked[i]?"mark":test.visited[i]?"notans":"notvisited";
      return '<button data-act="jump" data-i="'+i+'" class="'+(i===test.cur?"cur ":"")+st+'">'+(i+1)+"</button>";}).join("")+
    '</div><div class="palette-legend"><span><i class="lg-ans"></i>Answered</span><span><i class="lg-notans"></i>Not Answered</span><span><i class="lg-notvisited"></i>Not Visited</span><span><i class="lg-mark"></i>Marked</span><span><i class="lg-ansmark"></i>Answered + Marked</span><span><i class="lg-cur"></i>Current</span></div></div>';
  clearInterval(timerInt);
  const tick=()=>{
    const left=Math.round((test.endsAt-Date.now())/1000);
    const el=$("#timer");if(!el)return clearInterval(timerInt);
    el.innerHTML=ic("clock")+" "+fmtTime(left);el.classList.toggle("low",left<=60);
    if(left<=0){clearInterval(timerInt);toast("Time up! Submitting…");submitTest(true);}
  };
  tick();timerInt=setInterval(tick,500);
  window.scrollTo(0,0);
}
async function checkPractice(){
  const q=test.questions[test.cur];
  if(CLOUD&&q.answer==null){
    try{
      const r=await sb("/rest/v1/rpc/check_answer",{method:"POST",
        body:JSON.stringify({p_question_id:q.id,p_picked:test.answers[test.cur]})});
      q.answer=r.answer;q.explanation=r.explanation||"";
    }catch(e){return toast("Check failed: "+e.message);}
  }
  test.checked[test.cur]=true;persistTest();renderTest();
}
let submitting=false;
async function submitTest(auto){
  if(!test)return;
  const att=Object.keys(test.answers).length;
  const un=test.questions.length-att;
  const marked=Object.values(test.marked).filter(Boolean).length;
  if(!auto&&!(await confirmBox("Submit test?",
    "Attempted: "+att+"  •  Skipped: "+un+"  •  Marked for review: "+marked+
    ". Once submitted, answers cannot be changed.","Submit")))return;
  submitting=true;clearInterval(timerInt);bankTime();
  const answers=test.questions.map((_,i)=>test.answers[i]!=null?test.answers[i]:-1);
  const r=scoreTest(test.questions,answers,test.negMark,test.marksPerQ);
  r.review.forEach((rv,i)=>rv.time_sec=test.times[i]||0);
  const attemptCloudId=test.attemptId||null;
  const attempt={id:attemptCloudId||uid(),user_id:CLOUD?me.id:undefined,section_name:test.sectionName,topic_name:test.topicName,
    total:r.total,correct:r.correct,wrong:r.wrong,skipped:r.skipped,score_pct:r.scorePct,
    marks:r.marks,max_marks:r.maxMarks,neg_mark:r.negMark,marks_per_q:r.marksPerQ,mode:test.mode,accuracy:r.accuracy,
    time_sec:Math.round((Date.now()-test.startedAt)/1000),review:r.review,created_at:new Date().toISOString()};
  test=null;
  try{
    if(CLOUD&&attemptCloudId){
      const r2=await sb("/rest/v1/rpc/submit_attempt",{method:"POST",
        body:JSON.stringify({p_attempt_id:attemptCloudId,p_answers:answers})});
      Object.assign(attempt,r2);
    }else if(CLOUD){
      await cloud.upsert("attempts",attempt);
    }
  }catch(e){toast("Submit save failed: "+e.message);}
  mine.attempts.unshift(attempt);
  if(!CLOUD)await local.saveMine();
  await clearPersisted();submitting=false;
  view={name:"result",attempt};render();
}

/* ---------------- admin modals ---------------- */
function nameModal(title,label,initial){
  return new Promise(res=>{
    modal("<h3>"+esc(title)+"</h3><label>"+esc(label)+"</label><input id='nmVal' value='"+esc(initial||"")+"'>"+
      "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' id='nmNo' style='flex:1'>Cancel</button>"+
      "<button class='btn btn-accent' id='nmYes' style='flex:1'>Save</button></div>");
    $("#nmVal").focus();
    $("#nmNo").onclick=()=>{closeModal();res(null);};
    $("#nmYes").onclick=()=>{const v=$("#nmVal").value.trim();closeModal();res(v||null);};
  });
}
function questionModal(topicId,existing){
  const q=existing||{question:"",options:["","","",""],answer:0,explanation:""};
  modal("<h3>"+(existing?"Edit Question":"Add Question")+"</h3>"+
    "<label>Question</label><textarea id='qText' rows='3'>"+esc(q.question)+"</textarea>"+
    q.options.map((o,i)=>"<label>Option "+"ABCD"[i]+"</label><input id='qOpt"+i+"' value='"+esc(o)+"'>").join("")+
    "<label>Correct answer</label><select id='qAns'>"+[0,1,2,3].map(i=>"<option value='"+i+"'"+(q.answer===i?" selected":"")+">Option "+"ABCD"[i]+"</option>").join("")+"</select>"+
    "<label>Explanation (optional)</label><textarea id='qExp' rows='2'>"+esc(q.explanation||"")+"</textarea>"+
    "<label>Topic tag (for weak-topic analysis)</label><input id='qTag' value='"+esc(q.topic_tag||"")+"' placeholder='e.g. Percentage'>"+
    "<label>Source (book / page / publication)</label><input id='qSource' value='"+esc(q.source||"")+"' placeholder='e.g. Khan Sir Maths, Page 42'>"+
    "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
    "<button class='btn btn-accent' id='qSave' style='flex:1'>Save Question</button></div>");
  $("#qSave").onclick=async()=>{
    const row={id:existing?existing.id:uid(),topic_id:topicId,question:$("#qText").value.trim(),
      options:[0,1,2,3].map(i=>$("#qOpt"+i).value.trim()),answer:parseInt($("#qAns").value),
      explanation:$("#qExp").value.trim(),topic_tag:$("#qTag").value.trim(),source:$("#qSource").value.trim()};
    if(!row.question||row.options.some(o=>!o))return toast("Please fill the question and all 4 options.");
    try{
      if(existing)Object.assign(existing,row);else content.questions.push(row);
      await saveEntity("questions",row);closeModal();render();toast("Question saved ✓");
    }catch(e){toast("Save failed: "+e.message);}
  };
}
function importModal(topicId){
  modal("<h3>Bulk Import Questions</h3><p class='muted small'>Paste questions in this format. Leave one blank line between questions.</p>"+
    "<pre class='small' style='background:#f4f7ff;border-radius:10px;padding:12px;overflow:auto'>Question text here?\nA) First option\nB) Second option\nC) Third option\nD) Fourth option\nAns: B\nExplanation: Why B is correct.</pre>"+
    "<label>Paste questions</label><textarea id='impText' rows='10' placeholder='Paste here…'></textarea>"+
    "<div id='impMsg'></div>"+
    "<div class='row' style='margin-top:18px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
    "<button class='btn btn-accent' id='impGo' style='flex:1'>Import</button></div>");
  $("#impGo").onclick=async()=>{
    const {questions,errors}=parseImport($("#impText").value);
    if(!questions.length){
      $("#impMsg").innerHTML="<div class='err'>No valid questions found. "+esc(errors[0]||"Check the format and try again.")+"</div>";return;
    }
    const btn=$("#impGo");btn.disabled=true;btn.textContent="Importing…";
    try{
      const rows=questions.map(q=>({id:uid(),topic_id:topicId,...q}));
      if(CLOUD)await cloud.upsert("questions",rows);
      content.questions.push(...rows);
      if(!CLOUD)await local.saveContent();
      closeModal();render();
      toast(rows.length+" question(s) imported ✓"+(errors.length?" ("+errors.length+" skipped)":""));
    }catch(e){btn.disabled=false;btn.textContent="Import";toast("Import failed: "+e.message);}
  };
}

/* ---------------- global actions ---------------- */
if(typeof document!=="undefined"){
document.addEventListener("click",async e=>{
  const el=e.target.closest("[data-act]");if(!el)return;
  const act=el.dataset.act,id=el.dataset.id;
  try{
    if(act==="modal-bg"&&e.target===el)closeModal();
    else if(act==="close-modal")closeModal();
    else if(act==="theme"){setTheme(el.dataset.t);render();toast(el.dataset.t==="dark"?"Dark mode on":"Light mode on");}
    else if(act==="theme-toggle"){const t=currentTheme()==="dark"?"light":"dark";setTheme(t);render();toast(t==="dark"?"Dark mode on":"Light mode on");}
    else if(act==="scroll-analysis"){const t=document.getElementById("analysisAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="help"){modal("<h3>Help & Support</h3><p class='muted'>Test शुरू करने के लिए Exams से category चुनिए, फिर exam और subject। Book-wise practice के लिए Books section देखिए। गलत सवाल गलतियों की Copy में मिलेंगे।</p><p class='muted' style='margin-top:10px'>"+(CLOUD?"आपका data cloud में sync होता है।":"अभी Local Mode है — data इसी device पर रहता है, इसलिए browser data clear करने से पहले सोचिए।")+"</p><button class='btn btn-accent block' data-act='close-modal' style='margin-top:20px'>OK</button>");}
    else if(act==="about"){modal("<div style='text-align:center'><img src='icon.svg' alt='' style='width:76px;height:76px;border-radius:19px'><h3 style='margin-top:12px'>"+esc(CFG.APP_NAME||"Mock View")+"</h3><p class='muted small'>"+esc(CFG.TAGLINE||"")+"<br>Version "+esc(CFG.VERSION||"")+"</p><p class='muted' style='margin-top:12px'>सफलता का सही लक्ष्य, सही practice के साथ।</p></div><button class='btn btn-accent block' data-act='close-modal' style='margin-top:20px'>Close</button>");}
    else if(act==="nav"){view={name:el.dataset.v};render();}
    else if(act==="logout"){if(await confirmBox("Sign out?","You will need to sign in again to use the app.","Sign Out"))signOut();}
    else if(act==="install"&&deferredInstall){deferredInstall.prompt();await deferredInstall.userChoice;deferredInstall=null;render();}
    else if(act==="scroll-jobs"){const t=document.getElementById("jobsAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="scroll-books"){const t=document.getElementById("booksAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="subject-tile"){
      const name=el.dataset.name;
      const ts=content.topics.filter(t=>t.name===name);
      modal("<h3>"+esc(name)+"</h3><p class='muted small'>Choose an exam to practice "+esc(name)+".</p><div class='list' style='margin-top:14px'>"+
        ts.map(t=>{const sec=sectionById(t.section_id);const n=questionsOf(t.id).length;
          return '<button class="list-item" data-act="open-topic" data-id="'+t.id+'"><span class="exam-ic sm '+examCls(sec?sec.name:"")+'">'+iconFor(sec?sec.name:"")+'</span><span class="attempt-main"><b>'+esc(sec?sec.name:"")+"</b><span>"+n+" questions</span></span>"+ic("chevR")+"</button>";}).join("")+"</div>");
    }
    else if(act==="open-category"){view={name:"category",id};render();}
    else if(act==="open-section"){view={name:"section",id};render();}
    else if(act==="open-topic"){closeModal();view={name:"topic",id};render();}
    else if(act==="open-attempt"){view={name:"attempt",id};render();}
    else if(act==="start-setup")startSetup(id,el.dataset.topic||null);
    else if(act==="start-bookmarks")startSetup(null,null,{questions:content.questions.filter(q=>mine.bookmarks.includes(q.id)),sectionName:"Revision",topicName:"Bookmarks"});
    else if(act==="open-mistakes"){view={name:"mistakes"};render();}
    else if(act==="start-wrong"){const wq=wrongQuestions();
      if(wq.length)startSetup(null,null,{questions:wq,sectionName:"Revision",topicName:"गलतियों की Copy"});
      else{view={name:"mistakes"};render();}}
    else if(act==="pick"){if(test.checked[test.cur])return;test.answers[test.cur]=parseInt(el.dataset.i);persistTest();renderTest();}
    else if(act==="next"){bankTime();test.cur++;renderTest();}
    else if(act==="prev"){bankTime();test.cur--;renderTest();}
    else if(act==="jump"){bankTime();test.cur=parseInt(el.dataset.i);renderTest();}
    else if(act==="mark"){test.marked[test.cur]=!test.marked[test.cur];persistTest();renderTest();}
    else if(act==="check"){await checkPractice();}
    else if(act==="clear"){delete test.answers[test.cur];persistTest();renderTest();}
    else if(act==="submit")submitTest(false);
    else if(act==="resume"){test=resumeSnap;resumeSnap=null;test.curSince=Date.now();view={name:"test"};renderTest();}
    else if(act==="discard-resume"){resumeSnap=null;await clearPersisted();render();}
    else if(act==="bookmark"){
      const i=mine.bookmarks.indexOf(id);
      if(i>=0){mine.bookmarks.splice(i,1);
        if(CLOUD)await sb("/rest/v1/bookmarks?user_id=eq."+me.id+"&question_id=eq."+id,{method:"DELETE",headers:{Prefer:"return=minimal"}});
      }else{mine.bookmarks.push(id);
        if(CLOUD)await cloud.upsert("bookmarks",{user_id:me.id,question_id:id});}
      if(!CLOUD)await local.saveMine();
      render();toast(i>=0?"Bookmark removed":"Bookmarked");
    }
    else if(act==="report"){
      const reason=await nameModal("Report Question","What is wrong with this question?");
      if(!reason)return;
      if(CLOUD)await sb("/rest/v1/question_reports",{method:"POST",headers:{Prefer:"return=minimal"},
        body:JSON.stringify({question_id:id,reason})});
      else{const reps=(await idb.get("reports"))||[];reps.push({question_id:id,reason,by:me.email,at:Date.now()});await idb.set("reports",reps);}
      toast("Report sent. Thank you ✓");
    }
    else if(act==="del-attempt"){
      if(await confirmBox("Delete attempt?","This test result will be removed from your history.","Delete")){
        mine.attempts=mine.attempts.filter(a=>a.id!==id);
        if(CLOUD)await cloud.remove("attempts",id);else await local.saveMine();
        view={name:"history"};render();
      }
    }
    /* ---- admin content actions ---- */
    else if(act==="add-job"){
      const name=await nameModal("Add Exam","Exam name (e.g. SSC GD)");if(!name)return;
      const s={id:uid(),kind:"job",name,publication_id:null,parent_id:el.dataset.parent||null};
      content.sections.push(s);
      await saveEntity("sections",s);render();toast("Exam added ✓");
    }
    else if(act==="add-category"){
      const name=await nameModal("Add Category","Category name");if(!name)return;
      const s={id:uid(),kind:"category",name,publication_id:null,parent_id:null};
      content.sections.push(s);
      await saveEntity("sections",s);render();toast("Category added ✓");
    }
    else if(act==="add-publication"){
      const name=await nameModal("Add Publication","Publication name");if(!name)return;
      const p={id:uid(),name};content.publications.push(p);
      await saveEntity("publications",p);render();toast("Publication added ✓");
    }
    else if(act==="add-book"){
      if(!content.publications.length)return toast("Add a publication first.");
      modal("<h3>Add Book</h3><label>Book name</label><input id='bkName'>"+
        "<label>Publication</label><select id='bkPub'>"+content.publications.map(p=>"<option value='"+p.id+"'>"+esc(p.name)+"</option>").join("")+"</select>"+
        "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
        "<button class='btn btn-accent' id='bkGo' style='flex:1'>Add Book</button></div>");
      $("#bkGo").onclick=async()=>{
        const name=$("#bkName").value.trim();if(!name)return toast("Please enter the book name.");
        const s={id:uid(),kind:"book",name,publication_id:$("#bkPub").value};
        content.sections.push(s);await saveEntity("sections",s);closeModal();render();toast("Book added ✓");
      };
    }
    else if(act==="add-topic"){
      const s=sectionById(id);
      const name=await nameModal("Add "+(s.kind==="book"?"Chapter":"Subject"),(s.kind==="book"?"Chapter":"Subject")+" name");if(!name)return;
      const t={id:uid(),section_id:id,name};content.topics.push(t);
      await saveEntity("topics",t);render();toast("Added ✓");
    }
    else if(act==="add-question")questionModal(id,null);
    else if(act==="edit-question"){
      const q=content.questions.find(x=>x.id===id);if(q)questionModal(q.topic_id,q);
    }
    else if(act==="import")importModal(id);
    else if(act==="del-question"){
      if(await confirmBox("Delete question?","This question will be permanently removed.","Delete")){
        content.questions=content.questions.filter(q=>q.id!==id);
        await deleteEntity("questions",id);render();toast("Question deleted");
      }
    }
    else if(act==="del-topic"){
      const t=topicById(id);
      if(await confirmBox("Delete "+(t?t.name:"")+"?","All its questions will also be deleted.","Delete")){
        content.questions=content.questions.filter(q=>q.topic_id!==id);
        content.topics=content.topics.filter(x=>x.id!==id);
        await deleteEntity("topics",id);render();toast("Deleted");
      }
    }
    else if(act==="del-section"){
      const s=sectionById(id);
      if(await confirmBox("Delete "+(s?s.name:"")+"?","All its subjects/chapters and questions will also be deleted.","Delete")){
        const tids=topicsOf(id).map(t=>t.id);
        content.questions=content.questions.filter(q=>!tids.includes(q.topic_id));
        content.topics=content.topics.filter(t=>t.section_id!==id);
        content.sections=content.sections.filter(x=>x.id!==id);
        await deleteEntity("sections",id);view={name:"home"};render();toast("Deleted");
      }
    }
    else if(act==="del-publication"){
      if(content.sections.some(s=>s.publication_id===id))return toast("Delete its books first.");
      if(await confirmBox("Delete publication?","This publication will be removed.","Delete")){
        content.publications=content.publications.filter(p=>p.id!==id);
        await deleteEntity("publications",id);render();toast("Deleted");
      }
    }
    else if(act==="export"){
      const blob=new Blob([JSON.stringify(content,null,2)],{type:"application/json"});
      const a=document.createElement("a");a.href=URL.createObjectURL(blob);
      a.download="mock-test-content-backup.json";a.click();URL.revokeObjectURL(a.href);
    }
    else if(act==="import-backup")$("#backupFile").click();
  }catch(err){toast("Error: "+(err.message||err));}
});
document.addEventListener("pointerdown",e=>{
  const el=e.target.closest(".btn,.card,.subject-tile,.topic-card,.exam-chip,.list-item,.opt,.bottomnav button");
  if(!el||el.disabled)return;
  const r=el.getBoundingClientRect(),d=Math.max(r.width,r.height)*2;
  const rip=document.createElement("span");rip.className="ripple";
  rip.style.width=rip.style.height=d+"px";
  rip.style.left=(e.clientX-r.left-d/2)+"px";rip.style.top=(e.clientY-r.top-d/2)+"px";
  el.appendChild(rip);setTimeout(()=>rip.remove(),600);
});
document.addEventListener("input",e=>{
  if(e.target.id==="homeSearch"){
    const v=e.target.value.trim().toLowerCase();const box=document.getElementById("searchResults");
    if(!box)return;
    const body=document.getElementById("homeBody");if(body)body.style.display=v?"none":"";
    if(!v){box.innerHTML="";return;}
    const hits=[];
    for(const sec of content.sections)if(sec.name.toLowerCase().includes(v))
      hits.push(sec.kind==="category"
        ?{label:sec.name,sub:examsOf(sec.id).length+" exam types",act:"open-category",id:sec.id,icon:ic(catMeta(sec.name).icon)}
        :{label:sec.name,sub:sec.kind==="book"?pubName(sec.publication_id):(sectionById(sec.parent_id)?sectionById(sec.parent_id).name:"Exam"),act:"open-section",id:sec.id,icon:iconFor(sec.name)});
    for(const t of content.topics)if(t.name.toLowerCase().includes(v)){const sec=sectionById(t.section_id);
      hits.push({label:t.name,sub:sec?sec.name:"",act:"open-topic",id:t.id,icon:ic((SUBJECT_META[t.name]||{}).icon||"book")});}
    const seenHit=new Set();const uniq=hits.filter(h=>{const k=h.act+"|"+h.label.toLowerCase()+"|"+h.sub.toLowerCase();
      if(seenHit.has(k))return false;seenHit.add(k);return true;});
    box.innerHTML='<div class="search-results"><div class="sec-head" style="margin:14px 0 4px"><h2>Search Results</h2></div>'+(uniq.length?uniq.slice(0,8).map(h=>
      '<button class="list-item" data-act="'+h.act+'" data-id="'+h.id+'"><span class="exam-ic sm">'+h.icon+'</span><span class="attempt-main"><b>'+esc(h.label)+"</b><span>"+esc(h.sub)+"</span></span>"+ic("chevR")+"</button>").join("")
      :'<div class="empty" style="padding:18px"><b>कोई result नहीं मिला</b><span>SSC, Railway, Maths या Khan Sir लिखकर देखिए।</span></div>')+"</div>";
    return;
  }
  if(e.target.id==="examSearch"){
    const v=e.target.value.trim().toLowerCase();const box=document.getElementById("examSearchResults");
    if(!box)return;
    const body=document.getElementById("examsBody");if(body)body.style.display=v?"none":"";
    if(!v){box.innerHTML="";return;}
    const hits=[];
    for(const c of categories())if(c.name.toLowerCase().includes(v))
      hits.push({label:c.name,sub:examsOf(c.id).length+" exam types",act:"open-category",id:c.id,icon:ic(catMeta(c.name).icon)});
    for(const ex of content.sections.filter(x=>x.kind==="job"))if(ex.name.toLowerCase().includes(v)){
      const cat=sectionById(ex.parent_id);
      hits.push({label:ex.name,sub:cat?cat.name:"Exam",act:"open-section",id:ex.id,icon:iconFor(ex.name)});}
    const seenHit=new Set();const uniq=hits.filter(h=>{const k=h.act+"|"+h.label.toLowerCase()+"|"+h.sub.toLowerCase();
      if(seenHit.has(k))return false;seenHit.add(k);return true;});
    box.innerHTML='<div class="search-results" style="margin-bottom:16px"><div class="sec-head" style="margin:4px 0"><h2>Search Results</h2></div>'+(uniq.length?uniq.slice(0,10).map(h=>
      '<button class="list-item" data-act="'+h.act+'" data-id="'+h.id+'"><span class="exam-ic sm">'+h.icon+'</span><span class="attempt-main"><b>'+esc(h.label)+"</b><span>"+esc(h.sub)+"</span></span>"+ic("chevR")+"</button>").join("")
      :'<div class="empty" style="padding:18px"><b>कोई result नहीं मिला</b><span>SSC, Banking, NDA या BPSC लिखकर देखिए।</span></div>')+"</div>";
    return;
  }
  if(e.target.id==="qSearch"){
    const v=e.target.value.toLowerCase();
    document.querySelectorAll("#qList .qcard").forEach(c=>{
      c.style.display=c.dataset.q.includes(v)?"":"none";});
  }
});
document.addEventListener("change",async e=>{
  if(e.target.id!=="backupFile"||!e.target.files[0])return;
  try{
    const data=JSON.parse(await e.target.files[0].text());
    if(!data.publications||!data.sections||!data.topics||!data.questions)throw new Error("Invalid backup file.");
    if(!(await confirmBox("Import backup?","Current content will be replaced by the backup.","Import")))return;
    content=data;
    if(CLOUD){
      for(const t of ["questions","topics","sections","publications"])
        await sb("/rest/v1/"+t+"?id=not.is.null",{method:"DELETE",headers:{Prefer:"return=minimal"}});
      for(const t of ["publications","sections","topics","questions"])
        if(content[t].length)await cloud.upsert(t,content[t]);
    }else await local.saveContent();
    render();toast("Backup imported ✓");
  }catch(err){toast("Import failed: "+err.message);}
});

}
/* ---------------- init ---------------- */
if(typeof window!=="undefined"){window.addEventListener("offline",()=>toast("You are offline. Your progress is saved on this device."));window.addEventListener("online",()=>toast("Back online."));}
if(typeof window!=="undefined")window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredInstall=e;if(me)render();});
async function init(){
  document.title=CFG.APP_NAME||"Mock View";
  const splash=document.getElementById("splash");
  if(splash){const hide=()=>{splash.classList.add("hide");setTimeout(()=>splash.remove(),320);};
    splash.addEventListener("click",hide);
    setTimeout(hide,matchMedia("(prefers-reduced-motion: reduce)").matches?60:850);}
  $("#app").innerHTML='<div class="skeleton-wrap"><div class="sk sk-hero"></div><div class="sk sk-line w60"></div><div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div></div>';
  if("serviceWorker" in navigator)
    navigator.serviceWorker.register("sw.js",{updateViaCache:"none"}).catch(()=>{});
  try{
    if(CLOUD){
      // password-reset / confirmation links land here with tokens in the hash
      if(location.hash.includes("access_token")){
        const p=new URLSearchParams(location.hash.slice(1));
        localStorage.setItem("sb-session",JSON.stringify({
          access_token:p.get("access_token"),refresh_token:p.get("refresh_token")}));
        if(p.get("type")==="recovery")localStorage.setItem("sb-recovery","1");
        history.replaceState(null,"",location.pathname);
      }
      let sess=JSON.parse(localStorage.getItem("sb-session")||"null");
      if(sess){
        try{
          const u=await sb("/auth/v1/user");
          const meta=u.user_metadata||{};
          me={email:u.email,id:u.id,name:meta.name||meta.full_name||""};
        }catch(_){
          if(await sbRefresh()){
            const u=await sb("/auth/v1/user");const meta=u.user_metadata||{};
            me={email:u.email,id:u.id,name:meta.name||meta.full_name||""};
          }
        }
      }
    }else{
      const sess=JSON.parse(localStorage.getItem("local-session")||"null");
      if(sess&&sess.exp>Date.now()){
        let savedName=sess.name||"";
        if(!savedName){const users=(await idb.get("users"))||{};savedName=(users[sess.email]&&users[sess.email].name)||"";}
        me={email:sess.email,id:sess.email,name:savedName};
      }
    }
    if(me){await loadData();
      if(localStorage.getItem("sb-recovery")){
        localStorage.removeItem("sb-recovery");
        const np=await nameModal("Set New Password","New password (min 6 characters)");
        if(np&&np.length>=6){
          try{await sb("/auth/v1/user",{method:"PUT",body:JSON.stringify({password:np})});toast("Password updated ✓");}
          catch(e){toast("Password update failed: "+e.message);}
        }
      }
      resumeSnap=(await idb.get('inprogress:'+me.email))||null;if(resumeSnap&&resumeSnap.endsAt<Date.now())resumeSnap=null;render();}else renderAuth();
  }catch(e){renderAuth("Could not load data: "+e.message);}
}
if(typeof document!=="undefined")init();
