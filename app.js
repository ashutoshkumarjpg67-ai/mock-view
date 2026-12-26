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
function normalizeText(s){return String(s||"").toLowerCase().replace(/\s+/g," ").trim();}
/* India date (IST = UTC+5:30, no DST): "today" must follow Indian time even
   when the phone/browser timezone is UTC or anything else. A day key is an
   integer count of IST calendar days, safe to compare/subtract. */
function istDayKey(date){
  const d=date instanceof Date?date:new Date(date);
  if(isNaN(d))return NaN;
  const ist=new Date(d.getTime()+19800000); // shift to IST wall clock
  return Math.floor(Date.UTC(ist.getUTCFullYear(),ist.getUTCMonth(),ist.getUTCDate())/864e5);
}
const istTodayKey=()=>istDayKey(new Date());
function istDateLabel(key){
  const d=new Date(key*864e5);
  const dn=["रविवार","सोमवार","मंगलवार","बुधवार","गुरुवार","शुक्रवार","शनिवार"][d.getUTCDay()];
  const mn=["जनवरी","फ़रवरी","मार्च","अप्रैल","मई","जून","जुलाई","अगस्त","सितंबर","अक्टूबर","नवंबर","दिसंबर"][d.getUTCMonth()];
  return dn+", "+d.getUTCDate()+" "+mn;
}
const Q_STATUSES=["draft","review","approved","published"];
const Q_DIFFICULTIES=["easy","medium","hard"];
const TEST_TYPES={
  full_mock:"Full-Length Mock",
  pyq:"PYQ",
  sectional:"Sectional Test",
  chapter:"Chapter Practice",
  topic:"Topic Practice",
  subject:"Subject Test"
};
function isPublishedQ(q){return !q.status||q.status==="published";}
function qDisplay(q,lang){
  const hasHi=!!(q&&q.question_hi&&String(q.question_hi).trim());
  const optsHi=(q&&Array.isArray(q.options_hi)&&q.options_hi.length===4&&q.options_hi.every(Boolean))?q.options_hi:null;
  const expHi=(q&&q.explanation_hi&&String(q.explanation_hi).trim())?q.explanation_hi:"";
  const l=lang||"bi";
  if(l==="hi"&&hasHi){
    return {question:q.question_hi,secondary:"",options:optsHi||q.options,secondaryOptions:null,
      explanation:expHi||q.explanation||"",hasBoth:true};
  }
  if(l==="en"){
    return {question:q.question,secondary:"",options:q.options,secondaryOptions:null,
      explanation:q.explanation||expHi||"",hasBoth:hasHi};
  }
  // Bilingual: show primary + Hindi secondary when both exist
  return {
    question:q.question,
    secondary:hasHi&&normalizeText(q.question_hi)!==normalizeText(q.question)?q.question_hi:"",
    options:q.options,
    secondaryOptions:optsHi,
    explanation:q.explanation||"",
    secondaryExplanation:expHi&&normalizeText(expHi)!==normalizeText(q.explanation)?expHi:"",
    hasBoth:hasHi
  };
}
/* Bulk import format, one question per block:
   Question text (may span lines)
   Q_HI: optional Hindi translation
   A) option  B) option  C) option  D) option   (each on its own line)
   A_HI) .. D_HI) optional Hindi options
   Ans: B
   Explanation: optional (may span lines)
   Exp_HI: optional Hindi explanation
   Tag: optional topic tag
   Source: optional source / year
   Difficulty: easy | medium | hard
   Status: draft | review | approved | published
   <blank line>                                            */
function parseImport(text,existingQuestions){
  const out=[],errors=[],warnings=[],duplicates=[];
  const existingSet=new Set((existingQuestions||[]).map(q=>normalizeText(q.question)));
  const batchSet=new Set();
  const blocks=String(text||"").replace(/\r\n?/g,"\n").split(/\n\s*\n/).map(b=>b.trim()).filter(Boolean);
  blocks.forEach((block,bi)=>{
    const lines=block.split("\n").map(l=>l.trim()).filter(Boolean);
    const opts={},optsHi={};
    let ans=-1,exp="",expHi="",tag="",source="",diff="medium",status="",qLines=[],qHiLines=[],mode="q";
    for(const line of lines){
      const qhm=line.match(/^(?:q_hi|question_hi|hindi)\s*[:\-]\s*(.+)$/i);
      const ohm=line.match(/^([A-Da-d])_hi\s*[).:\-]\s*(.+)$/i);
      const om=line.match(/^([A-Da-d])\s*[).:\-]\s*(.+)$/);
      const am=line.match(/^(?:ans(?:wer)?|correct)\s*[:\-]?\s*([A-Da-d])\b/i);
      const ehm=line.match(/^(?:exp_hi|explanation_hi|solution_hi)\s*[:\-]\s*(.*)$/i);
      const em=line.match(/^(?:explanation|exp|solution)\s*[:\-]\s*(.*)$/i);
      const tm=line.match(/^tag\s*[:\-]\s*(.+)$/i);
      const sm=line.match(/^source\s*[:\-]\s*(.+)$/i);
      const dm=line.match(/^difficulty\s*[:\-]\s*(easy|medium|hard)\b/i);
      const stm=line.match(/^status\s*[:\-]\s*(draft|review|approved|published)\b/i);
      if(am){ans="ABCD".indexOf(am[1].toUpperCase());mode="a";}
      else if(ehm){expHi=ehm[1];mode="eh";}
      else if(em){exp=em[1];mode="e";}
      else if(qhm){qHiLines.push(qhm[1].trim());mode="qh";}
      else if(ohm&&mode!=="e"&&mode!=="eh"){optsHi[ohm[1].toUpperCase()]=ohm[2].trim();mode="oh";}
      else if(tm){tag=tm[1].trim();mode="m";}
      else if(sm){source=sm[1].trim();mode="m";}
      else if(dm){diff=dm[1].toLowerCase();mode="m";}
      else if(stm){status=stm[1].toLowerCase();mode="m";}
      else if(om&&mode!=="e"&&mode!=="eh"){opts[om[1].toUpperCase()]=om[2].trim();mode="o";}
      else if(mode==="e"){exp+=(exp?"\n":"")+line;}
      else if(mode==="eh"){expHi+=(expHi?"\n":"")+line;}
      else if(mode==="qh"){qHiLines.push(line);}
      else if(mode==="q"){qLines.push(line);}
      else{errors.push("Block "+(bi+1)+": unexpected line \""+line.slice(0,40)+"\"");}
    }
    const options=["A","B","C","D"].map(k=>opts[k]||"");
    const hasAnyHiOpt=Object.keys(optsHi).length>0;
    const optionsHi=hasAnyHiOpt?["A","B","C","D"].map(k=>optsHi[k]||""):null;
    if(hasAnyHiOpt&&optionsHi.some(o=>!o)){
      warnings.push("Block "+(bi+1)+": incomplete Hindi options (A_HI-D_HI) — Hindi options ignored.");
    }
    if(!qLines.length||options.some(o=>!o)||ans<0){
      errors.push("Block "+(bi+1)+": incomplete (needs question, A-D options and Ans) — skipped.");
      return;
    }
    const qText=qLines.join("\n");
    const normOpts=options.map(normalizeText);
    if(new Set(normOpts).size<4){
      warnings.push("Block "+(bi+1)+": duplicate option text detected.");
    }
    const normQ=normalizeText(qText);
    if(existingSet.has(normQ)||batchSet.has(normQ)){
      const where=existingSet.has(normQ)?"already exists in this topic":"duplicate in pasted batch";
      duplicates.push("Block "+(bi+1)+": \""+qText.slice(0,48)+"\" ("+where+")");
    }
    batchSet.add(normQ);
    out.push({
      question:qText,
      question_hi:qHiLines.join("\n"),
      options,
      options_hi:optionsHi&&optionsHi.every(Boolean)?optionsHi:null,
      answer:ans,
      explanation:exp.trim(),
      explanation_hi:expHi.trim(),
      topic_tag:tag,
      source,
      difficulty:diff,
      status:status||""
    });
  });
  return {questions:out,errors,warnings,duplicates};
}
function scoreTest(questions,answers,negMark,marksPerQ){
  let correct=0,wrong=0,skipped=0;
  const review=questions.map((q,i)=>{
    const picked=(answers&&answers[i]!=null)?answers[i]:-1;
    if(picked<0)skipped++;else if(picked===q.answer)correct++;else wrong++;
    return {
      question:q.question,
      question_hi:q.question_hi||"",
      options:q.options,
      options_hi:q.options_hi||null,
      answer:q.answer,
      picked,
      explanation:q.explanation||"",
      explanation_hi:q.explanation_hi||"",
      questionId:q.id||null,
      topic_tag:q.topic_tag||""
    };
  });
  const total=questions.length;
  const attempted=correct+wrong;
  const mpq=marksPerQ||1;const marks=Math.round((correct*mpq-wrong*(negMark||0))*100)/100;
  return {total,correct,wrong,skipped,marks,maxMarks:total*mpq,negMark:negMark||0,marksPerQ:mpq,
    accuracy:attempted?Math.round(correct/attempted*100):0,
    scorePct:total?Math.round(correct/total*100):0,review};
}
/* Compute pending mistakes by latest outcome per question:
   revising a mistake and answering it correctly clears it from Mistakes Pending. */
function computeMistakes(attempts,visibleQs){
  const sorted=(attempts||[]).slice().sort((a,b)=>{
    const ta=Date.parse(a.created_at||a.date||0)||0;
    const tb=Date.parse(b.created_at||b.date||0)||0;
    return ta-tb;
  });
  const latest=new Map();
  for(const a of sorted){
    for(const r of (a.review||[])){
      if(!r.questionId||r.picked==null||r.picked<0)continue;
      latest.set(r.questionId,{
        wrong:r.picked!==r.answer,
        review:r,
        sectionName:a.section_name||"",
        topicName:a.topic_name||"",
        date:a.created_at||a.date||""
      });
    }
  }
  const qMap=new Map((visibleQs||[]).map(q=>[q.id,q]));
  const items=[];
  for(const [qid,info] of latest.entries()){
    if(!info.wrong)continue;
    const q=qMap.get(qid);
    if(q)items.push({question:q,review:info.review,sectionName:info.sectionName,topicName:info.topicName,date:info.date});
  }
  items.sort((a,b)=>(Date.parse(b.date||0)||0)-(Date.parse(a.date||0)||0));
  return items;
}
if(typeof module!=="undefined"&&module.exports){module.exports={parseImport,scoreTest,computeMistakes,qDisplay,isPublishedQ,esc,fmtTime,normalizeText};}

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
let me=null;                 // {email, id, name}
let content={publications:[],sections:[],topics:[],questions:[],tests:[]};
let mine={attempts:[],bookmarks:[]};   // bookmarks: question ids
let adminData={reports:[],auditLogs:[],allAttempts:[]};
let view={name:"home"};
let test=null, timerInt=null, deferredInstall=null, resumeSnap=null;
let reviewFilter="all", adminTab="overview", adminStatusFilter="all", historyExamFilter="all", practiceTypeFilter="all";
const isAdmin=()=>!!me&&me.email.toLowerCase()===ADMIN_EMAIL;
const $=s=>document.querySelector(s);
const sectionById=id=>content.sections.find(s=>s.id===id);
const topicById=id=>content.topics.find(t=>t.id===id);
const topicsOf=sid=>content.topics.filter(t=>t.section_id===sid);
const visibleQuestions=()=>isAdmin()?content.questions:content.questions.filter(isPublishedQ);
const publishedQuestionsOf=tid=>content.questions.filter(q=>q.topic_id===tid&&isPublishedQ(q));
const questionsOf=tid=>isAdmin()?content.questions.filter(q=>q.topic_id===tid):publishedQuestionsOf(tid);
const sectionQCount=sid=>topicsOf(sid).reduce((n,t)=>n+questionsOf(t.id).length,0);
const sectionPublishedQCount=sid=>topicsOf(sid).reduce((n,t)=>n+publishedQuestionsOf(t.id).length,0);
const allTests=()=>content.tests||[];
const visibleTests=()=>isAdmin()?allTests():allTests().filter(t=>t.status==="published");
const testsOfSection=sid=>visibleTests().filter(t=>t.section_id===sid);
function testQuestions(mt){
  if(!mt)return [];
  const pubMap=new Map(content.questions.filter(isPublishedQ).map(q=>[q.id,q]));
  if(Array.isArray(mt.question_ids)&&mt.question_ids.length){
    return mt.question_ids.map(id=>pubMap.get(id)).filter(Boolean);
  }
  const pool=mt.topic_id
    ? publishedQuestionsOf(mt.topic_id)
    : topicsOf(mt.section_id).flatMap(t=>publishedQuestionsOf(t.id));
  return pool.slice(0,Math.max(1,mt.question_limit||pool.length||25));
}

function currentLang(){
  try{const l=localStorage.getItem("mv-lang");if(l==="hi"||l==="en"||l==="bi")return l;}catch(_){}
  return "bi";
}
function setLang(l){
  try{localStorage.setItem("mv-lang",l);}catch(_){}
}
const LANG_LABELS={bi:"Bilingual (हिन्दी + EN)",hi:"हिन्दी (Hindi)",en:"English"};
/* UI language: hi = Hindi Devanagari everywhere, en = English everywhere,
   bi = Hindi headings + English buttons/nav (the app's house style).
   Each entry: [hi, en, bi]. Question language uses the same choice. */
const UI_STRINGS={
 home:["होम","Home","Home"],exams:["परीक्षाएँ","Exams","Exams"],practice:["अभ्यास","Practice","Practice"],
 analysis:["विश्लेषण","Analysis","Analysis"],profile:["प्रोफ़ाइल","Profile","Profile"],admin:["एडमिन","Admin","Admin"],
 prep:["आपकी तैयारी","Your Preparation","आपकी तैयारी"],recommended:["सुझाए गए Tests","Recommended Tests","सुझाए गए Tests"],
 categories:["Exam Categories","Exam Categories","Exam Categories"],recent:["हाल के Tests","Recent Tests","हाल के Tests"],
 subjects:["विषय","Subjects","विषय"],govExams:["सरकारी परीक्षाएँ","Government Exams","सरकारी परीक्षाएँ"],
 weekPractice:["इस हफ़्ते की Practice","This Week's Practice","इस हफ़्ते की Practice"],
 pastAttempts:["पिछले Attempts","Past Attempts","पिछले Attempts"],
 accuracy:["सटीकता","Accuracy","Accuracy"],testsGiven:["दिए गए Tests","Tests Given","Tests Given"],
 mistakesPending:["बाकी गलतियाँ","Mistakes Pending","Mistakes Pending"],streak:["लगातार दिन","Streak","Streak"],
 days:["दिन","Days","Days"],startNow:["अभी शुरू करें","Start Now","Start Now"],
 browseCat:["Categories देखिए","Browse Categories","Browse Categories"],
 startTest:["Test शुरू करें","Start Test","Start Test"],seeAll:["सभी देखें","See All","See All"],
 viewAll:["सभी देखें","View All","View All"],hello:["नमस्ते","Hello","Hello"],
 searchPh:["Exam, test, विषय खोजिए…","Search exam, test, subject…","Search exam, test, subject…"],
 foundation:["Foundation","Foundation","Foundation"],
 foundSub:["पहले नींव मजबूत — Maths, Reasoning, English, GK और Hindi के basics","Build your basics first — Maths, Reasoning, English, GK and Hindi","पहले नींव मजबूत — Maths, Reasoning, English, GK और Hindi के basics"],
 foundBtn:["Foundation शुरू करें","Start Foundation","Start Foundation"],
 goalDone:["आज का mock test पूरा हुआ — बढ़िया! लक्ष्य के साथ आगे बढ़ो।","Today's mock test is done — great! Keep moving toward your goal.","आज का mock test पूरा हुआ — बढ़िया! लक्ष्य के साथ आगे बढ़ो।"],
 goalTodo:["आज का लक्ष्य: 1 mock test — Foundation से शुरू करो, फिर SSC, Railway, Banking, Defence, Police, UPSC, State PSC और Teaching।","Today's goal: 1 mock test — start with Foundation, then SSC, Railway, Banking, Defence, Police, UPSC, State PSC and Teaching.","आज का लक्ष्य: 1 mock test — Foundation से शुरू करो, फिर SSC, Railway, Banking, Defence, Police, UPSC, State PSC और Teaching।"],
 testsSoon:["Tests जल्द आ रहे हैं — तब तक Foundation और exam categories देखिए।","Tests are coming soon — meanwhile explore Foundation and the exam categories.","Tests जल्द आ रहे हैं — तब तक Foundation और exam categories देखिए।"],
 recEmpty:["questions आते ही यहाँ आपके लिए test दिखेंगे।","your tests will appear here as soon as questions arrive.","questions आते ही यहाँ आपके लिए test दिखेंगे।"],
 myAttempts:["मेरे Attempts","My Attempts","My Attempts"],bookmarks:["Bookmarks","Bookmarks","Bookmarks"],
 language:["भाषा","Language","Language"],darkMode:["Dark Mode","Dark Mode","Dark Mode"],
 help:["मदद और सहायता","Help & Support","Help & Support"],about:["App के बारे में","About App","About App"],
 logout:["Logout","Logout","Logout"],account:["खाता","Account","खाता"],
 installApp:["App Install करें","Install App","Install App"],
 tests:["Tests","Tests","Tests"],mistakes:["गलतियाँ","Mistakes","Mistakes"],
 examWise:["Exam-wise अभ्यास","Exam-wise Practice","Exam-wise अभ्यास"],
 testsPyq:["Tests और PYQs","Tests & PYQs","Tests और PYQs"]
};
function t(k){const e=UI_STRINGS[k];if(!e)return k;const l=currentLang();return l==="hi"?e[0]:l==="en"?e[1]:e[2];}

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
const FOUNDATION_SUBJECTS=["Maths","Reasoning","English","General Studies","Hindi"];
const foundationSection=()=>content.sections.find(x=>x.kind==="foundation")||null;
function ensureFoundation(){
  let changed=false;
  let f=foundationSection();
  if(!f){
    f={id:"foundation",kind:"foundation",name:"Foundation",publication_id:null,parent_id:null};
    content.sections.unshift(f);changed=true;
    for(const name of FOUNDATION_SUBJECTS){
      if(!content.topics.some(x=>x.section_id===f.id&&x.name===name)){
        content.topics.push({id:"foundation-"+slugify(name),section_id:f.id,name});changed=true;
      }
    }
  }
  return changed;
}
function ensureCategories(){
  let changed=dedupeSections();
  if(ensureFoundation())changed=true;
  if(!Array.isArray(content.tests)){content.tests=[];changed=true;}
  for(const cat of CATEGORIES){
    let c=content.sections.find(x=>x.kind==="category"&&x.name.toLowerCase()===cat.name.toLowerCase());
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
  const c={publications:[],sections:[],topics:[],questions:[],tests:[]};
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
    return true;
  },
  async signOut(){try{await sb("/auth/v1/logout",{method:"POST"});}catch(_){}localStorage.removeItem("sb-session");},
  async loadAll(){
    const reqs=[
      sb("/rest/v1/publications?select=*&order=created_at&limit=1000"),
      sb("/rest/v1/sections?select=*&order=created_at&limit=1000"),
      sb("/rest/v1/topics?select=*&order=created_at&limit=5000"),
      isAdmin()
        ? sb("/rest/v1/questions?select=*&order=created_at&limit=20000")
        : sb("/rest/v1/rpc/list_questions",{method:"POST",body:"{}"}),
      sb("/rest/v1/attempts?select=*&order=created_at.desc&limit=500"),
      sb("/rest/v1/bookmarks?select=question_id&limit=5000"),
      sb("/rest/v1/mock_tests?select=*&order=created_at.desc&limit=1000").catch(()=>[])
    ];
    if(isAdmin()){
      reqs.push(
        sb("/rest/v1/question_reports?select=*&order=created_at.desc&limit=500").catch(()=>[]),
        sb("/rest/v1/audit_logs?select=*&order=created_at.desc&limit=300").catch(()=>[])
      );
    }
    const res=await Promise.all(reqs);
    const [publications,sections,topics,questions,attempts,bookmarks,tests]=res;
    content={publications,sections,topics,questions,tests:tests||[]};
    dedupeSections();
    const ownAttempts=attempts.filter(a=>!a.user_id||a.user_id===me.id);
    mine={attempts:ownAttempts.filter(a=>a.status==="submitted"),bookmarks:bookmarks.map(b=>b.question_id)};
    if(isAdmin()){
      adminData={reports:res[7]||[],auditLogs:res[8]||[],allAttempts:attempts.filter(a=>a.status==="submitted")};
    }else{
      adminData={reports:[],auditLogs:[],allAttempts:[]};
    }
    // Recover active cloud in-progress attempt if not expired
    const active=ownAttempts.find(a=>a.status==="in_progress"&&a.ends_at&&Date.parse(a.ends_at)>Date.now());
    if(active){
      const qMap=new Map(questions.map(q=>[q.id,q]));
      const qs=(active.question_ids||[]).map(id=>qMap.get(id)).filter(Boolean);
      if(qs.length){
        const ansObj={};
        (active.answers||[]).forEach((v,i)=>{if(v!=null&&v>=0)ansObj[i]=v;});
        const st=active.state||{};
        resumeSnap={
          attemptId:active.id,testId:active.test_id||null,testType:active.test_type||"custom",
          questions:qs,answers:ansObj,marked:st.marked||{},visited:st.visited||{0:true},
          cur:Math.min(qs.length-1,st.cur||0),times:st.times||{},curSince:Date.now(),
          negMark:Number(active.neg_mark)||0,mode:active.mode||"exam",marksPerQ:Number(active.marks_per_q)||1,
          checked:st.checked||{},sectionName:active.section_name,topicName:active.topic_name,
          endsAt:Date.parse(active.ends_at),startedAt:Date.parse(active.started_at||active.created_at)
        };
      }
    }
  },
  async upsert(table,row){
    await sb("/rest/v1/"+table,{method:"POST",headers:{Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(row)});
  },
  async patch(table,id,fields){
    await sb("/rest/v1/"+table+"?id=eq."+encodeURIComponent(id),{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify(fields)});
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
    if(isAdmin()){
      const reports=(await idb.get("reports"))||[];
      const auditLogs=(await idb.get("audit_logs"))||[];
      // Aggregate real attempts across local users for admin analytics
      const users=(await idb.get("users"))||{};
      const allAttempts=[];
      for(const em of Object.keys(users)){
        const m=(await idb.get("mine:"+em))||{attempts:[]};
        for(const a of (m.attempts||[]))allAttempts.push({...a,user_email:em});
      }
      if(!Object.keys(users).includes(me.email))allAttempts.push(...mine.attempts);
      adminData={reports,auditLogs,allAttempts};
    }else{
      adminData={reports:[],auditLogs:[],allAttempts:[]};
    }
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
async function logAudit(action,entityType,entityId,details){
  if(!isAdmin())return;
  const entry={
    id:uid(),
    actor_email:me?me.email:"",
    action,entity_type:entityType,entity_id:String(entityId||""),
    details:details||{},created_at:new Date().toISOString()
  };
  adminData.auditLogs.unshift(entry);
  if(adminData.auditLogs.length>300)adminData.auditLogs.length=300;
  try{
    if(CLOUD){
      await sb("/rest/v1/audit_logs",{method:"POST",headers:{Prefer:"return=minimal"},
        body:JSON.stringify({actor_email:entry.actor_email,action,entity_type:entityType,entity_id:entry.entity_id,details:entry.details})});
    }else{
      await idb.set("audit_logs",adminData.auditLogs);
    }
  }catch(_){/* audit logging is non-blocking */}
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
  const days=[];const todayKey=istTodayKey();
  const dayNames=["रवि","सोम","मंगल","बुध","गुरु","शुक्र","शनि"];
  const attemptDays=new Set(mine.attempts.map(a=>istDayKey(a.created_at||a.date)));
  for(let i=6;i>=0;i--){
    const key=todayKey-i;const d=new Date(key*864e5);
    const done=attemptDays.has(key);
    days.push('<div class="wday'+(done?" done":"")+(i===0?" today":"")+'"'+(i===0?' aria-label="आज" title="आज"':"")+'><span>'+
      dayNames[d.getUTCDay()]+"</span><b>"+d.getUTCDate()+"</b>"+(i===0?'<small class="wday-today">आज</small>':"")+"</div>");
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
  '<div>'+ic("layers")+'<div><b>Foundation First</b><span>Maths, Reasoning, English, GK, Hindi — basics से शुरुआत</span></div></div>'+
  '<div>'+ic("chart")+'<div><b>Result Analysis</b><span>Accuracy, गलतियों की Copy, history</span></div></div></div></div>'+
  '<div class="auth-main"><div class="auth-card"><h2>'+(authMode==="in"?"Welcome back":authMode==="up"?"Create your account":"Reset password")+"</h2>"+
  '<p class="muted small" style="margin:4px 0 0">'+(authMode==="in"?"Sign in to continue your preparation.":authMode==="up"?"One account for your tests, history and bookmarks.":"Enter your email and we will send a reset link.")+"</p>"+
  (authMode==="up"?'<label>Full Name</label><div class="field">'+ic("user")+'<input id="auName" type="text" autocomplete="name" placeholder="Your full name" value="'+esc(authDraft.name)+'"></div>':"")+
  '<label>Email</label><div class="field">'+ic("mail")+'<input id="auEmail" type="email" autocomplete="email" placeholder="you@example.com" value="'+esc(authDraft.email)+'"></div>'+
  (authMode==="reset"?"":'<label>Password</label><div class="field">'+ic("shield")+'<input id="auPass" type="password" value="" readonly autocomplete="'+(authMode==="in"?"current-password":"new-password")+'" placeholder="••••••••"></div>')+
  (msg?'<div class="'+(ok?"okmsg":"err")+'">'+esc(msg)+"</div>":"")+
  '<button class="btn btn-primary block" id="auGo" style="margin-top:22px">'+(authMode==="in"?"Sign In":authMode==="up"?"Create Account":"Send Reset Link")+"</button>"+
  (authMode==="in"?'<div class="auth-switch"><button id="auForgot">Forgot password?</button></div>':"")+
  (CFG.ALLOW_SIGNUP!==false?'<div class="auth-switch">'+(authMode==="in"?'New here? <button id="auSwitch">Create account</button>':'Already have an account? <button id="auSwitch">Sign in</button>')+"</div>":"")+
  '<div class="note">'+(CLOUD?"Your data is stored securely in the cloud and synced across devices.":"Local Mode: your account and data are stored on this device until cloud setup is complete.")+"</div>"+
  "</div></div></div>";
  const passEl=$("#auPass");
  if(passEl){passEl.value="";passEl.addEventListener("focus",()=>passEl.removeAttribute("readonly"),{once:true});}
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
  if(me&&me.email)authDraft.email=me.email;
  me=null;test=null;authMode="in";
  const p=document.getElementById("auPass");if(p)p.value="";
  renderAuth();
  const p2=document.getElementById("auPass");if(p2)p2.value="";
}

/* ---------------- shell ---------------- */
function sectionMeta(s){
  if(!s)return {icon:"book",cls:"ex-book"};
  if(s.kind==="foundation")return {icon:"layers",cls:"ex-foundation"};
  if(s.kind==="category")return catMeta(s.name);
  const parent=sectionById(s.parent_id);
  if(parent)return catMeta(parent.name);
  return EXAM_META[s.name]||{icon:"target",cls:"ex-ssc"};
}
function shell(inner,nav){
  const admin=isAdmin();
  const openReps=admin?(adminData.reports||[]).filter(r=>(r.status||"open")==="open").length:0;
  const navItems=[["home","home",t("home")],["exams","target",t("exams")],["practice","zap",t("practice")],["history","chart",t("analysis")],["settings","user",t("profile")]];
  const sideItems=admin?[...navItems,["admin","settings",t("admin")+(openReps?" ("+openReps+")":"")]]:navItems;
  const initial=prettyName().charAt(0).toUpperCase();
  return '<aside class="sidebar"><div class="side-brand"><img src="icon.svg" alt=""><div><div class="t">'+esc(CFG.APP_NAME||"Mock View")+'</div>'+
    '<div class="s">by Target Academy</div></div></div>'+
    '<nav class="side-nav">'+sideItems.map(([n,icn,lb])=>'<button data-act="nav" data-v="'+n+'" class="'+(nav===n?"on":"")+'">'+ic(icn)+"<span>"+lb+"</span></button>").join("")+"</nav>"+
    '<div class="side-foot"><div class="avatar">'+esc(initial)+'</div><div class="side-user"><b>'+esc(prettyName())+"</b><span title=\""+esc(me.email)+"\">"+esc(me.email)+(admin?" • Admin":"")+"</span></div>"+
    '<button class="iconbtn light" data-act="logout" title="Sign out">'+ic("logout")+"</button></div></aside>"+
    '<div class="topbar"><div class="topbar-in"><img src="icon.svg" alt="">'+
    '<div class="topbar-t"><div class="t">'+esc(CFG.APP_NAME||"Mock View")+'</div>'+
    '<div class="s">'+(CLOUD?"All Government Exams":"Local Mode • All Government Exams")+"</div></div>"+
    '<div class="sp"></div>'+
    (admin?'<button class="iconbtn" data-act="nav" data-v="admin" title="Admin Panel">'+ic("settings")+(openReps?'<i class="dot"></i>':"")+"</button>":"")+
    (deferredInstall?'<button class="iconbtn" data-act="install" title="Install app">'+ic("download")+"</button>":"")+
    '<button class="iconbtn" data-act="nav" data-v="history" title="Analysis &amp; Attempts">'+ic("bell")+(mine.attempts.length?'<i class="dot"></i>':"")+"</button>"+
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
  else if(v==="admin")$("#app").innerHTML=shell(adminHTML(),"admin");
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
  const tCnt=testsOfSection(s.id).length;
  const meta=sectionMeta(s);
  return '<button class="card exam-card '+meta.cls+'" style="--i:'+(i||0)+'" data-act="open-section" data-id="'+s.id+'">'+
    '<span class="exam-ic">'+ic(meta.icon)+'</span>'+
    '<span class="exam-main"><b>'+esc(s.name)+"</b>"+
    '<span class="exam-sub">'+(s.kind==="foundation"?t("foundSub"):(sectionById(s.parent_id)?esc(sectionById(s.parent_id).name)+" • ":"")+"Subject-wise mock tests")+"</span>"+
    '<span class="meta"><span class="chip">'+topics+" Subjects"+'</span>'+
    (tCnt?'<span class="chip chip-accent">'+tCnt+' Tests</span>':"")+
    (qs?'<span class="chip chip-accent">'+qs+' Questions</span>':(!tCnt?'<span class="chip">Tests जल्द आएँगे</span>':""))+"</span></span>"+
    (pct?'<span class="ring" style="--p:'+pct+'"><span>'+pct+'%</span></span>':'<span class="exam-go">'+ic("chevR")+'</span>')+
    '<span class="exam-chev">'+ic("chevR")+"</span></button>";
}
function subjectTiles(){
  const names=[...new Set(content.topics.filter(t=>{const s=sectionById(t.section_id);return s&&(s.kind==="foundation"||s.kind==="job");}).map(t=>t.name))];
  if(!names.length)return "";
  return '<div class="sec-head"><h2>'+t("subjects")+'</h2></div><div class="subject-grid">'+
    names.map((n,i)=>{const meta=SUBJECT_META[n]||{icon:"book",cls:"sb-gk"};
      const qs=content.topics.filter(t=>t.name===n).reduce((a,t)=>a+questionsOf(t.id).length,0);
      return '<button class="subject-tile '+meta.cls+'" style="--i:'+i+'" data-act="subject-tile" data-name="'+esc(n)+'">'+
        '<span class="subject-ic">'+ic(meta.icon)+"</span><b>"+esc(n)+"</b><span>"+qs+" questions</span></button>";}).join("")+"</div>";
}

function streakDays(){
  const days=new Set(mine.attempts.map(a=>istDayKey(a.created_at||a.date)));
  let cur=istTodayKey();
  if(!days.has(cur))cur-=1;
  let n=0;while(days.has(cur)){n++;cur-=1;}
  return n;
}
function levelLabel(){
  const n=mine.attempts.length;
  return n>=25?"Advanced Learner":n>=10?"Regular Learner":n>=3?"Growing Learner":"Beginner Learner";
}
/* Recommended = real published tests + real topics with published questions,
   weakest attempted first, then untouched. Never invents placeholder tests. */
function recommendedTopics(){
  const rows=[];
  for(const t of content.topics){
    const sec=sectionById(t.section_id);
    if(!sec||(sec.kind!=="job"&&sec.kind!=="foundation"))continue;
    const qs=publishedQuestionsOf(t.id).length;if(!qs)continue;
    const atts=mine.attempts.filter(a=>a.section_name===sec.name&&a.topic_name===t.name);
    const pct=atts.length?Math.round(atts.reduce((n,a)=>n+(a.score_pct||0),0)/atts.length):null;
    rows.push({kind:"topic",t,sec,qs,pct});
  }
  rows.sort((a,b)=>{
    if(a.pct!=null&&b.pct!=null)return a.pct-b.pct;
    if(a.pct!=null)return -1;
    if(b.pct!=null)return 1;
    return b.qs-a.qs;
  });
  return rows;
}
function readyPublishedTests(){
  return allTests().filter(mt=>mt.status==="published"&&testQuestions(mt).length>0);
}
function mockTestCard(mt){
  const sec=sectionById(mt.section_id);
  const meta=sectionMeta(sec);
  const qCnt=testQuestions(mt).length;
  return '<div class="list-item rec-item"><span class="exam-ic sm '+meta.cls+'">'+ic(meta.icon)+'</span>'+
    '<span class="attempt-main"><b>'+esc(mt.title)+(mt.pyq_year?" ("+mt.pyq_year+")":"")+'</b>'+
    '<span>'+esc(sec?sec.name+" • ":"")+esc(TEST_TYPES[mt.test_type]||"Test")+" • "+qCnt+" Qs • "+mt.duration_mins+" min • +"+mt.marks_per_q+(mt.neg_mark?"/-"+mt.neg_mark:"")+'</span></span>'+
    '<button class="btn btn-primary sm" data-act="start-test" data-id="'+mt.id+'">'+t("startTest")+'</button></div>';
}
function foundationCardHTML(){
  const f=foundationSection();if(!f)return "";
  const topics=topicsOf(f.id);const qs=sectionPublishedQCount(f.id);
  return '<div class="sec-head" id="foundationAnchor"><h2>'+t("foundation")+'</h2><div class="sp"></div>'+
    '<span class="chip chip-accent">सबसे पहले</span></div>'+
    '<button class="foundation-card" data-act="open-section" data-id="'+f.id+'">'+
    '<span class="foundation-rings" aria-hidden="true"><i></i><i></i><i></i></span>'+
    '<span class="foundation-main"><b>Foundation — नींव मजबूत करो</b>'+
    '<span>'+t("foundSub")+'</span>'+
    '<span class="foundation-chips">'+topics.map(x=>"<i>"+esc(x.name)+"</i>").join("")+"</span>"+
    '<span class="foundation-meta">'+(qs?qs+" questions ready":"Questions जल्द आएँगे — structure तैयार है")+"</span></span>"+
    '<span class="foundation-cta">'+t("foundBtn")+" "+ic("chevR")+"</span></button>";
}
function recItemsCount(a,b){return Math.min(3,a.length)+Math.min(Math.max(0,3-a.length),b.length);}
function homeHTML(){
  const wrong=wrongQuestions().length;
  const acc=mine.attempts.length?Math.round(mine.attempts.reduce((n,a)=>n+(a.accuracy!=null?a.accuracy:(a.score_pct||0)),0)/mine.attempts.length):0;
  const doneToday=mine.attempts.some(a=>istDayKey(a.created_at||a.date)===istTodayKey());
  const pubTests=readyPublishedTests();
  const rec=recommendedTopics();
  const featTest=pubTests.find(mt=>mt.is_featured)||pubTests[0]||null;
  const feat=!featTest?(rec[0]||null):null;
  let h="";
  if(resumeSnap)h+='<div class="resume-card vf"><div class="resume-ic">'+ic("play")+'</div><div class="resume-main"><b>Resume where you left</b>'+
    '<span>'+esc(resumeSnap.sectionName)+" • "+esc(resumeSnap.topicName)+" • "+
    Object.keys(resumeSnap.answers||{}).length+"/"+resumeSnap.questions.length+" answered</span></div>"+
    '<div class="resume-btns"><button class="btn btn-primary sm" data-act="resume">Resume</button>'+
    '<button class="btn btn-ghost sm" data-act="discard-resume">Discard</button></div></div>';
  /* One hero only: greeting + goal + the single primary action.
     "Start Now" appears only when a real test sits behind it. */
  h+='<div class="featured hero-one"><div class="featured-main">'+
    '<span class="featured-kicker">'+ic("target")+" Government Job Mock Tests</span>"+'<span class="hero-date">'+istDateLabel(istTodayKey())+"</span>"+
    '<h2>'+t("hello")+", "+esc(prettyName())+"!</h2>"+
    "<p>"+(doneToday?t("goalDone"):t("goalTodo"))+"</p>";
  if(featTest){
    const fsec=sectionById(featTest.section_id);
    h+="<p class='hero-feat'>"+esc(featTest.title)+" • "+esc(fsec?fsec.name+" • ":"")+testQuestions(featTest).length+" questions • "+featTest.duration_mins+" min</p>"+
      '<div class="hero-cta"><button class="btn btn-accent" data-act="start-test" data-id="'+featTest.id+'">'+t("startNow")+" "+ic("chevR")+'</button>'+
      '<button class="btn btn-hero-ghost" data-act="open-section" data-id="foundation">'+ic("layers")+" "+t("foundation")+"</button></div>";
  }else if(feat){
    h+="<p class='hero-feat'>"+esc(feat.sec.name)+" • "+esc(feat.t.name)+" • "+feat.qs+" questions ready"+
      (feat.pct!=null?" • आपका score "+feat.pct+"% — इसे बेहतर करो":"")+"</p>"+
      '<div class="hero-cta"><button class="btn btn-accent" data-act="start-setup" data-id="'+feat.sec.id+'" data-topic="'+feat.t.id+'">'+t("startNow")+" "+ic("chevR")+'</button>'+
      '<button class="btn btn-hero-ghost" data-act="open-section" data-id="foundation">'+ic("layers")+" "+t("foundation")+"</button></div>";
  }else{
    h+="<p class='hero-feat'>"+t("testsSoon")+"</p>"+
      '<div class="hero-cta"><button class="btn btn-accent" data-act="scroll-jobs">'+t("browseCat")+" "+ic("chevR")+"</button>"+
      '<button class="btn btn-hero-ghost" data-act="open-section" data-id="foundation">'+ic("layers")+" "+t("foundation")+"</button></div>";
  }
  h+='</div><img class="featured-logo" src="icon.svg" alt=""></div>';
  h+=foundationCardHTML();
  const zeroHome=!mine.attempts.length&&!recItemsCount(pubTests,rec);
  h+='<div class="searchbar" style="margin-top:16px">'+ic("search")+'<input id="homeSearch" placeholder="'+t("searchPh")+'" autocomplete="off"></div>'+
     '<div id="searchResults"></div><div id="homeBody" class="'+(zeroHome?"home-zero":"")+'">';
  h+='<div class="sec-head"><h2>'+t("prep")+'</h2></div><div class="prep-grid">'+
    '<div class="prep-card"><b class="'+(acc>=60?"prep-good":"prep-navy")+'" data-count="'+acc+'" data-suffix="%">0%</b><span>'+t("accuracy")+'</span></div>'+
    '<div class="prep-card"><b class="prep-navy" data-count="'+mine.attempts.length+'">0</b><span>'+t("testsGiven")+'</span></div>'+
    '<button class="prep-card" data-act="open-mistakes"><b class="prep-navy" data-count="'+wrong+'">0</b><span>'+t("mistakesPending")+'</span></button>'+
    '<div class="prep-card"><b class="prep-navy">'+streakDays()+' <small>'+t("days")+'</small></b><span>'+t("streak")+'</span></div></div>';
  const recItems=[
    ...pubTests.slice(0,3).map(mt=>mockTestCard(mt)),
    ...rec.slice(0,Math.max(0,3-pubTests.length)).map(r=>{
      const meta=sectionMeta(r.sec);
      return '<div class="list-item rec-item"><span class="exam-ic sm '+meta.cls+'">'+ic(meta.icon)+"</span>"+
        '<span class="attempt-main"><b>'+esc(r.sec.name)+'</b><span>'+esc(r.t.name)+" • "+r.qs+" questions"+
        (r.pct!=null?" • आपका score "+r.pct+"%":"")+'</span></span>'+
        '<button class="btn btn-primary sm" data-act="start-setup" data-id="'+r.sec.id+'" data-topic="'+r.t.id+'">'+t("startTest")+'</button></div>';
    })
  ];
  if(recItems.length){
    h+='<div class="sec-head"><h2>'+t("recommended")+'</h2><div class="sp"></div>'+
       '<button class="btn btn-ghost sm" data-act="nav" data-v="exams">'+t("seeAll")+'</button></div>';
    h+='<div class="list">'+recItems.join("")+"</div>";
  }else{
    h+='<div class="slim-empty">'+ic("target")+'<span><b>'+t("recommended")+'</b> — '+t("recEmpty")+'</span></div>';
  }
  h+='<div class="sec-head" id="jobsAnchor"><h2>'+t("categories")+'</h2><div class="sp"></div>'+
     '<button class="btn btn-ghost sm" data-act="nav" data-v="exams">'+t("viewAll")+'</button></div>';
  h+='<div class="category-grid">'+categories().map((c,i)=>categoryCard(c,i)).join("")+"</div>";
  h+=subjectTiles();
  if(mine.attempts.length){
    h+='<div class="sec-head"><h2>'+t("recent")+'</h2><div class="sp"></div><button class="btn btn-ghost sm" data-act="nav" data-v="history">'+t("viewAll")+'</button></div><div class="list">'+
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
    d.toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Kolkata"})+" • "+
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
  let h='<div class="page-head"><span class="page-ic">'+ic("target")+'</span><div><h2>'+t("exams")+'</h2><p>Foundation सबसे पहले, फिर सभी सरकारी exam categories एक जगह।</p></div></div>';
  h+='<div class="searchbar" style="margin-bottom:16px">'+ic("search")+'<input id="examSearch" placeholder="Search category or exam…" autocomplete="off"></div><div id="examSearchResults"></div><div id="examsBody">';
  h+=foundationCardHTML();
  h+='<div class="sec-head"><h2>'+t("govExams")+'</h2></div>';
  h+='<div class="category-grid">'+categories().map((c,i)=>categoryCard(c,i)).join("")+"</div>";
  return h+"</div>";
}
function practiceHTML(){
  const wrong=wrongQuestions().length;
  const bm=mine.bookmarks.length;
  const pubTests=readyPublishedTests();
  let h='<div class="page-head"><span class="page-ic">'+ic("zap")+'</span><div><h2>'+t("practice")+'</h2><p>Revision, bookmarks और subject-wise practice।</p></div></div>';
  h+='<div class="practice-grid">'+
    '<button class="practice-card" data-act="open-mistakes"><span class="stat-ic st-3">'+ic("note")+"</span><b>गलतियों की Copy</b><span>"+(wrong?wrong+" गलत सवाल revision के लिए":"अभी कोई गलत सवाल नहीं है")+"</span></button>"+
    '<button class="practice-card" data-act="nav" data-v="bookmarks"><span class="stat-ic st-2">'+ic("bookmark")+"</span><b>Bookmarks</b><span>"+bm+" saved questions</span></button></div>";
  if(pubTests.length){
    const filtered=practiceTypeFilter==="all"?pubTests:pubTests.filter(t=>t.test_type===practiceTypeFilter);
    h+='<div class="sec-head"><h2>'+t("testsPyq")+'</h2></div>'+
      '<div class="chips-row" style="padding:2px 2px 10px">'+
      [["all","All ("+pubTests.length+")"],...Object.entries(TEST_TYPES).filter(([k])=>pubTests.some(t=>t.test_type===k))].map(([k,lb])=>
        '<button class="filter-chip'+(practiceTypeFilter===k?" on":"")+'" data-act="practice-filter" data-f="'+k+'">'+esc(lb)+"</button>").join("")+"</div>"+
      '<div class="list">'+filtered.map(mockTestCard).join("")+"</div>";
  }
  h+=subjectTiles();
  h+='<div class="sec-head"><h2>'+t("examWise")+'</h2></div><div class="chips-row" style="padding-top:2px">'+
    '<button class="exam-chip ex-foundation" data-act="open-section" data-id="foundation">'+ic("layers")+t("foundation")+'</button>'+
    categories().map(c=>'<button class="exam-chip '+catMeta(c.name).cls+'" data-act="open-category" data-id="'+c.id+'">'+ic(catMeta(c.name).icon)+esc(c.name)+"</button>").join("")+"</div>";
  return h;
}
/* ---------------- section / topic ---------------- */
function sectionHTML(id){
  const s=sectionById(id);if(!s){view={name:"home"};return homeHTML();}
  const topics=topicsOf(id);
  const meta=sectionMeta(s);
  const secTests=testsOfSection(id);
  const pubQ=sectionPublishedQCount(id);
  let h=(s.parent_id?'<button class="back" data-act="open-category" data-id="'+s.parent_id+'">'+ic("chevL")+" "+esc(sectionById(s.parent_id)?sectionById(s.parent_id).name:"Back")+"</button>"
    :'<button class="back" data-act="nav" data-v="home">'+ic("chevL")+' Back</button>')+
    '<div class="section-hero '+meta.cls+'"><span class="section-ic">'+ic(meta.icon)+'</span>'+
    '<div class="section-hero-main"><h2>'+esc(s.name)+"</h2><p>"+
    (s.kind==="foundation"?"Basics से शुरुआत — subject-wise foundation practice":"Full mocks, PYQs & subject-wise practice")+"</p>"+
    '<div class="meta"><span class="chip chip-light">'+topics.length+" Subjects"+'</span>'+
    '<span class="chip chip-light">'+sectionQCount(id)+' Questions</span>'+
    (secTests.length?'<span class="chip chip-light">'+secTests.length+' Tests</span>':"")+
    '<span class="chip chip-light">'+prepPct(s.name)+'% preparation</span></div></div></div>';
  if(pubQ>0||(isAdmin()&&sectionQCount(id)>0))
    h+='<button class="btn btn-accent block btn-lg" style="margin-top:16px" data-act="start-setup" data-id="'+id+'" data-topic="">'+ic("play")+' Start Custom Mock Test</button>';
  if(secTests.length||isAdmin()){
    h+='<div class="sec-head"><h2>Mock Tests &amp; PYQs</h2><div class="sp"></div>'+
      (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-test" data-id="'+id+'">'+ic("plus")+" Add Test / PYQ</button>":"")+"</div>";
    if(secTests.length){
      h+='<div class="list">'+secTests.map(mt=>{
        const qCnt=testQuestions(mt).length;
        return '<div class="list-item rec-item"><span class="exam-ic sm '+meta.cls+'">'+ic(mt.test_type==="pyq"?"calendar":"target")+'</span>'+
          '<span class="attempt-main"><b>'+esc(mt.title)+(mt.pyq_year?" ("+mt.pyq_year+")":"")+'</b>'+
          '<span>'+esc(TEST_TYPES[mt.test_type]||"Test")+" • "+qCnt+" Qs • "+mt.duration_mins+" min • +"+mt.marks_per_q+(mt.neg_mark?"/-"+mt.neg_mark:"")+
          (isAdmin()&&mt.status!=="published"?" • Draft":"")+'</span></span>'+
          (isAdmin()?'<button class="btn btn-ghost sm" data-act="edit-test" data-id="'+mt.id+'">Edit</button>':"")+
          (qCnt?'<button class="btn btn-primary sm" data-act="start-test" data-id="'+mt.id+'">Start</button>':'<span class="chip">No Qs</span>')+"</div>";
      }).join("")+"</div>";
    }else{
      h+='<p class="muted small">No configured mock tests/PYQs yet. Tap + Add Test / PYQ to set duration, marks &amp; negative marking.</p>';
    }
  }
  h+='<div class="sec-head"><h2>'+t("subjects")+'</h2><div class="sp"></div>'+
     (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-topic" data-id="'+id+'">'+ic("plus")+" Add Subject</button>":"")+"</div>";
  h+=topics.length?'<div class="topic-grid">'+topics.map((t,i)=>{
      const n=questionsOf(t.id).length;
      const pubN=publishedQuestionsOf(t.id).length;
      const tMeta=SUBJECT_META[t.name]||{icon:"layers",cls:"sb-gk"};
      return '<div class="topic-card '+tMeta.cls+'" style="--i:'+i+'"><button class="topic-main" data-act="open-topic" data-id="'+t.id+'">'+
        '<span class="subject-ic">'+ic(tMeta.icon)+'</span><span class="topic-text"><b>'+esc(t.name)+"</b><span>"+
        (isAdmin()&&n!==pubN?pubN+" published / "+n+" total":n+" questions")+"</span></span></button>"+
        '<div class="topic-actions">'+(pubN||(isAdmin()&&n)?'<button class="btn btn-primary sm" data-act="start-setup" data-id="'+id+'" data-topic="'+t.id+'">'+ic("play")+' Test</button>':"")+
        (isAdmin()?'<button class="btn btn-danger sm" data-act="del-topic" data-id="'+t.id+'">Delete</button>':"")+"</div></div>";
    }).join("")+"</div>"
    :'<div class="empty">'+emptyArt("layers")+'<b>अभी कोई test नहीं है</b><span>'+(isAdmin()?"इस exam को शुरू करने के लिए subjects/chapters और questions जोड़िए।":"इस exam का content जल्द आ रहा है।")+'</span></div>';
  if(isAdmin()&&s.kind!=="foundation")
    h+='<div style="margin-top:26px;text-align:center"><button class="btn btn-danger sm" data-act="del-section" data-id="'+id+'">Delete this section</button></div>';
  return h;
}
function topicHTML(id){
  const t=topicById(id);if(!t){view={name:"home"};return homeHTML();}
  const s=sectionById(t.section_id);
  const qs=questionsOf(id);
  const pubN=publishedQuestionsOf(id).length;
  const meta=SUBJECT_META[t.name]||{icon:"book",cls:"sb-gk"};
  let h='<button class="back" data-act="open-section" data-id="'+t.section_id+'">'+ic("chevL")+" "+esc(s?s.name:"Back")+"</button>"+
    '<div class="topic-hero '+meta.cls+'"><span class="subject-ic lg">'+ic(meta.icon)+'</span><div><h2>'+esc(t.name)+"</h2>"+
    '<p>'+esc(s?s.name:"")+" • "+(isAdmin()?pubN+" published / "+qs.length+" total":qs.length+" questions")+"</p></div></div>";
  if(pubN||(isAdmin()&&qs.length))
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
  const disp=qDisplay(q,currentLang());
  const st=q.status||"published";
  return '<div class="qcard" data-q="'+esc((q.question+" "+(q.question_hi||"")).toLowerCase())+'"><div class="row" style="flex-wrap:wrap"><span class="chip">Q'+(i+1)+"</span>"+
    (isAdmin()?statusChip(st):"")+
    (q.difficulty?'<span class="chip">'+esc(q.difficulty)+"</span>":"")+
    '<div class="sp"></div><button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" title="Bookmark">'+ic("bookmark")+"</button>"+
    (isAdmin()?'<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">Edit</button>'+
               '<button class="btn btn-danger sm" data-act="del-question" data-id="'+q.id+'">Delete</button>':"")+"</div>"+
    '<div class="qtext" style="margin-top:10px">'+esc(disp.question)+"</div>"+
    (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
    disp.options.map((o,oi)=>{
      const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
      return '<div class="opt'+(isAdmin()&&oi===q.answer?" right":"")+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
        (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+"</span></div>";
    }).join("")+
    (q.topic_tag||q.source?'<div class="meta" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">'+
      (q.topic_tag?'<span class="chip">'+ic("flag")+' '+esc(q.topic_tag)+"</span>":"")+
      (q.source?'<span class="chip chip-accent">'+ic("book")+' '+esc(q.source)+"</span>":"")+"</div>":"")+
    (isAdmin()&&(disp.explanation||disp.secondaryExplanation)
      ?'<div class="exp"><b>Explanation:</b> '+esc(disp.explanation||disp.secondaryExplanation)+
        (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+
    '<div class="row" style="margin-top:10px;flex-wrap:wrap"><button class="btn btn-ghost sm" data-act="report" data-id="'+q.id+'">'+ic("flag")+' Report question</button>'+
    (isAdmin()&&st!=="published"?'<button class="btn btn-primary sm" data-act="q-workflow" data-id="'+q.id+'" data-to="published">Publish</button>':"")+
    "</div></div>";
}

/* ---------------- history / analytics / bookmarks / mistakes / settings ---------------- */
function trendChartSVG(attempts){
  const pts=attempts.slice(0,10).reverse();
  if(pts.length<2)return "";
  const w=320,h=110,pad=18;
  const step=(w-pad*2)/(pts.length-1);
  const coords=pts.map((a,i)=>{
    const pct=Math.max(0,Math.min(100,a.score_pct||0));
    const x=Math.round(pad+i*step);
    const y=Math.round(h-pad-(pct/100)*(h-pad*2));
    return {x,y,pct};
  });
  const poly=coords.map(c=>c.x+","+c.y).join(" ");
  const area=coords[0].x+","+(h-pad)+" "+poly+" "+coords[coords.length-1].x+","+(h-pad);
  return '<div class="qcard" style="margin-bottom:16px"><h3>'+ic("chart")+' Score Trend (Last '+pts.length+' Tests)</h3>'+
    '<svg class="trend-svg" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="Recent score percentage trend">'+
    '<line x1="'+pad+'" y1="'+(h-pad)+'" x2="'+(w-pad)+'" y2="'+(h-pad)+'" class="tr-grid"/>'+
    '<line x1="'+pad+'" y1="'+(h/2)+'" x2="'+(w-pad)+'" y2="'+(h/2)+'" class="tr-grid"/>'+
    '<polygon points="'+area+'" class="tr-area"/>'+
    '<polyline points="'+poly+'" class="tr-line"/>'+
    coords.map(c=>'<circle cx="'+c.x+'" cy="'+c.y+'" r="4.2" class="tr-dot"><title>'+c.pct+'%</title></circle>'+
      '<text x="'+c.x+'" y="'+Math.max(12,c.y-8)+'" text-anchor="middle" class="tr-lbl">'+c.pct+'%</text>').join("")+
    "</svg></div>";
}
function historyHTML(){
  let h='<div class="page-head"><span class="page-ic">'+ic("history")+'</span><div><h2>'+t("analysis")+'</h2><p>आपके पिछले mock tests, हफ़्ते की practice और पूरा review।</p></div></div>';
  h+='<div class="sec-head" style="margin-top:4px"><h2>'+t("weekPractice")+'</h2></div>'+weekStrip();
  if(!mine.attempts.length)return h+'<div class="empty" style="margin-top:18px">'+emptyArt("history")+'<b>अभी कोई test नहीं दिया है</b><span>पहला mock test Home से शुरू कीजिए — result और analysis यहाँ दिखेगा।</span></div>';
  const totalQs=mine.attempts.reduce((n,a)=>n+((a.correct||0)+(a.wrong||0)),0);
  const avgAcc=Math.round(mine.attempts.reduce((n,a)=>n+(a.accuracy!=null?a.accuracy:(a.score_pct||0)),0)/mine.attempts.length);
  const bestPct=Math.max(...mine.attempts.map(a=>a.score_pct||0));
  h+='<div class="prep-grid" style="margin-bottom:16px">'+
    '<div class="prep-card"><b class="prep-navy">'+mine.attempts.length+'</b><span>'+t("testsGiven")+'</span></div>'+
    '<div class="prep-card"><b class="prep-navy">'+avgAcc+'%</b><span>Avg Accuracy</span></div>'+
    '<div class="prep-card"><b class="prep-navy">'+bestPct+'%</b><span>Best Score</span></div>'+
    '<div class="prep-card"><b class="prep-navy">'+totalQs+'</b><span>Questions Solved</span></div></div>';
  h+=trendChartSVG(mine.attempts);
  // subject-wise performance sorted weakest first
  const byTopic={};
  for(const a of mine.attempts){
    const k=a.section_name+" • "+a.topic_name;
    byTopic[k]=byTopic[k]||{n:0,sum:0};byTopic[k].n++;byTopic[k].sum+=a.score_pct||0;
  }
  const topicEntries=Object.entries(byTopic).map(([k,v])=>({k,n:v.n,p:Math.round(v.sum/v.n)})).sort((a,b)=>a.p-b.p);
  h+='<div class="qcard perf-card" style="margin-bottom:16px"><h3>'+ic("chart")+' Subject Performance (Weakest First)</h3>'+
    topicEntries.map(t=>'<div style="margin-top:12px"><div class="row"><span style="flex:1;min-width:0"><b>'+esc(t.k)+'</b> <span class="muted small">('+t.n+(t.n===1?' test)':' tests)')+'</span></span><b>'+t.p+'%</b></div>'+
      '<div class="progress"><i class="'+(t.p>=60?"bar-good":t.p>=40?"bar-mid":"bar-bad")+'" style="--w:'+t.p+'%"></i></div></div>').join("")+"</div>";
  const examNames=[...new Set(mine.attempts.map(a=>a.section_name).filter(Boolean))];
  if(examNames.length>1){
    h+='<div class="chips-row" style="padding:2px 2px 12px">'+
      [["all","All ("+mine.attempts.length+")"],...examNames.map(n=>[n,n])].map(([k,lb])=>
        '<button class="filter-chip'+(historyExamFilter===k?" on":"")+'" data-act="history-filter" data-f="'+esc(k)+'">'+esc(lb)+"</button>").join("")+"</div>";
  }
  const shown=historyExamFilter==="all"?mine.attempts:mine.attempts.filter(a=>a.section_name===historyExamFilter);
  return h+'<div class="sec-head" style="margin-top:10px"><h2>'+t("pastAttempts")+' ('+shown.length+')</h2></div><div class="list">'+shown.map(attemptItem).join("")+"</div>";
}
function bookmarksHTML(){
  const qs=visibleQuestions().filter(q=>mine.bookmarks.includes(q.id));
  let h='<div class="page-head"><span class="page-ic">'+ic("bookmark")+"</span><div><h2>Bookmarks</h2><p>तुरंत revision के लिए बचाए हुए सवाल।</p></div></div>";
  if(qs.length)h+='<button class="btn btn-accent block" data-act="start-bookmarks" style="margin-bottom:16px">'+ic("play")+' Practice Bookmarked Questions</button>';
  return h+(qs.length?'<div class="list">'+qs.map((q,i)=>questionItem(q,i)).join("")+"</div>"
    :'<div class="empty">'+emptyArt("bookmark")+'<b>अभी कोई bookmark नहीं है</b><span>किसी सवाल पर bookmark icon दबाइए, वो यहाँ बच जाएगा।</span></div>');
}
function wrongQuestions(){
  return computeMistakes(mine.attempts,visibleQuestions()).map(m=>m.question);
}
function mistakesHTML(){
  const items=computeMistakes(mine.attempts,visibleQuestions());
  let h='<div class="page-head"><span class="page-ic">'+ic("note")+"</span><div><h2>गलतियों की Copy</h2><p>गलत हुए सवाल यहाँ जमा होते हैं — revision में सही करने पर वे अपने-आप clear हो जाएँगे।</p></div></div>";
  if(!items.length)return h+'<div class="empty">'+emptyArt("note")+'<b>अभी कोई गलत सवाल नहीं है</b><span>Mock test देने के बाद गलत हुए सवाल अपने-आप यहाँ आ जाएँगे, फिर आप उनका revision कर सकेंगे।</span><button class="btn btn-accent" style="margin-top:16px" data-act="nav" data-v="exams">Browse Exams</button></div>';
  h+='<button class="btn btn-accent block" data-act="start-wrong" style="margin-bottom:16px">'+ic("play")+' Revise All '+items.length+' Mistakes</button>';
  h+='<div class="list">'+items.map((m,i)=>{
    const r=m.review,q=m.question;
    const bm=mine.bookmarks.includes(q.id);
    const disp=qDisplay(r,currentLang());
    return '<div class="qcard"><div class="row" style="flex-wrap:wrap"><span class="chip red">Mistake #'+(i+1)+"</span>"+
      (m.sectionName?'<span class="chip">'+esc(m.sectionName)+"</span>":"")+
      (r.topic_tag?'<span class="chip chip-accent">'+esc(r.topic_tag)+"</span>":"")+
      '<div class="sp"></div><button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" title="Bookmark">'+ic("bookmark")+"</button>"+
      '<button class="iconbtn light" data-act="report" data-id="'+q.id+'" title="Report question">'+ic("flag")+"</button></div>"+
      '<div class="qtext" style="margin-top:10px">'+esc(disp.question)+"</div>"+
      (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
      disp.options.map((o,oi)=>{
        const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
        return '<div class="opt'+(oi===r.answer?" right":oi===r.picked?" wrong":"")+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
          (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+"</span></div>";
      }).join("")+
      (disp.explanation||disp.secondaryExplanation
        ?'<div class="exp"><b>Explanation:</b> '+esc(disp.explanation||disp.secondaryExplanation)+
          (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+
      "</div>";
  }).join("")+"</div>";
  return h;
}
function settingsHTML(){
  const wrong=wrongQuestions().length;
  const openReps=isAdmin()?(adminData.reports||[]).filter(r=>(r.status||"open")==="open").length:0;
  const acc=mine.attempts.length?Math.round(mine.attempts.reduce((n,a)=>n+(a.accuracy!=null?a.accuracy:(a.score_pct||0)),0)/mine.attempts.length):0;
  const dark=currentTheme()==="dark";
  const lang=currentLang();
  const langShort={bi:"Bilingual",hi:"हिन्दी",en:"English"}[lang]||"Bilingual";
  const row=(icon,label,act,extra,cls)=>'<button class="menu-row '+(cls||"")+'" data-act="'+act+'" '+(extra||"")+'>'+
    '<span class="menu-ic">'+ic(icon)+'</span><span class="menu-label">'+label+'</span>'+ic("chevR")+"</button>";
  return '<div class="profile-head"><div class="profile-id"><div class="avatar avatar-lg">'+esc(prettyName().charAt(0).toUpperCase())+"</div>"+
  '<div class="profile-main"><h2>'+esc(prettyName())+"</h2><p>"+levelLabel()+(isAdmin()?" • Admin":"")+"</p>"+
  '<p class="profile-email">'+esc(me.email)+"</p></div></div>"+
  '<div class="profile-stats"><div><span>'+t("tests")+'</span><b>'+mine.attempts.length+"</b></div>"+
  '<div><span>'+t("accuracy")+'</span><b>'+acc+'%</b></div>'+
  '<div><span>'+t("mistakes")+'</span><b>'+wrong+"</b></div></div></div>"+
  '<div class="menu-card">'+
  (isAdmin()?row("settings",'Admin Panel'+(openReps?' <span class="menu-badge">'+openReps+"</span>":""),"nav",'data-v="admin"'):"")+
  row("list",t("myAttempts"),"nav",'data-v="history"')+
  row("bookmark",t("bookmarks"),"nav",'data-v="bookmarks"')+
  row("note","गलतियों की Copy"+(wrong?' <span class="menu-badge">'+wrong+"</span>":""),"open-mistakes")+
  row("lang",t("language")+' <span class="menu-val">'+esc(langShort)+"</span>","lang-modal")+
  '<div class="menu-row menu-static"><span class="menu-ic">'+ic("moon")+'</span><span class="menu-label">'+t("darkMode")+'</span>'+
  '<button class="switch '+(dark?"on":"")+'" data-act="theme-toggle" role="switch" aria-checked="'+dark+'" aria-label="Dark mode"><i></i></button></div>'+
  (deferredInstall?row("download","Install App","install"):"")+
  row("help",t("help"),"help")+
  row("info",t("about"),"about")+
  row("logout",t("logout"),"logout","","menu-danger")+
  "</div>"+
  '<div class="qcard" style="margin-top:14px"><h3>'+t("account")+'</h3>'+
  '<p class="muted small" style="margin:6px 0 0">'+
  (CLOUD?"Cloud Mode — data syncs across devices with Row Level Security.":"Local Mode — data is stored on this device. Cloud setup will enable sync.")+"</p></div>"+
  (isAdmin()?'<div class="qcard" style="margin-top:14px"><h3>Content Backup</h3>'+
  '<p class="muted small" style="margin:6px 0 0">Export or import all content (Foundation, sections, topics, questions, mock tests) as JSON.</p>'+
  '<div class="row" style="margin-top:14px"><button class="btn btn-ghost" style="flex:1" data-act="export">'+ic("download")+' Export</button>'+
  '<button class="btn btn-ghost" style="flex:1" data-act="import-backup">'+ic("download")+' Import</button></div>'+
  '<input type="file" id="backupFile" accept="application/json" style="display:none"></div>':"")+
  '<div class="qcard" style="margin-top:14px"><h3>'+t("installApp")+'</h3>'+
  '<p class="muted small" style="margin:6px 0 0">Install this app on your phone home screen for one-tap access.</p>'+
  (deferredInstall?'<button class="btn btn-accent block" data-act="install" style="margin-top:14px">'+ic("download")+' Install App</button>'
    :'<p class="small" style="margin-top:10px">In Chrome, tap <b>⋮ menu → Install app</b> (or Add to Home screen).</p>')+"</div>"+
  '<p class="muted small" style="text-align:center;margin-top:22px">'+esc(CFG.APP_NAME||"")+" • v"+esc(CFG.VERSION||"1.0.0")+"</p>";
}

function reviewHTML(review){
  const lang=currentLang();
  return '<div class="list" style="margin-top:12px">'+review.map((r,i)=>{
    const st=r.picked<0?["Skipped","gold"]:r.picked===r.answer?["Correct","green"]:["Wrong","red"];
    const disp=qDisplay(r,lang);
    const bm=r.questionId&&mine.bookmarks.includes(r.questionId);
    const num=r._idx!=null?r._idx+1:i+1;
    return '<div class="qcard"><div class="row" style="flex-wrap:wrap"><span class="chip">Q'+num+'</span><span class="chip '+st[1]+'">'+st[0]+"</span>"+
      (r.time_sec!=null?'<span class="chip">'+ic("clock")+" "+r.time_sec+"s</span>":"")+
      (r.topic_tag?'<span class="chip chip-accent">'+esc(r.topic_tag)+"</span>":"")+
      '<div class="sp"></div>'+
      (r.questionId?'<button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+r.questionId+'" title="Bookmark">'+ic("bookmark")+"</button>"+
        '<button class="iconbtn light" data-act="report" data-id="'+r.questionId+'" title="Report question">'+ic("flag")+"</button>":"")+"</div>"+
      '<div class="qtext" style="margin-top:10px">'+esc(disp.question)+"</div>"+
      (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
      disp.options.map((o,oi)=>{
        const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
        return '<div class="opt'+(oi===r.answer?" right":oi===r.picked?" wrong":"")+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
          (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+"</span></div>";
      }).join("")+
      (disp.explanation||disp.secondaryExplanation
        ?'<div class="exp"><b>Explanation:</b> '+esc(disp.explanation||disp.secondaryExplanation)+
          (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+"</div>";
  }).join("")+"</div>";
}
function resultHTML(a){
  if(!a)return homeHTML();
  const pct=a.score_pct||0;
  const verdict=pct>=80?"Excellent!":pct>=60?"Very Good!":pct>=40?"Good, keep going":"Keep Practicing";
  const sub=pct>=80?"You have successfully completed the test.":pct>=40?"गलतियों की copy से revision करो, score और बढ़ेगा।":"हर test सीख देता है — गलत सवाल फिर से practice करो।";
  // subject-wise bars from real review data (topic tag when present)
  const groups={};
  const indexedRev=(a.review||[]).map((r,_idx)=>({...r,_idx}));
  for(const r of indexedRev){
    const k=r.topic_tag||a.topic_name||"Overall";
    groups[k]=groups[k]||{n:0,c:0};groups[k].n++;if(r.picked===r.answer)groups[k].c++;
  }
  const bars=Object.entries(groups).map(([k,v])=>({k,p:Math.round(v.c/v.n*100)}));
  const filteredRev=indexedRev.filter(r=>{
    if(reviewFilter==="wrong")return r.picked>=0&&r.picked!==r.answer;
    if(reviewFilter==="correct")return r.picked===r.answer;
    if(reviewFilter==="skipped")return r.picked<0;
    return true;
  });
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
    '<span class="chip">'+ic("target")+" "+pct+"% score</span>"+
    (a.neg_mark?'<span class="chip">+'+(a.marks_per_q||1)+" / -"+a.neg_mark+"</span>":"")+"</div></div>"+
    '<div class="qcard perf-card" id="analysisAnchor" style="margin-top:16px"><h3>'+ic("chart")+' Subject-wise Performance</h3>'+
    (bars.length?bars.map((b,i)=>'<div style="margin-top:13px"><div class="row"><span style="flex:1;min-width:0"><b>'+esc(b.k)+'</b></span><b>'+b.p+'%</b></div>'+
      '<div class="progress"><i class="bar-c'+(i%5)+'" style="--w:'+b.p+'%"></i></div></div>').join("")
      :'<p class="muted small" style="margin-top:8px">No review data for this attempt.</p>')+"</div>"+
    '<div class="row" style="margin-top:16px">'+
    '<button class="btn btn-ghost btn-lg" style="flex:1" data-act="nav" data-v="exams">Try Another Test</button>'+
    (a.wrong?'<button class="btn btn-accent btn-lg" style="flex:1" data-act="nav" data-v="mistakes">'+ic("note")+' गलतियों की Copy</button>':"")+"</div>"+
    "<div class='sec-head'><h2>Detailed Solutions</h2></div>"+
    '<div class="chips-row" style="padding:2px 2px 6px">'+
    [["all","All ("+indexedRev.length+")"],["wrong","Wrong ("+a.wrong+")"],["correct","Correct ("+a.correct+")"],["skipped","Skipped ("+a.skipped+")"]].map(([k,lb])=>
      '<button class="filter-chip'+(reviewFilter===k?" on":"")+'" data-act="review-filter" data-f="'+k+'">'+lb+"</button>").join("")+"</div>"+
    (filteredRev.length?reviewHTML(filteredRev):'<div class="empty" style="margin-top:10px"><b>No questions in this filter</b><span>Try another filter above.</span></div>');
}

function attemptHTML(id){
  const a=mine.attempts.find(x=>x.id===id);
  if(!a)return historyHTML();
  return '<button class="back" data-act="nav" data-v="history">'+ic("chevL")+' Analysis</button>'+resultHTML(a);
}

/* ---------------- mock test engine ---------------- */
function startSetup(sectionId,topicId,custom,mockTest){
  let pool,sectionName,topicName,testType="custom",testId=null,instructions="";
  let defCount,defMins,defMpq=1,defNeg=0,lockedConfig=false;
  if(mockTest){
    const s=sectionById(mockTest.section_id);
    pool=testQuestions(mockTest);
    sectionName=s?s.name:"";
    topicName=mockTest.title+(mockTest.pyq_year?" ("+mockTest.pyq_year+")":"");
    testType=mockTest.test_type||"full_mock";
    testId=mockTest.id;
    instructions=mockTest.instructions||"";
    defCount=pool.length;
    defMins=mockTest.duration_mins||30;
    defMpq=Number(mockTest.marks_per_q)||1;
    defNeg=Number(mockTest.neg_mark)||0;
    lockedConfig=true;
  }else if(custom){
    pool=custom.questions;sectionName=custom.sectionName;topicName=custom.topicName;
    testType=custom.testType||"custom";
    defCount=Math.min(25,pool.length);defMins=defCount;
  }else{
    const s=sectionById(sectionId);
    pool=topicId?publishedQuestionsOf(topicId):topicsOf(sectionId).flatMap(t=>publishedQuestionsOf(t.id));
    if(!pool.length&&isAdmin()){
      pool=topicId?questionsOf(topicId):topicsOf(sectionId).flatMap(t=>questionsOf(t.id));
    }
    sectionName=s?s.name:"";topicName=topicId?(topicById(topicId)||{}).name:"Full Mock";
    testType=topicId?"subject":"full_mock";
    defCount=Math.min(25,pool.length);defMins=defCount;
  }
  if(!pool.length)return toast("No published questions available yet.");
  const negPresets=[0,0.25,0.33,0.5,1];
  if(!negPresets.includes(defNeg))negPresets.push(defNeg);
  negPresets.sort((a,b)=>a-b);
  modal("<div class='admit vf'><div class='admit-head'>"+ic("calendar")+" ADMIT CARD</div>"+
    "<div class='admit-row'><span>Exam</span><b>"+esc(sectionName)+"</b></div>"+
    "<div class='admit-row'><span>Test</span><b>"+esc(topicName)+"</b></div>"+
    (TEST_TYPES[testType]?"<div class='admit-row'><span>Type</span><b>"+esc(TEST_TYPES[testType])+"</b></div>":"")+
    "<div class='admit-row'><span>Questions available</span><b>"+pool.length+"</b></div>"+
    (lockedConfig?"<div class='admit-row'><span>Marking scheme</span><b>+"+defMpq+" / -"+defNeg+" • "+defMins+" min</b></div>":"")+
    "</div>"+
    (instructions?"<div class='exp' style='margin:10px 0 6px'><b>Instructions:</b> "+esc(instructions)+"</div>":"")+
    "<label>Mode</label><select id='tsMode'><option value='exam'>Exam Mode — CBT timer, result after submit</option>"+
    "<option value='practice'>Practice Mode — check each question instantly</option></select>"+
    "<label>Number of questions</label><input id='tsCount' type='number' min='1' max='"+pool.length+"' value='"+defCount+"'"+(lockedConfig?" disabled":"")+">"+
    "<label>Time limit (minutes)</label><input id='tsMins' type='number' min='1' max='300' value='"+defMins+"'"+(lockedConfig?" disabled":"")+">"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>Marks / Q</label><input id='tsMpq' type='number' min='0.25' step='0.25' max='20' value='"+defMpq+"'"+(lockedConfig?" disabled":"")+"></div>"+
    "<div style='flex:1'><label>Negative marking</label><select id='tsNeg'"+(lockedConfig?" disabled":"")+">"+
    negPresets.map(v=>"<option value='"+v+"'"+(v===defNeg?" selected":"")+">"+(v===0?"None":"-"+v+" marks")+"</option>").join("")+
    "</select></div></div>"+
    "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
    "<button class='btn btn-accent' id='tsGo' style='flex:1'>"+t("startTest")+"</button></div>");
  if(lockedConfig){
    $("#tsMode").onchange=()=>{
      const dis=$("#tsMode").value==="exam";
      ["#tsCount","#tsMins","#tsMpq","#tsNeg"].forEach(sel=>{const el=$(sel);if(el)el.disabled=dis;});
    };
  }
  $("#tsGo").onclick=async()=>{
    const mode=$("#tsMode").value;
    const count=lockedConfig&&mode==="exam"?defCount:Math.min(pool.length,Math.max(1,parseInt($("#tsCount").value)||defCount));
    const mins=lockedConfig&&mode==="exam"?defMins:Math.min(300,Math.max(1,parseInt($("#tsMins").value)||defMins));
    const neg=lockedConfig&&mode==="exam"?defNeg:(parseFloat($("#tsNeg").value)||0);
    const mpq=lockedConfig&&mode==="exam"?defMpq:(parseFloat($("#tsMpq").value)||1);
    const pickedQs=lockedConfig&&Array.isArray(mockTest.question_ids)&&mockTest.question_ids.length
      ? pool.slice(0,count)
      : shuffle(pool).slice(0,count);
    const btn=$("#tsGo");btn.disabled=true;btn.innerHTML='<span class="spinner"></span> Starting…';
    let attemptId=null,startedAt=Date.now(),endsAt=Date.now()+mins*60000;
    let finalMpq=mpq,finalNeg=neg;
    if(CLOUD){
      try{
        const row=await sb("/rest/v1/rpc/start_attempt",{method:"POST",body:JSON.stringify({
          p_section_name:sectionName,p_topic_name:topicName,
          p_question_ids:pickedQs.map(q=>q.id),p_minutes:mins,
          p_neg_mark:neg,p_marks_per_q:mpq,p_mode:mode,
          p_test_id:testId,p_test_type:testType})});
        attemptId=row&&row.id;
        // Server-authoritative timer: align to server clock delta so client clock skew cannot alter timer
        const serverNow=row&&row.server_now?Date.parse(row.server_now):Date.now();
        const offset=serverNow-Date.now();
        if(row&&row.started_at)startedAt=Date.parse(row.started_at)-offset;
        if(row&&row.ends_at)endsAt=Date.parse(row.ends_at)-offset;
        if(row&&row.marks_per_q!=null)finalMpq=Number(row.marks_per_q);
        if(row&&row.neg_mark!=null)finalNeg=Number(row.neg_mark);
      }catch(e){
        btn.disabled=false;btn.textContent="Start Test";
        return toast("Could not start test: "+e.message);
      }
    }
    closeModal();
    test={attemptId,testId,testType,questions:pickedQs,answers:{},marked:{},visited:{0:true},cur:0,times:{},curSince:Date.now(),
          negMark:finalNeg,mode,marksPerQ:finalMpq,checked:{},
          sectionName,topicName,endsAt,startedAt};
    resumeSnap=null;
    view={name:"test"};await persistTest();renderTest();
  };
}
let persistChain=Promise.resolve();
function persistTest(){
  if(!test||submitting)return persistChain;
  const snap={...test,questions:test.questions.map(q=>({...q}))};
  const attemptId=test.attemptId;
  const ansArr=test.questions.map((_,i)=>test.answers[i]!=null?test.answers[i]:-1);
  const stateObj={marked:test.marked,visited:test.visited,times:test.times,cur:test.cur,checked:test.checked};
  persistChain=persistChain.then(async()=>{
    try{
      await idb.set("inprogress:"+me.email,snap);
      if(CLOUD&&attemptId&&!submitting){
        await sb("/rest/v1/rpc/save_answer",{method:"POST",body:JSON.stringify({
          p_attempt_id:attemptId,p_answers:ansArr,p_state:stateObj})});
      }
    }catch(_){/* autosave is best-effort; timer keeps running */}
  });
  return persistChain;
}
async function clearPersisted(){try{await idb.set("inprogress:"+me.email,null);}catch(_){}}
function bankTime(){if(!test||!test.curSince)return;const now=Date.now();
  test.times[test.cur]=(test.times[test.cur]||0)+Math.round((now-test.curSince)/1000);test.curSince=now;}
function renderTest(){
  if(!test){view={name:"home"};return render();}
  test.visited=test.visited||{};test.visited[test.cur]=true;
  const q=test.questions[test.cur],n=test.questions.length;
  const lang=currentLang();
  const disp=qDisplay(q,lang);
  const answered=Object.keys(test.answers).length;
  const markedCnt=Object.values(test.marked).filter(Boolean).length;
  const notAnsCnt=Object.keys(test.visited).filter(i=>test.answers[i]==null).length;
  const bm=mine.bookmarks.includes(q.id);
  const langTag=lang==="hi"?"हिं":lang==="en"?"EN":"Bi";
  $("#app").innerHTML='<div class="testbar"><div class="testbar-in">'+
    '<div class="testbar-main"><div class="testbar-title">'+esc(test.sectionName)+(test.testType&&TEST_TYPES[test.testType]?" — "+esc(TEST_TYPES[test.testType]):" — Mock Test")+"</div>"+
    '<div class="testbar-sub">'+esc(test.topicName)+" • "+answered+"/"+n+" answered • "+(test.mode==="practice"?"Practice":"Exam")+" Mode</div></div>"+
    '<button class="lang-pill" data-act="cycle-lang" title="Switch question language ('+esc(LANG_LABELS[lang])+')">'+langTag+"</button>"+
    '<div class="timer" id="timer">--:--</div>'+
    '<button class="flag-btn'+(test.marked[test.cur]?" on":"")+'" data-act="mark" title="Mark for review">'+ic("flag")+"<span>Flag</span></button></div>"+
    '<div class="test-progress"><i style="width:'+Math.round(answered/n*100)+'%"></i></div></div>'+
    '<div class="wrap testwrap">'+
    '<div class="qcard"><div class="row" style="flex-wrap:wrap"><span class="chip chip-q">Q. '+(test.cur+1)+" / "+n+"</span>"+
    '<span class="chip">+'+test.marksPerQ+(test.negMark?" / -"+test.negMark:"")+"</span>"+
    (q.topic_tag?'<span class="chip chip-accent">'+esc(q.topic_tag)+"</span>":"")+
    '<div class="sp"></div>'+
    '<button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" title="Bookmark question">'+ic("bookmark")+"</button>"+
    '<button class="iconbtn light" data-act="report" data-id="'+q.id+'" title="Report issue with this question">'+ic("flag")+"</button></div>"+
    '<div class="qtext" style="margin-top:14px">'+esc(disp.question)+"</div>"+
    (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
    disp.options.map((o,oi)=>{
      let cls=test.answers[test.cur]===oi?" sel":"";
      if(test.checked[test.cur])cls=oi===q.answer?" right":(test.answers[test.cur]===oi?" wrong":"");
      const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
      return '<button class="opt'+cls+'" data-act="pick" data-i="'+oi+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
        (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+"</span></button>";}).join("")+
    (test.mode==="practice"&&!test.checked[test.cur]
      ?'<button class="btn btn-accent block" style="margin-top:14px" data-act="check" '+(test.answers[test.cur]==null?"disabled":"")+'>Check Answer</button>':"")+
    (test.checked[test.cur]&&(disp.explanation||disp.secondaryExplanation)
      ?'<div class="exp"><b>Explanation:</b> '+esc(disp.explanation||disp.secondaryExplanation)+
        (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+
    '<div class="mark-row"><button class="mark-check'+(test.marked[test.cur]?" on":"")+'" data-act="mark" aria-pressed="'+!!test.marked[test.cur]+'"><span class="box">'+(test.marked[test.cur]?ic("check"):"")+"</span> Mark for Review</button>"+
    '<button class="btn btn-ghost sm" data-act="clear" '+(test.answers[test.cur]==null||test.checked[test.cur]?"disabled":"")+'>Clear Response</button></div></div>'+
    '<div class="test-actions"><button class="btn btn-ghost" data-act="prev" '+(test.cur===0?"disabled":"")+'>'+ic("chevL")+' Previous</button>'+
    '<button class="btn btn-clear" data-act="clear" '+(test.answers[test.cur]==null||test.checked[test.cur]?"disabled":"")+'>Clear</button>'+
    (test.cur<n-1?'<button class="btn btn-primary" data-act="next">Next '+ic("chevR")+"</button>"
                 :'<button class="btn btn-accent" data-act="submit">'+ic("check")+' Submit</button>')+"</div>"+
    (test.cur<n-1?'<button class="btn btn-accent block" style="margin-top:12px" data-act="submit">'+ic("check")+' Submit Test</button>':"")+
    '<div class="sec-head"><h2>Question Palette</h2><div class="sp"></div><span class="chip">'+answered+" Ans • "+notAnsCnt+" Left • "+markedCnt+' Marked</span></div><div class="palette">'+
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
        body:JSON.stringify({p_question_id:q.id,p_picked:test.answers[test.cur],p_attempt_id:test.attemptId||null})});
      q.answer=r.answer;q.explanation=r.explanation||"";q.explanation_hi=r.explanation_hi||"";
    }catch(e){return toast("Check failed: "+e.message);}
  }
  test.checked[test.cur]=true;persistTest();renderTest();
}
let submitting=false;
async function submitTest(auto){
  if(!test||submitting)return;
  const att=Object.keys(test.answers).length;
  const un=test.questions.length-att;
  const marked=Object.values(test.marked).filter(Boolean).length;
  if(!auto&&!(await confirmBox("Submit test?",
    "Attempted: "+att+"  •  Skipped: "+un+"  •  Marked for review: "+marked+
    ". Once submitted, answers cannot be changed.","Submit")))return;
  submitting=true;clearInterval(timerInt);bankTime();
  const answers=test.questions.map((_,i)=>test.answers[i]!=null?test.answers[i]:-1);
  const timesCopy={...test.times};
  const attemptCloudId=test.attemptId||null;
  const snapMeta={
    id:attemptCloudId||uid(),user_id:CLOUD?me.id:undefined,test_id:test.testId||null,test_type:test.testType||"custom",
    section_name:test.sectionName,topic_name:test.topicName,mode:test.mode,
    neg_mark:test.negMark,marks_per_q:test.marksPerQ,
    time_sec:Math.max(0,Math.round((Date.now()-test.startedAt)/1000)),
    created_at:new Date().toISOString()
  };
  let attempt;
  if(CLOUD&&attemptCloudId){
    try{
      const r2=await sb("/rest/v1/rpc/submit_attempt",{method:"POST",
        body:JSON.stringify({p_attempt_id:attemptCloudId,p_answers:answers,p_times:timesCopy})});
      attempt={...snapMeta,...r2};
    }catch(e){
      submitting=false;
      return toast("Submit failed — please retry: "+e.message);
    }
  }else{
    const r=scoreTest(test.questions,answers,test.negMark,test.marksPerQ);
    r.review.forEach((rv,i)=>rv.time_sec=timesCopy[i]||0);
    attempt={...snapMeta,total:r.total,correct:r.correct,wrong:r.wrong,skipped:r.skipped,
      score_pct:r.scorePct,marks:r.marks,max_marks:r.maxMarks,accuracy:r.accuracy,review:r.review};
  }
  test=null;
  mine.attempts.unshift(attempt);
  if(isAdmin())adminData.allAttempts.unshift(attempt);
  if(!CLOUD)await local.saveMine();
  await clearPersisted();submitting=false;
  reviewFilter="all";
  view={name:"result",attempt};render();
}

/* ---------------- admin panel & modals ---------------- */
const STATUS_META={
  draft:{label:"Draft",cls:"st-draft"},
  review:{label:"In Review",cls:"st-review"},
  approved:{label:"Approved",cls:"st-approved"},
  published:{label:"Published",cls:"st-published"}
};
function statusChip(st){
  const m=STATUS_META[st||"published"]||STATUS_META.published;
  return '<span class="chip '+m.cls+'">'+m.label+"</span>";
}
function adminHTML(){
  if(!isAdmin()){view={name:"home"};return homeHTML();}
  const qBySt={draft:0,review:0,approved:0,published:0};
  for(const q of content.questions){
    const s=q.status||"published";
    if(qBySt[s]!=null)qBySt[s]++;else qBySt.published++;
  }
  const openReports=(adminData.reports||[]).filter(r=>(r.status||"open")==="open");
  const tests=allTests();
  const pubTests=tests.filter(t=>t.status==="published");
  const atts=adminData.allAttempts||[];
  const avgAcc=atts.length?Math.round(atts.reduce((n,a)=>n+(a.accuracy!=null?a.accuracy:(a.score_pct||0)),0)/atts.length):0;
  const tabs=[
    ["overview","Overview"],
    ["workflow","Workflow ("+(qBySt.draft+qBySt.review+qBySt.approved)+")"],
    ["tests","Tests ("+tests.length+")"],
    ["reports","Reports ("+openReports.length+")"],
    ["audit","Audit Log"]
  ];
  let h='<div class="page-head"><span class="page-ic">'+ic("settings")+"</span><div><h2>Admin Panel</h2><p>Content verification workflow, mock test config, reports & real analytics.</p></div></div>";
  h+='<div class="tab-bar">'+tabs.map(([k,lb])=>'<button class="tab-btn'+(adminTab===k?" on":"")+'" data-act="admin-tab" data-tab="'+k+'">'+lb+"</button>").join("")+"</div>";

  if(adminTab==="overview"){
    h+='<div class="prep-grid" style="margin-top:14px">'+
      '<div class="prep-card"><b class="prep-green">'+qBySt.published+'</b><span>Published Qs</span></div>'+
      '<div class="prep-card"><b class="prep-blue">'+(qBySt.draft+qBySt.review+qBySt.approved)+'</b><span>In Workflow</span></div>'+
      '<div class="prep-card"><b class="prep-green2">'+pubTests.length+' <small>/ '+tests.length+'</small></b><span>Published Tests</span></div>'+
      '<div class="prep-card"><b class="prep-red">'+openReports.length+'</b><span>Open Reports</span></div></div>';
    h+='<div class="qcard" style="margin-top:16px"><h3>'+ic("chart")+' Platform Analytics (Real Data)</h3>'+
      '<div class="admin-kv"><div><span>Total Attempts Recorded</span><b>'+atts.length+'</b></div>'+
      '<div><span>Average Attempt Accuracy</span><b>'+(atts.length?avgAcc+"%":"—")+'</b></div>'+
      '<div><span>Exam Categories</span><b>'+categories().length+'</b></div>'+
      '<div><span>Foundation &amp; Exams</span><b>'+topicsOf("foundation").length+' Foundation subjects • '+content.sections.filter(s=>s.kind==="job").length+' Exams</b></div>'+
      '<div><span>Subjects</span><b>'+content.topics.length+'</b></div>'+
      '<div><span>Foundation Questions</span><b>'+sectionQCount("foundation")+'</b></div></div></div>';
    h+='<div class="qcard" style="margin-top:14px"><h3>'+ic("layers")+' Question Workflow Breakdown</h3>'+
      '<div class="wf-bar-row">'+Q_STATUSES.map(s=>'<button class="wf-pill" data-act="admin-jump-wf" data-st="'+s+'">'+statusChip(s)+'<b>'+qBySt[s]+'</b></button>').join("")+'</div></div>';
    h+='<div class="row" style="margin-top:14px;flex-wrap:wrap"><button class="btn btn-primary" style="flex:1" data-act="add-test" data-id="">'+ic("plus")+' Create Mock Test / PYQ</button>'+
      '<button class="btn btn-ghost" style="flex:1" data-act="nav" data-v="exams">'+ic("target")+' Manage Foundation &amp; Exams</button></div>';
  }else if(adminTab==="workflow"){
    const filtered=content.questions.filter(q=>adminStatusFilter==="all"||(q.status||"published")===adminStatusFilter);
    h+='<div class="chips-row" style="padding:12px 2px 6px">'+
      [["all","All ("+content.questions.length+")"],["draft","Draft ("+qBySt.draft+")"],["review","Review ("+qBySt.review+")"],
       ["approved","Approved ("+qBySt.approved+")"],["published","Published ("+qBySt.published+")"]].map(([k,lb])=>
        '<button class="filter-chip'+(adminStatusFilter===k?" on":"")+'" data-act="admin-q-status" data-st="'+k+'">'+lb+"</button>").join("")+"</div>";
    if(qBySt.review>0||qBySt.approved>0){
      h+='<div class="row" style="margin:8px 0 12px;flex-wrap:wrap">'+
        (qBySt.review?'<button class="btn btn-ghost sm" data-act="bulk-workflow" data-from="review" data-to="approved">'+ic("check")+" Approve All In Review ("+qBySt.review+")</button>":"")+
        (qBySt.approved?'<button class="btn btn-accent sm" data-act="bulk-workflow" data-from="approved" data-to="published">'+ic("check")+" Publish All Approved ("+qBySt.approved+")</button>":"")+
        "</div>";
    }
    if(!filtered.length){
      h+='<div class="empty" style="margin-top:10px">'+emptyArt("note")+'<b>No questions in this stage</b><span>Add or bulk-import questions inside Foundation or any exam subject.</span></div>';
    }else{
      h+='<div class="list" style="margin-top:10px">'+filtered.slice(0,100).map(q=>{
        const tp=topicById(q.topic_id),sec=tp?sectionById(tp.section_id):null;
        const st=q.status||"published";
        const nextBtn=st==="draft"?'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="review">Submit Review</button>'
          :st==="review"?'<button class="btn btn-primary sm" data-act="q-workflow" data-id="'+q.id+'" data-to="approved">Approve</button>'
          :st==="approved"?'<button class="btn btn-accent sm" data-act="q-workflow" data-id="'+q.id+'" data-to="published">Publish</button>'
          :'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="draft">Unpublish</button>';
        return '<div class="qcard"><div class="row" style="flex-wrap:wrap">'+statusChip(st)+
          (q.difficulty?'<span class="chip">'+esc(q.difficulty)+"</span>":"")+
          '<span class="muted small">'+esc((sec?sec.name+" • ":"")+(tp?tp.name:""))+'</span><div class="sp"></div>'+
          '<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">Edit</button>'+
          '<button class="btn btn-danger sm" data-act="del-question" data-id="'+q.id+'">Delete</button></div>'+
          '<div class="qtext" style="margin-top:10px">'+esc(q.question.slice(0,220))+(q.question.length>220?"…":"")+"</div>"+
          (q.question_hi?'<div class="qtext-hi">'+esc(q.question_hi.slice(0,180))+"</div>":"")+
          '<div class="row" style="margin-top:12px;flex-wrap:wrap">'+nextBtn+
          (st!=="published"&&st!=="approved"?'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="published">Publish Now</button>':"")+
          (st==="review"||st==="approved"?'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="draft">Return to Draft</button>':"")+
          "</div></div>";
      }).join("")+"</div>";
      if(filtered.length>100)h+='<p class="muted small" style="text-align:center;margin-top:10px">Showing first 100 of '+filtered.length+' questions.</p>';
    }
  }else if(adminTab==="tests"){
    h+='<div class="row" style="margin:14px 0"><button class="btn btn-accent block" data-act="add-test" data-id="">'+ic("plus")+' Create Configured Test / PYQ</button></div>';
    if(!tests.length){
      h+='<div class="empty">'+emptyArt("target")+'<b>No configured mock tests yet</b><span>Create Full-Length Mocks, PYQs, Sectional, or Chapter tests with custom marks and negative marking.</span></div>';
    }else{
      h+='<div class="list">'+tests.map(mt=>{
        const sec=sectionById(mt.section_id),tp=mt.topic_id?topicById(mt.topic_id):null;
        const qCnt=testQuestions(mt).length;
        return '<div class="qcard"><div class="row" style="flex-wrap:wrap">'+
          statusChip(mt.status||"draft")+
          '<span class="chip chip-accent">'+esc(TEST_TYPES[mt.test_type]||mt.test_type)+"</span>"+
          (mt.pyq_year?'<span class="chip">'+mt.pyq_year+"</span>":"")+
          (mt.is_featured?'<span class="chip green">Featured</span>':"")+
          '<div class="sp"></div>'+
          '<button class="btn btn-ghost sm" data-act="edit-test" data-id="'+mt.id+'">Edit</button>'+
          '<button class="btn btn-danger sm" data-act="del-test" data-id="'+mt.id+'">Delete</button></div>'+
          '<b style="display:block;margin-top:10px;font-size:1.05rem">'+esc(mt.title)+"</b>"+
          '<p class="muted small" style="margin-top:4px">'+esc(sec?sec.name:"")+(tp?" • "+esc(tp.name):" • All subjects")+" • "+
          qCnt+" Qs ready • "+mt.duration_mins+" min • +"+mt.marks_per_q+" / -"+mt.neg_mark+"</p>"+
          '<div class="row" style="margin-top:12px;flex-wrap:wrap">'+
          '<button class="btn btn-primary sm" data-act="toggle-test-pub" data-id="'+mt.id+'">'+(mt.status==="published"?"Move to Draft":"Publish Test")+"</button>"+
          (qCnt?'<button class="btn btn-ghost sm" data-act="start-test" data-id="'+mt.id+'">'+ic("play")+" Preview Test</button>":"")+
          "</div></div>";
      }).join("")+"</div>";
    }
  }else if(adminTab==="reports"){
    const reps=adminData.reports||[];
    if(!reps.length){
      h+='<div class="empty" style="margin-top:14px">'+emptyArt("flag")+'<b>No student reports</b><span>When students flag a question issue, it appears here for review.</span></div>';
    }else{
      h+='<div class="list" style="margin-top:14px">'+reps.map((r,idx)=>{
        const q=content.questions.find(x=>x.id===r.question_id);
        const st=r.status||"open";
        const rid=r.id||String(idx);
        const dt=new Date(r.created_at||r.at||Date.now()).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"});
        return '<div class="qcard"><div class="row" style="flex-wrap:wrap">'+
          '<span class="chip '+(st==="open"?"red":st==="resolved"?"green":"gold")+'">'+esc(st.toUpperCase())+"</span>"+
          '<span class="muted small">'+esc(dt)+(r.by?" • "+esc(r.by):"")+'</span></div>'+
          '<p style="margin-top:10px"><b>Issue:</b> '+esc(r.reason)+"</p>"+
          (q?'<p class="muted small" style="margin-top:6px"><b>Question:</b> '+esc(q.question.slice(0,180))+"</p>":'<p class="muted small" style="margin-top:6px">Question no longer exists.</p>')+
          (r.admin_note?'<p class="small" style="margin-top:6px"><b>Admin Note:</b> '+esc(r.admin_note)+"</p>":"")+
          '<div class="row" style="margin-top:12px;flex-wrap:wrap">'+
          (q?'<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">Edit Question</button>':"")+
          (st==="open"?'<button class="btn btn-primary sm" data-act="resolve-report" data-id="'+esc(rid)+'" data-st="resolved">Mark Resolved</button>'+
            '<button class="btn btn-ghost sm" data-act="resolve-report" data-id="'+esc(rid)+'" data-st="dismissed">Dismiss</button>':"")+
          "</div></div>";
      }).join("")+"</div>";
    }
  }else if(adminTab==="audit"){
    const logs=adminData.auditLogs||[];
    if(!logs.length){
      h+='<div class="empty" style="margin-top:14px">'+emptyArt("history")+'<b>No audit logs yet</b><span>Admin actions (creating/editing/publishing questions, tests, resolving reports) are logged here.</span></div>';
    }else{
      h+='<div class="list" style="margin-top:14px">'+logs.slice(0,100).map(l=>{
        const dt=new Date(l.created_at||Date.now()).toLocaleString("en-IN",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"});
        const det=l.details&&typeof l.details==="object"?Object.entries(l.details).map(([k,v])=>k+": "+v).join(" • "):"";
        return '<div class="list-item"><span class="exam-ic sm">'+ic("shield")+'</span><span class="attempt-main"><b>'+esc(l.action)+" — "+esc(l.entity_type)+"</b>"+
          '<span>'+esc(dt)+(l.actor_email?" • "+esc(l.actor_email):"")+(det?" • "+esc(det):"")+"</span></span></div>";
      }).join("")+"</div>";
    }
  }
  return h;
}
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
  const q=existing||{question:"",question_hi:"",options:["","","",""],options_hi:["","","",""],answer:0,explanation:"",explanation_hi:"",topic_tag:"",source:"",difficulty:"medium",status:"draft"};
  const oHi=Array.isArray(q.options_hi)&&q.options_hi.length===4?q.options_hi:["","","",""];
  const curSt=q.status||"published";
  const curDiff=q.difficulty||"medium";
  modal("<h3>"+(existing?"Edit Question":"Add Question")+"</h3>"+
    "<label>Question (Hindi Devanagari or English)</label><textarea id='qText' rows='3'>"+esc(q.question)+"</textarea>"+
    q.options.map((o,i)=>"<label>Option "+"ABCD"[i]+"</label><input id='qOpt"+i+"' value='"+esc(o)+"'>").join("")+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>Correct answer</label><select id='qAns'>"+
    [0,1,2,3].map(i=>"<option value='"+i+"'"+(q.answer===i?" selected":"")+">Option "+"ABCD"[i]+"</option>").join("")+"</select></div>"+
    "<div style='flex:1'><label>Difficulty</label><select id='qDiff'>"+
    Q_DIFFICULTIES.map(d=>"<option value='"+d+"'"+(curDiff===d?" selected":"")+">"+d.charAt(0).toUpperCase()+d.slice(1)+"</option>").join("")+"</select></div></div>"+
    "<label>Verification Workflow Status</label><select id='qStatus'>"+
    Q_STATUSES.map(s=>"<option value='"+s+"'"+(curSt===s?" selected":"")+">"+STATUS_META[s].label+"</option>").join("")+"</select>"+
    "<label>Explanation (optional)</label><textarea id='qExp' rows='2'>"+esc(q.explanation||"")+"</textarea>"+
    "<details class='bi-details'"+(q.question_hi||q.explanation_hi?" open":"")+"><summary>Bilingual Hindi Version (optional — for EN/हिं toggle)</summary>"+
    "<label>Question (Hindi)</label><textarea id='qTextHi' rows='2' placeholder='हिन्दी प्रश्न (optional)'>"+esc(q.question_hi||"")+"</textarea>"+
    oHi.map((o,i)=>"<label>Option "+"ABCD"[i]+" (Hindi)</label><input id='qOptHi"+i+"' value='"+esc(o)+"' placeholder='हिन्दी विकल्प'>").join("")+
    "<label>Explanation (Hindi)</label><textarea id='qExpHi' rows='2' placeholder='हिन्दी व्याख्या (optional)'>"+esc(q.explanation_hi||"")+"</textarea></details>"+
    "<label>Topic tag (for weak-topic analysis)</label><input id='qTag' value='"+esc(q.topic_tag||"")+"' placeholder='e.g. Percentage'>"+
    "<label>Source (page / PYQ year)</label><input id='qSource' value='"+esc(q.source||"")+"' placeholder='e.g. Foundation Maths, Page 42'>"+
    "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
    "<button class='btn btn-accent' id='qSave' style='flex:1'>Save Question</button></div>");
  $("#qSave").onclick=async()=>{
    const optsHiRaw=[0,1,2,3].map(i=>$("#qOptHi"+i).value.trim());
    const hasAllHiOpts=optsHiRaw.every(Boolean);
    if(optsHiRaw.some(Boolean)&&!hasAllHiOpts)return toast("Fill all 4 Hindi options or leave them all blank.");
    const row={
      id:existing?existing.id:uid(),
      topic_id:topicId,
      question:$("#qText").value.trim(),
      question_hi:$("#qTextHi").value.trim(),
      options:[0,1,2,3].map(i=>$("#qOpt"+i).value.trim()),
      options_hi:hasAllHiOpts?optsHiRaw:null,
      answer:parseInt($("#qAns").value),
      explanation:$("#qExp").value.trim(),
      explanation_hi:$("#qExpHi").value.trim(),
      topic_tag:$("#qTag").value.trim(),
      source:$("#qSource").value.trim(),
      difficulty:$("#qDiff").value,
      status:$("#qStatus").value,
      updated_at:new Date().toISOString()
    };
    if(!row.question||row.options.some(o=>!o))return toast("Please fill the question and all 4 options.");
    try{
      if(existing)Object.assign(existing,row);else content.questions.push(row);
      await saveEntity("questions",row);
      logAudit(existing?"update_question":"create_question","question",row.id,{status:row.status,tag:row.topic_tag||""});
      closeModal();render();toast("Question saved ("+STATUS_META[row.status].label+") ✓");
    }catch(e){toast("Save failed: "+e.message);}
  };
}
function importModal(topicId){
  const existingQs=content.questions.filter(q=>q.topic_id===topicId);
  modal("<h3>Bulk Import Questions</h3><p class='muted small'>Paste questions separated by a blank line. Optional tags: <code>Q_HI:</code>, <code>A_HI)..D_HI)</code>, <code>Exp_HI:</code>, <code>Tag:</code>, <code>Source:</code>, <code>Difficulty:</code>, <code>Status:</code>.</p>"+
    "<pre class='small' style='border-radius:10px;padding:12px;overflow:auto'>Question text here?\nA) First option\nB) Second option\nC) Third option\nD) Fourth option\nAns: B\nExplanation: Why B is correct.\nTag: Polity\nSource: Foundation GS</pre>"+
    "<label>Default workflow status for imported questions</label><select id='impStatus'>"+
    Q_STATUSES.map(s=>"<option value='"+s+"'"+(s==="draft"?" selected":"")+">"+STATUS_META[s].label+"</option>").join("")+"</select>"+
    "<label class='chk-row'><input type='checkbox' id='impSkipDup' checked><span>Skip duplicate questions automatically</span></label>"+
    "<label>Paste questions</label><textarea id='impText' rows='9' placeholder='Paste here…'></textarea>"+
    "<div id='impMsg'></div>"+
    "<div class='row' style='margin-top:16px'><button class='btn btn-ghost' id='impCheck' style='flex:1'>Validate &amp; Preview</button>"+
    "<button class='btn btn-accent' id='impGo' style='flex:1'>Import</button></div>"+
    "<button class='btn btn-ghost block sm' data-act='close-modal' style='margin-top:8px'>Cancel</button>");
  const runValidation=()=>{
    const res=parseImport($("#impText").value,existingQs);
    const skipDup=$("#impSkipDup").checked;
    const existSet=new Set(existingQs.map(q=>normalizeText(q.question)));
    const seen=new Set();
    const ready=[];
    let skippedDup=0;
    for(const q of res.questions){
      const k=normalizeText(q.question);
      if(skipDup&&(existSet.has(k)||seen.has(k))){skippedDup++;continue;}
      seen.add(k);ready.push(q);
    }
    let msg="";
    if(!res.questions.length){
      msg="<div class='err'>No valid questions found. "+esc(res.errors[0]||"Check format and try again.")+"</div>";
    }else{
      msg="<div class='okmsg'>Validated: "+ready.length+" ready to import"+
        (skippedDup?" • "+skippedDup+" duplicate(s) skipped":"")+
        (res.errors.length?" • "+res.errors.length+" invalid block(s) skipped":"")+"</div>";
      if(res.errors.length)msg+="<div class='err'><b>Errors:</b><br>"+res.errors.slice(0,5).map(esc).join("<br>")+"</div>";
      if(res.warnings.length)msg+="<div class='warn-box'><b>Warnings:</b><br>"+res.warnings.slice(0,5).map(esc).join("<br>")+"</div>";
      if(res.duplicates.length)msg+="<div class='warn-box'><b>Duplicates detected:</b><br>"+res.duplicates.slice(0,5).map(esc).join("<br>")+"</div>";
      msg+="<div class='imp-preview'><b>Preview (first "+Math.min(3,ready.length)+"):</b>"+
        ready.slice(0,3).map((q,i)=>"<div><b>Q"+(i+1)+":</b> "+esc(q.question.slice(0,90))+" <span class='chip'>Ans: "+"ABCD"[q.answer]+"</span></div>").join("")+"</div>";
    }
    $("#impMsg").innerHTML=msg;
    return {res,ready,skippedDup};
  };
  $("#impCheck").onclick=runValidation;
  $("#impGo").onclick=async()=>{
    const {res,ready,skippedDup}=runValidation();
    if(!ready.length)return toast("No valid non-duplicate questions to import.");
    const defSt=$("#impStatus").value;
    const btn=$("#impGo");btn.disabled=true;btn.textContent="Importing…";
    try{
      const now=new Date().toISOString();
      const rows=ready.map(q=>({id:uid(),topic_id:topicId,...q,status:q.status||defSt,updated_at:now}));
      if(CLOUD)await cloud.upsert("questions",rows);
      content.questions.push(...rows);
      if(!CLOUD)await local.saveContent();
      logAudit("bulk_import","topic",topicId,{imported:rows.length,skippedErrors:res.errors.length,skippedDup,status:defSt});
      closeModal();render();
      toast(rows.length+" question(s) imported ✓"+(res.errors.length+skippedDup?" ("+(res.errors.length+skippedDup)+" skipped)":""));
    }catch(e){btn.disabled=false;btn.textContent="Import";toast("Import failed: "+e.message);}
  };
}
function mockTestModal(defaultSectionId,existing){
  const secs=content.sections.filter(s=>s.kind==="job"||s.kind==="foundation");
  if(!secs.length)return toast("Add an exam first.");
  const mt=existing||{
    section_id:defaultSectionId||secs[0].id,topic_id:"",title:"",test_type:"full_mock",
    pyq_year:"",duration_mins:30,marks_per_q:1,neg_mark:0.25,question_limit:25,
    instructions:"",status:"draft",is_featured:false
  };
  const renderTopicOpts=sid=>{
    const ts=topicsOf(sid);
    return "<option value=''>All subjects / chapters in this exam</option>"+
      ts.map(t=>"<option value='"+t.id+"'"+(mt.topic_id===t.id?" selected":"")+">"+esc(t.name)+" ("+publishedQuestionsOf(t.id).length+" published)</option>").join("");
  };
  modal("<h3>"+(existing?"Edit Mock Test":"Create Mock Test / PYQ")+"</h3>"+
    "<p class='muted small'>Configure per-test duration, marks, and negative marking (no hardcoded exam patterns).</p>"+
    "<label>Exam / Book</label><select id='mtSec'>"+
    secs.map(s=>"<option value='"+s.id+"'"+(mt.section_id===s.id?" selected":"")+">"+esc(s.name)+(s.kind==="foundation"?" (Foundation)":"")+"</option>").join("")+"</select>"+
    "<label>Scope (Subject / Chapter)</label><select id='mtTopic'>"+renderTopicOpts(mt.section_id)+"</select>"+
    "<label>Test Title</label><input id='mtTitle' value='"+esc(mt.title)+"' placeholder='e.g. SSC CGL Mock Test 1 / PYQ 2024'>"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>Test Type</label><select id='mtType'>"+
    Object.entries(TEST_TYPES).map(([k,v])=>"<option value='"+k+"'"+(mt.test_type===k?" selected":"")+">"+v+"</option>").join("")+"</select></div>"+
    "<div style='flex:1'><label>PYQ Year (optional)</label><input id='mtYear' type='number' min='1990' max='2100' value='"+esc(mt.pyq_year||"")+"' placeholder='e.g. 2024'></div></div>"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>Duration (min)</label><input id='mtMins' type='number' min='1' max='300' value='"+(mt.duration_mins||30)+"'></div>"+
    "<div style='flex:1'><label>Max Questions</label><input id='mtLimit' type='number' min='1' max='500' value='"+(mt.question_limit||25)+"'></div></div>"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>Marks / Question</label><input id='mtMpq' type='number' min='0.25' step='0.25' max='20' value='"+(mt.marks_per_q!=null?mt.marks_per_q:1)+"'></div>"+
    "<div style='flex:1'><label>Negative Marking</label><input id='mtNeg' type='number' min='0' step='0.01' max='10' value='"+(mt.neg_mark!=null?mt.neg_mark:0)+"'></div></div>"+
    "<label>Instructions (optional)</label><textarea id='mtInst' rows='2' placeholder='Test-specific rules…'>"+esc(mt.instructions||"")+"</textarea>"+
    "<label>Status</label><select id='mtStatus'><option value='draft'"+(mt.status!=="published"?" selected":"")+">Draft (Admin only)</option>"+
    "<option value='published'"+(mt.status==="published"?" selected":"")+">Published (Visible to students)</option></select>"+
    "<label class='chk-row'><input type='checkbox' id='mtFeat'"+(mt.is_featured?" checked":"")+"><span>Feature on Home banner (only shown when published with real questions)</span></label>"+
    "<div class='row' style='margin-top:20px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>Cancel</button>"+
    "<button class='btn btn-accent' id='mtSave' style='flex:1'>Save Test</button></div>");
  $("#mtSec").onchange=()=>{$("#mtTopic").innerHTML=renderTopicOpts($("#mtSec").value);};
  $("#mtSave").onclick=async()=>{
    const title=$("#mtTitle").value.trim();
    if(!title)return toast("Please enter a test title.");
    const yrRaw=$("#mtYear").value.trim();
    const yr=yrRaw?parseInt(yrRaw):null;
    if(yr!=null&&(yr<1990||yr>2100))return toast("Enter a valid PYQ year (1990–2100).");
    const row={
      id:existing?existing.id:uid(),
      section_id:$("#mtSec").value,
      topic_id:$("#mtTopic").value||null,
      title,
      test_type:$("#mtType").value,
      pyq_year:yr,
      duration_mins:Math.min(300,Math.max(1,parseInt($("#mtMins").value)||30)),
      marks_per_q:Math.min(20,Math.max(0.25,parseFloat($("#mtMpq").value)||1)),
      neg_mark:Math.min(10,Math.max(0,parseFloat($("#mtNeg").value)||0)),
      question_limit:Math.min(500,Math.max(1,parseInt($("#mtLimit").value)||25)),
      question_ids:existing&&Array.isArray(existing.question_ids)?existing.question_ids:[],
      instructions:$("#mtInst").value.trim(),
      status:$("#mtStatus").value,
      is_featured:$("#mtFeat").checked,
      updated_at:new Date().toISOString()
    };
    try{
      if(!Array.isArray(content.tests))content.tests=[];
      if(existing)Object.assign(existing,row);else content.tests.unshift(row);
      await saveEntity("mock_tests",row);
      logAudit(existing?"update_test":"create_test","mock_test",row.id,{title:row.title,type:row.test_type,status:row.status});
      closeModal();render();toast("Mock test saved ✓");
    }catch(e){toast("Save failed: "+e.message);}
  };
}
function languageModal(){
  const cur=currentLang();
  modal("<h3>"+t("language")+"</h3><p class='muted small'>App की भाषा और सवालों की भाषा — दोनों इसी choice से बदलती हैं। Bilingual में headings Hindi और buttons English रहते हैं।</p>"+
    "<div class='list' style='margin-top:14px'>"+
    [["bi","Bilingual (हिन्दी + English)","Hindi headings, English buttons, सवाल दोनों भाषा में"],
     ["hi","हिन्दी (Hindi)","पूरी app और सवाल हिन्दी (Devanagari) में"],
     ["en","English","Whole app and questions in English"]].map(([k,tt,sub])=>
      '<button class="list-item'+(cur===k?" lang-on":"")+'" data-act="set-lang" data-lang="'+k+'">'+
      '<span class="exam-ic sm">'+ic("lang")+'</span><span class="attempt-main"><b>'+tt+"</b><span>"+sub+"</span></span>"+
      (cur===k?'<span class="chip green">Active</span>':ic("chevR"))+"</button>").join("")+
    "</div><button class='btn btn-ghost block' data-act='close-modal' style='margin-top:16px'>Close</button>");
}

/* ---------------- global actions ---------------- */
if(typeof document!=="undefined"){
window.addEventListener("beforeunload",e=>{
  if(test&&!submitting){e.preventDefault();e.returnValue="";}
});
document.addEventListener("keydown",e=>{
  if(!test||view.name!=="test")return;
  if(document.querySelector(".modal-bg"))return;
  const tag=(document.activeElement&&document.activeElement.tagName)||"";
  if(tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT")return;
  const k=e.key.toLowerCase();
  if(["1","2","3","4","a","b","c","d"].includes(k)&&!test.checked[test.cur]){
    const idx={"1":0,"2":1,"3":2,"4":3,"a":0,"b":1,"c":2,"d":3}[k];
    test.answers[test.cur]=idx;persistTest();renderTest();
  }else if(e.key==="ArrowRight"&&test.cur<test.questions.length-1){
    bankTime();test.cur++;persistTest();renderTest();
  }else if(e.key==="ArrowLeft"&&test.cur>0){
    bankTime();test.cur--;persistTest();renderTest();
  }
});
document.addEventListener("click",async e=>{
  const el=e.target.closest("[data-act]");if(!el)return;
  const act=el.dataset.act,id=el.dataset.id;
  try{
    if(act==="modal-bg"&&e.target===el)closeModal();
    else if(act==="close-modal")closeModal();
    else if(act==="theme"){setTheme(el.dataset.t);render();toast(el.dataset.t==="dark"?"Dark mode on":"Light mode on");}
    else if(act==="theme-toggle"){const t=currentTheme()==="dark"?"light":"dark";setTheme(t);render();toast(t==="dark"?"Dark mode on":"Light mode on");}
    else if(act==="lang-modal")languageModal();
    else if(act==="set-lang"){setLang(el.dataset.lang);closeModal();if(view.name==="test")renderTest();else render();toast("Language: "+LANG_LABELS[el.dataset.lang]);}
    else if(act==="cycle-lang"){
      const order=["bi","hi","en"];
      const next=order[(order.indexOf(currentLang())+1)%order.length];
      setLang(next);
      if(view.name==="test")renderTest();else render();
      toast("Language: "+LANG_LABELS[next]);
    }
    else if(act==="review-filter"){reviewFilter=el.dataset.f||"all";render();}
    else if(act==="history-filter"){historyExamFilter=el.dataset.f||"all";render();}
    else if(act==="practice-filter"){practiceTypeFilter=el.dataset.f||"all";render();}
    else if(act==="admin-tab"){adminTab=el.dataset.tab||"overview";render();}
    else if(act==="admin-q-status"){adminStatusFilter=el.dataset.st||"all";render();}
    else if(act==="admin-jump-wf"){adminTab="workflow";adminStatusFilter=el.dataset.st||"all";render();}
    else if(act==="scroll-analysis"){const t=document.getElementById("analysisAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="help"){modal("<h3>Help & Support</h3><p class='muted'>Test शुरू करने के लिए Exams से category चुनिए, फिर exam और subject। Basics के लिए सबसे पहले Foundation section देखिए। गलत सवाल गलतियों की Copy में मिलेंगे।</p><p class='muted' style='margin-top:10px'>"+(CLOUD?"आपका data cloud में sync होता है।":"अभी Local Mode है — data इसी device पर रहता है, इसलिए browser data clear करने से पहले सोचिए।")+"</p><button class='btn btn-accent block' data-act='close-modal' style='margin-top:20px'>OK</button>");}
    else if(act==="about"){modal("<div style='text-align:center'><img src='icon.svg' alt='' style='width:76px;height:76px;border-radius:19px'><h3 style='margin-top:12px'>"+esc(CFG.APP_NAME||"Mock View")+"</h3><p class='muted small'>"+esc(CFG.TAGLINE||"")+"<br>Version "+esc(CFG.VERSION||"")+"</p><p class='muted' style='margin-top:12px'>सफलता का सही लक्ष्य, सही practice के साथ।</p></div><button class='btn btn-accent block' data-act='close-modal' style='margin-top:20px'>Close</button>");}
    else if(act==="nav"){view={name:el.dataset.v};render();}
    else if(act==="logout"){if(await confirmBox("Sign out?","You will need to sign in again to use the app.","Sign Out"))signOut();}
    else if(act==="install"&&deferredInstall){deferredInstall.prompt();await deferredInstall.userChoice;deferredInstall=null;render();}
    else if(act==="scroll-jobs"){const t=document.getElementById("jobsAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="scroll-foundation"){const t=document.getElementById("foundationAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="subject-tile"){
      const name=el.dataset.name;
      const ts=content.topics.filter(t=>t.name===name);
      modal("<h3>"+esc(name)+"</h3><p class='muted small'>Choose an exam to practice "+esc(name)+".</p><div class='list' style='margin-top:14px'>"+
        ts.map(t=>{const sec=sectionById(t.section_id);const n=questionsOf(t.id).length;
          const meta=sec?sectionMeta(sec):{icon:"book",cls:"ex-book"};
          return '<button class="list-item" data-act="open-topic" data-id="'+t.id+'"><span class="exam-ic sm '+meta.cls+'">'+ic(meta.icon)+'</span><span class="attempt-main"><b>'+esc(sec?sec.name:"")+"</b><span>"+n+" questions</span></span>"+ic("chevR")+"</button>";}).join("")+"</div>");
    }
    else if(act==="open-category"){view={name:"category",id};render();}
    else if(act==="open-section"){view={name:"section",id};render();}
    else if(act==="open-topic"){closeModal();view={name:"topic",id};render();}
    else if(act==="open-attempt"){reviewFilter="all";view={name:"attempt",id};render();}
    else if(act==="start-setup")startSetup(id,el.dataset.topic||null);
    else if(act==="start-test"){
      const mt=allTests().find(x=>x.id===id);
      if(mt)startSetup(mt.section_id,mt.topic_id||null,null,mt);
    }
    else if(act==="start-bookmarks")startSetup(null,null,{questions:visibleQuestions().filter(q=>mine.bookmarks.includes(q.id)),sectionName:"Revision",topicName:"Bookmarks",testType:"topic"});
    else if(act==="open-mistakes"){view={name:"mistakes"};render();}
    else if(act==="start-wrong"){const wq=wrongQuestions();
      if(wq.length)startSetup(null,null,{questions:wq,sectionName:"Revision",topicName:"गलतियों की Copy",testType:"topic"});
      else{view={name:"mistakes"};render();}}
    else if(act==="pick"){if(test.checked[test.cur])return;test.answers[test.cur]=parseInt(el.dataset.i);persistTest();renderTest();}
    else if(act==="next"){bankTime();test.cur++;persistTest();renderTest();}
    else if(act==="prev"){bankTime();test.cur--;persistTest();renderTest();}
    else if(act==="jump"){bankTime();test.cur=parseInt(el.dataset.i);persistTest();renderTest();}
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
      if(view.name==="test")renderTest();else render();
      toast(i>=0?"Bookmark removed":"Bookmarked");
    }
    else if(act==="report"){
      const reason=await nameModal("Report Question","What is wrong with this question? (wrong answer, typo, unclear, etc.)");
      if(!reason)return;
      const rep={id:uid(),question_id:id,reason,status:"open",admin_note:"",by:me.email,created_at:new Date().toISOString()};
      if(CLOUD)await sb("/rest/v1/question_reports",{method:"POST",headers:{Prefer:"return=minimal"},
        body:JSON.stringify({question_id:id,reason})});
      else{const reps=(await idb.get("reports"))||[];reps.unshift(rep);await idb.set("reports",reps);if(isAdmin())adminData.reports=reps;}
      toast("Report sent. Thank you ✓");
    }
    /* ---- admin content & workflow actions ---- */
    else if(act==="q-workflow"&&isAdmin()){
      const q=content.questions.find(x=>x.id===id);if(!q)return;
      const to=el.dataset.to;const from=q.status||"published";
      q.status=to;q.updated_at=new Date().toISOString();
      if(CLOUD)await cloud.patch("questions",q.id,{status:to,updated_at:q.updated_at});
      else await local.saveContent();
      logAudit("status_change","question",q.id,{from,to});
      render();toast("Moved to "+STATUS_META[to].label+" ✓");
    }
    else if(act==="bulk-workflow"&&isAdmin()){
      const from=el.dataset.from,to=el.dataset.to;
      const targets=content.questions.filter(q=>(q.status||"published")===from);
      if(!targets.length)return;
      if(!(await confirmBox("Bulk status update?","Move "+targets.length+" question(s) from "+STATUS_META[from].label+" to "+STATUS_META[to].label+"?","Confirm")))return;
      const now=new Date().toISOString();
      targets.forEach(q=>{q.status=to;q.updated_at=now;});
      if(CLOUD)await sb("/rest/v1/questions?status=eq."+encodeURIComponent(from),{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:to,updated_at:now})});
      else await local.saveContent();
      logAudit("bulk_status_change","question","bulk",{from,to,count:targets.length});
      render();toast(targets.length+" question(s) moved to "+STATUS_META[to].label+" ✓");
    }
    else if(act==="resolve-report"&&isAdmin()){
      const st=el.dataset.st||"resolved";
      const note=await nameModal(st==="resolved"?"Resolve Report":"Dismiss Report","Admin note (optional, e.g. Fixed answer key)")||"";
      const reps=adminData.reports||[];
      const rep=reps.find((r,i)=>String(r.id||i)===String(id));
      if(!rep)return;
      rep.status=st;rep.admin_note=note;rep.resolved_at=new Date().toISOString();
      if(CLOUD&&rep.id)await cloud.patch("question_reports",rep.id,{status:st,admin_note:note,resolved_at:rep.resolved_at,resolved_by:me.id});
      else await idb.set("reports",reps);
      logAudit("resolve_report","question_report",rep.id||id,{status:st,note});
      render();toast("Report marked "+st+" ✓");
    }
    else if(act==="add-test"&&isAdmin())mockTestModal(id||null,null);
    else if(act==="edit-test"&&isAdmin()){
      const mt=allTests().find(x=>x.id===id);if(mt)mockTestModal(mt.section_id,mt);
    }
    else if(act==="toggle-test-pub"&&isAdmin()){
      const mt=allTests().find(x=>x.id===id);if(!mt)return;
      mt.status=mt.status==="published"?"draft":"published";mt.updated_at=new Date().toISOString();
      if(CLOUD)await cloud.patch("mock_tests",mt.id,{status:mt.status,updated_at:mt.updated_at});
      else await local.saveContent();
      logAudit("toggle_test_status","mock_test",mt.id,{title:mt.title,status:mt.status});
      render();toast("Test is now "+mt.status);
    }
    else if(act==="del-test"&&isAdmin()){
      const mt=allTests().find(x=>x.id===id);
      if(await confirmBox("Delete test?","Delete "+(mt?mt.title:"this test")+"? Past student attempts will remain intact.","Delete")){
        content.tests=allTests().filter(x=>x.id!==id);
        await deleteEntity("mock_tests",id);
        logAudit("delete_test","mock_test",id,{title:mt?mt.title:""});
        render();toast("Test deleted");
      }
    }
    else if(act==="add-job"){
      const name=await nameModal("Add Exam","Exam name (e.g. SSC GD)");if(!name)return;
      const s={id:uid(),kind:"job",name,publication_id:null,parent_id:el.dataset.parent||null};
      content.sections.push(s);
      await saveEntity("sections",s);logAudit("create_exam","section",s.id,{name});render();toast("Exam added ✓");
    }
    else if(act==="add-category"){
      const name=await nameModal("Add Category","Category name");if(!name)return;
      const s={id:uid(),kind:"category",name,publication_id:null,parent_id:null};
      content.sections.push(s);
      await saveEntity("sections",s);logAudit("create_category","section",s.id,{name});render();toast("Category added ✓");
    }
    else if(act==="add-topic"){
      const s=sectionById(id);
      const name=await nameModal("Add Subject","Subject name");if(!name)return;
      const t={id:uid(),section_id:id,name};content.topics.push(t);
      await saveEntity("topics",t);logAudit("create_topic","topic",t.id,{name,section:s?s.name:""});render();toast("Added ✓");
    }
    else if(act==="add-question")questionModal(id,null);
    else if(act==="edit-question"){
      const q=content.questions.find(x=>x.id===id);if(q)questionModal(q.topic_id,q);
    }
    else if(act==="import")importModal(id);
    else if(act==="del-question"){
      if(await confirmBox("Delete question?","This question will be permanently removed.","Delete")){
        content.questions=content.questions.filter(q=>q.id!==id);
        await deleteEntity("questions",id);logAudit("delete_question","question",id,{});render();toast("Question deleted");
      }
    }
    else if(act==="del-topic"){
      const t=topicById(id);
      if(await confirmBox("Delete "+(t?t.name:"")+"?","All its questions will also be deleted.","Delete")){
        content.questions=content.questions.filter(q=>q.topic_id!==id);
        content.topics=content.topics.filter(x=>x.id!==id);
        await deleteEntity("topics",id);logAudit("delete_topic","topic",id,{name:t?t.name:""});render();toast("Deleted");
      }
    }
    else if(act==="del-section"){
      const s=sectionById(id);
      if(await confirmBox("Delete "+(s?s.name:"")+"?","All its subjects and questions will also be deleted.","Delete")){
        const tids=topicsOf(id).map(t=>t.id);
        content.questions=content.questions.filter(q=>!tids.includes(q.topic_id));
        content.topics=content.topics.filter(t=>t.section_id!==id);
        content.tests=allTests().filter(mt=>mt.section_id!==id);
        content.sections=content.sections.filter(x=>x.id!==id);
        await deleteEntity("sections",id);logAudit("delete_section","section",id,{name:s?s.name:""});view={name:"home"};render();toast("Deleted");
      }
    }
    else if(act==="export"){
      const blob=new Blob([JSON.stringify(content,null,2)],{type:"application/json"});
      const a=document.createElement("a");a.href=URL.createObjectURL(blob);
      a.download="mock-test-content-backup.json";a.click();URL.revokeObjectURL(a.href);
      logAudit("export_backup","content","all",{questions:content.questions.length,tests:allTests().length});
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
    for(const mt of visibleTests())if(mt.title.toLowerCase().includes(v)){
      const sec=sectionById(mt.section_id);
      hits.push({label:mt.title,sub:(sec?sec.name+" • ":"")+(TEST_TYPES[mt.test_type]||"Test"),act:"start-test",id:mt.id,icon:ic("play")});
    }
    for(const sec of content.sections)if(sec.kind!=="book"&&sec.name.toLowerCase().includes(v))
      hits.push(sec.kind==="category"
        ?{rank:2,label:sec.name,sub:examsOf(sec.id).length+" exam types",act:"open-category",id:sec.id,icon:ic(catMeta(sec.name).icon)}
        :{rank:sec.kind==="foundation"?0:2,label:sec.name,sub:sec.kind==="foundation"?"Foundation • basics सबसे पहले":(sectionById(sec.parent_id)?sectionById(sec.parent_id).name:"Exam"),act:"open-section",id:sec.id,icon:ic(sectionMeta(sec).icon)});
    for(const t of content.topics)if(t.name.toLowerCase().includes(v)){const sec=sectionById(t.section_id);
      hits.push({label:t.name,sub:sec?sec.name:"",act:"open-topic",id:t.id,icon:ic((SUBJECT_META[t.name]||{}).icon||"book")});}
    const seenHit=new Set();const uniq=hits.filter(h=>{const k=h.act+"|"+h.label.toLowerCase()+"|"+h.sub.toLowerCase();
      if(seenHit.has(k))return false;seenHit.add(k);return true;}).sort((a,b)=>(a.rank||1)-(b.rank||1));
    box.innerHTML='<div class="search-results"><div class="sec-head" style="margin:14px 0 4px"><h2>Search Results</h2></div>'+(uniq.length?uniq.slice(0,8).map(h=>
      '<button class="list-item" data-act="'+h.act+'" data-id="'+h.id+'"><span class="exam-ic sm">'+h.icon+'</span><span class="attempt-main"><b>'+esc(h.label)+"</b><span>"+esc(h.sub)+"</span></span>"+ic("chevR")+"</button>").join("")
      :'<div class="empty" style="padding:18px"><b>कोई result नहीं मिला</b><span>Foundation, SSC, Railway या Maths लिखकर देखिए।</span></div>')+"</div>";
    return;
  }
  if(e.target.id==="examSearch"){
    const v=e.target.value.trim().toLowerCase();const box=document.getElementById("examSearchResults");
    if(!box)return;
    const body=document.getElementById("examsBody");if(body)body.style.display=v?"none":"";
    if(!v){box.innerHTML="";return;}
    const hits=[];
    const fnd=foundationSection();
    if(fnd&&("foundation".includes(v)||fnd.name.toLowerCase().includes(v)))
      hits.push({label:"Foundation",sub:"Basics सबसे पहले • "+topicsOf(fnd.id).length+" subjects",act:"open-section",id:fnd.id,icon:ic("layers")});
    for(const c of categories())if(c.name.toLowerCase().includes(v))
      hits.push({label:c.name,sub:examsOf(c.id).length+" exam types",act:"open-category",id:c.id,icon:ic(catMeta(c.name).icon)});
    for(const ex of content.sections.filter(x=>x.kind==="job"))if(ex.name.toLowerCase().includes(v)){
      const cat=sectionById(ex.parent_id);
      hits.push({label:ex.name,sub:cat?cat.name:"Exam",act:"open-section",id:ex.id,icon:ic(sectionMeta(ex).icon)});}
    const seenHit=new Set();const uniq=hits.filter(h=>{const k=h.act+"|"+h.label.toLowerCase()+"|"+h.sub.toLowerCase();
      if(seenHit.has(k))return false;seenHit.add(k);return true;});
    box.innerHTML='<div class="search-results" style="margin-bottom:16px"><div class="sec-head" style="margin:4px 0"><h2>Search Results</h2></div>'+(uniq.length?uniq.slice(0,10).map(h=>
      '<button class="list-item" data-act="'+h.act+'" data-id="'+h.id+'"><span class="exam-ic sm">'+h.icon+'</span><span class="attempt-main"><b>'+esc(h.label)+"</b><span>"+esc(h.sub)+"</span></span>"+ic("chevR")+"</button>").join("")
      :'<div class="empty" style="padding:18px"><b>कोई result नहीं मिला</b><span>Foundation, SSC, Banking, NDA या BPSC लिखकर देखिए।</span></div>')+"</div>";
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
    content={publications:data.publications,sections:data.sections,topics:data.topics,questions:data.questions,tests:data.tests||[]};
    if(CLOUD){
      for(const t of ["mock_tests","questions","topics","sections","publications"])
        await sb("/rest/v1/"+t+"?id=not.is.null",{method:"DELETE",headers:{Prefer:"return=minimal"}}).catch(()=>{});
      for(const t of ["publications","sections","topics","questions","mock_tests"]){
        const key=t==="mock_tests"?"tests":t;
        if(content[key]&&content[key].length)await cloud.upsert(t,content[key]);
      }
    }else await local.saveContent();
    logAudit("import_backup","content","all",{questions:content.questions.length,tests:allTests().length});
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
      const localSnap=(await idb.get("inprogress:"+me.email))||null;
      if(localSnap&&localSnap.endsAt>Date.now())resumeSnap=localSnap;
      else if(resumeSnap&&resumeSnap.endsAt<=Date.now())resumeSnap=null;
      render();}else renderAuth();
  }catch(e){renderAuth("Could not load data: "+e.message);}
}
if(typeof document!=="undefined")init();
