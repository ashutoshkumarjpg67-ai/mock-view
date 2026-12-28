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
  if(typeof currentLang==="function"&&currentLang()==="en"){
    const dn=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][d.getUTCDay()];
    const mn=["January","February","March","April","May","June","July","August","September","October","November","December"][d.getUTCMonth()];
    return dn+", "+d.getUTCDate()+" "+mn;
  }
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
function testTypeLabel(k){const map={full_mock:L("पूरा मॉक","Full Mock","Full Mock"),pyq:L("पिछला प्रश्नपत्र","PYQ","PYQ"),sectional:L("भाग अनुसार","Sectional","Sectional"),subject:L("विषय अनुसार","Subject","Subject"),chapter:L("अध्याय अनुसार","Chapter","Chapter"),topic:L("विषय-बिंदु अनुसार","Topic","Topic"),custom:L("अपना परीक्षण","Custom","Custom")};return map[k]||TEST_TYPES[k]||L("परीक्षण","Test","Test");}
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
  const mpq=marksPerQ||1;
  const marks=Math.round((correct*mpq-wrong*(negMark||0))*100)/100;
  const maxMarks=Math.round(total*mpq*100)/100;
  return {total,correct,wrong,skipped,marks,maxMarks,negMark:negMark||0,marksPerQ:mpq,
    accuracy:attempted?Math.round(correct/attempted*100):0,
    scorePct:maxMarks>0?Math.max(0,Math.min(100,Math.round(marks/maxMarks*100))):0,review};
}
/* Attempt statistics — always derived from the review rows when present,
   so a stale correct/wrong field can never undercount answered questions.
   Accuracy is weighted by questions answered, never a simple average of
   per-test percentages (a 2-question test must not outweigh a 100-question
   one). */
function attemptCounts(a){
  const rev=Array.isArray(a&&a.review)?a.review:[];
  if(rev.length){
    let correct=0,answered=0;
    for(const r of rev){
      if(r&&r.picked!=null&&r.picked>=0){answered++;if(r.picked===r.answer)correct++;}
    }
    return {correct,wrong:answered-correct,answered,skipped:Math.max(0,rev.length-answered),total:rev.length};
  }
  const correct=a&&a.correct||0,wrong=a&&a.wrong||0;
  const total=(a&&a.total)||(correct+wrong+((a&&a.skipped)||0));
  const answered=correct+wrong;
  return {correct,wrong,answered,skipped:Math.max(0,total-answered),total};
}
function attemptAccuracy(a){
  const c=attemptCounts(a);
  return c.answered?Math.round(c.correct/c.answered*100):0;
}
function attemptScore(a){
  const c=attemptCounts(a);
  const mpq=Number(a&&a.marks_per_q)||1;
  const neg=Number(a&&a.neg_mark)||0;
  const maxMarks=(a&&a.max_marks!=null&&Number(a.max_marks)>0)
    ? Math.round(Number(a.max_marks)*100)/100
    : Math.round(c.total*mpq*100)/100;
  const marks=(a&&a.marks!=null&&Number.isFinite(Number(a.marks)))
    ? Math.round(Number(a.marks)*100)/100
    : Math.round((c.correct*mpq-c.wrong*neg)*100)/100;
  const pct=maxMarks>0?Math.max(0,Math.min(100,Math.round(marks/maxMarks*100))):0;
  return {marks,maxMarks,pct,correct:c.correct,wrong:c.wrong,skipped:c.skipped,answered:c.answered,total:c.total};
}
function weightedAccuracy(attempts){
  let correct=0,answered=0;
  for(const a of attempts||[]){const c=attemptCounts(a);correct+=c.correct;answered+=c.answered;}
  return answered?Math.round(correct/answered*100):0;
}
function questionsSolved(attempts){
  return (attempts||[]).reduce((n,a)=>n+attemptCounts(a).answered,0);
}
/* Score percent weighted by canonical marks / maxMarks across attempts. */
function weightedScorePct(attempts){
  let marks=0,maxMarks=0;
  for(const a of attempts||[]){const s=attemptScore(a);marks+=s.marks;maxMarks+=s.maxMarks;}
  return maxMarks>0?Math.max(0,Math.min(100,Math.round(marks/maxMarks*100))):0;
}
/* Subject performance, one row per chapter/subject. The same chapter can
   arrive under different names — mock-test title ("History 02 — सिंधु घाटी
   सभ्यता (Indus Valley Civilization)"), question topic tag ("History 02 —
   आद्य-ऐतिहासिक काल / सिंधु घाटी"), or a generic topic attempt whose review
   rows carry chapter tags — so rows are canonicalised by chapter and
   aggregated with question-weighted scores, never duplicated. */
function chapterKeyOf(name){
  const m=String(name||"").match(/history\s*0*(\d+)/i);
  return m?"history-"+Number(m[1]):null;
}
function subjectPerformance(attempts){
  const rows=new Map();
  const add=(key,label,correct,total)=>{
    if(!total)return;
    const r=rows.get(key)||{k:label,n:0,correct:0,total:0};
    if(label.length<r.k.length)r.k=label;
    r.n++;r.correct+=correct;r.total+=total;rows.set(key,r);
  };
  for(const a of attempts||[]){
    const sec=String(a.section_name||"").trim();
    const rev=Array.isArray(a.review)?a.review:[];
    const byChapter=new Map();
    for(const r of rev){
      const ck=chapterKeyOf(r&&r.topic_tag);
      if(!ck)continue;
      const g=byChapter.get(ck)||{label:String(r.topic_tag).trim(),correct:0,total:0};
      g.total++;if(r.picked===r.answer)g.correct++;
      byChapter.set(ck,g);
    }
    if(byChapter.size){
      for(const [ck,g] of byChapter)
        add(normalizeText(sec)+"|"+ck,(sec?sec+" • ":"")+g.label,g.correct,g.total);
      continue;
    }
    const topic=String(a.topic_name||"").trim();
    const ck=chapterKeyOf(topic);
    const label=(sec?sec+" • ":"")+topic.replace(/\s*\([^)]*\)\s*$/,"");
    const c=attemptCounts(a);
    add(normalizeText(sec)+"|"+(ck||normalizeText(topic)),label,c.correct,c.total);
  }
  return [...rows.values()]
    .map(r=>({k:r.k,n:r.n,p:r.total?Math.round(r.correct/r.total*100):0}))
    .sort((x,y)=>x.p-y.p);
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
function validateAdmitConfig(opts){
  const maxCount=Math.max(1,parseInt(opts&&opts.maxCount)||1);
  const rawCount=opts&&opts.count;
  const rawMins=opts&&opts.mins;
  const rawMpq=opts&&opts.mpq;
  const rawNeg=opts&&opts.neg;
  const count=Number(rawCount);
  const mins=Number(rawMins);
  const mpq=Number(rawMpq);
  const neg=rawNeg===""||rawNeg==null?0:Number(rawNeg);
  if(rawCount===""||rawCount==null||!Number.isInteger(count)||count<1||count>maxCount){
    return {ok:false,field:"#tsCount",error:L("सवालों की संख्या 1 से "+maxCount+" के बीच होनी चाहिए।","Number of questions must be a whole number between 1 and "+maxCount+".","Questions की संख्या 1 से "+maxCount+" के बीच होनी चाहिए।")};
  }
  if(rawMins===""||rawMins==null||!Number.isInteger(mins)||mins<1||mins>300){
    return {ok:false,field:"#tsMins",error:L("समय-सीमा 1 से 300 मिनट के बीच होनी चाहिए।","Time limit must be a whole number between 1 and 300 minutes.","Time limit 1 से 300 minutes के बीच होनी चाहिए।")};
  }
  if(rawMpq===""||rawMpq==null||!Number.isFinite(mpq)||mpq<0.25||mpq>20){
    return {ok:false,field:"#tsMpq",error:L("अंक प्रति सवाल 0.25 से 20 के बीच होना चाहिए।","Marks per question must be between 0.25 and 20.","Marks per question 0.25 से 20 के बीच होना चाहिए।")};
  }
  if(!Number.isFinite(neg)||neg<0||neg>10){
    return {ok:false,field:"#tsNeg",error:L("ऋणात्मक अंक 0 से 10 के बीच होना चाहिए।","Negative marking must be between 0 and 10.","Negative marking 0 से 10 के बीच होना चाहिए।")};
  }
  if(neg>mpq){
    return {ok:false,field:"#tsNeg",error:L("ऋणात्मक अंक ("+neg+") प्रति सवाल अंक ("+mpq+") से ज़्यादा नहीं हो सकते।","Negative marking (-"+neg+") cannot exceed marks per question (+"+mpq+").","Negative marking (-"+neg+") प्रति सवाल marks (+"+mpq+") से ज़्यादा नहीं हो सकती।")};
  }
  return {ok:true,count,mins,mpq:Math.round(mpq*100)/100,neg:Math.round(neg*100)/100};
}
function activeElapsedSec(t){
  if(!t)return 0;
  if(typeof t.activeMs==="number"&&Number.isFinite(t.activeMs)&&t.activeMs>=0){
    return Math.max(0,Math.round(t.activeMs/1000));
  }
  const sumTimes=Object.values(t.times||{}).reduce((s,v)=>s+(Number(v)||0),0);
  if(sumTimes>0)return Math.round(sumTimes);
  if(t.startedAt)return Math.max(0,Math.round((Date.now()-t.startedAt)/1000));
  return 0;
}
function validateReportReason(raw){
  const reason=String(raw||"").replace(/\s+/g," ").trim();
  if(reason.length<5){
    return {ok:false,error:L("कृपया कम से कम 5 अक्षरों में समस्या लिखिए।","Please describe the issue in at least 5 characters.","कृपया कम से कम 5 अक्षरों में समस्या लिखिए।")};
  }
  if(reason.length>500){
    return {ok:false,error:L("शिकायत 500 अक्षरों से कम होनी चाहिए।","Report description must be 500 characters or less.","Report 500 characters से कम होनी चाहिए।")};
  }
  return {ok:true,reason};
}
function hasOpenDuplicateReport(reports,questionId,userEmail){
  if(!questionId)return false;
  const em=String(userEmail||"").trim().toLowerCase();
  return (reports||[]).some(r=>r&&r.question_id===questionId&&(r.status||"open")==="open"&&(!em||String(r.by||"").trim().toLowerCase()===em));
}
const SEARCH_ALIASES=[
  ["history","इतिहास","itihas","itihaas"],
  ["ancient","प्राचीन","prachin"],
  ["medieval","मध्यकालीन","madhyakalin"],
  ["modern","आधुनिक","adhunik"],
  ["world","विश्व","vishwa"],
  ["foundation","नींव","neev","basic","basics"],
  ["maths","math","mathematics","गणित","ganit"],
  ["reasoning","तर्कशक्ति","रीजनिंग","tarkshakti"],
  ["english","अंग्रेज़ी","अंग्रेजी","angrezi","angreji"],
  ["general studies","gk","gs","सामान्य अध्ययन","सामान्य ज्ञान","samanya gyan"],
  ["hindi","हिन्दी","हिंदी"],
  ["railway","रेलवे","rail","ntpc","group d"],
  ["banking","bank","बैंकिंग","बैंक","ibps","sbi"],
  ["defence","defense","रक्षा","nda","cds","afcat"],
  ["police","पुलिस","daroga","si","constable"],
  ["teaching","शिक्षण","शिक्षक","ctet","tet"],
  ["indus","सिंधु","हड़प्पा","harappa","sindhu"],
  ["vedic","वैदिक","vaidik"],
  ["maurya","mauryan","मौर्य"],
  ["gupta","गुप्त"],
  ["mughal","मुगल","मुग़ल"],
  ["gandhi","गांधी","गाँधी"],
  ["buddha","buddhism","बौद्ध","बौध"],
  ["jain","jainism","जैन"],
  ["sultanate","दिल्ली सल्तनत","सल्तनत"],
  ["maratha","मराठा"],
  ["revolt","1857","क्रांति"]
];
function expandSearchTerms(query){
  const norm=normalizeText(query);
  if(!norm)return [];
  const terms=new Set([norm]);
  for(const group of SEARCH_ALIASES){
    const normGroup=group.map(normalizeText);
    const phraseHit=a=>a===norm||norm.startsWith(a+" ")||norm.endsWith(" "+a)||norm.includes(" "+a+" ");
    if(normGroup.some(phraseHit)){
      for(const a of normGroup)terms.add(a);
    }
  }
  return [...terms];
}
function matchesSearch(haystack,query){
  const normQ=normalizeText(query);
  if(!normQ)return true;
  const normH=normalizeText(haystack);
  if(normH.includes(normQ))return true;
  const terms=expandSearchTerms(normQ);
  return terms.some(t=>t&&normH.includes(t));
}
if(typeof module!=="undefined"&&module.exports){module.exports={parseImport,scoreTest,computeMistakes,qDisplay,isPublishedQ,esc,fmtTime,normalizeText,attemptCounts,attemptAccuracy,attemptScore,weightedAccuracy,questionsSolved,weightedScorePct,subjectPerformance,attemptWrongQuestions,testDisplayTitle,attemptMatchesTest,sortChapterOrder,qty,validateAdmitConfig,activeElapsedSec,validateReportReason,hasOpenDuplicateReport,expandSearchTerms,matchesSearch};}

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
let test=null, timerInt=null, deferredInstall=null, resumeSnap=null, topicQShown=50;
let reviewFilter="all", adminTab="overview", adminStatusFilter="all", historyExamFilter="all", practiceTypeFilter="all", practiceSearch="", practiceSort="chapter", practiceAttemptFilter="all", practiceEraFilter="all", sectionEraFilter="all", sectionSearch="", topicChapterFilter="all", topicSearch="", adminSearch="", adminPage=1, paletteOpen=false;
let revealedQs=new Set(), myOpenReports=new Set(), homeSearchAll=false, examSearchAll=false;
const isAdmin=()=>!!me&&me.email.toLowerCase()===ADMIN_EMAIL;
const $=s=>document.querySelector(s);
const sectionById=id=>content.sections.find(s=>s.id===id);
const topicById=id=>content.topics.find(t=>t.id===id);
const topicsOf=sid=>content.topics.filter(t=>t.section_id===sid);
const visibleQuestions=()=>isAdmin()?content.questions:content.questions.filter(isPublishedQ);
const visibleBookmarkedQuestions=()=>visibleQuestions().filter(q=>mine.bookmarks.includes(q.id));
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

let testLangOverride=null; /* per-attempt language; never overwrites app preference */
let navContext="home";
function appLang(){
  try{const l=localStorage.getItem("mv-lang");if(l==="hi"||l==="en"||l==="bi")return l;}catch(_){}
  return "bi";
}
function currentLang(){return testLangOverride||appLang();}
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
 prep:["आपकी तैयारी","Your Preparation","आपकी तैयारी"],recommended:["सुझाए गए परीक्षण","Recommended Tests","सुझाए गए परीक्षण"],
 categories:["परीक्षा श्रेणियाँ","Exam Categories","परीक्षा श्रेणियाँ"],recent:["हाल के परीक्षण","Recent Tests","हाल के परीक्षण"],
 subjects:["विषय","Subjects","Subjects"],govExams:["सरकारी परीक्षाएँ","Government Exams","सरकारी परीक्षाएँ"],
 weekPractice:["इस हफ़्ते का अभ्यास","This Week's Practice","इस हफ़्ते का अभ्यास"],
 pastAttempts:["पिछले प्रयास","Past Attempts","पिछले प्रयास"],
 accuracy:["सटीकता","Accuracy","Accuracy"],testsGiven:["दिए गए परीक्षण","Tests Given","Tests Given"],
 mistakesPending:["बाकी गलतियाँ","Mistakes Pending","Mistakes Pending"],streak:["लगातार दिन","Streak","Streak"],
 day:["दिन","Day","Day"],days:["दिन","Days","Days"],startNow:["अभी शुरू करें","Start Now","Start Now"],
 browseCat:["श्रेणियाँ देखिए","Browse Categories","Browse Categories"],
 startTest:["परीक्षण शुरू करें","Start Test","Start Test"],seeAll:["सभी देखें","See All","See All"],
 viewAll:["सभी देखें","View All","View All"],hello:["नमस्ते","Hello","नमस्ते"],
 searchPh:["परीक्षा, परीक्षण, विषय खोजिए…","Search exam, test, subject…","Search exam, test, subject…"],
 foundation:["Foundation — नींव","Foundation","Foundation"],
 foundSub:["पहले नींव मजबूत — गणित, तर्कशक्ति, अंग्रेज़ी, सामान्य ज्ञान और हिन्दी की मूल बातें","Build your basics first — Maths, Reasoning, English, GK and Hindi","पहले नींव मजबूत — Maths, Reasoning, English, GK और Hindi के basics"],
 foundBtn:["नींव का अभ्यास शुरू करें","Start Foundation","Start Foundation"],
 foundTitle:["Foundation — नींव मजबूत करो","Foundation — Build Your Basics","Foundation — नींव मजबूत करो"],
 firstChip:["सबसे पहले","First","सबसे पहले"],
 goalDone:["आज एक परीक्षण पूरा हुआ — बढ़िया! चाहो तो एक और अभ्यास करो।","You completed a test today — great! Try another if you like.","आज एक test पूरा हुआ — बढ़िया! चाहो तो एक और practice करो।"],
 goalTodo:["आज का लक्ष्य: 1 मॉक परीक्षण — नींव से शुरू करो, फिर SSC, Railway, Banking, Defence, Police, UPSC, State PSC और Teaching।","Today's goal: 1 mock test — start with Foundation, then SSC, Railway, Banking, Defence, Police, UPSC, State PSC and Teaching.","आज का लक्ष्य: 1 mock test — Foundation से शुरू करो, फिर SSC, Railway, Banking, Defence, Police, UPSC, State PSC और Teaching।"],
 testsSoon:["परीक्षण जल्द आ रहे हैं — तब तक नींव और परीक्षा श्रेणियाँ देखिए।","Tests are coming soon — meanwhile explore Foundation and the exam categories.","Tests जल्द आ रहे हैं — तब तक Foundation और exam categories देखिए।"],
 recEmpty:["सवाल आते ही यहाँ आपके लिए परीक्षण दिखेंगे।","your tests will appear here as soon as questions arrive.","questions आते ही यहाँ आपके लिए test दिखेंगे।"],
 myAttempts:["मेरे प्रयास","My Attempts","My Attempts"],bookmarks:["बुकमार्क","Bookmarks","Bookmarks"],
 language:["भाषा","Language","Language"],darkMode:["डार्क मोड","Dark Mode","Dark Mode"],
 help:["मदद और सहायता","Help & Support","Help & Support"],about:["ऐप के बारे में","About App","About App"],
 logout:["लॉग आउट","Logout","Logout"],account:["खाता","Account","Account"],
 installApp:["ऐप इंस्टॉल करें","Install App","Install App"],
 tests:["परीक्षण","Tests","Tests"],mistakes:["गलतियाँ","Mistakes","Mistakes"],
 examWise:["परीक्षा अनुसार अभ्यास","Exam-wise Practice","परीक्षा अनुसार अभ्यास"],
 testsPyq:["परीक्षण और पिछले प्रश्नपत्र","Tests & PYQs","परीक्षण और पिछले प्रश्नपत्र"],
 tagline:["हर सरकारी परीक्षा, एक मंच","Every government exam, one platform","हर सरकारी परीक्षा, एक मंच"],
 localMode:["स्थानीय मोड","Local Mode","Local Mode"],cloudMode:["क्लाउड मोड","Cloud Mode","Cloud Mode"],
 govKicker:["सरकारी नौकरी के मॉक परीक्षण","Government Job Mock Tests","सरकारी नौकरी के Mock Tests"],
 cancel:["रद्द करें","Cancel","Cancel"],close:["बंद करें","Close","Close"],save:["सहेजें","Save","Save"],
 edit:["बदलें","Edit","Edit"],del:["हटाएँ","Delete","Delete"],start:["शुरू करें","Start","Start"],
 back:["वापस","Back","Back"],questions:["सवाल","Questions","Questions"],
 examTypes:["परीक्षा प्रकार","exam types","exam types"],
 testsComingSoon:["परीक्षण जल्द आएँगे","Tests coming soon","Tests coming soon"],
 questionsReady:["सवाल तैयार","questions ready","questions ready"],
 subjectWise:["विषय अनुसार मॉक परीक्षण","Subject-wise mock tests","Subject-wise mock tests"],
 resumeTitle:["जहाँ छोड़ा था, वहीं से शुरू करें","Resume where you left","जहाँ छोड़ा था, वहीं से शुरू करें"],
 resume:["जारी रखें","Resume","Resume"],discard:["छोड़ दें","Discard","Discard"],
 answered:["उत्तर दिए","answered","answered"],yourScore:["आपका स्कोर","your score","आपका score"],
 searchResults:["खोज परिणाम","Search Results","खोज परिणाम"],
 noResult:["कोई परिणाम नहीं मिला","No results found","कोई result नहीं मिला"],
 mistakesCopy:["गलतियों की कॉपी","Mistake Notebook","गलतियों की Copy"],
 explanation:["व्याख्या","Explanation","Explanation"],
 correct:["सही","Correct","Correct"],wrong:["गलत","Wrong","Wrong"],skipped:["छोड़े गए","Skipped","Skipped"],
 score:["स्कोर","Score","Score"],timeTaken:["लगा समय","Time Taken","Time Taken"],
 avgAccuracy:["औसत सटीकता","Avg Accuracy","Avg Accuracy"],bestScore:["सबसे अच्छा स्कोर","Best Score","Best Score"],
 questionsSolved:["हल किए सवाल","Questions Solved","Questions Solved"],
 all:["सभी","All","All"],today:["आज","Today","आज"],
 signOut:["साइन आउट","Sign Out","Sign Out"],
 adminPanel:["एडमिन पैनल","Admin Panel","Admin Panel"],
 levelBeginner:["शुरुआती विद्यार्थी","Beginner Learner","Beginner Learner"],
 levelGrowing:["बढ़ता विद्यार्थी","Growing Learner","Growing Learner"],
 levelRegular:["नियमित विद्यार्थी","Regular Learner","Regular Learner"],
 levelAdvanced:["उन्नत विद्यार्थी","Advanced Learner","Advanced Learner"],
 preparation:["तैयारी","preparation","preparation"],
 savedQuestions:["बचाए हुए सवाल","saved questions","saved questions"],
 mockTestsPyqs:["मॉक परीक्षण और पिछले प्रश्नपत्र","Mock Tests & PYQs","मॉक परीक्षण और पिछले प्रश्नपत्र"]
};
function t(k){const e=UI_STRINGS[k];if(!e)return k;const l=currentLang();return l==="hi"?e[0]:l==="en"?e[1]:e[2];}
/* Inline 3-mode string: L(hindi, english, bilingual). Bilingual rule:
   Hindi headings/body, English nav/buttons/labels. */
function L(hi,en,bi){const l=currentLang();return l==="hi"?hi:l==="en"?en:(bi!=null?bi:hi);}
function qty(n,hi,enOne,enMany,biOne,biMany){
  const one=Number(n)===1;
  return n+" "+L(hi,one?enOne:enMany,one?(biOne||enOne):(biMany||enMany));
}
function subjectLabel(n){if(currentLang()!=="hi")return n;return {Maths:"गणित",Reasoning:"तर्कशक्ति",English:"अंग्रेज़ी","General Studies":"सामान्य अध्ययन",Hindi:"हिन्दी",History:"इतिहास","GK / GS":"सामान्य ज्ञान"}[n]||n;}
function sectionLabel(name){if(currentLang()==="hi"&&name==="Foundation")return "नींव";return name||"";}
function topicLabel(name){if(!name)return "";const m=String(name).match(/^(History|Maths|Reasoning|English|Hindi|General Studies)(\b.*)$/);return m?subjectLabel(m[1])+m[2]:name;}
function testsHeading(tests,mock){
  const hasPyq=(tests||[]).some(x=>x.test_type==="pyq");
  if(hasPyq)return mock?t("mockTestsPyqs"):t("testsPyq");
  const allChapter=(tests||[]).length&&(tests||[]).every(x=>x.test_type==="chapter");
  if(allChapter)return L("अध्याय परीक्षण","Chapter Tests","Chapter Tests");
  return mock?L("मॉक परीक्षण","Mock Tests","Mock Tests"):t("tests");
}
function difficultyLabel(d){return {easy:L("आसान","Easy","Easy"),medium:L("मध्यम","Medium","Medium"),hard:L("कठिन","Hard","Hard")}[d]||d;}

/* ---------------- organisation (v5.9): eras, order, breadcrumbs ----------------
   History chapters stay in book order (01..34) and are grouped by era so
   the library reads like the book: Ancient -> Medieval -> Modern -> World.
   Counts are always computed from the real tests/questions shown. */
const HISTORY_ERAS=[
 {key:"ancient",from:1,to:13,hi:"प्राचीन भारत",en:"Ancient India",subHi:"प्रागैतिहासिक काल से गुप्त काल और मंदिर स्थापत्य तक",subEn:"Prehistoric period to Gupta age & temple architecture"},
 {key:"medieval",from:14,to:20,hi:"मध्यकालीन भारत",en:"Medieval India",subHi:"भक्ति आंदोलन से मराठा साम्राज्य तक",subEn:"Bhakti movement to the Maratha Empire"},
 {key:"modern",from:21,to:29,hi:"आधुनिक भारत",en:"Modern India",subHi:"यूरोपीय कंपनियों से नेहरू काल तक",subEn:"European companies to the Nehru period"},
 {key:"world",from:30,to:31,hi:"विश्व इतिहास व पुस्तकें",en:"World History & Books",subHi:"विश्व इतिहास, पुस्तकें एवं लेखक",subEn:"World history, books and authors"},
 {key:"special",from:32,to:34,hi:"विशेष अध्याय",en:"Special Chapters",subHi:"बिहार विशेष, गवर्नर-जनरल/अधिनियम, कला-संस्कृति",subEn:"Bihar special, Governor-General/Acts, Art & Culture"}
];
const eraLabel=e=>L(e.hi,e.en,e.hi+" ("+e.en+")");
const eraSub=e=>L(e.subHi,e.subEn,e.subHi);
function chapterNoOf(title){const m=String(title||"").match(/history\s*0*(\d+)/i);return m?Number(m[1]):null;}
function eraOfChapter(n){return n==null?null:HISTORY_ERAS.find(e=>n>=e.from&&n<=e.to)||null;}
function eraOfTest(mt){return eraOfChapter(chapterNoOf(mt&&mt.title));}
function testOrderKey(mt){const n=chapterNoOf(mt&&mt.title);return n==null?9999:n;}
function sortChapterOrder(tests){return tests.slice().sort((a,b)=>testOrderKey(a)-testOrderKey(b)||String(a.title).localeCompare(String(b.title)));}
function testDisplayTitle(mt){
  if(!mt)return "";
  return mt.title+(mt.pyq_year?" ("+mt.pyq_year+")":"");
}
function attemptMatchesTest(a,mt){
  if(!a||!mt)return false;
  if(a.test_id&&mt.id)return a.test_id===mt.id;
  const full=testDisplayTitle(mt);
  if(a.topic_name===mt.title||a.topic_name===full)return true;
  if(a.topic_name&&mt.title){
    const normA=normalizeText(String(a.topic_name).replace(/\s*\(\d{4}\)\s*$/,""));
    const normM=normalizeText(mt.title);
    if(normA&&normA===normM)return true;
  }
  return false;
}
function attemptsForTest(mt,attempts){
  return (attempts||mine.attempts||[]).filter(a=>attemptMatchesTest(a,mt));
}
function attemptStatsForTest(mt){
  const atts=attemptsForTest(mt);
  if(!atts.length)return null;
  return {n:atts.length,best:Math.max(...atts.map(a=>attemptScore(a).pct))};
}
/* Group a test list by History era (book order inside each era).
   Non-History tests keep their own group at the end. Nothing is hidden:
   every test passed in is rendered exactly once. */
function groupedTestsHTML(tests,cardFn){
  const sorted=sortChapterOrder(tests);
  const groups=HISTORY_ERAS.map(e=>({era:e,items:sorted.filter(mt=>{const x=eraOfTest(mt);return x&&x.key===e.key;})})).filter(g=>g.items.length);
  const other=sorted.filter(mt=>!eraOfTest(mt));
  if(other.length)groups.push({era:null,items:other});
  if(groups.length<=1&&!groups.some(g=>g.era))
    return '<div class="list">'+sorted.map(cardFn).join("")+"</div>";
  return groups.map(g=>{
    const qs=g.items.reduce((n,mt)=>n+testQuestions(mt).length,0);
    const done=g.items.filter(mt=>attemptStatsForTest(mt)).length;
    const head=g.era
      ?'<div class="era-head era-'+g.era.key+'"><div class="era-main"><b>'+esc(eraLabel(g.era))+'</b><span>'+esc(eraSub(g.era))+"</span></div>"+
       '<span class="chip chip-accent">'+qty(g.items.length,"परीक्षण","Test","Tests")+" • "+qty(qs,"सवाल","Question","Questions")+"</span>"+
       (done?'<span class="chip green">'+done+"/"+g.items.length+" "+L("दिए हुए","attempted","attempted")+"</span>":"")+"</div>"
      :'<div class="era-head era-other"><div class="era-main"><b>'+L("अन्य परीक्षण","Other Tests","Other Tests")+"</b></div>"+
       '<span class="chip chip-accent">'+qty(g.items.length,"परीक्षण","Test","Tests")+" • "+qty(qs,"सवाल","Question","Questions")+"</span></div>";
    return '<section class="era-group">'+head+'<div class="list">'+g.items.map(cardFn).join("")+"</div></section>";
  }).join("");
}
function eraFilterChips(tests,current,act){
  const present=HISTORY_ERAS.filter(e=>tests.some(mt=>{const x=eraOfTest(mt);return x&&x.key===e.key;}));
  if(present.length<2)return "";
  const chip=(k,lb)=>'<button class="filter-chip'+(current===k?" on":"")+'" data-act="'+act+'" data-f="'+k+'">'+esc(lb)+"</button>";
  return '<div class="chips-row era-chips" role="group" aria-label="'+L("काल चुनिए","Choose era","Era चुनिए")+'">'+
    chip("all",t("all")+" ("+tests.length+")")+
    present.map(e=>chip(e.key,eraLabel(e)+" ("+tests.filter(mt=>{const x=eraOfTest(mt);return x&&x.key===e.key;}).length+")")).join("")+"</div>";
}
/* Foundation subjects: the subject with ready content first (History),
   then the fixed study order. Empty subjects stay visible, honestly 0. */
function orderedTopics(sid){
  const list=topicsOf(sid).slice();
  const sec=sectionById(sid);
  if(sec&&sec.kind==="foundation"){
    const order=["History","Maths","Reasoning","English","General Studies","Hindi"];
    list.sort((a,b)=>{
      const qa=publishedQuestionsOf(a.id).length,qb=publishedQuestionsOf(b.id).length;
      if((qb>0)!==(qa>0))return qb>0?1:-1;
      return order.indexOf(a.name)-order.indexOf(b.name);
    });
  }
  return list;
}
function breadcrumb(items){
  return '<nav class="crumbs" aria-label="Breadcrumb">'+items.map((it,i)=>{
    const last=i===items.length-1;
    const sep=i?'<span class="crumb-sep" aria-hidden="true">›</span>':"";
    if(last||!it.act)return sep+'<span class="crumb cur" aria-current="page">'+esc(it.label)+"</span>";
    return sep+'<button class="crumb" data-act="'+it.act+'"'+(it.id?' data-id="'+it.id+'"':"")+(it.v?' data-v="'+it.v+'"':"")+">"+esc(it.label)+"</button>";
  }).join("")+"</nav>";
}
function secHead(title,sub,right){
  return '<div class="sec-head org-head"><div class="org-head-main"><h2>'+title+"</h2>"+
    (sub?'<p class="org-sub">'+sub+"</p>":"")+'</div><div class="sp"></div>'+(right||"")+"</div>";
}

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
const categories=()=>content.sections.filter(x=>x.kind==="category").slice().sort((a,b)=>{const ia=CATEGORIES.findIndex(c=>c.name===a.name),ib=CATEGORIES.findIndex(c=>c.name===b.name);return (ia<0?99:ia)-(ib<0?99:ib);});
const examsOf=catId=>{const cat=sectionById(catId);return content.sections.filter(x=>x.kind==="job"&&x.parent_id===catId&&!(cat&&x.name.trim().toLowerCase()===cat.name.trim().toLowerCase()));};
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
const FOUNDATION_SUBJECTS=["Maths","Reasoning","English","General Studies","History","Hindi"];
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
function ensureHistorySeed(){
  const seed=(typeof window!=="undefined"&&window.HISTORY_SEED)||null;
  if(!seed||(content.history_seed_version||0)>=seed.version)return false;
  const f=foundationSection();if(!f)return false;
  if(!content.topics.some(x=>x.id==="foundation-history"))
    content.topics.push({id:"foundation-history",section_id:f.id,name:"History"});
  const qids=new Set(seed.questions.map(q=>q.id));
  content.questions=content.questions.filter(q=>!qids.has(q.id)).concat(seed.questions);
  if(!Array.isArray(content.tests))content.tests=[];
  const tids=new Set(seed.tests.map(t=>t.id));
  content.tests=content.tests.filter(t=>!tids.has(t.id)).concat(seed.tests);
  content.history_seed_version=seed.version;
  return true;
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
  /* Remove generic category-named jobs (legacy "SSC" job under SSC
     category beside SSC CGL/CHSL/...). Topics/questions/tests are moved
     to Foundation, never dropped; attempts key on names, untouched. */
  for(const cat of content.sections.filter(x=>x.kind==="category")){
    const generics=content.sections.filter(x=>x.kind==="job"&&x.parent_id===cat.id&&
      x.name.trim().toLowerCase()===cat.name.trim().toLowerCase());
    for(const gen of generics){
      const f=foundationSection();
      for(const tp of topicsOf(gen.id)){
        const same=f?content.topics.find(x=>x.section_id===f.id&&x.name.trim().toLowerCase()===tp.name.trim().toLowerCase()):null;
        if(same){for(const q of questionsOf(tp.id))q.topic_id=same.id;
          content.topics=content.topics.filter(x=>x.id!==tp.id);}
        else if(f)tp.section_id=f.id;
      }
      for(const mt of (content.tests||[]))if(mt.section_id===gen.id&&f)mt.section_id=f.id;
      content.sections=content.sections.filter(x=>x.id!==gen.id);
      changed=true;
    }
  }
  if(dedupeSections())changed=true;
  if(ensureHistorySeed())changed=true;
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
let lastFocus=null;
function modal(html){lastFocus=document.activeElement;$("#modalRoot").innerHTML='<div class="modal-bg" data-act="modal-bg"><div class="modal" role="dialog" aria-modal="true"><button class="modal-close" data-act="close-modal" aria-label="Close">'+ic("x")+'</button>'+html+"</div></div>";const m=$("#modalRoot .modal");const f=m.querySelector("input,select,textarea,button:not(.modal-close)");if(f)setTimeout(()=>f.focus(),30);}
function closeModal(){$("#modalRoot").innerHTML="";if(lastFocus&&lastFocus.focus)lastFocus.focus();}
function confirmBox(title,body,okLabel){
  return new Promise(res=>{
    let settled=false;
    const done=v=>{if(settled)return;settled=true;closeModal();res(v);};
    modal("<h3>"+esc(title)+"</h3><p class='muted'>"+esc(body)+"</p>"+
      "<div class='row' style='margin-top:20px'><button class='btn btn-ghost' id='cfNo' style='flex:1'>"+t("cancel")+"</button>"+
      "<button class='btn btn-accent' id='cfYes' style='flex:1'>"+esc(okLabel||t("save"))+"</button></div>");
    $("#cfNo").onclick=()=>done(false);
    $("#cfYes").onclick=()=>done(true);
    const bg=$("#modalRoot .modal-bg");
    const cl=$("#modalRoot .modal-close");
    if(cl)cl.addEventListener("click",()=>done(false),{once:true});
    if(bg)bg.addEventListener("click",e=>{if(e.target===bg)done(false);});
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
 eyeOff:'<path d="M3 3l18 18"/><path d="M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5"/><path d="M9.9 5.2A9.8 9.8 0 0 1 12 5c6 0 9.5 7 9.5 7a16.4 16.4 0 0 1-3.2 4.3"/><path d="M6.2 6.2A16.5 16.5 0 0 0 2.5 12s3.5 7 9.5 7a9.7 9.7 0 0 0 4.2-.9"/>',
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
const SUBJECT_META={History:{icon:"landmark",cls:"sb-gk"},Maths:{icon:"calc",cls:"sb-maths"},Reasoning:{icon:"puzzle",cls:"sb-reason"},English:{icon:"lang",cls:"sb-eng"},"GK / GS":{icon:"globe",cls:"sb-gk"}};
const iconFor=name=>(EXAM_META[name]?ic(EXAM_META[name].icon):ic("book"));
const examCls=name=>(EXAM_META[name]||{}).cls||"ex-book";

/* ---- theme: Light / Dark / System (mv-theme; old light/dark values kept) ---- */
function themePreference(){
  try{const saved=localStorage.getItem("mv-theme");
    if(saved==="dark"||saved==="light"||saved==="system")return saved;}catch(_){}
  return "system";
}
function resolvedTheme(pref){
  if(pref==="dark"||pref==="light")return pref;
  return (typeof matchMedia!=="undefined"&&matchMedia("(prefers-color-scheme: dark)").matches)?"dark":"light";
}
function currentTheme(){return resolvedTheme(themePreference());}
function applyTheme(t){
  if(typeof document==="undefined")return;
  const pref=(t==="dark"||t==="light"||t==="system")?t:themePreference();
  const resolved=resolvedTheme(pref);
  document.documentElement.dataset.theme=resolved;
  document.documentElement.dataset.themePref=pref;
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute("content",resolved==="dark"?"#0B1220":"#14213D");
}
function setTheme(t){
  const pref=(t==="dark"||t==="light")?t:"system";
  try{localStorage.setItem("mv-theme",pref);}catch(_){}
  applyTheme(pref);
}
if(typeof document!=="undefined"){
  applyTheme(themePreference());
  if(typeof matchMedia!=="undefined"){
    const mq=matchMedia("(prefers-color-scheme: dark)");
    const onSystemTheme=()=>{if(themePreference()==="system")applyTheme("system");};
    if(mq.addEventListener)mq.addEventListener("change",onSystemTheme);
    else if(mq.addListener)mq.addListener(onSystemTheme);
  }
}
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
  const name=p?p.split(" ").map(w=>w.charAt(0).toUpperCase()+w.slice(1)).join(" "):L("विद्यार्थी","Student","विद्यार्थी");
  return name.length>16?name.slice(0,16)+"…":name;};
function countUps(root){(root||document).querySelectorAll("[data-count]").forEach(el=>{
  const target=parseFloat(el.dataset.count)||0,suf=el.dataset.suffix||"";
  el.textContent=target+suf;});}
const pubName=id=>{const p=content.publications.find(x=>x.id===id);return p?p.name:"";};
function prepPct(sectionName){
  const a=mine.attempts.filter(x=>x.section_name===sectionName);
  return a.length?weightedScorePct(a):0;
}
function weekStrip(){
  const days=[];const todayKey=istTodayKey();
  const dayNames=currentLang()==="en"?["Sun","Mon","Tue","Wed","Thu","Fri","Sat"]:["रवि","सोम","मंगल","बुध","गुरु","शुक्र","शनि"];
  const attemptDays=new Set(mine.attempts.map(a=>istDayKey(a.created_at||a.date)));
  for(let i=6;i>=0;i--){
    const key=todayKey-i;const d=new Date(key*864e5);
    const done=attemptDays.has(key);
    days.push('<div class="wday'+(done?" done":"")+(i===0?" today":"")+'"'+(i===0?' aria-label="'+t("today")+'" title="'+t("today")+'"':"")+'><span>'+
      dayNames[d.getUTCDay()]+"</span><b>"+d.getUTCDate()+"</b>"+(i===0?'<small class="wday-today">'+t("today")+'</small>':"")+"</div>");
  }
  return '<div class="weekstrip">'+days.join("")+"</div>";
}

/* ---------------- auth screen ---------------- */
let authMode="in";
const authDraft={name:"",email:""};
function renderAuth(msg,ok){
  document.title=CFG.APP_NAME||"Mock View";
  const showPassLbl=L("पासवर्ड दिखाएँ","Show password","Show password");
  const hidePassLbl=L("पासवर्ड छिपाएँ","Hide password","Hide password");
  $("#app").innerHTML=
  '<div class="auth"><div class="auth-hero"><div class="auth-brand"><img class="logo" src="icon.svg" alt="">'+
  "<div><h1>"+esc(CFG.APP_NAME||"Mock View")+"</h1>"+
  '<div class="tag">'+esc(t("tagline"))+"</div></div></div>"+
   '<div class="auth-points">'+
  '<div>'+ic("target")+'<div><b>'+L("SSC, Railway, Banking और भी","SSC, Railway, Banking & more","SSC, Railway, Banking और भी")+'</b><span>'+L("नींव इतिहास के 34 अध्याय परीक्षण और सभी सरकारी परीक्षा श्रेणियाँ","Foundation History chapter tests & all government exam categories","Foundation History के 34 chapter tests और सभी सरकारी exam categories")+'</span></div></div>'+
  '<div>'+ic("layers")+'<div><b>'+L("नींव सबसे पहले","Foundation First","Foundation सबसे पहले")+'</b><span>'+L("गणित, तर्कशक्ति, अंग्रेज़ी, सामान्य ज्ञान, हिन्दी — मूल बातों से शुरुआत","Maths, Reasoning, English, GK, Hindi — start with the basics","Maths, Reasoning, English, GK, Hindi — basics से शुरुआत")+'</span></div></div>'+
  '<div>'+ic("chart")+'<div><b>'+L("परिणाम विश्लेषण","Result Analysis","परिणाम Analysis")+'</b><span>'+L("सटीकता, गलतियों की कॉपी, पिछला रिकॉर्ड","Accuracy, Mistake Notebook, history","Accuracy, गलतियों की Copy, history")+'</span></div></div></div></div>'+
  '<div class="auth-main"><div class="auth-card"><h2>'+(authMode==="in"?L("फिर से स्वागत है","Welcome back","फिर से स्वागत है"):authMode==="up"?L("अपना खाता बनाएँ","Create your account","अपना खाता बनाएँ"):L("पासवर्ड फिर से बनाएँ","Reset password","पासवर्ड फिर से बनाएँ"))+"</h2>"+
  '<p class="muted small" style="margin:4px 0 0">'+(authMode==="in"?L("अपनी तैयारी जारी रखने के लिए साइन इन करें।","Sign in to continue your preparation.","अपनी तैयारी जारी रखने के लिए sign in करें।"):authMode==="up"?L("आपके परीक्षण, रिकॉर्ड और बुकमार्क के लिए एक ही खाता।","One account for your tests, history and bookmarks.","आपके tests, history और bookmarks के लिए एक ही खाता।"):L("अपना ईमेल डालिए, हम फिर से बनाने का लिंक भेजेंगे।","Enter your email and we will send a reset link.","अपना email डालिए, हम reset link भेजेंगे।"))+"</p>"+
  (authMode==="up"?'<label for="auName">'+L("पूरा नाम","Full Name","Full Name")+'</label><div class="field">'+ic("user")+'<input id="auName" type="text" autocomplete="name" placeholder="'+L("आपका पूरा नाम","Your full name","Your full name")+'" value="'+esc(authDraft.name)+'"></div>':"")+
  '<label for="auEmail">'+L("ईमेल","Email","Email")+'</label><div class="field">'+ic("mail")+'<input id="auEmail" type="email" autocomplete="email" placeholder="you@example.com" value="'+esc(authDraft.email)+'"></div>'+
  (authMode==="reset"?"":'<label for="auPass">'+L("पासवर्ड","Password","Password")+'</label><div class="field field-pass">'+ic("shield")+'<input id="auPass" type="password" value="" autocomplete="'+(authMode==="in"?"current-password":"new-password")+'" placeholder="'+L("पासवर्ड डालिए","Enter your password","Enter your password")+'"><button type="button" class="pass-eye" id="auEye" aria-label="'+esc(showPassLbl)+'" aria-pressed="false">'+ic("eye")+'</button></div>')+
  (msg?'<div role="alert" aria-live="polite" class="'+(ok?"okmsg":"err")+'">'+esc(msg)+"</div>":"")+
  '<button class="btn btn-primary block" id="auGo" style="margin-top:22px">'+(authMode==="in"?L("साइन इन करें","Sign In","Sign In"):authMode==="up"?L("खाता बनाएँ","Create Account","Create Account"):L("लिंक भेजें","Send Reset Link","Send Reset Link"))+"</button>"+
  (authMode==="in"?'<div class="auth-switch"><button id="auForgot">'+L("पासवर्ड भूल गए?","Forgot password?","Forgot password?")+'</button></div>':"")+
  (CFG.ALLOW_SIGNUP!==false?'<div class="auth-switch">'+(authMode==="in"?L("नए हैं? ","New here? ","नए हैं? ")+'<button id="auSwitch">'+L("खाता बनाएँ","Create account","Create account")+'</button>':L("पहले से खाता है? ","Already have an account? ","पहले से खाता है? ")+'<button id="auSwitch">'+L("साइन इन करें","Sign in","Sign in")+'</button>')+"</div>":"")+
  '<div class="note">'+(CLOUD?L("आपका डेटा क्लाउड में सुरक्षित रहता है और सभी डिवाइस पर मिलता है।","Your data is stored securely in the cloud and synced across devices.","आपका data cloud में सुरक्षित रहता है और सभी devices पर मिलता है।"):L("स्थानीय मोड: क्लाउड तैयार होने तक आपका खाता और डेटा इसी डिवाइस पर रहता है।","Local Mode: your account and data are stored on this device until cloud setup is complete.","Local Mode: cloud तैयार होने तक आपका खाता और data इसी device पर रहता है।"))+"</div>"+
  "</div></div></div>";
  const passEl=$("#auPass");
  if(passEl){
    const eye=$("#auEye");
    if(eye)eye.onclick=()=>{
      const show=passEl.type==="password";
      passEl.type=show?"text":"password";
      eye.setAttribute("aria-pressed",String(show));
      eye.setAttribute("aria-label",show?hidePassLbl:showPassLbl);
      eye.innerHTML=ic(show?"eyeOff":"eye");
      passEl.focus();
    };
  }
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
    if(authMode==="up"&&name.length<2)return renderAuth(L("कृपया अपना पूरा नाम डालिए।","Please enter your full name.","कृपया अपना पूरा नाम डालिए।"));
    if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))return renderAuth(L("कृपया सही ईमेल डालिए।","Please enter a valid email address.","कृपया सही email डालिए।"));
    if(authMode!=="reset"&&pass.length<6)return renderAuth(L("पासवर्ड कम से कम 6 अक्षर का हो।","Password must be at least 6 characters.","Password कम से कम 6 अक्षर का हो।"));
    const btn=$("#auGo");btn.disabled=true;btn.innerHTML='<span class="spinner"></span> '+L("कृपया प्रतीक्षा करें…","Please wait…","Please wait…");
    try{
      if(authMode==="reset"){
        if(!CLOUD)throw new Error(L("ईमेल से पासवर्ड फिर बनाना क्लाउड तैयार होने पर होगा। स्थानीय मोड में इसी डिवाइस पर साइन इन करें या नया खाता बनाएँ।","Password reset by email needs cloud setup. In Local Mode, sign in on this device or create a new account.","Email से password reset cloud तैयार होने पर होगा। Local Mode में इसी device पर sign in करें या नया खाता बनाएँ।"));
        await sb("/auth/v1/recover?redirect_to="+encodeURIComponent(location.origin+location.pathname),
          {method:"POST",body:JSON.stringify({email})});
        authMode="in";return renderAuth(L("लिंक भेज दिया गया। कृपया अपना ईमेल देखें।","Reset link sent. Please check your email inbox.","Reset link भेज दिया गया। कृपया अपना email देखें।"),true);
      }
      const r=authMode==="in"
        ?(CLOUD?await cloud.signIn(email,pass):await local.signIn(email,pass))
        :(CLOUD?await cloud.signUp(email,pass,name):await local.signUp(email,pass,name));
      if(r.needsConfirm){authMode="in";return renderAuth(L("खाता बन गया। कृपया ईमेल की पुष्टि करके साइन इन करें।","Account created. Please confirm your email, then sign in.","खाता बन गया। कृपया email confirm करके sign in करें।"),true);}
      const meta=(r.user&&r.user.user_metadata)||{};
      me={email,id:r.user.id||email,name:(r.user&&r.user.name)||meta.name||meta.full_name||(authMode==="up"?name:"")};
      await loadData();view={name:"home"};render();
      toast(L("स्वागत है, ","Welcome, ","स्वागत है, ")+prettyName()+"!");
    }catch(e){renderAuth(e.message||L("कुछ गलत हो गया। कृपया फिर कोशिश करें।","Something went wrong. Please try again.","कुछ गलत हो गया। कृपया फिर कोशिश करें।"));}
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
  me=null;test=null;resumeSnap=null;paletteOpen=false;testLangOverride=null;authMode="in";
  revealedQs.clear();myOpenReports.clear();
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
  const sideGroups=[[L("मुख्य","Main","Main"),["home","exams","practice"]],[L("मेरा रिकॉर्ड","My Record","My Record"),["history","settings"]],
    ...(admin?[[t("admin"),["admin"]]]:[])];
  const initial=prettyName().charAt(0).toUpperCase();
  return '<aside class="sidebar"><div class="side-brand"><img src="icon.svg" alt=""><div><div class="t">'+esc(CFG.APP_NAME||"Mock View")+'</div>'+
    '<div class="s">'+L("Target Academy द्वारा","by Target Academy","by Target Academy")+'</div></div></div>'+
    '<nav class="side-nav">'+sideGroups.map(([gl,keys])=>'<div class="side-group">'+esc(gl)+"</div>"+
      sideItems.filter(x=>keys.includes(x[0])).map(([n,icn,lb])=>'<button data-act="nav" data-v="'+n+'" class="'+(nav===n?"on":"")+'" aria-current="'+(nav===n)+'">'+ic(icn)+"<span>"+lb+"</span></button>").join("")).join("")+"</nav>"+
    '<div class="side-foot"><div class="avatar">'+esc(initial)+'</div><div class="side-user"><b>'+esc(prettyName())+'</b><span title="'+esc(me.email)+'">'+esc(me.email)+(admin?" • "+t("admin"):"")+"</span></div>"+
    '<button class="iconbtn light" data-act="logout" aria-label="'+t("signOut")+'">'+ic("logout")+"</button></div></aside>"+
    '<div class="topbar"><div class="topbar-in"><img src="icon.svg" alt="">'+
    '<div class="topbar-t"><div class="t">'+esc(CFG.APP_NAME||"Mock View")+'</div>'+
    '<div class="s">'+(CLOUD?t("tagline"):t("localMode")+" • "+(readyPublishedTests().length?qty(readyPublishedTests().length,"परीक्षण तैयार हैं","test ready","tests ready","test तैयार है","tests तैयार हैं"):L("परीक्षण जल्द आ रहे हैं","Tests coming soon","Tests जल्द आ रहे हैं")))+"</div></div>"+
    '<div class="sp"></div>'+
    (admin?'<button class="iconbtn" data-act="nav" data-v="admin" aria-label="'+t("adminPanel")+'">'+ic("settings")+(openReps?'<i class="dot"></i>':"")+"</button>":"")+
    (deferredInstall?'<button class="iconbtn" data-act="install" aria-label="'+t("installApp")+'">'+ic("download")+"</button>":"")+
    '<button class="iconbtn" data-act="nav" data-v="history" aria-label="'+t("analysis")+'">'+ic("chart")+"</button>"+
    '<button class="avatar" data-act="nav" data-v="settings" aria-label="'+t("profile")+'">'+esc(initial)+"</button></div></div>"+
    '<main class="wrap view-enter">'+inner+"</main>"+
    '<nav class="bottomnav"><div class="bottomnav-in">'+
    navItems.map(([n,icn,lb])=>'<button data-act="nav" data-v="'+n+'" class="'+(nav===n?"on":"")+'" aria-current="'+(nav===n)+'"><span class="nav-ic">'+ic(icn)+"</span>"+lb+"</button>").join("")+
    "</div></nav>";
}
function render(){
  clearInterval(timerInt);document.documentElement.lang=currentLang()==="en"?"en":"hi";
  if(!me){paletteOpen=false;return renderAuth();}
  const v=view.name;
  if(v!=="test")paletteOpen=false;
  if(v==="home"){navContext="home";$("#app").innerHTML=shell(homeHTML(),"home");}
  else if(v==="exams"){navContext="exams";$("#app").innerHTML=shell(examsHTML(),"exams");}
  else if(v==="practice"){navContext="practice";$("#app").innerHTML=shell(practiceHTML(),"practice");}
  else if(v==="category")$("#app").innerHTML=shell(categoryHTML(view.id),["exams","practice"].includes(navContext)?navContext:"exams");
  else if(v==="section")$("#app").innerHTML=shell(sectionHTML(view.id),["home","exams","practice"].includes(navContext)?navContext:"exams");
  else if(v==="topic")$("#app").innerHTML=shell(topicHTML(view.id),["home","exams","practice"].includes(navContext)?navContext:"exams");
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
  const topics=topicsOf(s.id).length,qs=isAdmin()?sectionQCount(s.id):sectionPublishedQCount(s.id),pct=prepPct(s.name);
  const tCnt=testsOfSection(s.id).length;
  const meta=sectionMeta(s);
  return '<button class="card exam-card '+meta.cls+'" style="--i:'+(i||0)+'" data-act="open-section" data-id="'+s.id+'">'+
    '<span class="exam-ic">'+ic(meta.icon)+'</span>'+
    '<span class="exam-main"><b>'+esc(s.name)+"</b>"+
    '<span class="exam-sub">'+(s.kind==="foundation"?t("foundSub"):(sectionById(s.parent_id)?esc(sectionById(s.parent_id).name)+" • ":"")+t("subjectWise"))+"</span>"+
    '<span class="meta"><span class="chip">'+qty(topics,"विषय","Subject","Subjects")+'</span>'+
    (tCnt?'<span class="chip chip-accent">'+qty(tCnt,"परीक्षण","Test","Tests")+'</span>':"")+
    (qs?'<span class="chip chip-accent">'+qty(qs,"सवाल","Question","Questions")+'</span>':(!tCnt?'<span class="chip">'+t("testsComingSoon")+'</span>':""))+"</span></span>"+
    (pct?'<span class="ring" style="--p:'+pct+'"><span>'+pct+'%</span></span>':'<span class="exam-go">'+ic("chevR")+'</span>')+
    "</button>";
}
function subjectTiles(){
  const names=[...new Set(content.topics.filter(t=>{const s=sectionById(t.section_id);return s&&(s.kind==="foundation"||s.kind==="job");}).map(t=>t.name))];
  if(!names.length)return "";
  const rows=names.map(n=>({n,qs:content.topics.filter(t=>t.name===n).reduce((a,t)=>a+publishedQuestionsOf(t.id).length,0)}))
    .sort((a,b)=>b.qs-a.qs||a.n.localeCompare(b.n));
  return secHead(L("विषय","Subjects","विषय"),L("जिस विषय में सवाल तैयार हैं, वो पहले","Subjects with ready questions come first","जिस subject में questions तैयार हैं, वो पहले"))+
    '<div class="subject-grid">'+
    rows.map((r,i)=>{const meta=SUBJECT_META[r.n]||{icon:"book",cls:"sb-gk"};
      return '<button class="subject-tile '+meta.cls+(r.qs?"":" tile-empty")+'" style="--i:'+i+'" data-act="subject-tile" data-name="'+esc(r.n)+'">'+
        '<span class="subject-ic">'+ic(meta.icon)+'</span><b>'+esc(subjectLabel(r.n))+'</b><span>'+
        (r.qs?qty(r.qs,"सवाल तैयार","question ready","questions ready"):t("testsComingSoon"))+'</span></button>';}).join("")+"</div>";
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
  return n>=25?t("levelAdvanced"):n>=10?t("levelRegular"):n>=3?t("levelGrowing"):t("levelBeginner");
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
    const pct=atts.length?weightedScorePct(atts):null;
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
function todayQuestionsCount(){
  const tk=istTodayKey();
  return mine.attempts.filter(a=>istDayKey(a.created_at||a.date)===tk).reduce((s,a)=>{
    const ans=(Number(a.correct)||0)+(Number(a.wrong)||0);
    return s+(ans>0?ans:(Number(a.total)||0));
  },0);
}
function testRingHTML(st,meta,iconName){
  if(st){
    const cls=st.best>=70?"ring-good":st.best>=40?"ring-mid":"ring-bad";
    return '<span class="test-ring-wrap"><span class="ring ring-sm '+cls+'" style="--p:'+st.best+'" aria-label="'+L("श्रेष्ठ स्कोर","Best score","Best score")+" "+st.best+'%"><span>'+st.best+'%</span></span><i class="done-tick" title="'+L("पूर्ण","Completed","Completed")+'" aria-hidden="true">'+ic("check")+"</i></span>";
  }
  return '<span class="test-ring-wrap"><span class="ring ring-sm ring-idle" style="--p:0" aria-hidden="true"><span class="test-ring-ic '+meta.cls+'">'+ic(iconName||meta.icon)+"</span></span></span>";
}
function mockTestCard(mt){
  const sec=sectionById(mt.section_id);
  const meta=sectionMeta(sec);
  const qCnt=testQuestions(mt).length;
  const era=eraOfTest(mt);
  const st=attemptStatsForTest(mt);
  return '<div class="list-item rec-item test-lib-card'+(st?" is-done":"")+'">'+testRingHTML(st,meta,mt.test_type==="pyq"?"calendar":meta.icon)+
    '<span class="attempt-main"><b>'+esc(testDisplayTitle(mt))+'</b>'+
    '<span>'+esc(sec?sec.name+" • ":"")+(era?esc(eraLabel(era))+" • ":"")+qty(qCnt,"सवाल","Question","Questions")+" • "+mt.duration_mins+" "+L("मिनट","min","min")+" • +"+mt.marks_per_q+(mt.neg_mark?"/-"+mt.neg_mark:"")+'</span>'+
    (st?'<span class="done-badge">'+ic("check")+" "+L("पूर्ण","Completed","Completed")+" • "+L("श्रेष्ठ","Best","Best")+" "+st.best+"%"+(st.n>1?" ("+qty(st.n,"बार","try","tries")+")":"")+"</span>":"")+'</span>'+
    '<button class="btn btn-primary sm" data-act="start-test" data-id="'+mt.id+'">'+(st?L("फिर दें","Retry","Retry"):t("startTest"))+'</button></div>';
}
function foundationCardHTML(){
  const f=foundationSection();if(!f)return "";
  const topics=orderedTopics(f.id);const qs=sectionPublishedQCount(f.id);
  return '<div class="sec-head" id="foundationAnchor"><h2>'+t("foundation")+'</h2><div class="sp"></div>'+
    '<span class="chip chip-accent">'+t("firstChip")+'</span></div>'+
    '<button class="foundation-card" data-act="open-section" data-id="'+f.id+'">'+
    '<span class="foundation-rings" aria-hidden="true"><i></i><i></i><i></i></span>'+
    '<span class="foundation-main"><b>'+t("foundTitle")+'</b>'+
    '<span>'+t("foundSub")+'</span>'+
    '<span class="foundation-chips">'+topics.map(x=>{const n=publishedQuestionsOf(x.id).length;
      return "<i>"+esc(subjectLabel(x.name))+(n?" • "+n:"")+"</i>";}).join("")+"</span>"+
    '<span class="foundation-meta">'+(qs?qty(qs,"सवाल तैयार","question ready","questions ready"):L("सवाल जल्द आएँगे — ढाँचा तैयार है","Questions coming soon — structure is ready","Questions जल्द आएँगे — structure तैयार है"))+"</span></span>"+
    '<span class="foundation-cta">'+t("foundBtn")+" "+ic("chevR")+'</span></button>';
}
function recItemsCount(a,b){return Math.min(3,a.length)+Math.min(Math.max(0,3-a.length),b.length);}
function homeHTML(){
  const wrong=wrongQuestions().length;
  const bm=visibleBookmarkedQuestions().length;
  const acc=weightedAccuracy(mine.attempts);
  const streak=streakDays();
  const todayQs=todayQuestionsCount();
  const doneToday=mine.attempts.some(a=>istDayKey(a.created_at||a.date)===istTodayKey());
  const pubTests=sortChapterOrder(readyPublishedTests());
  const rec=recommendedTopics();
  const isTestDone=mt=>mine.attempts.some(a=>attemptMatchesTest(a,mt));
  const featTest=pubTests.find(mt=>mt.is_featured&&!isTestDone(mt))||pubTests.find(mt=>!isTestDone(mt))||pubTests[0]||null;
  const feat=!featTest?(rec[0]||null):null;
  const zeroHome=!mine.attempts.length&&!recItemsCount(pubTests,rec);
  let h="";
  /* 1) Immediate Top Search (no scrolling halfway down Home to find a chapter) */
  h+='<div class="searchbar home-search-top">'+ic("search")+'<input id="homeSearch" aria-label="Search" placeholder="'+t("searchPh")+'" autocomplete="off"></div>'+
     '<div id="searchResults"></div><div id="homeBody" class="'+(zeroHome?"home-zero":"")+'">';
  /* 2) 'आज का लक्ष्य' (Aaj ka lakshya) Hero Card: real streak, today's Qs, real accuracy + big Continue/Resume CTA */
  h+='<div class="featured hero-one goal-hero"><div class="featured-main">'+
    '<div class="goal-top"><span class="featured-kicker">'+ic("target")+" "+L("आज का लक्ष्य","Today's Goal","आज का लक्ष्य")+"</span>"+'<span class="hero-date">'+istDateLabel(istTodayKey())+"</span></div>"+
    '<h2>'+t("hello")+", "+esc(prettyName())+"!</h2>"+
    "<p>"+(doneToday?t("goalDone"):t("goalTodo"))+"</p>"+
    '<div class="goal-metrics" aria-label="'+L("आज के वास्तविक आँकड़े","Today's real stats","आज के real stats")+'">'+
      '<div class="goal-stat"><b data-count="'+streak+'">'+streak+'</b><span>'+L("दिन स्ट्रीक",streak===1?"Day Streak":"Days Streak",streak===1?"Day Streak":"Days Streak")+'</span></div>'+
      '<div class="goal-stat"><b data-count="'+todayQs+'">'+todayQs+'</b><span>'+L("आज के सवाल","Today's Qs","आज के Qs")+'</span></div>'+
      '<div class="goal-stat"><b data-count="'+acc+'" data-suffix="%">'+acc+'%</b><span>'+t("accuracy")+'</span></div>'+
    '</div>';
  if(resumeSnap){
    const rAns=Object.keys(resumeSnap.answers||{}).length;
    const rTot=(resumeSnap.questions||[]).length;
    h+='<div class="goal-resume-bar"><span class="goal-resume-dot"></span><span>'+esc(resumeSnap.topicName)+" • "+rAns+"/"+rTot+" "+t("answered")+"</span></div>"+
      '<div class="hero-cta hero-cta-big"><button class="btn btn-electric btn-lg" data-act="resume">'+ic("play")+" "+L("जारी रखें (Resume)","Continue / Resume","जारी रखें (Resume)")+" "+ic("chevR")+'</button>'+
      '<button class="btn btn-hero-ghost" data-act="discard-resume">'+t("discard")+"</button></div>";
  }else if(featTest){
    const fsec=sectionById(featTest.section_id);
    h+="<p class='hero-feat'>"+esc(testDisplayTitle(featTest))+" • "+esc(fsec?fsec.name+" • ":"")+qty(testQuestions(featTest).length,"सवाल","Question","Questions")+" • "+featTest.duration_mins+" "+L("मिनट","min","min")+"</p>"+
      '<div class="hero-cta hero-cta-big"><button class="btn btn-electric btn-lg" data-act="start-test" data-id="'+featTest.id+'">'+ic("play")+" "+(mine.attempts.length?L("अभ्यास जारी रखें","Continue Practice","Continue Practice"):t("startNow"))+" "+ic("chevR")+'</button>'+
      '<button class="btn btn-hero-ghost" data-act="open-section" data-id="foundation">'+ic("layers")+" "+t("foundation")+"</button></div>";
  }else if(feat){
    h+="<p class='hero-feat'>"+esc(feat.sec.name)+" • "+esc(feat.t.name)+" • "+qty(feat.qs,"सवाल तैयार","question ready","questions ready")+
      (feat.pct!=null?" • "+t("yourScore")+" "+feat.pct+"% — "+L("इसे बेहतर करो","improve it","इसे बेहतर करो"):"")+"</p>"+
      '<div class="hero-cta hero-cta-big"><button class="btn btn-electric btn-lg" data-act="start-setup" data-id="'+feat.sec.id+'" data-topic="'+feat.t.id+'">'+ic("play")+" "+t("startNow")+" "+ic("chevR")+'</button>'+
      '<button class="btn btn-hero-ghost" data-act="open-section" data-id="foundation">'+ic("layers")+" "+t("foundation")+"</button></div>";
  }else{
    h+="<p class='hero-feat'>"+t("testsSoon")+"</p>"+
      '<div class="hero-cta hero-cta-big"><button class="btn btn-electric btn-lg" data-act="scroll-jobs">'+t("browseCat")+" "+ic("chevR")+"</button>"+
      '<button class="btn btn-hero-ghost" data-act="open-section" data-id="foundation">'+ic("layers")+" "+t("foundation")+"</button></div>";
  }
  h+='</div><img class="featured-logo" src="icon.svg" alt=""></div>';
  /* 3) Foundation First */
  h+=foundationCardHTML();
  /* 4) Quick Revision Strip (Mistakes + Bookmarks — only the two shortcuts NOT in bottom nav) */
  h+='<div class="quick-rev-strip" role="navigation" aria-label="'+L("त्वरित दोहराव","Quick Revision","Quick Revision")+'">'+
    '<button class="qrev-card" data-act="open-mistakes"><span class="stat-ic st-3">'+ic("note")+'</span><span class="qrev-txt"><b>'+t("mistakesCopy")+'</b><span>'+(wrong?qty(wrong,"गलत सवाल बाकी","mistake pending","mistakes pending"):L("कोई गलती बाकी नहीं","All clear","कोई mistake नहीं"))+'</span></span>'+(wrong?'<span class="qrev-badge red">'+wrong+'</span>':ic("chevR"))+'</button>'+
    '<button class="qrev-card" data-act="nav" data-v="bookmarks"><span class="stat-ic st-2">'+ic("bookmark")+'</span><span class="qrev-txt"><b>'+t("bookmarks")+'</b><span>'+qty(bm,"बचाए सवाल","saved","saved")+'</span></span>'+(bm?'<span class="qrev-badge blue">'+bm+'</span>':ic("chevR"))+'</button></div>';
  /* 5) Recommended Next Tests (in chapter order) */
  const nextTests=pubTests.filter(mt=>!isTestDone(mt));
  const recTests=(nextTests.length?nextTests:pubTests).slice(0,3);
  const recItems=[
    ...recTests.map(mt=>mockTestCard(mt)),
    ...rec.slice(0,Math.max(0,3-recTests.length)).map(r=>{
      const meta=sectionMeta(r.sec);
      return '<div class="list-item rec-item"><span class="exam-ic sm '+meta.cls+'">'+ic(meta.icon)+"</span>"+
        '<span class="attempt-main"><b>'+esc(r.sec.name)+'</b><span>'+esc(r.t.name)+" • "+qty(r.qs,"सवाल","Question","Questions")+
        (r.pct!=null?" • "+t("yourScore")+" "+r.pct+"%":"")+'</span></span>'+
        '<button class="btn btn-primary sm" data-act="start-setup" data-id="'+r.sec.id+'" data-topic="'+r.t.id+'">'+t("startTest")+'</button></div>';
    })
  ];
  if(recItems.length){
    h+=secHead(t("recommended"),L("अगले अध्याय क्रम से — जहाँ छोड़ा था, वहीं से आगे","Next chapters in order, from where you left off","अगले chapters क्रम से — जहाँ छोड़ा था, वहीं से आगे"),
       '<button class="btn btn-ghost sm" data-act="nav" data-v="practice">'+t("seeAll")+'</button>');
    h+='<div class="list">'+recItems.join("")+"</div>";
  }else{
    h+='<div class="slim-empty">'+ic("target")+'<span><b>'+t("recommended")+'</b> — '+t("recEmpty")+'</span></div>';
  }
  /* 6) Other exam categories as compact chips */
  h+='<div id="jobsAnchor"></div>'+secHead(t("categories"),L("अन्य परीक्षा श्रेणियाँ — चुनिए और शुरू कीजिए","Other exam categories — tap to explore","अन्य exam categories — tap करके चुनिए"),
     '<button class="btn btn-ghost sm" data-act="nav" data-v="exams">'+t("viewAll")+'</button>');
  h+='<div class="home-cat-chips" role="navigation" aria-label="'+esc(t("categories"))+'">'+categories().map(c=>{
    const meta=catMeta(c.name),exams=examsOf(c.id);
    const qs=exams.reduce((n,e)=>n+sectionPublishedQCount(e.id),0);
    return '<button class="home-cat-chip '+meta.cls+'" data-act="open-category" data-id="'+c.id+'" data-name="'+esc(c.name.toLowerCase())+'">'+
      '<span class="hcc-ic">'+ic(meta.icon)+'</span><span class="hcc-name">'+esc(c.name)+'</span>'+
      (qs?'<span class="hcc-cnt">'+qs+'</span>':'<span class="hcc-soon">'+L("जल्द","Soon","Soon")+"</span>")+"</button>";
  }).join("")+"</div>";
  if(mine.attempts.length){
    h+='<div class="sec-head"><h2>'+t("recent")+'</h2><div class="sp"></div><button class="btn btn-ghost sm" data-act="nav" data-v="history">'+t("viewAll")+'</button></div><div class="list">'+
      mine.attempts.slice(0,3).map(attemptItem).join("")+"</div>";
  }
  return h+"</div>";
}

function attemptItem(a){
  const d=new Date(a.created_at||a.date);
  const sc=attemptScore(a);
  const pct=sc.pct;
  const marksLine=sc.marks+"/"+sc.maxMarks+" "+L("अंक","marks","marks")+
    (sc.marks!==sc.correct||sc.maxMarks!==sc.total?" ("+sc.correct+"/"+sc.total+" "+t("correct")+")":"");
  return '<button class="list-item attempt-item" data-act="open-attempt" data-id="'+a.id+'">'+
    '<span class="ring ring-sm '+(pct>=60?"ring-good":pct>=40?"ring-mid":"ring-bad")+'" style="--p:'+pct+'"><span>'+pct+'%</span></span>'+
    '<span class="attempt-main"><b>'+esc(a.section_name)+'</b><span>'+esc(a.topic_name)+" • "+
    d.toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"Asia/Kolkata"})+" • "+
    marksLine+" • "+fmtTime(a.time_sec||0)+"</span></span>"+
    '<span class="exam-chev">'+ic("chevR")+'</span></button>';
}
function categoryCard(c,i){
  const meta=catMeta(c.name),exams=examsOf(c.id);
  const qs=exams.reduce((n,e)=>n+sectionPublishedQCount(e.id),0);
  const names=exams.slice(0,3).map(e=>e.name.replace(/^SSC /,""));
  return '<button class="category-card '+meta.cls+'" style="--i:'+(i||0)+'" data-act="open-category" data-id="'+c.id+'" data-name="'+esc(c.name.toLowerCase())+'">'+
    '<span class="cat-top"><span class="exam-ic">'+ic(meta.icon)+'</span><span class="cat-count">'+qty(exams.length,"परीक्षा प्रकार","exam type","exam types")+'</span></span><b>'+esc(c.name)+'</b>'+
    '<span class="cat-names">'+names.map(n=>"<i>"+esc(n)+"</i>").join("")+(exams.length>3?"<i>+"+(exams.length-3)+"</i>":"")+"</span>"+
    "<span>"+(qs?qty(qs,"सवाल तैयार","question ready","questions ready"):t("testsComingSoon"))+'</span></button>';
}
function categoryCompactCard(c){
  const meta=catMeta(c.name),exams=examsOf(c.id);
  return '<button class="cat-compact '+meta.cls+'" data-act="open-category" data-id="'+c.id+'" data-name="'+esc(c.name.toLowerCase())+'">'+
    '<span class="exam-ic sm '+meta.cls+'">'+ic(meta.icon)+'</span>'+
    '<span class="cc-main"><b>'+esc(c.name)+'</b><span>'+qty(exams.length,"परीक्षा","exam","exams")+' • '+L("जल्द","Soon","Soon")+'</span></span></button>';
}
function categoryHTML(id){
  const c=sectionById(id);if(!c||c.kind!=="category"){view={name:"exams"};return examsHTML();}
  const meta=catMeta(c.name),exams=examsOf(id);
  const totalQs=exams.reduce((n,e)=>n+(isAdmin()?sectionQCount(e.id):sectionPublishedQCount(e.id)),0);
  let h=breadcrumb([{label:t("home"),act:"nav",v:"home"},{label:t("exams"),act:"nav",v:"exams"},{label:c.name}])+
    '<div class="section-hero '+meta.cls+'"><span class="section-ic">'+ic(meta.icon)+'</span>'+
    '<div class="section-hero-main"><h2>'+esc(c.name)+"</h2><p>"+L("अभ्यास शुरू करने के लिए अपनी परीक्षा चुनिए।","Choose your exam to start practice.","Practice शुरू करने के लिए अपना exam चुनिए।")+"</p>"+
    '<div class="meta"><span class="chip chip-light">'+qty(exams.length,"परीक्षा","Exam","Exams")+'</span>'+
    '<span class="chip chip-light">'+qty(totalQs,"सवाल","Question","Questions")+'</span></div></div></div>';
  h+=secHead(t("exams"),L("परीक्षा चुनिए, फिर विषय और परीक्षण","Pick an exam, then subject and tests","Exam चुनिए, फिर subject और tests"),
     (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-job" data-parent="'+id+'">'+ic("plus")+" "+L("परीक्षा जोड़ें","Add Exam","Add Exam")+"</button>":""));
  h+=exams.length?'<div class="jobstrip">'+exams.map((e,i)=>sectionCard(e,i)).join("")+"</div>"
    :'<div class="empty">'+emptyArt("target")+'<b>'+L("अभी कोई परीक्षा नहीं है","No exams yet","अभी कोई exam नहीं है")+'</b><span>'+L("परीक्षाएँ यहाँ दिखेंगी।","Exams will appear here.","Exams यहाँ दिखेंगे।")+'</span></div>';
  return h;
}
function examsHTML(){
  const allCats=categories();
  const readyCats=allCats.filter(c=>examsOf(c.id).reduce((n,e)=>n+sectionPublishedQCount(e.id),0)>0);
  const soonCats=allCats.filter(c=>examsOf(c.id).reduce((n,e)=>n+sectionPublishedQCount(e.id),0)===0);
  let h='<div class="page-head"><span class="page-ic">'+ic("target")+'</span><div><h2>'+t("exams")+'</h2><p>'+L("नींव सबसे पहले, फिर सभी सरकारी परीक्षा श्रेणियाँ एक जगह।","Foundation first, then all government exam categories in one place.","Foundation सबसे पहले, फिर सभी सरकारी exam categories एक जगह।")+'</p></div></div>';
  h+='<div class="searchbar" style="margin-bottom:14px">'+ic("search")+'<input id="examSearch" aria-label="Search exams" placeholder="'+L("श्रेणी या परीक्षा खोजिए…","Search category or exam…","Search category or exam…")+'" autocomplete="off"></div><div id="examSearchResults"></div><div id="examsBody">';
  h+=foundationCardHTML();
  if(readyCats.length){
    h+=secHead(t("govExams"),L("तैयार परीक्षा श्रेणियाँ — अभी अभ्यास शुरू करें","Ready exam categories — start practicing now","तैयार exam categories — अभी practice शुरू करें"));
    h+='<div class="category-grid">'+readyCats.map((c,i)=>categoryCard(c,i)).join("")+"</div>";
  }
  if(soonCats.length){
    h+=secHead(readyCats.length?L("जल्द आ रही श्रेणियाँ","Coming Soon Categories","Coming Soon Categories"):t("govExams"),
      L("ढाँचा तैयार है — प्रमाणित सवाल चरणबद्ध जुड़ेंगे","Structure ready — verified questions arriving phase-wise","Structure तैयार है — verified questions जल्द जुड़ेंगे"),
      '<span class="chip">'+qty(soonCats.length,"श्रेणी","category","categories")+'</span>');
    h+='<div class="cat-compact-grid">'+soonCats.map(categoryCompactCard).join("")+"</div>";
  }
  return h+"</div>";
}
function practiceHTML(){
  const wrong=wrongQuestions().length;
  const bm=visibleBookmarkedQuestions().length;
  const pubTests=readyPublishedTests();
  let h='<div class="page-head"><span class="page-ic">'+ic("zap")+'</span><div><h2>'+t("practice")+'</h2><p>'+L("दोहराव और अध्याय-वार परीक्षण पुस्तकालय।","Revision and chapter-wise mock test library.","Revision और chapter-wise mock test library।")+'</p></div></div>';
  /* Compact Revision strip so test cards appear immediately above the fold */
  h+='<div class="quick-rev-strip" style="margin-top:4px">'+
    '<button class="qrev-card" data-act="open-mistakes"><span class="stat-ic st-3">'+ic("note")+'</span><span class="qrev-txt"><b>'+t("mistakesCopy")+'</b><span>'+(wrong?qty(wrong,"दोहराव के लिए","to revise","to revise"):L("कोई गलती नहीं","No mistakes","कोई mistake नहीं"))+'</span></span>'+(wrong?'<span class="qrev-badge red">'+wrong+'</span>':ic("chevR"))+'</button>'+
    '<button class="qrev-card" data-act="nav" data-v="bookmarks"><span class="stat-ic st-2">'+ic("bookmark")+'</span><span class="qrev-txt"><b>'+t("bookmarks")+'</b><span>'+qty(bm,"बचाए सवाल","saved","saved")+'</span></span>'+(bm?'<span class="qrev-badge blue">'+bm+'</span>':ic("chevR"))+'</button></div>';
  if(pubTests.length){
    let filtered=practiceTypeFilter==="all"?pubTests.slice():pubTests.filter(t=>t.test_type===practiceTypeFilter);
    if(practiceEraFilter!=="all")filtered=filtered.filter(t=>{const e=eraOfTest(t);return e&&e.key===practiceEraFilter;});
    if(practiceSearch)filtered=filtered.filter(t=>{const e=eraOfTest(t);
      return matchesSearch(t.title+" "+(sectionById(t.section_id)||{}).name+" "+(e?e.hi+" "+e.en:""),practiceSearch);});
    if(practiceAttemptFilter==="attempted")filtered=filtered.filter(t=>!!attemptStatsForTest(t));
    if(practiceAttemptFilter==="fresh")filtered=filtered.filter(t=>!attemptStatsForTest(t));
    if(practiceSort==="questions")filtered.sort((a,b)=>testQuestions(b).length-testQuestions(a).length);
    else if(practiceSort==="duration")filtered.sort((a,b)=>(a.duration_mins||0)-(b.duration_mins||0));
    else if(practiceSort==="title")filtered.sort((a,b)=>String(a.title).localeCompare(String(b.title)));
    else filtered=sortChapterOrder(filtered);
    const grouped=practiceSort==="chapter"&&practiceEraFilter==="all"&&!practiceSearch;
    const activeExtras=(practiceTypeFilter!=="all"?1:0)+(practiceSort!=="chapter"?1:0)+(practiceAttemptFilter!=="all"?1:0);
    const countChip=filtered.length===pubTests.length?qty(pubTests.length,"परीक्षण","Test","Tests"):filtered.length+" / "+qty(pubTests.length,"परीक्षण","Test","Tests");
    h+=secHead(testsHeading(pubTests,false),
      L("काल अनुसार क्रम में — प्राचीन, मध्यकालीन, आधुनिक, विश्व व विशेष","Grouped by era — Ancient, Medieval, Modern, World & Special","Era अनुसार क्रम में — Ancient, Medieval, Modern, World & Special"),
      '<span class="chip chip-accent">'+countChip+"</span>")+
      eraFilterChips(pubTests,practiceEraFilter,"practice-era")+
      '<div class="lib-search-row"><div class="searchbar">'+ic("search")+'<input id="practiceSearch" aria-label="Search tests" placeholder="'+L("अध्याय खोजिए… जैसे सिंधु, मुगल, बिहार","Search chapter… e.g. Indus, Mughal, Bihar","Chapter खोजिए… जैसे सिंधु, मुगल, बिहार")+'" value="'+esc(practiceSearch)+'"></div>'+
      '<details class="lib-filters"'+(activeExtras?" open":"")+'><summary class="lib-filter-btn">'+ic("list")+" "+L("फ़िल्टर","Filters","Filters")+(activeExtras?' <i class="lf-cnt">'+activeExtras+"</i>":"")+'</summary>'+
      '<div class="lib-filter-panel">'+
        '<div class="chips-row" style="padding:0 0 8px">'+
        [["all",t("all")+" ("+pubTests.length+")"],...Object.keys(TEST_TYPES).filter(k=>pubTests.some(t=>t.test_type===k)).map(k=>[k,testTypeLabel(k)])].map(([k,lb])=>
          '<button class="filter-chip'+(practiceTypeFilter===k?" on":"")+'" data-act="practice-filter" data-f="'+k+'">'+esc(lb)+"</button>").join("")+'</div>'+
        '<div class="lib-selects">'+
          '<select id="practiceSort" aria-label="Sort tests"><option value="chapter"'+(practiceSort==="chapter"?" selected":"")+'>'+L("अध्याय क्रम","Chapter order","Chapter order")+'</option><option value="title"'+(practiceSort==="title"?" selected":"")+'>'+L("नाम","Title","Title")+'</option><option value="questions"'+(practiceSort==="questions"?" selected":"")+'>'+L("सवाल","Questions","Questions")+'</option><option value="duration"'+(practiceSort==="duration"?" selected":"")+'>'+L("समय","Duration","Duration")+'</option></select>'+
          '<select id="practiceAttempt" aria-label="Attempt filter"><option value="all"'+(practiceAttemptFilter==="all"?" selected":"")+'>'+t("all")+'</option><option value="fresh"'+(practiceAttemptFilter==="fresh"?" selected":"")+'>'+L("नए","Not attempted","Not attempted")+'</option><option value="attempted"'+(practiceAttemptFilter==="attempted"?" selected":"")+'>'+L("दिए हुए","Attempted","Attempted")+'</option></select>'+
        '</div></div></details></div>'+
      (filtered.length?(grouped?groupedTestsHTML(filtered,mockTestCard):'<div class="list">'+filtered.map(mockTestCard).join("")+"</div>")
        :'<div class="slim-empty">'+ic("search")+'<span>'+L("कोई परीक्षण नहीं मिला — खोज या फ़िल्टर बदलकर देखिए।","No tests found — try another search or filter.","कोई test नहीं मिला — search या filter बदलकर देखिए।")+'</span></div>');
  }
  return h;
}
/* ---------------- section / topic ---------------- */
function sectionTestCard(mt,meta){
  const qCnt=testQuestions(mt).length;
  const st=attemptStatsForTest(mt);
  return '<div class="list-item rec-item test-lib-card'+(st?" is-done":"")+'">'+testRingHTML(st,meta,mt.test_type==="pyq"?"calendar":"target")+
    '<span class="attempt-main"><b>'+esc(testDisplayTitle(mt))+'</b>'+
    '<span>'+esc(testTypeLabel(mt.test_type))+" • "+qty(qCnt,"सवाल","Question","Questions")+" • "+mt.duration_mins+" "+L("मिनट","min","min")+" • +"+mt.marks_per_q+(mt.neg_mark?"/-"+mt.neg_mark:"")+
    (isAdmin()&&mt.status!=="published"?" • "+L("मसौदा","Draft","Draft"):"")+'</span>'+
    (st?'<span class="done-badge">'+ic("check")+" "+L("पूर्ण","Completed","Completed")+" • "+L("श्रेष्ठ","Best","Best")+" "+st.best+"%"+(st.n>1?" ("+qty(st.n,"बार","try","tries")+")":"")+"</span>":"")+'</span>'+
    (isAdmin()?'<button class="btn btn-ghost sm" data-act="edit-test" data-id="'+mt.id+'">'+t("edit")+'</button>':"")+
    (qCnt?'<button class="btn btn-primary sm" data-act="start-test" data-id="'+mt.id+'">'+(st?L("फिर दें","Retry","Retry"):t("start"))+'</button>':'<span class="chip">'+L("सवाल नहीं","No Qs","No Qs")+'</span>')+"</div>";
}
function sectionHTML(id){
  const s=sectionById(id);if(!s){view={name:"home"};return homeHTML();}
  const topics=orderedTopics(id);
  const meta=sectionMeta(s);
  const secTests=sortChapterOrder(testsOfSection(id));
  const totalQ=sectionQCount(id);
  const pubQ=sectionPublishedQCount(id);
  const secAtts=mine.attempts.filter(a=>a.section_name===s.name);
  const parent=s.parent_id?sectionById(s.parent_id):null;
  let h=breadcrumb(parent
    ?[{label:t("home"),act:"nav",v:"home"},{label:t("exams"),act:"nav",v:"exams"},{label:parent.name,act:"open-category",id:parent.id},{label:s.name}]
    :[{label:t("home"),act:"nav",v:"home"},{label:t("exams"),act:"nav",v:"exams"},{label:sectionLabel(s.name)}])+
    '<div class="section-hero '+meta.cls+'"><span class="section-ic">'+ic(meta.icon)+'</span>'+
    '<div class="section-hero-main"><h2>'+esc(sectionLabel(s.name))+"</h2><p>"+
    (s.kind==="foundation"?L("मूल बातों से शुरुआत — विषय अनुसार नींव का अभ्यास","Start with the basics — subject-wise foundation practice","Basics से शुरुआत — subject-wise foundation practice"):(secTests.some(x=>x.test_type==="pyq")?L("पूरे मॉक, पिछले प्रश्नपत्र और विषय अनुसार अभ्यास","Full mocks, PYQs & subject-wise practice","Full mocks, PYQs & subject-wise practice"):L("मॉक परीक्षण और विषय अनुसार अभ्यास","Mock tests & subject-wise practice","Mock tests & subject-wise practice")))+"</p>"+
    '<div class="meta"><span class="chip chip-light">'+qty(topics.length,"विषय","Subject","Subjects")+'</span>'+
    '<span class="chip chip-light">'+(isAdmin()&&totalQ!==pubQ?pubQ+"/"+totalQ+" "+t("questions"):qty(pubQ,"सवाल","Question","Questions"))+'</span>'+
    (secTests.length?'<span class="chip chip-light">'+qty(secTests.length,"परीक्षण","Test","Tests")+'</span>':"")+
    (secAtts.length?'<span class="chip chip-light">'+L("औसत स्कोर","Avg score","Avg score")+" "+prepPct(s.name)+"% ("+qty(secAtts.length,"परीक्षण","test","tests")+")</span>":"")+'</div></div></div>';
  if(pubQ>0||(isAdmin()&&totalQ>0))
    h+='<button class="btn btn-accent block btn-lg" style="margin-top:16px" data-act="start-setup" data-id="'+id+'" data-topic="">'+ic("play")+" "+L("अपना मॉक परीक्षण शुरू करें","Start Custom Mock Test","Start Custom Mock Test")+'</button>';
  /* 1) Subjects first — what to study, in study order, honest counts. */
  h+=secHead(L("विषय","Subjects","विषय"),
    s.kind==="foundation"
      ?L("तैयार विषय पहले — खाली विषयों में सवाल जल्द आएँगे","Ready subjects first — empty ones are coming soon","तैयार subjects पहले — खाली subjects में questions जल्द आएँगे")
      :L("विषय चुनिए, उसके सवाल और अभ्यास मिलेगा","Pick a subject for its questions and practice","Subject चुनिए, उसके questions और practice मिलेगा"),
    (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-topic" data-id="'+id+'">'+ic("plus")+" "+L("विषय जोड़ें","Add Subject","Add Subject")+"</button>":""));
  h+=topics.length?'<div class="topic-grid">'+topics.map((tp,i)=>{
      const n=questionsOf(tp.id).length;
      const pubN=publishedQuestionsOf(tp.id).length;
      const tMeta=SUBJECT_META[tp.name]||{icon:"layers",cls:"sb-gk"};
      const tpTests=secTests.filter(mt=>mt.topic_id===tp.id).length;
      return '<div class="topic-card '+tMeta.cls+(pubN?"":" tile-empty")+'" style="--i:'+i+'"><button class="topic-main" data-act="open-topic" data-id="'+tp.id+'">'+
        '<span class="subject-ic">'+ic(tMeta.icon)+'</span><span class="topic-text"><b>'+esc(subjectLabel(tp.name))+"</b><span>"+
        (isAdmin()&&n!==pubN?pubN+" "+L("प्रकाशित","published","published")+" / "+n+" "+L("कुल","total","total")
          :pubN?qty(pubN,"सवाल तैयार","question ready","questions ready")+(tpTests?" • "+qty(tpTests,"परीक्षण","Test","Tests"):"")
          :t("testsComingSoon"))+'</span></span></button>'+
        '<div class="topic-actions">'+
        (isAdmin()?'<button class="btn btn-danger sm" data-act="del-topic" data-id="'+tp.id+'">'+t("del")+'</button>':"")+"</div></div>";
    }).join("")+"</div>"
    :'<div class="empty">'+emptyArt("layers")+'<b>'+L("अभी कोई परीक्षण नहीं है","No tests yet","अभी कोई test नहीं है")+'</b><span>'+(isAdmin()?L("इस परीक्षा को शुरू करने के लिए विषय/अध्याय और सवाल जोड़िए।","Add subjects/chapters and questions to start this exam.","इस exam को शुरू करने के लिए subjects/chapters और questions जोड़िए।"):L("इस परीक्षा की सामग्री जल्द आ रही है।","Content for this exam is coming soon.","इस exam का content जल्द आ रहा है।"))+'</span></div>';
  /* 2) Tests — chapter tests grouped by era, with era filter + search. */
  if(secTests.length||isAdmin()){
    let shown=secTests;
    if(sectionEraFilter!=="all")shown=shown.filter(mt=>{const e=eraOfTest(mt);return e&&e.key===sectionEraFilter;});
    if(sectionSearch)shown=shown.filter(mt=>{const e=eraOfTest(mt);
      return matchesSearch(mt.title+" "+(e?e.hi+" "+e.en:""),sectionSearch);});
    const secCountChip=shown.length===secTests.length?qty(secTests.length,"परीक्षण","Test","Tests"):shown.length+" / "+qty(secTests.length,"परीक्षण","Test","Tests");
    h+=secHead(testsHeading(secTests,true),
      secTests.some(mt=>eraOfTest(mt))
        ?L("अध्याय क्रम में, काल अनुसार समूह — प्राचीन → मध्यकालीन → आधुनिक → विश्व","In chapter order, grouped by era — Ancient → Medieval → Modern → World","Chapter क्रम में, era अनुसार group — Ancient → Medieval → Modern → World")
        :L("तैयार परीक्षण, क्रम से","Ready tests, in order","तैयार tests, क्रम से"),
      (isAdmin()?'<button class="btn btn-ghost sm" data-act="add-test" data-id="'+id+'">'+ic("plus")+" "+L("परीक्षण / पिछले प्रश्नपत्र जोड़ें","Add Test / PYQ","Add Test / PYQ")+"</button>"
        :'<span class="chip chip-accent">'+secCountChip+"</span>"));
    if(secTests.length){
      h+=eraFilterChips(secTests,sectionEraFilter,"section-era");
      if(secTests.length>6)
        h+='<div class="searchbar" style="margin:4px 0 14px">'+ic("search")+'<input id="sectionSearch" aria-label="Search tests" placeholder="'+
          L("अध्याय या काल खोजिए… जैसे सिंधु, मुगल, प्राचीन","Search chapter or era… e.g. Indus, Mughal, Ancient","Chapter या era खोजिए… जैसे सिंधु, मुगल, Ancient")+
          '" value="'+esc(sectionSearch)+'"></div>';
      h+=shown.length
        ?(sectionEraFilter==="all"&&!sectionSearch
            ?groupedTestsHTML(shown,mt=>sectionTestCard(mt,meta))
            :'<div class="list">'+shown.map(mt=>sectionTestCard(mt,meta)).join("")+"</div>")
        :'<div class="slim-empty">'+ic("search")+'<span>'+L("कोई परीक्षण नहीं मिला — खोज या काल बदलकर देखिए।","No tests found — try another search or era.","कोई test नहीं मिला — search या era बदलकर देखिए।")+'</span></div>';
    }else{
      h+='<p class="muted small">'+L("अभी कोई तैयार मॉक परीक्षण/पिछला प्रश्नपत्र नहीं है। समय, अंक और ऋणात्मक अंक तय करने के लिए + परीक्षण जोड़ें दबाइए।","No configured mock tests/PYQs yet. Tap + Add Test / PYQ to set duration, marks & negative marking.","अभी कोई configured mock test/PYQ नहीं है। Duration, marks और negative marking तय करने के लिए + Add Test / PYQ दबाइए।")+'</p>';
    }
  }
  if(isAdmin()&&s.kind!=="foundation")
    h+='<div style="margin-top:26px;text-align:center"><button class="btn btn-danger sm" data-act="del-section" data-id="'+id+'">'+L("यह भाग हटाएँ","Delete this section","Delete this section")+'</button></div>';
  return h;
}
function topicHTML(id){
  const tp=topicById(id);if(!tp){view={name:"home"};return homeHTML();}
  const s=sectionById(tp.section_id);
  const allQs=questionsOf(id);
  const pubN=publishedQuestionsOf(id).length;
  const meta=SUBJECT_META[tp.name]||{icon:"book",cls:"sb-gk"};
  const parent=s&&s.parent_id?sectionById(s.parent_id):null;
  /* Chapters inside this subject (History: 34 chapters by topic tag),
     in book order, with honest per-chapter counts. */
  const chapters=[];
  const byTag=new Map();
  for(const q of allQs){
    const tag=q.topic_tag||"";
    if(!byTag.has(tag)){byTag.set(tag,[]);chapters.push(tag);}
    byTag.get(tag).push(q);
  }
  chapters.sort((a,b)=>(chapterNoOf(a)??9999)-(chapterNoOf(b)??9999)||a.localeCompare(b));
  const hasChapters=chapters.length>1;
  const chapQs=hasChapters&&topicChapterFilter!=="all"?(byTag.get(topicChapterFilter)||[]):allQs;
  const qs=topicSearch?chapQs.filter(q=>matchesSearch((q.question||"")+" "+(q.question_hi||"")+" "+(q.topic_tag||"")+" "+((q.options||[]).join(" "))+" "+((q.options_hi||[]).join(" ")),topicSearch)):chapQs;
  let h=breadcrumb(parent
    ?[{label:t("exams"),act:"nav",v:"exams"},{label:parent.name,act:"open-category",id:parent.id},{label:s.name,act:"open-section",id:s.id},{label:subjectLabel(tp.name)}]
    :[{label:t("home"),act:"nav",v:"home"},{label:s?sectionLabel(s.name):t("exams"),act:s?"open-section":"nav",id:s?s.id:null,v:s?null:"exams"},{label:subjectLabel(tp.name)}])+
    '<div class="topic-hero '+meta.cls+'"><span class="subject-ic lg">'+ic(meta.icon)+'</span><div><h2>'+esc(subjectLabel(tp.name))+"</h2>"+
    '<p>'+esc(s?sectionLabel(s.name):"")+" • "+(isAdmin()&&allQs.length!==pubN?pubN+" "+L("प्रकाशित","published","published")+" / "+allQs.length+" "+L("कुल","total","total"):qty(allQs.length,"सवाल","Question","Questions"))+
    (hasChapters?" • "+qty(chapters.length,"अध्याय","chapter","chapters"):"")+'</p></div></div>';
  if(pubN||(isAdmin()&&allQs.length))
    h+='<button class="btn btn-accent block" style="margin-top:16px" data-act="start-setup" data-id="'+tp.section_id+'" data-topic="'+id+'">'+ic("play")+" "+L("मॉक परीक्षण शुरू करें","Start Mock Test","Start Mock Test")+'</button>';
  if(isAdmin())
    h+='<div class="row" style="margin-top:12px"><button class="btn btn-ghost" style="flex:1" data-act="add-question" data-id="'+id+'">'+ic("plus")+" "+L("सवाल जोड़ें","Add Question","Add Question")+'</button>'+
       '<button class="btn btn-ghost" style="flex:1" data-act="import" data-id="'+id+'">'+ic("download")+" "+L("एक साथ आयात","Bulk Import","Bulk Import")+'</button></div>';
  const qCountChip=topicSearch?(qs.length+" / "+qty(chapQs.length,"सवाल","Question","Questions")):qty(qs.length,"सवाल","Question","Questions");
  h+=secHead(t("questions"),
    hasChapters?L("अध्याय क्रम में — अध्याय चुनकर सिर्फ़ उसी के सवाल देखिए","In chapter order — pick a chapter to see only its questions","Chapter क्रम में — chapter चुनकर सिर्फ़ उसी के questions देखिए"):"",
    '<span class="chip chip-accent">'+qCountChip+"</span>");
  if(!allQs.length)
    h+='<div class="empty coming-soon-card"><span class="cs-pill">'+ic("clock")+" "+L("जल्द आ रहा है","Coming Soon","Coming Soon")+'</span>'+emptyArt("layers")+'<b>'+esc(subjectLabel(tp.name))+" — "+L("सामग्री तैयार हो रही है","Content in preparation","Content तैयार हो रहा है")+'</b><span>'+(isAdmin()?L("सवाल एक-एक करके जोड़िए या एक साथ आयात कीजिए।","Add questions one by one or bulk import them.","सवाल एक-एक करके जोड़िए या bulk import कीजिए।"):L("इस विषय के प्रमाणित सवाल और अध्याय परीक्षण जल्द जोड़े जाएँगे। तब तक इतिहास के 34 अध्याय परीक्षणों का अभ्यास करें।","Verified questions and chapter tests for this subject are coming soon. Meanwhile, practice the 34 ready History chapter tests.","इस subject के verified questions जल्द जुड़ेंगे। तब तक History के 34 chapter tests का अभ्यास करें।"))+'</span>'+
      (!isAdmin()?'<button class="btn btn-electric" style="margin-top:16px" data-act="nav" data-v="practice">'+ic("zap")+" "+L("तैयार परीक्षण देखें","Explore Ready Tests","तैयार Tests देखें")+'</button>':"")+'</div>';
  else{
    if(hasChapters){
      h+='<div class="library-tools"><select id="topicChapter" aria-label="'+L("अध्याय चुनिए","Choose chapter","Chapter चुनिए")+'">'+
        '<option value="all"'+(topicChapterFilter==="all"?" selected":"")+'>'+L("सभी अध्याय","All chapters","All chapters")+" ("+allQs.length+")</option>"+
        chapters.map(tag=>'<option value="'+esc(tag)+'"'+(topicChapterFilter===tag?" selected":"")+">"+esc(tag||L("अन्य","Other","Other"))+" ("+byTag.get(tag).length+")</option>").join("")+
        "</select></div>";
    }
    h+='<div class="searchbar" style="margin-bottom:14px">'+ic("search")+'<input id="qSearch" aria-label="Search questions" placeholder="'+L("सवाल खोजिए…","Search questions…","Search questions…")+'" value="'+esc(topicSearch)+'"></div>';
    if(!qs.length){
      h+='<div class="slim-empty">'+ic("search")+'<span>'+t("noResult")+'</span></div>';
    }else{
      const shown=qs.slice(0,topicQShown);
      if(hasChapters&&topicChapterFilter==="all"&&!topicSearch){
        let lastTag=null,idx=0;
        h+='<div class="list" id="qList">';
        for(const q of shown){
          const tag=q.topic_tag||"";
          if(tag!==lastTag){
            lastTag=tag;
            const era=eraOfChapter(chapterNoOf(tag));
            h+='<div class="era-head era-'+(era?era.key:"other")+'"><div class="era-main"><b>'+esc(tag||L("अन्य सवाल","Other questions","Other questions"))+"</b>"+
              (era?'<span>'+esc(eraLabel(era))+"</span>":"")+'</div><span class="chip chip-accent">'+qty(byTag.get(tag).length,"सवाल","Question","Questions")+"</span></div>";
          }
          h+=questionItem(q,idx++,{allowReveal:true});
        }
        h+="</div>";
      }else{
        h+='<div class="list" id="qList">'+shown.map((q,i)=>questionItem(q,i,{allowReveal:true})).join("")+"</div>";
      }
      if(qs.length>topicQShown)
        h+='<button class="btn btn-ghost block" style="margin-top:12px" data-act="q-more">'+L("और सवाल दिखाएँ","Show more questions","और questions दिखाएँ")+" ("+shown.length+"/"+qs.length+")</button>";
    }
  }
  return h;
}
function questionItem(q,i,opts){
  const bm=mine.bookmarks.includes(q.id);
  const disp=qDisplay(q,currentLang());
  const st=q.status||"published";
  const allowReveal=!!(opts&&opts.allowReveal);
  const revealed=isAdmin()||(allowReveal&&revealedQs.has(q.id));
  const hasAnswer=q.answer!=null&&q.answer>=0;
  return '<div class="qcard" data-q="'+esc((q.question+" "+(q.question_hi||"")).toLowerCase())+'"><div class="row" style="flex-wrap:wrap"><span class="chip">Q'+(i+1)+"</span>"+
    (isAdmin()?statusChip(st):"")+
    (q.difficulty?'<span class="chip">'+esc(difficultyLabel(q.difficulty))+"</span>":"")+
    '<div class="sp"></div><button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" aria-label="'+t("bookmarks")+'">'+ic("bookmark")+"</button>"+
    (isAdmin()?'<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">'+t("edit")+'</button>'+
               '<button class="btn btn-danger sm" data-act="del-question" data-id="'+q.id+'">'+t("del")+'</button>':"")+"</div>"+
    '<div class="qtext" style="margin-top:10px">'+esc(disp.question)+"</div>"+
    (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
    disp.options.map((o,oi)=>{
      const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
      return '<div class="opt'+(revealed&&oi===q.answer?" right":"")+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
        (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+"</span></div>";
    }).join("")+
    (q.topic_tag||q.source?'<div class="meta" style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">'+
      (q.topic_tag?'<span class="chip">'+ic("flag")+' '+esc(q.topic_tag)+"</span>":"")+
      (q.source?'<span class="chip chip-accent">'+ic("book")+' '+esc(q.source)+"</span>":"")+"</div>":"")+
    (revealed&&(disp.explanation||disp.secondaryExplanation)
      ?'<div class="exp"><b>'+t("explanation")+':</b> '+esc(disp.explanation||disp.secondaryExplanation)+
        (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+
    '<div class="row" style="margin-top:10px;flex-wrap:wrap">'+
    (!isAdmin()&&allowReveal&&hasAnswer?'<button class="btn btn-ghost sm" data-act="toggle-reveal" data-id="'+q.id+'" aria-expanded="'+revealed+'">'+ic(revealed?"eyeOff":"eye")+" "+(revealed?L("उत्तर छिपाएँ","Hide Answer","Hide Answer"):L("उत्तर देखें","Show Answer","Show Answer"))+'</button>':"")+
    '<button class="btn btn-ghost sm" data-act="report" data-id="'+q.id+'">'+ic("flag")+" "+L("सवाल की शिकायत करें","Report question","Report question")+'</button>'+
    (isAdmin()&&st!=="published"?'<button class="btn btn-primary sm" data-act="q-workflow" data-id="'+q.id+'" data-to="published">'+L("प्रकाशित करें","Publish","Publish")+'</button>':"")+
    "</div></div>";
}

/* ---------------- history / analytics / bookmarks / mistakes / settings ---------------- */
function trendChartSVG(attempts){
  const pts=attempts.slice(0,10).reverse();
  if(pts.length<2)return "";
  const w=320,h=110,pad=18;
  const step=(w-pad*2)/(pts.length-1);
  const coords=pts.map((a,i)=>{
    const pct=attemptScore(a).pct;
    const x=Math.round(pad+i*step);
    const y=Math.round(h-pad-(pct/100)*(h-pad*2));
    return {x,y,pct};
  });
  const poly=coords.map(c=>c.x+","+c.y).join(" ");
  const area=coords[0].x+","+(h-pad)+" "+poly+" "+coords[coords.length-1].x+","+(h-pad);
  return '<div class="qcard" style="margin-bottom:16px"><h3>'+ic("chart")+" "+L("स्कोर का रुझान (पिछले ","Score Trend (Last ","स्कोर का रुझान (पिछले ")+pts.length+" "+L("परीक्षण)","Tests)","Tests)")+'</h3>'+
    '<svg class="trend-svg" viewBox="0 0 '+w+' '+h+'" role="img" aria-label="'+L("हाल के स्कोर का रुझान","Recent score percentage trend","Recent score trend")+'">'+
    '<line x1="'+pad+'" y1="'+(h-pad)+'" x2="'+(w-pad)+'" y2="'+(h-pad)+'" class="tr-grid"/>'+
    '<line x1="'+pad+'" y1="'+(h/2)+'" x2="'+(w-pad)+'" y2="'+(h/2)+'" class="tr-grid"/>'+
    '<polygon points="'+area+'" class="tr-area"/>'+
    '<polyline points="'+poly+'" class="tr-line"/>'+
    coords.map(c=>'<circle cx="'+c.x+'" cy="'+c.y+'" r="4.2" class="tr-dot"><title>'+c.pct+'%</title></circle>'+
      '<text x="'+c.x+'" y="'+Math.max(12,c.y-8)+'" text-anchor="middle" class="tr-lbl">'+c.pct+'%</text>').join("")+
    "</svg></div>";
}
function eraMasteryHTML(){
  const pubTests=readyPublishedTests();
  const rows=HISTORY_ERAS.map(e=>{
    const items=pubTests.filter(mt=>{const x=eraOfTest(mt);return x&&x.key===e.key;});
    if(!items.length)return null;
    const stats=items.map(mt=>attemptStatsForTest(mt)).filter(Boolean);
    const done=stats.length;
    const pct=Math.round(done/items.length*100);
    const avgBest=done?Math.round(stats.reduce((s,x)=>s+x.best,0)/done):null;
    return {e,total:items.length,done,pct,avgBest};
  }).filter(Boolean);
  if(!rows.length)return "";
  return '<div class="qcard era-mastery-card" style="margin-bottom:16px"><h3>'+ic("layers")+" "+L("इतिहास काल-वार प्रगति","History Era Mastery","History Era Mastery")+'</h3>'+
    '<p class="muted small" style="margin-top:4px">'+L("किसी भी काल पर छूकर उसके अध्याय परीक्षण खोलिए","Tap any era to practice its chapter tests","किसी भी era पर tap करके उसके chapter tests खोलें")+'</p>'+
    '<div class="era-mastery-list">'+rows.map(r=>
      '<button class="era-m-row" data-act="open-era-practice" data-era="'+r.e.key+'">'+
      '<div class="era-m-top"><b class="era-m-name">'+esc(eraLabel(r.e))+'</b><span class="era-m-meta">'+r.done+"/"+r.total+" "+L("पूर्ण","done","done")+(r.avgBest!=null?" • "+L("औसत","Avg","Avg")+" "+r.avgBest+"%":"")+'</span></div>'+
      '<div class="progress"><i class="era-bar-'+r.e.key+'" style="--w:'+r.pct+'%"></i></div></button>').join("")+
    '</div></div>';
}
function historyHTML(){
  let h='<div class="page-head"><span class="page-ic">'+ic("history")+'</span><div><h2>'+t("analysis")+'</h2><p>'+L("आपके पिछले मॉक परीक्षण, हफ़्ते का अभ्यास और पूरा विवरण।","Your past mock tests, weekly practice and full review.","आपके पिछले mock tests, हफ़्ते की practice और पूरा review।")+'</p></div></div>';
  h+='<div class="sec-head" style="margin-top:4px"><h2>'+t("weekPractice")+'</h2></div>'+weekStrip();
  h+=eraMasteryHTML();
  if(!mine.attempts.length)return h+'<div class="empty" style="margin-top:14px">'+emptyArt("history")+'<b>'+L("अभी कोई परीक्षण नहीं दिया है","No tests taken yet","अभी कोई test नहीं दिया है")+'</b><span>'+L("पहला मॉक परीक्षण होम से शुरू कीजिए — परिणाम और विश्लेषण यहाँ दिखेगा।","Start your first mock test from Home — result and analysis will appear here.","पहला mock test Home से शुरू कीजिए — result और analysis यहाँ दिखेगा।")+'</span></div>';
  const totalQs=questionsSolved(mine.attempts);
  const avgAcc=weightedAccuracy(mine.attempts);
  const bestPct=Math.max(...mine.attempts.map(a=>attemptScore(a).pct));
  h+='<div class="prep-grid" style="margin-bottom:16px">'+
    '<div class="prep-card"><b class="prep-navy">'+mine.attempts.length+'</b><span>'+t("testsGiven")+'</span></div>'+
    '<div class="prep-card"><b class="prep-navy">'+avgAcc+'%</b><span>'+t("avgAccuracy")+'</span></div>'+
    '<div class="prep-card"><b class="prep-navy">'+bestPct+'%</b><span>'+t("bestScore")+'</span></div>'+
    '<div class="prep-card"><b class="prep-navy">'+totalQs+'</b><span>'+t("questionsSolved")+'</span></div></div>';
  h+=trendChartSVG(mine.attempts);
  // subject-wise weakness heatmap sorted weakest first
  const topicEntries=subjectPerformance(mine.attempts);
  h+='<div class="qcard perf-card" style="margin-bottom:16px"><h3>'+ic("chart")+" "+L("विषय-वार कमज़ोरी हीटमैप","Subject Weakness Heatmap","Subject Weakness Heatmap")+'</h3>'+
    '<div class="heatmap-grid">'+topicEntries.map(tp=>{
      const tier=tp.p>=70?"heat-strong":tp.p>=40?"heat-mid":"heat-weak";
      const tag=tp.p>=70?L("मज़बूत","Strong","Strong"):tp.p>=40?L("सुधार योग्य","Needs Practice","Needs Practice"):L("कमज़ोर","Weak","Weak");
      return '<div class="heat-tile '+tier+'"><div class="heat-top"><b class="heat-name">'+esc(tp.k)+'</b><span class="heat-badge">'+tag+'</span></div>'+
        '<div class="heat-meta"><span>'+qty(tp.n,"परीक्षण","test","tests")+'</span><b>'+tp.p+'%</b></div>'+
        '<div class="progress"><i class="'+(tp.p>=70?"bar-good":tp.p>=40?"bar-mid":"bar-bad")+'" style="--w:'+tp.p+'%"></i></div></div>';
    }).join("")+"</div></div>";
  const examNames=[...new Set(mine.attempts.map(a=>a.section_name).filter(Boolean))];
  if(examNames.length>1){
    h+='<div class="chips-row" style="padding:2px 2px 12px">'+
      [["all",t("all")+" ("+mine.attempts.length+")"],...examNames.map(n=>[n,n])].map(([k,lb])=>
        '<button class="filter-chip'+(historyExamFilter===k?" on":"")+'" data-act="history-filter" data-f="'+esc(k)+'">'+esc(lb)+"</button>").join("")+"</div>";
  }
  const shown=historyExamFilter==="all"?mine.attempts:mine.attempts.filter(a=>a.section_name===historyExamFilter);
  return h+'<div class="sec-head" style="margin-top:10px"><h2>'+t("pastAttempts")+' ('+shown.length+')</h2></div><div class="list">'+shown.map(attemptItem).join("")+"</div>";
}
function bookmarksHTML(){
  const qs=visibleBookmarkedQuestions();
  const allShown=qs.length>0&&qs.every(q=>revealedQs.has(q.id));
  let h='<div class="page-head"><span class="page-ic">'+ic("bookmark")+'</span><div><h2>'+t("bookmarks")+'</h2><p>'+L("तुरंत दोहराव के लिए बचाए हुए सवाल।","Saved questions for quick revision.","तुरंत revision के लिए बचाए हुए सवाल।")+'</p></div></div>';
  if(qs.length){
    h+='<div class="row" style="margin-bottom:16px;flex-wrap:wrap">'+
      '<button class="btn btn-accent" style="flex:1" data-act="start-bookmarks">'+ic("play")+" "+L("बुकमार्क सवालों का अभ्यास करें","Practice Bookmarked Questions","Practice Bookmarked Questions")+'</button>'+
      (!isAdmin()?'<button class="btn btn-ghost" data-act="toggle-reveal-all" aria-pressed="'+allShown+'">'+ic(allShown?"eyeOff":"eye")+" "+(allShown?L("सभी उत्तर छिपाएँ","Hide All Answers","Hide All Answers"):L("सभी उत्तर देखें","Show All Answers","Show All Answers"))+'</button>':"")+
      '</div>';
  }
  return h+(qs.length?'<div class="list">'+qs.map((q,i)=>questionItem(q,i,{allowReveal:true})).join("")+"</div>"
    :'<div class="empty">'+emptyArt("bookmark")+'<b>'+L("अभी कोई बुकमार्क नहीं है","No bookmarks yet","अभी कोई bookmark नहीं है")+'</b><span>'+L("किसी सवाल पर बुकमार्क चिह्न दबाइए, वो यहाँ बच जाएगा।","Tap the bookmark icon on any question and it will be saved here.","किसी सवाल पर bookmark icon दबाइए, वो यहाँ बच जाएगा।")+'</span></div>');
}
function wrongQuestions(){
  return computeMistakes(mine.attempts,visibleQuestions()).map(m=>m.question);
}
/* Retry Incorrect is scoped to ONE attempt: only the questions answered
   wrong in that attempt (skipped do not count), in attempt order,
   de-duplicated. Returns [] when the attempt has no resolvable wrong
   questions so the caller can fall back to the cumulative notebook. */
function attemptWrongQuestions(attempt,visibleQs){
  const qMap=new Map((visibleQs||[]).map(q=>[q.id,q]));
  const seen=new Set(),out=[];
  for(const r of (attempt&&attempt.review)||[]){
    if(!r||!r.questionId||r.picked==null||r.picked<0||r.picked===r.answer)continue;
    if(seen.has(r.questionId))continue;
    seen.add(r.questionId);
    const q=qMap.get(r.questionId);
    if(q)out.push(q);
  }
  return out;
}
function mistakesHTML(){
  const items=computeMistakes(mine.attempts,visibleQuestions());
  let h='<div class="page-head"><span class="page-ic">'+ic("note")+'</span><div><h2>'+t("mistakesCopy")+'</h2><p>'+L("गलत हुए सवाल यहाँ जमा होते हैं — दोहराव में सही करने पर वे अपने-आप हट जाएँगे।","Wrong questions collect here — answer them right in revision and they clear automatically.","गलत हुए सवाल यहाँ जमा होते हैं — revision में सही करने पर वे अपने-आप clear हो जाएँगे।")+'</p></div></div>';
  if(!items.length)return h+'<div class="empty">'+emptyArt("note")+'<b>'+L("अभी कोई गलत सवाल नहीं है","No mistakes yet","अभी कोई गलत सवाल नहीं है")+'</b><span>'+L("मॉक परीक्षण देने के बाद गलत हुए सवाल अपने-आप यहाँ आ जाएँगे, फिर आप उनका दोहराव कर सकेंगे।","After a mock test, wrong questions will appear here automatically for revision.","Mock test देने के बाद गलत हुए सवाल अपने-आप यहाँ आ जाएँगे, फिर आप उनका revision कर सकेंगे।")+'</span><button class="btn btn-accent" style="margin-top:16px" data-act="nav" data-v="exams">'+L("परीक्षाएँ देखिए","Browse Exams","Browse Exams")+'</button></div>';
  h+='<button class="btn btn-accent block" data-act="start-wrong" style="margin-bottom:16px">'+ic("play")+" "+L("सभी ","Revise All ","Revise All ")+items.length+" "+L("गलतियों का दोहराव करें",items.length===1?"Mistake":"Mistakes",items.length===1?"Mistake":"Mistakes")+'</button>';
  h+='<div class="list">'+items.map((m,i)=>{
    const r=m.review,q=m.question;
    const bm=mine.bookmarks.includes(q.id);
    const disp=qDisplay(r,currentLang());
    return '<div class="qcard"><div class="row" style="flex-wrap:wrap"><span class="chip red">'+L("गलती","Mistake","Mistake")+" #"+(i+1)+"</span>"+
      (m.sectionName?'<span class="chip">'+esc(m.sectionName)+"</span>":"")+
      (r.topic_tag?'<span class="chip chip-accent">'+esc(r.topic_tag)+"</span>":"")+
      '<div class="sp"></div><button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" aria-label="'+t("bookmarks")+'">'+ic("bookmark")+"</button>"+
      '<button class="iconbtn light" data-act="report" data-id="'+q.id+'" aria-label="'+L("सवाल की शिकायत करें","Report question","Report question")+'">'+ic("flag")+"</button></div>"+
      '<div class="qtext" style="margin-top:10px">'+esc(disp.question)+"</div>"+
      (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
      disp.options.map((o,oi)=>{
        const stCls=oi===r.answer?" right":oi===r.picked?" wrong":"";
        const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
        return '<div class="opt'+stCls+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
          (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+'</span>'+(stCls?'<span class="opt-tick" aria-hidden="true">'+ic(stCls===" wrong"?"x":"check")+'</span>':"")+"</div>";
      }).join("")+
      (disp.explanation||disp.secondaryExplanation
        ?'<div class="exp"><b>'+t("explanation")+':</b> '+esc(disp.explanation||disp.secondaryExplanation)+
          (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+
      "</div>";
  }).join("")+"</div>";
  return h;
}
function settingsHTML(){
  const wrong=wrongQuestions().length;
  const openReps=isAdmin()?(adminData.reports||[]).filter(r=>(r.status||"open")==="open").length:0;
  const acc=weightedAccuracy(mine.attempts);
  const themePref=themePreference();
  const lang=currentLang();
  const langShort={bi:"Bilingual",hi:"हिन्दी",en:"English"}[lang]||"Bilingual";
  const row=(icon,label,act,extra,cls)=>'<button class="menu-row '+(cls||"")+'" data-act="'+act+'" '+(extra||"")+'>'+
    '<span class="menu-ic">'+ic(icon)+'</span><span class="menu-label">'+label+'</span>'+ic("chevR")+"</button>";
  return '<div class="profile-head"><div class="profile-id"><div class="avatar avatar-lg">'+esc(prettyName().charAt(0).toUpperCase())+"</div>"+
  '<div class="profile-main"><h2>'+esc(prettyName())+"</h2><p>"+levelLabel()+(isAdmin()?" • "+t("admin"):"")+"</p>"+
  '<p class="profile-email">'+esc(me.email)+"</p></div></div>"+
  '<div class="profile-stats"><div><span>'+t("tests")+'</span><b>'+mine.attempts.length+"</b></div>"+
  '<div><span>'+t("accuracy")+'</span><b>'+acc+'%</b></div>'+
  '<div><span>'+t("mistakes")+'</span><b>'+wrong+"</b></div></div></div>"+
  (isAdmin()?secHead(t("admin"),"")+'<div class="menu-card">'+
    row("settings",t("adminPanel")+(openReps?' <span class="menu-badge">'+openReps+"</span>":""),"nav",'data-v="admin"')+"</div>":"")+
  secHead(L("मेरा अभ्यास","My Practice","My Practice"),L("रिकॉर्ड, बुकमार्क और गलतियाँ","Record, bookmarks and mistakes","Record, bookmarks और mistakes"))+
  '<div class="menu-card">'+
  row("list",t("myAttempts"),"nav",'data-v="history"')+
  row("bookmark",t("bookmarks"),"nav",'data-v="bookmarks"')+
  row("note",t("mistakesCopy")+(wrong?' <span class="menu-badge">'+wrong+"</span>":""),"open-mistakes")+
  "</div>"+
  secHead(L("सेटिंग्स","Settings","Settings"),L("भाषा और थीम","Language and theme","Language और theme"))+
  '<div class="menu-card">'+
  row("lang",t("language")+' <span class="menu-val">'+esc(langShort)+"</span>","lang-modal")+
  '<div class="menu-row menu-static theme-row"><span class="menu-ic">'+ic("moon")+'</span><span class="menu-label">'+L("थीम","Theme","Theme")+'</span></div>'+
  '<div class="theme-seg" role="group" aria-label="'+L("थीम चुनें","Choose theme","Theme choose करें")+'">'+
  [["light","sun",L("लाइट","Light","Light")],["dark","moon",L("डार्क","Dark","Dark")],["system","settings",L("सिस्टम","System","System")]]
    .map(o=>'<button data-act="theme" data-t="'+o[0]+'" class="'+(themePref===o[0]?"on":"")+'" aria-pressed="'+(themePref===o[0])+'">'+ic(o[1])+o[2]+"</button>").join("")+
  "</div></div>"+
  secHead(L("सहायता व ऐप","Help & App","Help & App"),"")+
  '<div class="menu-card">'+
  (deferredInstall?row("download",t("installApp"),"install")
    :'<div class="menu-row menu-static"><span class="menu-ic">'+ic("download")+'</span><span class="menu-label">'+t("installApp")+'<small class="menu-sub">'+L("Chrome ⋮ मेनू → होम स्क्रीन पर जोड़ें","Chrome ⋮ menu → Add to Home screen","Chrome ⋮ menu → Add to Home screen")+'</small></span></div>')+
  '<div class="menu-row menu-static"><span class="menu-ic">'+ic("shield")+'</span><span class="menu-label">'+(CLOUD?L("क्लाउड मोड","Cloud Mode","Cloud Mode"):t("localMode"))+'<small class="menu-sub">'+(CLOUD?L("डेटा सभी डिवाइस पर सुरक्षित सिंक होता है","Data syncs securely across devices","Data सभी devices पर sync होता है"):L("डेटा इसी डिवाइस पर सुरक्षित रहता है","Data stays saved on this device","Data इसी device पर saved रहता है"))+'</small></span></div>'+
  row("help",t("help"),"help")+
  row("info",t("about"),"about")+
  "</div>"+
  (isAdmin()?'<div class="qcard" style="margin-top:14px"><h3>'+L("सामग्री का बैकअप","Content Backup","Content Backup")+'</h3>'+
  '<p class="muted small" style="margin:6px 0 0">'+L("सारी सामग्री (नींव, भाग, विषय, सवाल, मॉक परीक्षण) JSON के रूप में निकालें या डालें।","Export or import all content (Foundation, sections, topics, questions, mock tests) as JSON.","सारी content (Foundation, sections, topics, questions, mock tests) JSON के रूप में export या import करें।")+'</p>'+
  '<div class="row" style="margin-top:14px"><button class="btn btn-ghost" style="flex:1" data-act="export">'+ic("download")+" "+L("निकालें","Export","Export")+'</button>'+
  '<button class="btn btn-ghost" style="flex:1" data-act="import-backup">'+ic("download")+" "+L("डालें","Import","Import")+'</button></div>'+
  '<input type="file" id="backupFile" accept="application/json" style="display:none"></div>':"")+
  '<div class="menu-card" style="margin-top:14px">'+
  row("logout",t("logout"),"logout","","menu-danger")+
  "</div>"+
  '<p class="muted small" style="text-align:center;margin-top:18px">'+esc(CFG.APP_NAME||"")+" • v"+esc(CFG.VERSION||"1.0.0")+"</p>";
}

function reviewHTML(review){
  const lang=currentLang();
  return '<div class="list" style="margin-top:12px">'+review.map((r,i)=>{
    const st=r.picked<0?[t("skipped"),"gold"]:r.picked===r.answer?[t("correct"),"green"]:[t("wrong"),"red"];
    const disp=qDisplay(r,lang);
    const bm=r.questionId&&mine.bookmarks.includes(r.questionId);
    const num=r._idx!=null?r._idx+1:i+1;
    return '<div class="qcard"><div class="row" style="flex-wrap:wrap"><span class="chip">Q'+num+'</span><span class="chip '+st[1]+'">'+st[0]+"</span>"+
      (r.time_sec!=null?'<span class="chip">'+ic("clock")+" "+r.time_sec+"s</span>":"")+
      (r.topic_tag?'<span class="chip chip-accent">'+esc(r.topic_tag)+"</span>":"")+
      '<div class="sp"></div>'+
      (r.questionId?'<button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+r.questionId+'" aria-label="'+t("bookmarks")+'">'+ic("bookmark")+"</button>"+
        '<button class="iconbtn light" data-act="report" data-id="'+r.questionId+'" aria-label="'+L("सवाल की शिकायत करें","Report question","Report question")+'">'+ic("flag")+"</button>":"")+"</div>"+
      '<div class="qtext" style="margin-top:10px">'+esc(disp.question)+"</div>"+
      (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
      disp.options.map((o,oi)=>{
        const stCls=oi===r.answer?" right":oi===r.picked?" wrong":"";
        const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
        return '<div class="opt'+stCls+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
          (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+'</span>'+(stCls?'<span class="opt-tick" aria-hidden="true">'+ic(stCls===" wrong"?"x":"check")+'</span>':"")+"</div>";
      }).join("")+
      (disp.explanation||disp.secondaryExplanation
        ?'<div class="exp"><b>'+t("explanation")+':</b> '+esc(disp.explanation||disp.secondaryExplanation)+
          (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+"</div>";
  }).join("")+"</div>";
}
function resultHTML(a){
  if(!a)return homeHTML();
  const sc=attemptScore(a);
  const pct=sc.pct;
  const acc=attemptAccuracy(a);
  const tierCls=pct>=70?"good":pct>=40?"mid":"bad";
  const ringCls="ring-"+tierCls;
  const verdict=pct>=80?L("बहुत बढ़िया!","Excellent!","बहुत बढ़िया!"):pct>=60?L("अच्छा है!","Very Good!","अच्छा है!"):pct>=40?L("अच्छा, आगे बढ़ते रहो","Good, keep going","अच्छा, आगे बढ़ते रहो"):L("अभ्यास जारी रखो","Keep Practicing","अभ्यास जारी रखो");
  const sub=pct>=80?L("आपने परीक्षण सफलतापूर्वक पूरा किया।","You have successfully completed the test.","आपने test सफलतापूर्वक पूरा किया।"):pct>=40?L("गलतियों की कॉपी से दोहराव करो, स्कोर और बढ़ेगा।","Revise from the Mistake Notebook and your score will rise.","गलतियों की Copy से revision करो, score और बढ़ेगा।"):L("हर परीक्षण सीख देता है — गलत सवाल फिर से अभ्यास करो।","Every test teaches something — practice the wrong questions again.","हर test सीख देता है — गलत सवाल फिर से practice करो।");
  // Chapter-wise weakness heatmap from real review data (sorted weakest-first)
  const groups={};
  const indexedRev=(a.review||[]).map((r,_idx)=>({...r,_idx}));
  for(const r of indexedRev){
    const k=r.topic_tag||a.topic_name||L("कुल मिलाकर","Overall","Overall");
    groups[k]=groups[k]||{n:0,c:0,w:0,s:0};groups[k].n++;
    if(r.picked===r.answer)groups[k].c++;
    else if(r.picked>=0)groups[k].w++;
    else groups[k].s++;
  }
  const bars=Object.entries(groups).map(([k,v])=>({k,n:v.n,c:v.c,w:v.w,s:v.s,p:Math.round(v.c/v.n*100)}))
    .sort((x,y)=>x.p-y.p||y.w-x.w);
  // Real pace/speed breakdown for single-chapter attempts (from real per-question r.time_sec)
  const paceBuckets=[];
  if(bars.length===1){
    const answeredRev=indexedRev.filter(r=>r.picked>=0&&typeof r.time_sec==="number");
    const defs=[
      {k:L("तेज़ (≤20 सेकंड)","Fast (≤20s)","Fast (≤20s)"),fn:r=>r.time_sec<=20},
      {k:L("मध्यम (21–45 सेकंड)","Steady (21–45s)","Steady (21–45s)"),fn:r=>r.time_sec>20&&r.time_sec<=45},
      {k:L("धीमा (>45 सेकंड)","Slow (>45s)","Slow (>45s)"),fn:r=>r.time_sec>45}
    ];
    for(const d of defs){
      const items=answeredRev.filter(d.fn);
      if(!items.length)continue;
      const c=items.filter(r=>r.picked===r.answer).length;
      paceBuckets.push({k:d.k,n:items.length,c,w:items.length-c,p:Math.round(c/items.length*100)});
    }
  }
  const revWrong=indexedRev.filter(r=>r.picked>=0&&r.picked!==r.answer).length;
  const revCorrect=indexedRev.filter(r=>r.picked===r.answer).length;
  const revSkipped=indexedRev.filter(r=>r.picked<0).length;
  const revBm=indexedRev.filter(r=>r.questionId&&mine.bookmarks.includes(r.questionId)).length;
  const denom=Math.max(1,sc.total||(sc.correct+sc.wrong+sc.skipped));
  const cPct=Math.round(sc.correct/denom*100);
  const wPct=Math.round(sc.wrong/denom*100);
  const sPct=Math.max(0,100-cPct-wPct);
  const attemptWrongCnt=revWrong||sc.wrong;
  const filteredRev=indexedRev.filter(r=>{
    if(reviewFilter==="wrong")return r.picked>=0&&r.picked!==r.answer;
    if(reviewFilter==="correct")return r.picked===r.answer;
    if(reviewFilter==="skipped")return r.picked<0;
    if(reviewFilter==="bookmarked")return r.questionId&&mine.bookmarks.includes(r.questionId);
    return true;
  });
  return '<div class="result-hero">'+
    '<div class="score-ring result-ring '+ringCls+'" style="--p:'+pct+'" role="img" aria-label="'+t("score")+" "+pct+'%, '+sc.marks+"/"+sc.maxMarks+'">'+
      '<div class="in"><b data-count="'+pct+'" data-suffix="%">'+pct+'%</b><span>'+sc.marks+"/"+sc.maxMarks+" "+L("अंक","marks","marks")+"</span></div></div>"+
    '<h2 class="verdict-'+tierCls+'">'+verdict+"</h2><p>"+sub+"</p>"+
    '<p class="result-exam">'+esc(a.section_name)+" • "+esc(a.topic_name)+"</p>"+
    '<div class="result-tiles">'+
    '<div><span>'+t("accuracy")+'</span><b>'+acc+"%</b></div>"+
    '<div><span>'+t("timeTaken")+'</span><b>'+fmtTime(a.time_sec||0)+"</b></div>"+
    '<div><span>'+t("mistakes")+'</span><b>'+sc.wrong+"</b></div></div>"+
    '<div class="result-bars-box" aria-label="'+L("सही, गलत और छोड़े गए सवालों का वितरण","Correct, wrong and skipped distribution","Correct, wrong और skipped breakdown")+'">'+
      '<div class="result-split-bar">'+
        (cPct?'<i class="rsb-good" style="width:'+cPct+'%"></i>':"")+
        (wPct?'<i class="rsb-bad" style="width:'+wPct+'%"></i>':"")+
        (sPct?'<i class="rsb-mid" style="width:'+sPct+'%"></i>':"")+
      '</div>'+
      '<div class="result-bar-list">'+
        '<div class="result-bar-row"><span class="rbr-lbl"><i class="rbr-dot rsb-good"></i>'+t("correct")+'</span><div class="progress"><i class="bar-good" style="--w:'+cPct+'%"></i></div><b>'+sc.correct+" ("+cPct+'%)</b></div>'+
        '<div class="result-bar-row"><span class="rbr-lbl"><i class="rbr-dot rsb-bad"></i>'+t("wrong")+'</span><div class="progress"><i class="bar-bad" style="--w:'+wPct+'%"></i></div><b>'+sc.wrong+" ("+wPct+'%)</b></div>'+
        '<div class="result-bar-row"><span class="rbr-lbl"><i class="rbr-dot rsb-mid"></i>'+t("skipped")+'</span><div class="progress"><i class="bar-mid" style="--w:'+sPct+'%"></i></div><b>'+sc.skipped+" ("+sPct+'%)</b></div>'+
      '</div></div>'+
    '<div class="result-chips">'+
    (sc.total?'<span class="chip">'+ic("zap")+" "+L("औसत","Avg","Avg")+" "+Math.round((a.time_sec||0)/sc.total)+L(" सेकंड/सवाल","s/question","s/question")+"</span>":"")+
    (a.neg_mark?'<span class="chip">+'+(a.marks_per_q||1)+" / -"+a.neg_mark+"</span>":"")+
    (()=>{const prev=mine.attempts.find(x=>x.id!==a.id&&(x.test_id&&a.test_id?x.test_id===a.test_id:x.topic_name===a.topic_name));return prev?'<span class="chip">'+L("पिछला","Previous","Previous")+" "+attemptScore(prev).pct+"% → "+pct+"%</span>":"";})()+
    "</div>"+
    '<div class="result-cta-row">'+
      (attemptWrongCnt?'<button class="btn btn-electric block btn-lg" data-act="start-wrong-attempt" data-id="'+esc(a.id||"")+'">'+ic("note")+" "+L("गलत सवाल ही फिर करें","Retry Incorrect Only","Retry Incorrect Only")+" ("+attemptWrongCnt+')</button>':"")+
      '<button class="btn btn-ghost block" data-act="scroll-analysis">'+L("विस्तृत विश्लेषण देखें","View Detailed Analysis","View Detailed Analysis")+'</button>'+
    "</div></div>"+
    '<div class="qcard perf-card" id="analysisAnchor" style="margin-top:16px"><h3>'+ic("chart")+" "+L("अध्याय-वार कमज़ोरी हीटमैप","Chapter-wise Weakness Heatmap","अध्याय-वार Weakness Heatmap")+'</h3>'+
    '<p class="muted small" style="margin-top:4px">'+L("कमज़ोर अध्याय सबसे ऊपर — ताकि पहले उन्हीं का दोहराव हो सके","Weakest chapters first — revise these before moving ahead","कमज़ोर chapters सबसे ऊपर — पहले उन्हीं का revision करें")+'</p>'+
    (bars.length?'<div class="heatmap-grid">'+bars.map(b=>{
      const tier=b.p>=70?"heat-strong":b.p>=40?"heat-mid":"heat-weak";
      const tag=b.p>=70?L("मज़बूत","Strong","Strong"):b.p>=40?L("सुधार योग्य","Needs Practice","Needs Practice"):L("कमज़ोर","Weak","Weak");
      return '<div class="heat-tile '+tier+'"><div class="heat-top"><b class="heat-name">'+esc(b.k)+'</b><span class="heat-badge">'+tag+"</span></div>"+
        '<div class="heat-meta"><span>'+b.c+"/"+b.n+" "+t("correct")+(b.w?" • "+b.w+" "+t("wrong"):"")+'</span><b>'+b.p+'%</b></div>'+
        '<div class="progress"><i class="'+(b.p>=70?"bar-good":b.p>=40?"bar-mid":"bar-bad")+'" style="--w:'+b.p+'%"></i></div></div>';
    }).join("")+
    paceBuckets.map(pb=>{
      const tier=pb.p>=70?"heat-strong":pb.p>=40?"heat-mid":"heat-weak";
      return '<div class="heat-tile '+tier+'"><div class="heat-top"><b class="heat-name">'+esc(pb.k)+'</b><span class="heat-badge">'+L("गति","Pace","Pace")+'</span></div>'+
        '<div class="heat-meta"><span>'+pb.c+"/"+pb.n+" "+t("correct")+(pb.w?" • "+pb.w+" "+t("wrong"):"")+'</span><b>'+pb.p+'%</b></div>'+
        '<div class="progress"><i class="'+(pb.p>=70?"bar-good":pb.p>=40?"bar-mid":"bar-bad")+'" style="--w:'+pb.p+'%"></i></div></div>';
    }).join("")+"</div>"
      :'<p class="muted small" style="margin-top:8px">'+L("इस प्रयास का विवरण उपलब्ध नहीं है।","No review data for this attempt.","इस attempt का review data उपलब्ध नहीं है।")+'</p>')+"</div>"+
    '<div class="row" style="margin-top:14px">'+
    '<button class="btn btn-ghost block btn-lg" data-act="nav" data-v="practice">'+L("दूसरा परीक्षण दें","Try Another Test","Try Another Test")+'</button></div>'+
    "<div class='sec-head'><h2>"+L("विस्तृत हल","Detailed Solutions","विस्तृत हल")+"</h2></div>"+
    '<div class="chips-row" style="padding:2px 2px 6px">'+
    [["all",t("all")+" ("+indexedRev.length+")"],["wrong",t("wrong")+" ("+revWrong+")"],["correct",t("correct")+" ("+revCorrect+")"],["skipped",t("skipped")+" ("+revSkipped+")"],["bookmarked",t("bookmarks")+" ("+revBm+")"]].map(([k,lb])=>
      '<button class="filter-chip'+(reviewFilter===k?" on":"")+'" data-act="review-filter" data-f="'+k+'">'+lb+"</button>").join("")+"</div>"+
    (filteredRev.length?reviewHTML(filteredRev):'<div class="empty" style="margin-top:10px"><b>'+L("इस चुनाव में कोई सवाल नहीं","No questions in this filter","इस filter में कोई सवाल नहीं")+'</b><span>'+L("ऊपर दूसरा चुनाव आज़माइए।","Try another filter above.","ऊपर दूसरा filter आज़माइए।")+'</span></div>');
}

function attemptHTML(id){
  const a=mine.attempts.find(x=>x.id===id);
  if(!a)return historyHTML();
  return '<button class="back" data-act="nav" data-v="history">'+ic("chevL")+" "+t("analysis")+'</button>'+resultHTML(a);
}

/* ---------------- mock test engine ---------------- */
function startSetup(sectionId,topicId,custom,mockTest){
  let pool,sectionName,topicName,testType="custom",testId=null,instructions="";
  let defCount,defMins,defMpq=1,defNeg=0,lockedConfig=false;
  if(mockTest){
    const s=sectionById(mockTest.section_id);
    pool=testQuestions(mockTest);
    sectionName=s?s.name:"";
    topicName=testDisplayTitle(mockTest);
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
    defCount=custom.defCount?Math.min(pool.length,Math.max(1,custom.defCount)):Math.min(25,pool.length);defMins=defCount;
  }else{
    const s=sectionById(sectionId);
    pool=topicId?publishedQuestionsOf(topicId):topicsOf(sectionId).flatMap(t=>publishedQuestionsOf(t.id));
    if(!pool.length&&isAdmin()){
      pool=topicId?questionsOf(topicId):topicsOf(sectionId).flatMap(t=>questionsOf(t.id));
    }
    sectionName=s?s.name:"";topicName=topicId?(topicById(topicId)||{}).name:L("पूरा मॉक","Full Mock","Full Mock");
    testType=topicId?"subject":"full_mock";
    defCount=Math.min(25,pool.length);defMins=defCount;
  }
  if(!pool.length)return toast(L("अभी कोई प्रकाशित सवाल उपलब्ध नहीं है।","No published questions available yet.","अभी कोई published सवाल उपलब्ध नहीं है।"));
  const negPresets=[0,0.25,0.33,0.5,1];
  if(!negPresets.includes(defNeg))negPresets.push(defNeg);
  negPresets.sort((a,b)=>a-b);
  const resumeWarn=resumeSnap
    ?"<div class='err' role='alert' style='margin:0 0 12px;text-align:left'><b>"+L("अधूरा परीक्षण सहेजा हुआ है:","Paused test in progress:","Paused test saved है:")+"</b> "+
      esc(resumeSnap.topicName)+" ("+Object.keys(resumeSnap.answers||{}).length+"/"+resumeSnap.questions.length+" "+t("answered")+"). "+
      L("नया परीक्षण शुरू करने पर वह मिट जाएगा।","Starting a new test will overwrite it.","नया test शुरू करने पर वह overwrite हो जाएगा।")+
      "<div style='margin-top:8px'><button type='button' class='btn btn-ghost sm' data-act='resume-from-modal'>"+ic("play")+" "+t("resume")+"</button></div></div>"
    :"";
  modal(resumeWarn+"<div class='admit vf'><div class='admit-head'>"+ic("calendar")+" "+L("प्रवेश पत्र","ADMIT CARD","ADMIT CARD")+"</div>"+
    "<div class='admit-row'><span>"+L("परीक्षा","Exam","Exam")+"</span><b>"+esc(sectionName)+"</b></div>"+
    "<div class='admit-row'><span>"+L("परीक्षण","Test","Test")+"</span><b>"+esc(topicName)+"</b></div>"+
    (TEST_TYPES[testType]?"<div class='admit-row'><span>"+L("प्रकार","Type","Type")+"</span><b>"+esc(testTypeLabel(testType))+"</b></div>":"")+
    "<div class='admit-row'><span>"+L("उपलब्ध सवाल","Questions available","Questions available")+"</span><b>"+pool.length+"</b></div>"+
    "<div class='admit-row'><span>"+L("अंक योजना","Marking scheme","Marking scheme")+"</span><b id='admitScheme'>+"+defMpq+" / -"+defNeg+" • "+defMins+" "+L("मिनट","min","min")+"</b></div>"+
    "</div>"+
    (instructions?"<div class='exp' style='margin:10px 0 6px'><b>"+L("निर्देश:","Instructions:","Instructions:")+"</b> "+esc(instructions)+"</div>":"")+
    "<label>"+L("प्रकार","Mode","Mode")+"</label><select id='tsMode'><option value='exam'>"+L("परीक्षा प्रकार — समय-सीमा, जमा करने के बाद परिणाम","Exam Mode — CBT timer, result after submit","Exam Mode — CBT timer, result after submit")+"</option>"+
    "<option value='practice'>"+L("अभ्यास प्रकार — हर सवाल तुरंत जाँचें","Practice Mode — check each question instantly","Practice Mode — check each question instantly")+"</option></select>"+
    "<label>"+L("सवालों की संख्या","Number of questions","Number of questions")+"</label><input id='tsCount' type='number' min='1' max='"+pool.length+"' step='1' value='"+defCount+"'"+(lockedConfig?" disabled":"")+">"+
    "<label>"+L("समय-सीमा (मिनट)","Time limit (minutes)","Time limit (minutes)")+"</label><input id='tsMins' type='number' min='1' max='300' step='1' value='"+defMins+"'"+(lockedConfig?" disabled":"")+">"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>"+L("अंक / सवाल","Marks / Q","Marks / Q")+"</label><input id='tsMpq' type='number' min='0.25' step='0.25' max='20' value='"+defMpq+"'"+(lockedConfig?" disabled":"")+"></div>"+
    "<div style='flex:1'><label>"+L("ऋणात्मक अंक","Negative marking","Negative marking")+"</label><select id='tsNeg'"+(lockedConfig?" disabled":"")+">"+
    negPresets.map(v=>"<option value='"+v+"'"+(v===defNeg?" selected":"")+">"+(v===0?L("कोई नहीं","None","None"):"-"+v+" "+L("अंक","marks","marks"))+"</option>").join("")+
    "</select></div></div>"+
    "<div id='tsErr' class='err' role='alert' aria-live='polite' style='display:none;margin-top:12px'></div>"+
    "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>"+t("cancel")+"</button>"+
    "<button class='btn btn-accent' id='tsGo' style='flex:1'>"+t("startTest")+"</button></div>");
  const syncScheme=()=>{
    const errEl=$("#tsErr");if(errEl){errEl.style.display="none";errEl.textContent="";}
    const mode=$("#tsMode")?$("#tsMode").value:"exam";
    const lockNow=lockedConfig&&mode==="exam";
    const mpqVal=lockNow?defMpq:(parseFloat($("#tsMpq").value)||defMpq);
    const negVal=lockNow?defNeg:(parseFloat($("#tsNeg").value)||0);
    const minsVal=lockNow?defMins:(parseInt($("#tsMins").value)||defMins);
    const sch=$("#admitScheme");
    if(sch)sch.textContent="+"+mpqVal+" / -"+negVal+" • "+minsVal+" "+L("मिनट","min","min");
  };
  ["#tsCount","#tsMins","#tsMpq","#tsNeg"].forEach(sel=>{const el=$(sel);if(el)el.addEventListener("input",syncScheme);});
  if(lockedConfig){
    $("#tsMode").onchange=()=>{
      const dis=$("#tsMode").value==="exam";
      ["#tsCount","#tsMins","#tsMpq","#tsNeg"].forEach(sel=>{const el=$(sel);if(el)el.disabled=dis;});
      if(dis){$("#tsCount").value=defCount;$("#tsMins").value=defMins;$("#tsMpq").value=defMpq;$("#tsNeg").value=String(defNeg);}
      syncScheme();
    };
  }
  $("#tsGo").onclick=async()=>{
    const mode=$("#tsMode").value;
    let count=defCount,mins=defMins,neg=defNeg,mpq=defMpq;
    if(!(lockedConfig&&mode==="exam")){
      const v=validateAdmitConfig({
        count:$("#tsCount").value,mins:$("#tsMins").value,
        mpq:$("#tsMpq").value,neg:$("#tsNeg").value,maxCount:pool.length
      });
      if(!v.ok){
        const errEl=$("#tsErr");
        if(errEl){errEl.textContent=v.error;errEl.style.display="block";}
        const badEl=$(v.field);if(badEl&&badEl.focus)badEl.focus();
        return;
      }
      count=v.count;mins=v.mins;mpq=v.mpq;neg=v.neg;
    }
    if(resumeSnap){
      const snapName=resumeSnap.topicName||L("अधूरा परीक्षण","Paused test","Paused test");
      const snapAns=Object.keys(resumeSnap.answers||{}).length;
      const snapTot=(resumeSnap.questions||[]).length;
      const ok=await confirmBox(
        L("रुका हुआ परीक्षण हटाएँ?","Overwrite paused test?","Paused test हटाएँ?"),
        snapName+" ("+snapAns+"/"+snapTot+" "+t("answered")+") "+
        L("अभी अधूरा है। नया परीक्षण शुरू करने पर उसकी सहेजी हुई प्रगति मिट जाएगी।","is still in progress. Starting a new test will discard its saved progress.","अभी अधूरा है। नया test शुरू करने पर उसकी saved progress मिट जाएगी।"),
        L("नया शुरू करें","Start New Test","Start New Test")
      );
      if(!ok)return;
    }
    const pickedQs=(lockedConfig&&Array.isArray(mockTest.question_ids)&&mockTest.question_ids.length)||(custom&&custom.preserveOrder)
      ? pool.slice(0,count)
      : shuffle(pool).slice(0,count);
    const btn=$("#tsGo");
    if(btn){btn.disabled=true;btn.innerHTML='<span class="spinner"></span> '+L("शुरू हो रहा है…","Starting…","Starting…");}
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
        if(btn){btn.disabled=false;btn.textContent=t("startTest");}
        return toast(L("परीक्षण शुरू नहीं हो सका: ","Could not start test: ","Test शुरू नहीं हो सका: ")+e.message);
      }
    }
    closeModal();testLangOverride=null;paletteOpen=false;
    test={attemptId,testId,testType,questions:pickedQs,answers:{},marked:{},visited:{0:true},cur:0,times:{},qMs:{},activeMs:0,curSince:Date.now(),
          negMark:finalNeg,mode,marksPerQ:finalMpq,checked:{},
          sectionName,topicName,endsAt,startedAt};
    resumeSnap=null;
    view={name:"test"};await persistTest();renderTest();
  };
}
let persistChain=Promise.resolve();
function persistTest(){
  if(!test||submitting)return persistChain;
  const snap={...test,questions:test.questions.map(q=>({...q})),savedAt:Date.now()};
  const attemptId=test.attemptId;
  const ansArr=test.questions.map((_,i)=>test.answers[i]!=null?test.answers[i]:-1);
  const stateObj={marked:test.marked,visited:test.visited,times:test.times,qMs:test.qMs,activeMs:test.activeMs||0,cur:test.cur,checked:test.checked};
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
function bankTime(){
  if(!test||!test.curSince)return;
  const now=Date.now();
  const dt=Math.max(0,now-test.curSince);
  test.curSince=now;
  test.activeMs=(test.activeMs||0)+dt;
  test.qMs=test.qMs||{};
  test.qMs[test.cur]=(test.qMs[test.cur]||0)+dt;
  test.times[test.cur]=Math.round(test.qMs[test.cur]/1000);
}
function renderTest(opts){
  if(!test){paletteOpen=false;view={name:"home"};return render();}
  const keepScroll=!!(opts&&opts.keepScroll);
  const prevY=keepScroll?window.scrollY:0;
  test.visited=test.visited||{};test.visited[test.cur]=true;
  const q=test.questions[test.cur],n=test.questions.length;
  const lang=currentLang();
  const disp=qDisplay(q,lang);
  const answered=Object.keys(test.answers).length;
  const markedCnt=Object.values(test.marked).filter(Boolean).length;
  const notAnsCnt=n-answered;
  const bm=mine.bookmarks.includes(q.id);
  const langTag=lang==="hi"?"हिं":lang==="en"?"EN":"Bi";
  const qStatuses=test.questions.map((_,i)=>{
    const st=test.answers[i]!=null?(test.marked[i]?"ansmark":"ans"):test.marked[i]?"mark":test.visited[i]?"notans":"notvisited";
    const stLabel={ans:L("उत्तर दिया","Answered","Answered"),notans:L("उत्तर नहीं दिया","Not answered","Not answered"),notvisited:L("देखा नहीं","Not visited","Not visited"),mark:L("चिह्नित","Marked for review","Marked for review"),ansmark:L("उत्तर + चिह्नित","Answered and marked","Answered and marked")}[st];
    return {st,stLabel};
  });
  $("#app").innerHTML='<div class="testbar"><div class="testbar-in">'+
    '<div class="testbar-main"><div class="testbar-title" title="'+esc(topicLabel(test.topicName))+'">'+esc(topicLabel(test.topicName))+"</div>"+
    '<div class="testbar-sub">'+esc(sectionLabel(test.sectionName))+(test.testType&&TEST_TYPES[test.testType]?" • "+esc(testTypeLabel(test.testType)):"")+" • "+answered+"/"+n+" "+t("answered")+" • "+(test.mode==="practice"?L("अभ्यास प्रकार","Practice Mode","Practice Mode"):L("परीक्षा प्रकार","Exam Mode","Exam Mode"))+"</div></div>"+
    '<div class="testbar-controls">'+
    '<button class="lang-pill" data-act="cycle-lang" title="'+L("सवालों की भाषा बदलें","Switch question language","Switch question language")+" ("+esc(LANG_LABELS[lang])+')">'+langTag+"</button>"+
    '<div class="timer" id="timer">--:--</div>'+
    '<button class="flag-btn" data-act="exit-test" title="'+L("परीक्षण छोड़कर बाहर जाएँ — प्रगति सहेजी रहेगी","Exit test — progress is saved","Exit test — progress saved रहेगी")+'">'+ic("x")+"<span>"+L("बाहर","Exit","Exit")+"</span></button>"+
    '<button class="flag-btn mark-flag'+(test.marked[test.cur]?" on":"")+'" data-act="mark" title="'+L("बाद में देखने के लिए चिह्नित करें","Mark for review","Mark for review")+'">'+ic("flag")+"<span>"+L("चिह्न","Flag","Flag")+"</span></button></div></div>"+
    '<div class="test-progress" role="progressbar" aria-valuenow="'+answered+'" aria-valuemin="0" aria-valuemax="'+n+'" aria-label="Answered"><i style="width:'+Math.round(answered/n*100)+'%"></i></div></div>'+
    '<div class="wrap testwrap">'+
    '<div class="qstrip-bar"><div class="qstrip-wrap"><div class="qstrip" id="qStrip" role="navigation" aria-label="'+L("सवाल क्रमांक","Question numbers","Question numbers")+'">'+
    qStatuses.map(({st,stLabel},i)=>'<button data-act="jump" data-i="'+i+'" class="qs-pill '+(i===test.cur?"cur ":"")+st+'" aria-label="'+L("सवाल ","Question ","Question ")+(i+1)+", "+stLabel+'" aria-current="'+(i===test.cur)+'">'+(i+1)+"</button>").join("")+
    '</div></div><button class="qstrip-all" data-act="palette-toggle" aria-expanded="'+paletteOpen+'" aria-label="'+L("सवालों की सूची खोलें","Open Question Palette","Open Question Palette")+'">'+ic("list")+"<span>"+answered+"/"+n+"</span></button></div>"+
    '<div class="qcard"><div class="row qmeta-row"><span class="chip chip-q">Q. '+(test.cur+1)+" / "+n+"</span>"+
    '<span class="chip">+'+test.marksPerQ+(test.negMark?" / -"+test.negMark:"")+"</span>"+
    (q.topic_tag?'<span class="chip chip-accent qmeta-tag">'+esc(q.topic_tag)+"</span>":"")+
    '<div class="sp"></div>'+
    '<button class="iconbtn light bookmark-btn'+(bm?" on":"")+'" data-act="bookmark" data-id="'+q.id+'" aria-label="'+L("सवाल बुकमार्क करें","Bookmark question","Bookmark question")+'">'+ic("bookmark")+"</button>"+
    '<button class="iconbtn light" data-act="report" data-id="'+q.id+'" aria-label="'+L("इस सवाल की शिकायत करें","Report issue with this question","Report issue with this question")+'">'+ic("flag")+"</button></div>"+
    '<div class="qtext" style="margin-top:14px">'+esc(disp.question)+"</div>"+
    (disp.secondary?'<div class="qtext-hi">'+esc(disp.secondary)+"</div>":"")+
    disp.options.map((o,oi)=>{
      let cls=test.answers[test.cur]===oi?" sel":"";
      if(test.checked[test.cur])cls=oi===q.answer?" right":(test.answers[test.cur]===oi?" wrong":"");
      const hiOpt=disp.secondaryOptions&&disp.secondaryOptions[oi]&&normalizeText(disp.secondaryOptions[oi])!==normalizeText(o)?disp.secondaryOptions[oi]:"";
      return '<button class="opt'+cls+'" data-act="pick" data-i="'+oi+'" aria-pressed="'+(test.answers[test.cur]===oi)+'"><span class="k">'+"ABCD"[oi]+'</span><span class="opt-txt"><span>'+esc(o)+"</span>"+
        (hiOpt?'<small class="opt-hi">'+esc(hiOpt)+"</small>":"")+'</span><span class="opt-tick" aria-hidden="true">'+ic(cls===" wrong"?"x":"check")+'</span></button>';}).join("")+
    (test.mode==="practice"&&!test.checked[test.cur]
      ?'<button class="btn btn-accent block" style="margin-top:14px" data-act="check" '+(test.answers[test.cur]==null?"disabled":"")+'>'+L("उत्तर जाँचें","Check Answer","Check Answer")+'</button>':"")+
    (test.checked[test.cur]&&(disp.explanation||disp.secondaryExplanation)
      ?'<div class="exp"><b>'+t("explanation")+':</b> '+esc(disp.explanation||disp.secondaryExplanation)+
        (disp.explanation&&disp.secondaryExplanation?'<div class="exp-hi">'+esc(disp.secondaryExplanation)+"</div>":"")+"</div>":"")+
    '<div class="mark-row"><button class="mark-check'+(test.marked[test.cur]?" on":"")+'" data-act="mark" aria-pressed="'+!!test.marked[test.cur]+'"><span class="box">'+(test.marked[test.cur]?ic("check"):"")+'</span> '+L("बाद में देखने के लिए चिह्नित करें","Mark for Review","Mark for Review")+'</button>'+
    '</div></div>'+
    (test.cur<n-1?'<button class="btn btn-accent block test-submit-inline" style="margin-top:12px" data-act="submit">'+ic("check")+" "+L("परीक्षण जमा करें","Submit Test","Submit Test")+'</button>':"")+
    '<div class="test-actions"><button class="btn btn-ghost" data-act="prev" '+(test.cur===0?"disabled":"")+'>'+ic("chevL")+" "+L("पिछला","Previous","Previous")+'</button>'+
    '<button class="btn btn-clear" data-act="clear" '+(test.answers[test.cur]==null||test.checked[test.cur]?"disabled":"")+'>'+L("हटाएँ","Clear","Clear")+'</button>'+
    (test.cur<n-1?'<button class="btn btn-primary" data-act="next">'+L("अगला","Next","Next")+" "+ic("chevR")+'</button>'
                 :'<button class="btn btn-accent" data-act="submit">'+ic("check")+" "+L("जमा करें","Submit","Submit")+'</button>')+"</div>"+
    '<div class="palette-backdrop'+(paletteOpen?" open":"")+'" data-act="palette-close" aria-hidden="true"></div>'+
    '<div class="palette-drawer'+(paletteOpen?" open":"")+'" id="paletteDrawer" role="dialog" aria-label="'+L("सवालों की सूची","Question Palette","Question Palette")+'"><div class="drawer-grab" aria-hidden="true"></div><div class="sec-head drawer-head"><h2>'+L("सवालों की सूची","Question Palette","Question Palette")+'</h2><div class="sp"></div><span class="chip">'+answered+" "+L("उत्तर","Ans","Ans")+" • "+notAnsCnt+" "+L("बाकी","Left","Left")+" • "+markedCnt+" "+L("चिह्नित","Marked","Marked")+'</span><button class="iconbtn light drawer-close" data-act="palette-close" aria-label="'+t("close")+'">'+ic("x")+'</button></div><div class="palette">'+
    qStatuses.map(({st,stLabel},i)=>'<button data-act="jump" data-i="'+i+'" aria-label="'+L("सवाल ","Question ","Question ")+(i+1)+", "+stLabel+(i===test.cur?", "+L("वर्तमान","current","current"):"")+'" aria-current="'+(i===test.cur)+'" class="'+(i===test.cur?"cur ":"")+st+'">'+(i+1)+"</button>").join("")+
    '</div><div class="palette-legend"><span><i class="lg-ans"></i>'+L("उत्तर दिया","Answered","Answered")+'</span><span><i class="lg-notans"></i>'+L("उत्तर नहीं दिया","Not Answered","Not Answered")+'</span><span><i class="lg-notvisited"></i>'+L("देखा नहीं","Not Visited","Not Visited")+'</span><span><i class="lg-mark"></i>'+L("चिह्नित","Marked","Marked")+'</span><span><i class="lg-ansmark"></i>'+L("उत्तर + चिह्नित","Answered + Marked","Answered + Marked")+'</span><span><i class="lg-cur"></i>'+L("वर्तमान","Current","Current")+'</span></div>'+
    '<div class="drawer-foot"><button class="btn btn-electric block" data-act="submit">'+ic("check")+" "+L("परीक्षण जमा करें","Submit Test","Submit Test")+" ("+answered+"/"+n+')</button></div></div></div>';
  clearInterval(timerInt);
  let lastPersist=Date.now();
  const tick=()=>{
    if(!test||view.name!=="test")return clearInterval(timerInt);
    const left=Math.round((test.endsAt-Date.now())/1000);
    const el=$("#timer");
    if(el){el.innerHTML=ic("clock")+" "+fmtTime(Math.max(0,left));el.classList.toggle("low",left<=60);}
    if(left<=0){expireTest();return;}
    if(Date.now()-lastPersist>10000){lastPersist=Date.now();persistTest();}
  };
  tick();timerInt=setInterval(tick,500);
  requestAnimationFrame(()=>{
    const curPill=document.querySelector("#qStrip .qs-pill.cur");
    if(curPill&&curPill.scrollIntoView)curPill.scrollIntoView({inline:"center",block:"nearest",behavior:"instant"});
  });
  if(keepScroll)window.scrollTo(0,prevY);
  else if(!paletteOpen)window.scrollTo(0,0);
}
async function checkPractice(){
  const q=test.questions[test.cur];
  if(CLOUD&&q.answer==null){
    try{
      const r=await sb("/rest/v1/rpc/check_answer",{method:"POST",
        body:JSON.stringify({p_question_id:q.id,p_picked:test.answers[test.cur],p_attempt_id:test.attemptId||null})});
      q.answer=r.answer;q.explanation=r.explanation||"";q.explanation_hi=r.explanation_hi||"";
    }catch(e){return toast(L("जाँच नहीं हो सकी: ","Check failed: ","Check failed: ")+e.message);}
  }
  test.checked[test.cur]=true;persistTest();renderTest({keepScroll:true});
}
let submitting=false;
function expireTest(){
  if(!test||submitting||test.expired)return;
  test.expired=true;clearInterval(timerInt);closeModal();
  toast(L("समय पूरा! जमा हो रहा है…","Time up! Submitting…","Time up! Submitting…"));
  submitTest(true);
}
function testTimeUp(){return !!(test&&!test.pausedLeft&&test.endsAt&&Date.now()>=test.endsAt);}
async function submitTest(auto){
  if(!test||submitting)return;
  const att=Object.keys(test.answers).length;
  const un=test.questions.length-att;
  const marked=Object.values(test.marked).filter(Boolean).length;
  if(!auto&&!(await confirmBox(L("परीक्षण जमा करें?","Submit test?","Test जमा करें?"),
    L("उत्तर दिए: ","Attempted: ","Attempted: ")+att+"  •  "+L("छोड़े गए: ","Skipped: ","Skipped: ")+un+"  •  "+L("चिह्नित: ","Marked for review: ","Marked: ")+marked+
    L("। एक बार जमा करने के बाद उत्तर नहीं बदलेंगे।",". Once submitted, answers cannot be changed.","। एक बार submit करने के बाद उत्तर नहीं बदलेंगे।"),L("जमा करें","Submit","Submit"))))return;
  submitting=true;clearInterval(timerInt);bankTime();
  const answers=test.questions.map((_,i)=>test.answers[i]!=null?test.answers[i]:-1);
  const timesCopy={...test.times};
  const activeSec=activeElapsedSec(test);
  const attemptCloudId=test.attemptId||null;
  const snapMeta={
    id:attemptCloudId||uid(),user_id:CLOUD?me.id:undefined,test_id:test.testId||null,test_type:test.testType||"custom",
    section_name:test.sectionName,topic_name:test.topicName,mode:test.mode,
    neg_mark:test.negMark,marks_per_q:test.marksPerQ,
    time_sec:activeSec,
    created_at:new Date().toISOString()
  };
  let attempt;
  if(CLOUD&&attemptCloudId){
    try{
      const r2=await sb("/rest/v1/rpc/submit_attempt",{method:"POST",
        body:JSON.stringify({p_attempt_id:attemptCloudId,p_answers:answers,p_times:timesCopy})});
      attempt={...snapMeta,...r2};
    }catch(e){
      submitting=false;if(test)test.expired=false;
      toast(L("जमा नहीं हो सका — आपके उत्तर सहेजे हैं, फिर जमा करें।","Submit failed — your answers are saved, please submit again.","Submit नहीं हो सका — आपके उत्तर saved हैं, फिर submit करें।"));
      if(test&&view.name==="test"){test.endsAt=Math.max(test.endsAt,Date.now()+120000);renderTest();}
      return;
    }
  }else{
    const r=scoreTest(test.questions,answers,test.negMark,test.marksPerQ);
    r.review.forEach((rv,i)=>rv.time_sec=timesCopy[i]||0);
    attempt={...snapMeta,total:r.total,correct:r.correct,wrong:r.wrong,skipped:r.skipped,
      score_pct:r.scorePct,marks:r.marks,max_marks:r.maxMarks,accuracy:r.accuracy,review:r.review};
  }
  test=null;testLangOverride=null;paletteOpen=false;
  mine.attempts.unshift(attempt);
  if(isAdmin())adminData.allAttempts.unshift(attempt);
  try{if(!CLOUD)await local.saveMine();await clearPersisted();}catch(_){/* result still shown; attempt kept in memory */}
  submitting=false;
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
function statusLabel(st){return {draft:L("मसौदा","Draft","Draft"),review:L("जाँच में","In Review","In Review"),approved:L("स्वीकृत","Approved","Approved"),published:L("प्रकाशित","Published","Published")}[st]||st;}
function statusChip(st){
  const m=STATUS_META[st||"published"]||STATUS_META.published;
  return '<span class="chip '+m.cls+'">'+statusLabel(st||"published")+"</span>";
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
  const avgAcc=weightedAccuracy(atts);
  const tabs=[
    ["overview",L("झलक","Overview","Overview")],
    ["workflow",L("कार्य-प्रवाह","Workflow","Workflow")+" ("+(qBySt.draft+qBySt.review+qBySt.approved)+")"],
    ["tests",t("tests")+" ("+tests.length+")"],
    ["reports",L("शिकायतें","Reports","Reports")+" ("+openReports.length+")"],
    ["attempts",L("प्रयास","Attempts","Attempts")+" ("+atts.length+")"],
    ["audit",L("कार्य रिकॉर्ड","Audit Log","Audit Log")]
  ];
  let h='<div class="page-head"><span class="page-ic">'+ic("settings")+'</span><div><h2>'+t("adminPanel")+'</h2><p>'+L("सामग्री जाँच की प्रक्रिया, मॉक परीक्षण की व्यवस्था, शिकायतें और असल आँकड़े।","Content verification workflow, mock test config, reports & real analytics.","Content verification workflow, mock test config, reports और real analytics।")+'</p></div></div>';
  h+='<div class="tab-bar" role="tablist">'+tabs.map(([k,lb])=>'<button role="tab" aria-selected="'+(adminTab===k)+'" class="tab-btn'+(adminTab===k?" on":"")+'" data-act="admin-tab" data-tab="'+k+'">'+lb+"</button>").join("")+"</div>";
  if(adminTab==="workflow"||adminTab==="tests")h+='<div class="searchbar" style="margin-top:14px">'+ic("search")+'<input id="adminSearch" aria-label="Search admin" placeholder="'+L("खोजिए…","Search…","Search…")+'" value="'+esc(adminSearch)+'"></div>';

  if(adminTab==="overview"){
    h+='<div class="prep-grid" style="margin-top:14px">'+
      '<div class="prep-card"><b class="prep-green">'+qBySt.published+'</b><span>'+L("प्रकाशित सवाल","Published Qs","Published Qs")+'</span></div>'+
      '<div class="prep-card"><b class="prep-blue">'+(qBySt.draft+qBySt.review+qBySt.approved)+'</b><span>'+L("प्रक्रिया में","In Workflow","In Workflow")+'</span></div>'+
      '<div class="prep-card"><b class="prep-green2">'+pubTests.length+' <small>/ '+tests.length+'</small></b><span>'+L("प्रकाशित परीक्षण","Published Tests","Published Tests")+'</span></div>'+
      '<div class="prep-card"><b class="prep-red">'+openReports.length+'</b><span>'+L("खुली शिकायतें","Open Reports","Open Reports")+'</span></div></div>';
    h+='<div class="qcard" style="margin-top:16px"><h3>'+ic("chart")+" "+L("मंच के आँकड़े (असल डेटा)","Platform Analytics (Real Data)","Platform Analytics (Real Data)")+'</h3>'+
      '<div class="admin-kv"><div><span>'+L("कुल दर्ज प्रयास","Total Attempts Recorded","Total Attempts Recorded")+'</span><b>'+atts.length+'</b></div>'+
      '<div><span>'+L("औसत सटीकता","Average Attempt Accuracy","Average Attempt Accuracy")+'</span><b>'+(atts.length?avgAcc+"%":"—")+'</b></div>'+
      '<div><span>'+L("परीक्षा श्रेणियाँ","Exam Categories","Exam Categories")+'</span><b>'+categories().length+'</b></div>'+
      '<div><span>'+L("नींव और परीक्षाएँ","Foundation &amp; Exams","Foundation &amp; Exams")+'</span><b>'+topicsOf("foundation").length+" "+L("नींव के विषय","Foundation subjects","Foundation subjects")+" • "+content.sections.filter(s=>s.kind==="job").length+" "+t("exams")+'</b></div>'+
      '<div><span>'+t("subjects")+'</span><b>'+content.topics.length+'</b></div>'+
      '<div><span>'+L("नींव के सवाल","Foundation Questions","Foundation Questions")+'</span><b>'+sectionQCount("foundation")+'</b></div></div></div>';
    h+='<div class="qcard" style="margin-top:14px"><h3>'+ic("layers")+" "+L("सवाल प्रक्रिया का विवरण","Question Workflow Breakdown","Question Workflow Breakdown")+'</h3>'+
      '<div class="wf-bar-row">'+Q_STATUSES.map(s=>'<button class="wf-pill" data-act="admin-jump-wf" data-st="'+s+'">'+statusChip(s)+'<b>'+qBySt[s]+'</b></button>').join("")+'</div></div>';
    h+=secHead(L("सामग्री संभालें","Manage Content","Manage Content"),L("सवाल जाँच, परीक्षण और ढाँचा","Question workflow, tests and structure","Question workflow, tests और structure"));
    h+='<div class="admin-groups">'+
      '<button class="practice-card" data-act="admin-tab" data-tab="workflow"><span class="stat-ic st-3">'+ic("note")+'</span><b>'+L("कार्य-प्रवाह","Workflow","Workflow")+'</b><span>'+(qBySt.draft+qBySt.review+qBySt.approved)+" "+L("सवाल प्रक्रिया में","questions in workflow","questions in workflow")+'</span></button>'+
      '<button class="practice-card" data-act="admin-tab" data-tab="tests"><span class="stat-ic st-2">'+ic("target")+'</span><b>'+t("tests")+'</b><span>'+pubTests.length+" / "+tests.length+" "+L("प्रकाशित","published","published")+'</span></button>'+
      '<button class="practice-card" data-act="nav" data-v="exams"><span class="stat-ic st-1">'+ic("layers")+'</span><b>'+L("नींव और परीक्षाएँ","Foundation & Exams","Foundation & Exams")+'</b><span>'+content.topics.length+" "+t("subjects")+" • "+content.sections.filter(x=>x.kind==="job").length+" "+t("exams")+'</span></button>'+
      '<button class="practice-card" data-act="add-test" data-id=""><span class="stat-ic st-4">'+ic("plus")+'</span><b>'+L("नया परीक्षण बनाएँ","Create Test / PYQ","Create Test / PYQ")+'</b><span>'+L("मॉक, पिछला प्रश्नपत्र, अध्याय परीक्षण","Mock, PYQ or chapter test","Mock, PYQ या chapter test")+'</span></button></div>';
    h+=secHead(L("विद्यार्थी और रिकॉर्ड","Students & Records","Students & Records"),L("प्रयास, शिकायतें और कार्य रिकॉर्ड","Attempts, reports and audit log","Attempts, reports और audit log"));
    h+='<div class="admin-groups">'+
      '<button class="practice-card" data-act="admin-tab" data-tab="attempts"><span class="stat-ic st-2">'+ic("history")+'</span><b>'+L("प्रयास","Attempts","Attempts")+'</b><span>'+atts.length+" "+L("दर्ज प्रयास","recorded","recorded")+'</span></button>'+
      '<button class="practice-card" data-act="admin-tab" data-tab="reports"><span class="stat-ic st-3">'+ic("flag")+'</span><b>'+L("शिकायतें","Reports","Reports")+'</b><span>'+openReports.length+" "+L("खुली शिकायतें","open reports","open reports")+'</span></button>'+
      '<button class="practice-card" data-act="admin-tab" data-tab="audit"><span class="stat-ic st-1">'+ic("shield")+'</span><b>'+L("कार्य रिकॉर्ड","Audit Log","Audit Log")+'</b><span>'+(adminData.auditLogs||[]).length+" "+L("रिकॉर्ड","entries","entries")+'</span></button></div>';
  }else if(adminTab==="workflow"){
    const filteredAll=content.questions.filter(q=>(adminStatusFilter==="all"||(q.status||"published")===adminStatusFilter)&&(!adminSearch||normalizeText(q.question+" "+(q.question_hi||"")+" "+(q.topic_tag||"")).includes(normalizeText(adminSearch))));
    const pageSize=25,pages=Math.max(1,Math.ceil(filteredAll.length/pageSize));if(adminPage>pages)adminPage=pages;
    const filtered=filteredAll.slice((adminPage-1)*pageSize,adminPage*pageSize);
    h+='<div class="chips-row" style="padding:12px 2px 6px">'+
      [["all",t("all")+" ("+content.questions.length+")"],["draft",statusLabel("draft")+" ("+qBySt.draft+")"],["review",statusLabel("review")+" ("+qBySt.review+")"],
       ["approved",statusLabel("approved")+" ("+qBySt.approved+")"],["published",statusLabel("published")+" ("+qBySt.published+")"]].map(([k,lb])=>
        '<button class="filter-chip'+(adminStatusFilter===k?" on":"")+'" data-act="admin-q-status" data-st="'+k+'">'+lb+"</button>").join("")+"</div>";
    if(qBySt.review>0||qBySt.approved>0){
      h+='<div class="row" style="margin:8px 0 12px;flex-wrap:wrap">'+
        (qBySt.review?'<button class="btn btn-ghost sm" data-act="bulk-workflow" data-from="review" data-to="approved">'+ic("check")+" "+L("जाँच वाले सभी स्वीकृत करें","Approve All In Review","Approve All In Review")+" ("+qBySt.review+")</button>":"")+
        (qBySt.approved?'<button class="btn btn-accent sm" data-act="bulk-workflow" data-from="approved" data-to="published">'+ic("check")+" "+L("स्वीकृत सभी प्रकाशित करें","Publish All Approved","Publish All Approved")+" ("+qBySt.approved+")</button>":"")+
        "</div>";
    }
    if(!filtered.length){
      h+='<div class="empty" style="margin-top:10px">'+emptyArt("note")+'<b>'+L("इस चरण में कोई सवाल नहीं","No questions in this stage","इस stage में कोई सवाल नहीं")+'</b><span>'+L("नींव या किसी परीक्षा विषय में सवाल जोड़िए या एक साथ आयात कीजिए।","Add or bulk-import questions inside Foundation or any exam subject.","Foundation या किसी exam subject में सवाल जोड़िए या bulk-import कीजिए।")+'</span></div>';
    }else{
      h+='<div class="list" style="margin-top:10px">'+filtered.map(q=>{
        const tp=topicById(q.topic_id),sec=tp?sectionById(tp.section_id):null;
        const st=q.status||"published";
        const nextBtn=st==="draft"?'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="review">'+L("जाँच के लिए भेजें","Submit Review","Submit Review")+'</button>'
          :st==="review"?'<button class="btn btn-primary sm" data-act="q-workflow" data-id="'+q.id+'" data-to="approved">'+L("स्वीकृत करें","Approve","Approve")+'</button>'
          :st==="approved"?'<button class="btn btn-accent sm" data-act="q-workflow" data-id="'+q.id+'" data-to="published">'+L("प्रकाशित करें","Publish","Publish")+'</button>'
          :'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="draft">'+L("प्रकाशन हटाएँ","Unpublish","Unpublish")+'</button>';
        return '<div class="qcard"><div class="row" style="flex-wrap:wrap">'+statusChip(st)+
          (q.difficulty?'<span class="chip">'+esc(difficultyLabel(q.difficulty))+"</span>":"")+
          '<span class="muted small">'+esc((sec?sec.name+" • ":"")+(tp?tp.name:""))+'</span><div class="sp"></div>'+
          '<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">'+t("edit")+'</button>'+
          '<button class="btn btn-danger sm" data-act="del-question" data-id="'+q.id+'">'+t("del")+'</button></div>'+
          '<div class="qtext" style="margin-top:10px">'+esc(q.question.slice(0,220))+(q.question.length>220?"…":"")+"</div>"+
          (q.question_hi?'<div class="qtext-hi">'+esc(q.question_hi.slice(0,180))+"</div>":"")+
          '<div class="row" style="margin-top:12px;flex-wrap:wrap">'+nextBtn+
          (st!=="published"&&st!=="approved"?'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="published">'+L("अभी प्रकाशित करें","Publish Now","Publish Now")+'</button>':"")+
          (st==="review"||st==="approved"?'<button class="btn btn-ghost sm" data-act="q-workflow" data-id="'+q.id+'" data-to="draft">'+L("मसौदे में लौटाएँ","Return to Draft","Return to Draft")+'</button>':"")+
          "</div></div>";
      }).join("")+"</div>";
      if(pages>1)h+='<div class="pager"><button class="btn btn-ghost sm" data-act="admin-page" data-p="'+(adminPage-1)+'" '+(adminPage<=1?"disabled":"")+'>'+ic("chevL")+'</button><span>'+adminPage+" / "+pages+" • "+filteredAll.length+'</span><button class="btn btn-ghost sm" data-act="admin-page" data-p="'+(adminPage+1)+'" '+(adminPage>=pages?"disabled":"")+'>'+ic("chevR")+'</button></div>';
    }
  }else if(adminTab==="tests"){
    h+='<div class="row" style="margin:14px 0"><button class="btn btn-accent block" data-act="add-test" data-id="">'+ic("plus")+" "+L("तैयार परीक्षण / पिछला प्रश्नपत्र बनाएँ","Create Configured Test / PYQ","Create Configured Test / PYQ")+'</button></div>';
    if(!tests.length){
      h+='<div class="empty">'+emptyArt("target")+'<b>'+L("अभी कोई तैयार मॉक परीक्षण नहीं","No configured mock tests yet","अभी कोई configured mock test नहीं")+'</b><span>'+L("अपने अंक और ऋणात्मक अंक के साथ पूरे मॉक, पिछले प्रश्नपत्र, भाग या अध्याय परीक्षण बनाएँ।","Create Full-Length Mocks, PYQs, Sectional, or Chapter tests with custom marks and negative marking.","Custom marks और negative marking के साथ Full-Length Mocks, PYQs, Sectional या Chapter tests बनाएँ।")+'</span></div>';
    }else{
      const adminShown=sortChapterOrder(tests.filter(mt=>!adminSearch||normalizeText(mt.title+" "+((eraOfTest(mt)||{}).hi||"")).includes(normalizeText(adminSearch))));
      h+='<p class="muted small" style="margin:0 0 10px">'+adminShown.length+" / "+tests.length+" "+t("tests")+" • "+L("अध्याय क्रम में, काल अनुसार समूह","Chapter order, grouped by era","Chapter order, era अनुसार group")+"</p>";
      h+=groupedTestsHTML(adminShown,mt=>{
        const sec=sectionById(mt.section_id),tp=mt.topic_id?topicById(mt.topic_id):null;
        const qCnt=testQuestions(mt).length;
        return '<div class="qcard"><div class="row" style="flex-wrap:wrap">'+
          statusChip(mt.status||"draft")+
          '<span class="chip chip-accent">'+esc(testTypeLabel(mt.test_type))+"</span>"+
          (mt.pyq_year?'<span class="chip">'+mt.pyq_year+"</span>":"")+
          (mt.is_featured?'<span class="chip green">'+L("विशेष","Featured","Featured")+'</span>':"")+
          '<div class="sp"></div>'+
          '<button class="btn btn-ghost sm" data-act="edit-test" data-id="'+mt.id+'">'+t("edit")+'</button>'+
          '<button class="btn btn-danger sm" data-act="del-test" data-id="'+mt.id+'">'+t("del")+'</button></div>'+
          '<b style="display:block;margin-top:10px;font-size:1.05rem">'+esc(mt.title)+"</b>"+
          '<p class="muted small" style="margin-top:4px">'+esc(sec?sec.name:"")+(tp?" • "+esc(tp.name):" • "+L("सभी विषय","All subjects","All subjects"))+" • "+
          qCnt+" "+t("questionsReady")+" • "+mt.duration_mins+" "+L("मिनट","min","min")+" • +"+mt.marks_per_q+" / -"+mt.neg_mark+"</p>"+
          '<div class="row" style="margin-top:12px;flex-wrap:wrap">'+
          '<button class="btn btn-primary sm" data-act="toggle-test-pub" data-id="'+mt.id+'">'+(mt.status==="published"?L("मसौदे में ले जाएँ","Move to Draft","Move to Draft"):L("परीक्षण प्रकाशित करें","Publish Test","Publish Test"))+"</button>"+
          (qCnt?'<button class="btn btn-ghost sm" data-act="start-test" data-id="'+mt.id+'">'+ic("play")+" "+L("परीक्षण देखें","Preview Test","Preview Test")+"</button>":"")+
          "</div></div>";
      });
    }
  }else if(adminTab==="reports"){
    const reps=adminData.reports||[];
    if(!reps.length){
      h+='<div class="empty" style="margin-top:14px">'+emptyArt("flag")+'<b>'+L("विद्यार्थियों की कोई शिकायत नहीं","No student reports","कोई student report नहीं")+'</b><span>'+L("जब विद्यार्थी किसी सवाल की शिकायत करेंगे, वह जाँच के लिए यहाँ दिखेगी।","When students flag a question issue, it appears here for review.","जब students किसी सवाल की शिकायत करेंगे, वह review के लिए यहाँ दिखेगी।")+'</span></div>';
    }else{
      h+='<div class="list" style="margin-top:14px">'+reps.map((r,idx)=>{
        const q=content.questions.find(x=>x.id===r.question_id);
        const st=r.status||"open";
        const rid=r.id||String(idx);
        const dt=new Date(r.created_at||r.at||Date.now()).toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"});
        return '<div class="qcard"><div class="row" style="flex-wrap:wrap">'+
          '<span class="chip '+(st==="open"?"red":st==="resolved"?"green":"gold")+'">'+esc(st.toUpperCase())+"</span>"+
          '<span class="muted small">'+esc(dt)+(r.by?" • "+esc(r.by):"")+'</span></div>'+
          '<p style="margin-top:10px"><b>'+L("समस्या:","Issue:","Issue:")+'</b> '+esc(r.reason)+"</p>"+
          (q?'<p class="muted small" style="margin-top:6px"><b>'+L("सवाल:","Question:","Question:")+'</b> '+esc(q.question.slice(0,180))+"</p>":'<p class="muted small" style="margin-top:6px">'+L("सवाल अब मौजूद नहीं है।","Question no longer exists.","सवाल अब मौजूद नहीं है।")+'</p>')+
          (r.admin_note?'<p class="small" style="margin-top:6px"><b>'+L("एडमिन टिप्पणी:","Admin Note:","Admin Note:")+'</b> '+esc(r.admin_note)+"</p>":"")+
          '<div class="row" style="margin-top:12px;flex-wrap:wrap">'+
          (q?'<button class="btn btn-ghost sm" data-act="edit-question" data-id="'+q.id+'">'+L("सवाल बदलें","Edit Question","Edit Question")+'</button>':"")+
          (st==="open"?'<button class="btn btn-primary sm" data-act="resolve-report" data-id="'+esc(rid)+'" data-st="resolved">'+L("सुलझा हुआ मानें","Mark Resolved","Mark Resolved")+'</button>'+
            '<button class="btn btn-ghost sm" data-act="resolve-report" data-id="'+esc(rid)+'" data-st="dismissed">'+L("खारिज करें","Dismiss","Dismiss")+'</button>':"")+
          "</div></div>";
      }).join("")+"</div>";
    }
  }else if(adminTab==="attempts"){
    h+=atts.length?'<div class="list" style="margin-top:14px">'+atts.slice(0,100).map(a=>{const sc=attemptScore(a);return '<div class="list-item"><span class="exam-ic sm">'+ic("history")+'</span><span class="attempt-main"><b>'+esc(a.section_name||"")+" • "+esc(a.topic_name||"")+'</b><span>'+esc(a.user_email||a.email||"")+" • "+sc.marks+"/"+sc.maxMarks+" • "+sc.pct+"% • "+fmtTime(a.time_sec||0)+'</span></span></div>';}).join("")+"</div>"
      :'<div class="empty" style="margin-top:14px">'+emptyArt("history")+'<b>'+L("अभी कोई प्रयास नहीं","No attempts yet","No attempts yet")+'</b><span>'+L("विद्यार्थियों के प्रयास यहाँ दिखेंगे।","Student attempts will appear here.","Student attempts यहाँ दिखेंगे।")+'</span></div>';
  }else if(adminTab==="audit"){
    const logs=adminData.auditLogs||[];
    if(!logs.length){
      h+='<div class="empty" style="margin-top:14px">'+emptyArt("history")+'<b>'+L("अभी कोई कार्य रिकॉर्ड नहीं","No audit logs yet","अभी कोई audit log नहीं")+'</b><span>'+L("एडमिन के काम (सवाल/परीक्षण बनाना, बदलना, प्रकाशित करना, शिकायत सुलझाना) यहाँ दर्ज होते हैं।","Admin actions (creating/editing/publishing questions, tests, resolving reports) are logged here.","Admin के काम (questions/tests बनाना, बदलना, publish करना, reports सुलझाना) यहाँ दर्ज होते हैं।")+'</span></div>';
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
      "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' id='nmNo' style='flex:1'>"+t("cancel")+"</button>"+
      "<button class='btn btn-accent' id='nmYes' style='flex:1'>"+t("save")+"</button></div>");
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
  modal("<h3>"+(existing?L("सवाल बदलें","Edit Question","Edit Question"):L("सवाल जोड़ें","Add Question","Add Question"))+"</h3>"+
    "<label>"+L("सवाल (हिन्दी देवनागरी या अंग्रेज़ी)","Question (Hindi Devanagari or English)","Question (Hindi Devanagari or English)")+"</label><textarea id='qText' rows='3'>"+esc(q.question)+"</textarea>"+
    q.options.map((o,i)=>"<label>"+L("विकल्प ","Option ","Option ")+"ABCD"[i]+"</label><input id='qOpt"+i+"' value='"+esc(o)+"'>").join("")+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>"+L("सही उत्तर","Correct answer","Correct answer")+"</label><select id='qAns'>"+
    [0,1,2,3].map(i=>"<option value='"+i+"'"+(q.answer===i?" selected":"")+">"+L("विकल्प ","Option ","Option ")+"ABCD"[i]+"</option>").join("")+"</select></div>"+
    "<div style='flex:1'><label>"+L("कठिनाई","Difficulty","Difficulty")+"</label><select id='qDiff'>"+
    Q_DIFFICULTIES.map(d=>"<option value='"+d+"'"+(curDiff===d?" selected":"")+">"+d.charAt(0).toUpperCase()+d.slice(1)+"</option>").join("")+"</select></div></div>"+
    "<label>"+L("जाँच प्रक्रिया की स्थिति","Verification Workflow Status","Verification Workflow Status")+"</label><select id='qStatus'>"+
    Q_STATUSES.map(s=>"<option value='"+s+"'"+(curSt===s?" selected":"")+">"+statusLabel(s)+"</option>").join("")+"</select>"+
    "<label>"+L("व्याख्या (वैकल्पिक)","Explanation (optional)","Explanation (optional)")+"</label><textarea id='qExp' rows='2'>"+esc(q.explanation||"")+"</textarea>"+
    "<details class='bi-details'"+(q.question_hi||q.explanation_hi?" open":"")+"><summary>"+L("हिन्दी रूप (वैकल्पिक — भाषा बदलने के लिए)","Bilingual Hindi Version (optional — for EN/हिं toggle)","Bilingual Hindi Version (optional)")+"</summary>"+
    "<label>"+L("सवाल (हिन्दी)","Question (Hindi)","Question (Hindi)")+"</label><textarea id='qTextHi' rows='2' placeholder='"+L("हिन्दी सवाल (वैकल्पिक)","हिन्दी प्रश्न (optional)","हिन्दी प्रश्न (optional)")+"'>"+esc(q.question_hi||"")+"</textarea>"+
    oHi.map((o,i)=>"<label>"+L("विकल्प ","Option ","Option ")+"ABCD"[i]+L(" (हिन्दी)"," (Hindi)"," (Hindi)")+"</label><input id='qOptHi"+i+"' value='"+esc(o)+"' placeholder='हिन्दी विकल्प'>").join("")+
    "<label>"+L("व्याख्या (हिन्दी)","Explanation (Hindi)","Explanation (Hindi)")+"</label><textarea id='qExpHi' rows='2' placeholder='"+L("हिन्दी व्याख्या (वैकल्पिक)","हिन्दी व्याख्या (optional)","हिन्दी व्याख्या (optional)")+"'>"+esc(q.explanation_hi||"")+"</textarea></details>"+
    "<label>"+L("विषय-बिंदु (कमज़ोर विषय विश्लेषण के लिए)","Topic tag (for weak-topic analysis)","Topic tag (for weak-topic analysis)")+"</label><input id='qTag' value='"+esc(q.topic_tag||"")+"' placeholder='"+L("जैसे प्रतिशत","e.g. Percentage","e.g. Percentage")+"'>"+
    "<label>"+L("स्रोत (पृष्ठ / पिछले प्रश्नपत्र का वर्ष)","Source (page / PYQ year)","Source (page / PYQ year)")+"</label><input id='qSource' value='"+esc(q.source||"")+"' placeholder='"+L("जैसे नींव गणित, पृष्ठ 42","e.g. Foundation Maths, Page 42","e.g. Foundation Maths, Page 42")+"'>"+
    "<div class='row' style='margin-top:22px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>"+t("cancel")+"</button>"+
    "<button class='btn btn-accent' id='qSave' style='flex:1'>"+L("सवाल सहेजें","Save Question","Save Question")+"</button></div>");
  $("#qSave").onclick=async()=>{
    const optsHiRaw=[0,1,2,3].map(i=>$("#qOptHi"+i).value.trim());
    const hasAllHiOpts=optsHiRaw.every(Boolean);
    if(optsHiRaw.some(Boolean)&&!hasAllHiOpts)return toast(L("चारों हिन्दी विकल्प भरिए या चारों खाली छोड़िए।","Fill all 4 Hindi options or leave them all blank.","चारों Hindi options भरिए या चारों खाली छोड़िए।"));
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
    if(!row.question||row.options.some(o=>!o))return toast(L("कृपया सवाल और चारों विकल्प भरिए।","Please fill the question and all 4 options.","कृपया सवाल और चारों options भरिए।"));
    try{
      if(existing)Object.assign(existing,row);else content.questions.push(row);
      await saveEntity("questions",row);
      logAudit(existing?"update_question":"create_question","question",row.id,{status:row.status,tag:row.topic_tag||""});
      closeModal();render();toast(L("सवाल सहेजा गया (","Question saved (","Question saved (")+statusLabel(row.status)+") ✓");
    }catch(e){toast(L("सहेजा नहीं जा सका: ","Save failed: ","Save failed: ")+e.message);}
  };
}
function importModal(topicId){
  const existingQs=content.questions.filter(q=>q.topic_id===topicId);
  modal("<h3>"+L("एक साथ सवाल आयात करें","Bulk Import Questions","Bulk Import Questions")+"</h3><p class='muted small'>"+L("खाली पंक्ति से अलग करके सवाल चिपकाइए। वैकल्पिक चिह्न:","Paste questions separated by a blank line. Optional tags:","Blank line से अलग करके questions paste कीजिए। Optional tags:")+"  <code>Q_HI:</code>, <code>A_HI)..D_HI)</code>, <code>Exp_HI:</code>, <code>Tag:</code>, <code>Source:</code>, <code>Difficulty:</code>, <code>Status:</code>.</p>"+
    "<pre class='small' style='border-radius:10px;padding:12px;overflow:auto'>Question text here?\nA) First option\nB) Second option\nC) Third option\nD) Fourth option\nAns: B\nExplanation: Why B is correct.\nTag: Polity\nSource: Foundation GS</pre>"+
    "<label>"+L("आयात किए सवालों की सामान्य स्थिति","Default workflow status for imported questions","Default workflow status for imported questions")+"</label><select id='impStatus'>"+
    Q_STATUSES.map(s=>"<option value='"+s+"'"+(s==="draft"?" selected":"")+">"+statusLabel(s)+"</option>").join("")+"</select>"+
    "<label class='chk-row'><input type='checkbox' id='impSkipDup' checked><span>"+L("दोहराए सवाल अपने-आप छोड़ दें","Skip duplicate questions automatically","Skip duplicate questions automatically")+"</span></label>"+
    "<label>"+L("सवाल चिपकाइए","Paste questions","Paste questions")+"</label><textarea id='impText' rows='9' placeholder='"+L("यहाँ चिपकाइए…","Paste here…","Paste here…")+"'></textarea>"+
    "<div id='impMsg'></div>"+
    "<div class='row' style='margin-top:16px'><button class='btn btn-ghost' id='impCheck' style='flex:1'>"+L("जाँचें और झलक देखें","Validate & Preview","Validate & Preview")+"</button>"+
    "<button class='btn btn-accent' id='impGo' style='flex:1'>"+L("आयात करें","Import","Import")+"</button></div>"+
    "<button class='btn btn-ghost block sm' data-act='close-modal' style='margin-top:8px'>"+t("cancel")+"</button>");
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
      msg="<div class='err'>"+L("कोई सही सवाल नहीं मिला। ","No valid questions found. ","कोई valid सवाल नहीं मिला। ")+esc(res.errors[0]||L("रूप जाँचकर फिर कोशिश करें।","Check format and try again.","Format जाँचकर फिर कोशिश करें।"))+"</div>";
    }else{
      msg="<div class='okmsg'>"+L("जाँच पूरी: ","Validated: ","Validated: ")+ready.length+" "+L("आयात के लिए तैयार","ready to import","ready to import")+
        (skippedDup?" • "+skippedDup+" "+L("दोहराए छोड़े गए","duplicate(s) skipped","duplicate(s) skipped"):"")+
        (res.errors.length?" • "+res.errors.length+" "+L("गलत भाग छोड़े गए","invalid block(s) skipped","invalid block(s) skipped"):"")+"</div>";
      if(res.errors.length)msg+="<div class='err'><b>"+L("गलतियाँ:","Errors:","Errors:")+"</b><br>"+res.errors.slice(0,5).map(esc).join("<br>")+"</div>";
      if(res.warnings.length)msg+="<div class='warn-box'><b>"+L("चेतावनियाँ:","Warnings:","Warnings:")+"</b><br>"+res.warnings.slice(0,5).map(esc).join("<br>")+"</div>";
      if(res.duplicates.length)msg+="<div class='warn-box'><b>"+L("दोहराए सवाल मिले:","Duplicates detected:","Duplicates detected:")+"</b><br>"+res.duplicates.slice(0,5).map(esc).join("<br>")+"</div>";
      msg+="<div class='imp-preview'><b>"+L("झलक (पहले ","Preview (first ","Preview (first ")+Math.min(3,ready.length)+"):</b>"+
        ready.slice(0,3).map((q,i)=>"<div><b>Q"+(i+1)+":</b> "+esc(q.question.slice(0,90))+" <span class='chip'>"+L("उत्तर: ","Ans: ","Ans: ")+"ABCD"[q.answer]+"</span></div>").join("")+"</div>";
    }
    $("#impMsg").innerHTML=msg;
    return {res,ready,skippedDup};
  };
  $("#impCheck").onclick=runValidation;
  $("#impGo").onclick=async()=>{
    const {res,ready,skippedDup}=runValidation();
    if(!ready.length)return toast(L("आयात के लिए कोई सही, बिना दोहराव वाला सवाल नहीं है।","No valid non-duplicate questions to import.","Import के लिए कोई valid non-duplicate सवाल नहीं है।"));
    const defSt=$("#impStatus").value;
    const btn=$("#impGo");btn.disabled=true;btn.textContent=L("आयात हो रहा है…","Importing…","Importing…");
    try{
      const now=new Date().toISOString();
      const rows=ready.map(q=>({id:uid(),topic_id:topicId,...q,status:q.status||defSt,updated_at:now}));
      if(CLOUD)await cloud.upsert("questions",rows);
      content.questions.push(...rows);
      if(!CLOUD)await local.saveContent();
      logAudit("bulk_import","topic",topicId,{imported:rows.length,skippedErrors:res.errors.length,skippedDup,status:defSt});
      closeModal();render();
      toast(rows.length+" "+L("सवाल आयात हुए ✓","question(s) imported ✓","question(s) imported ✓")+(res.errors.length+skippedDup?" ("+(res.errors.length+skippedDup)+" "+L("छोड़े गए","skipped","skipped")+")":""));
    }catch(e){btn.disabled=false;btn.textContent=L("आयात करें","Import","Import");toast(L("आयात नहीं हो सका: ","Import failed: ","Import failed: ")+e.message);}
  };
}
function mockTestModal(defaultSectionId,existing){
  const secs=content.sections.filter(s=>s.kind==="job"||s.kind==="foundation");
  if(!secs.length)return toast(L("पहले एक परीक्षा जोड़िए।","Add an exam first.","पहले एक exam जोड़िए।"));
  const mt=existing||{
    section_id:defaultSectionId||secs[0].id,topic_id:"",title:"",test_type:"full_mock",
    pyq_year:"",duration_mins:30,marks_per_q:1,neg_mark:0.25,question_limit:25,
    instructions:"",status:"draft",is_featured:false
  };
  const renderTopicOpts=sid=>{
    const ts=topicsOf(sid);
    return "<option value=''>"+L("इस परीक्षा के सभी विषय / अध्याय","All subjects / chapters in this exam","All subjects / chapters in this exam")+"</option>"+
      ts.map(t=>"<option value='"+t.id+"'"+(mt.topic_id===t.id?" selected":"")+">"+esc(t.name)+" ("+publishedQuestionsOf(t.id).length+" "+L("प्रकाशित","published","published")+")</option>").join("");
  };
  modal("<h3>"+(existing?L("मॉक परीक्षण बदलें","Edit Mock Test","Edit Mock Test"):L("मॉक परीक्षण / पिछला प्रश्नपत्र बनाएँ","Create Mock Test / PYQ","Create Mock Test / PYQ"))+"</h3>"+
    "<p class='muted small'>"+L("हर परीक्षण का समय, अंक और ऋणात्मक अंक तय करें (कोई तय परीक्षा-ढाँचा नहीं)।","Configure per-test duration, marks, and negative marking (no hardcoded exam patterns).","Per-test duration, marks और negative marking तय करें (कोई hardcoded exam pattern नहीं)।")+"</p>"+
    "<label>"+L("परीक्षा / नींव","Exam / Foundation","Exam / Foundation")+"</label><select id='mtSec'>"+
    secs.map(s=>"<option value='"+s.id+"'"+(mt.section_id===s.id?" selected":"")+">"+esc(s.name)+(s.kind==="foundation"?" (Foundation)":"")+"</option>").join("")+"</select>"+
    "<label>"+L("दायरा (विषय / अध्याय)","Scope (Subject / Chapter)","Scope (Subject / Chapter)")+"</label><select id='mtTopic'>"+renderTopicOpts(mt.section_id)+"</select>"+
    "<label>"+L("परीक्षण का नाम","Test Title","Test Title")+"</label><input id='mtTitle' value='"+esc(mt.title)+"' placeholder='"+L("जैसे SSC CGL मॉक परीक्षण 1 / पिछला प्रश्नपत्र 2024","e.g. SSC CGL Mock Test 1 / PYQ 2024","e.g. SSC CGL Mock Test 1 / PYQ 2024")+"'>"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>"+L("परीक्षण प्रकार","Test Type","Test Type")+"</label><select id='mtType'>"+
    Object.entries(TEST_TYPES).map(([k,v])=>"<option value='"+k+"'"+(mt.test_type===k?" selected":"")+">"+testTypeLabel(k)+"</option>").join("")+"</select></div>"+
    "<div style='flex:1'><label>"+L("पिछले प्रश्नपत्र का वर्ष (वैकल्पिक)","PYQ Year (optional)","PYQ Year (optional)")+"</label><input id='mtYear' type='number' min='1990' max='2100' value='"+esc(mt.pyq_year||"")+"' placeholder='"+L("जैसे 2024","e.g. 2024","e.g. 2024")+"'></div></div>"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>"+L("समय (मिनट)","Duration (min)","Duration (min)")+"</label><input id='mtMins' type='number' min='1' max='300' value='"+(mt.duration_mins||30)+"'></div>"+
    "<div style='flex:1'><label>"+L("अधिकतम सवाल","Max Questions","Max Questions")+"</label><input id='mtLimit' type='number' min='1' max='500' value='"+(mt.question_limit||25)+"'></div></div>"+
    "<div class='row' style='gap:10px'><div style='flex:1'><label>"+L("अंक / सवाल","Marks / Question","Marks / Question")+"</label><input id='mtMpq' type='number' min='0.25' step='0.25' max='20' value='"+(mt.marks_per_q!=null?mt.marks_per_q:1)+"'></div>"+
    "<div style='flex:1'><label>"+L("ऋणात्मक अंक","Negative Marking","Negative Marking")+"</label><input id='mtNeg' type='number' min='0' step='0.01' max='10' value='"+(mt.neg_mark!=null?mt.neg_mark:0)+"'></div></div>"+
    "<label>"+L("निर्देश (वैकल्पिक)","Instructions (optional)","Instructions (optional)")+"</label><textarea id='mtInst' rows='2' placeholder='"+L("परीक्षण के विशेष नियम…","Test-specific rules…","Test-specific rules…")+"'>"+esc(mt.instructions||"")+"</textarea>"+
    "<label>"+L("स्थिति","Status","Status")+"</label><select id='mtStatus'><option value='draft'"+(mt.status!=="published"?" selected":"")+">"+L("मसौदा (केवल एडमिन)","Draft (Admin only)","Draft (Admin only)")+"</option>"+
    "<option value='published'"+(mt.status==="published"?" selected":"")+">"+L("प्रकाशित (विद्यार्थियों को दिखेगा)","Published (Visible to students)","Published (Visible to students)")+"</option></select>"+
    "<label class='chk-row'><input type='checkbox' id='mtFeat'"+(mt.is_featured?" checked":"")+"><span>"+L("होम पर विशेष दिखाएँ (केवल प्रकाशित और असल सवाल होने पर)","Feature on Home banner (only shown when published with real questions)","Feature on Home banner (only shown when published with real questions)")+"</span></label>"+
    "<div id='mtErr' class='err' role='alert' aria-live='polite' style='display:none;margin-top:12px'></div>"+
    "<div class='row' style='margin-top:20px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>"+t("cancel")+"</button>"+
    "<button class='btn btn-accent' id='mtSave' style='flex:1'>"+L("परीक्षण सहेजें","Save Test","Save Test")+"</button></div>");
  $("#mtSec").onchange=()=>{$("#mtTopic").innerHTML=renderTopicOpts($("#mtSec").value);};
  $("#mtSave").onclick=async()=>{
    const errEl=$("#mtErr");const fail=m=>{if(errEl){errEl.textContent=m;errEl.style.display="block";}else toast(m);};
    if(errEl)errEl.style.display="none";
    const title=$("#mtTitle").value.trim();
    if(!title)return fail(L("कृपया परीक्षण का नाम डालिए।","Please enter a test title.","कृपया test title डालिए।"));
    const yrRaw=$("#mtYear").value.trim();
    const yr=yrRaw?parseInt(yrRaw):null;
    if(yr!=null&&(yr<1990||yr>2100))return fail(L("सही वर्ष डालिए (1990–2100)।","Enter a valid PYQ year (1990–2100).","सही PYQ year डालिए (1990–2100)।"));
    const v=validateAdmitConfig({count:$("#mtLimit").value,mins:$("#mtMins").value,mpq:$("#mtMpq").value,neg:$("#mtNeg").value,maxCount:500});
    if(!v.ok)return fail(v.error);
    const row={
      id:existing?existing.id:uid(),
      section_id:$("#mtSec").value,
      topic_id:$("#mtTopic").value||null,
      title,
      test_type:$("#mtType").value,
      pyq_year:yr,
      duration_mins:v.mins,
      marks_per_q:v.mpq,
      neg_mark:v.neg,
      question_limit:v.count,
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
      closeModal();render();toast(L("मॉक परीक्षण सहेजा गया ✓","Mock test saved ✓","Mock test saved ✓"));
    }catch(e){toast(L("सहेजा नहीं जा सका: ","Save failed: ","Save failed: ")+e.message);}
  };
}
function languageModal(){
  const cur=currentLang();
  const inTest=view.name==="test"&&!!test;
  modal("<h3>"+t("language")+"</h3><p class='muted small'>"+(inTest
    ?L("यह चुनाव सिर्फ़ इस परीक्षण के सवालों और परीक्षण स्क्रीन के लिए है — ऐप की भाषा नहीं बदलेगी। द्विभाषी में शीर्षक हिन्दी और बटन अंग्रेज़ी रहते हैं।","This choice is only for this test's questions and test screen — the app language will not change. In Bilingual, headings are Hindi and buttons English.","यह choice सिर्फ़ इस test के सवालों और test screen के लिए है — app की भाषा नहीं बदलेगी। Bilingual में headings Hindi और buttons English रहते हैं।")
    :L("ऐप की भाषा और सवालों की भाषा — दोनों इसी चुनाव से बदलती हैं। द्विभाषी में शीर्षक हिन्दी और बटन अंग्रेज़ी रहते हैं।","App language and question language both follow this choice. In Bilingual, headings are Hindi and buttons English.","App की भाषा और सवालों की भाषा — दोनों इसी choice से बदलती हैं। Bilingual में headings Hindi और buttons English रहते हैं।"))+"</p>"+
    "<div class='list' style='margin-top:14px'>"+
    [["bi","Bilingual (हिन्दी + English)",L("हिन्दी शीर्षक, अंग्रेज़ी बटन, सवाल दोनों भाषा में","Hindi headings, English buttons, questions in both languages","Hindi headings, English buttons, सवाल दोनों भाषा में")],
     ["hi","हिन्दी (Hindi)",L("पूरी ऐप और सवाल हिन्दी (देवनागरी) में","Whole app and questions in Hindi (Devanagari)","पूरी app और सवाल हिन्दी (Devanagari) में")],
     ["en","English",L("पूरी ऐप और सवाल अंग्रेज़ी में","Whole app and questions in English","Whole app and questions in English")]].map(([k,tt,sub])=>
      '<button class="list-item'+(cur===k?" lang-on":"")+'" data-act="set-lang" data-lang="'+k+'">'+
      '<span class="exam-ic sm">'+ic("lang")+'</span><span class="attempt-main"><b>'+tt+"</b><span>"+sub+"</span></span>"+
      (cur===k?'<span class="chip green">'+L("चालू","Active","Active")+'</span>':ic("chevR"))+"</button>").join("")+
    "</div><button class='btn btn-ghost block' data-act='close-modal' style='margin-top:16px'>"+t("close")+"</button>");
}

/* ---------------- global actions ---------------- */
if(typeof document!=="undefined"){
window.addEventListener("beforeunload",e=>{
  if(test&&!submitting&&!testTimeUp()){persistTest();e.preventDefault();e.returnValue="";}
});
document.addEventListener("visibilitychange",()=>{
  if(!test||view.name!=="test")return;
  if(document.hidden)persistTest();
  else if(testTimeUp())expireTest();
});
document.addEventListener("keydown",e=>{
  if(e.key==="Escape"&&paletteOpen&&view.name==="test"){paletteOpen=false;renderTest({keepScroll:true});return;}
  const modalBg=document.querySelector(".modal-bg");
  if(modalBg){
    if(e.key==="Escape"){closeModal();return;}
    if(e.key==="Tab"){const f=[...modalBg.querySelectorAll("button,input,select,textarea,a[href]")].filter(x=>!x.disabled&&x.offsetParent!==null);
      if(f.length){const first=f[0],last=f[f.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}}
    return;
  }
  if(!test||view.name!=="test")return;
  const tag=(document.activeElement&&document.activeElement.tagName)||"";
  if(tag==="INPUT"||tag==="TEXTAREA"||tag==="SELECT")return;
  const k=e.key.toLowerCase();
  if(["1","2","3","4","a","b","c","d"].includes(k)&&!test.checked[test.cur]){
    const idx={"1":0,"2":1,"3":2,"4":3,"a":0,"b":1,"c":2,"d":3}[k];
    test.answers[test.cur]=idx;persistTest();renderTest({keepScroll:true});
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
    else if(act==="theme"){setTheme(el.dataset.t);render();toast(el.dataset.t==="dark"?L("डार्क मोड चालू","Dark mode on","Dark mode on"):el.dataset.t==="system"?L("सिस्टम थीम चालू","System theme on","System theme on"):L("लाइट मोड चालू","Light mode on","Light mode on"));}
    else if(act==="theme-toggle"){const t=currentTheme()==="dark"?"light":"dark";setTheme(t);render();toast(t==="dark"?L("डार्क मोड चालू","Dark mode on","Dark mode on"):L("लाइट मोड चालू","Light mode on","Light mode on"));}
    else if(act==="lang-modal")languageModal();
    else if(act==="set-lang"){if(view.name==="test"){testLangOverride=el.dataset.lang;}else setLang(el.dataset.lang);closeModal();if(view.name==="test")renderTest({keepScroll:true});else render();toast(L("भाषा: ","Language: ","Language: ")+LANG_LABELS[el.dataset.lang]);}
    else if(act==="cycle-lang"){
      const order=["bi","hi","en"];
      const next=order[(order.indexOf(currentLang())+1)%order.length];
      if(view.name==="test")testLangOverride=next;else setLang(next);
      if(view.name==="test")renderTest({keepScroll:true});else render();
      toast(L("भाषा: ","Language: ","Language: ")+LANG_LABELS[next]);
    }
    else if(act==="review-filter"){reviewFilter=el.dataset.f||"all";render();}
    else if(act==="history-filter"){historyExamFilter=el.dataset.f||"all";render();}
    else if(act==="palette-toggle"){paletteOpen=!paletteOpen;renderTest({keepScroll:true});}
    else if(act==="palette-close"){if(paletteOpen){paletteOpen=false;renderTest({keepScroll:true});}}
    else if(act==="practice-filter"){practiceTypeFilter=el.dataset.f||"all";render();}
    else if(act==="practice-era"){practiceEraFilter=el.dataset.f||"all";render();}
    else if(act==="open-era-practice"){practiceEraFilter=el.dataset.era||"all";practiceTypeFilter="all";practiceSearch="";navContext="practice";view={name:"practice"};render();}
    else if(act==="section-era"){sectionEraFilter=el.dataset.f||"all";render();}
    else if(act==="admin-tab"){adminTab=el.dataset.tab||"overview";adminPage=1;render();}
    else if(act==="admin-page"){adminPage=Math.max(1,parseInt(el.dataset.p)||1);render();}
    else if(act==="admin-q-status"){adminStatusFilter=el.dataset.st||"all";render();}
    else if(act==="admin-jump-wf"){adminTab="workflow";adminStatusFilter=el.dataset.st||"all";render();}
    else if(act==="scroll-analysis"){const t=document.getElementById("analysisAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="help"){modal("<h3>"+t("help")+"</h3><p class='muted'>"+L("परीक्षण शुरू करने के लिए परीक्षाओं से श्रेणी चुनिए, फिर परीक्षा और विषय। मूल बातों के लिए सबसे पहले नींव वाला भाग देखिए। गलत सवाल गलतियों की Copy में मिलेंगे।","To start a test, choose a category from Exams, then the exam and subject. For basics, see the Foundation section first. Wrong questions are in the Mistake Notebook.","Test शुरू करने के लिए Exams से category चुनिए, फिर exam और subject। Basics के लिए सबसे पहले Foundation section देखिए। गलत सवाल गलतियों की Copy में मिलेंगे।")+"</p><p class='muted' style='margin-top:10px'>"+(CLOUD?L("आपका डेटा क्लाउड में मिलता है।","Your data syncs in the cloud.","आपका data cloud में sync होता है।"):L("अभी स्थानीय मोड है — डेटा इसी डिवाइस पर रहता है, इसलिए ब्राउज़र डेटा साफ़ करने से पहले सोचिए।","Local Mode for now — data stays on this device, so think before clearing browser data.","अभी Local Mode है — data इसी device पर रहता है, इसलिए browser data clear करने से पहले सोचिए।"))+"</p><p class='muted' style='margin-top:10px'>"+L("मदद या सुझाव के लिए क्लास में Ashutosh Sir से सीधे बात कीजिए। किसी सवाल में गलती लगे तो सवाल के पास वाले झंडा (रिपोर्ट) बटन से बताइए — वो शिकायत एडमिन तक पहुँचती है।","For help or suggestions, talk to Ashutosh Sir directly in class. If a question looks wrong, use the flag (report) button beside it — the report reaches the admin.","Help या suggestion के लिए class में Ashutosh Sir से सीधे बात कीजिए। किसी सवाल में गलती लगे तो flag (report) button से बताइए — report admin तक पहुँचती है।")+"</p><button class='btn btn-accent block' data-act='close-modal' style='margin-top:20px'>"+L("ठीक है","OK","OK")+"</button>");}
    else if(act==="about"){modal("<div style='text-align:center'><img src='icon.svg' alt='' style='width:76px;height:76px;border-radius:19px'><h3 style='margin-top:12px'>"+esc(CFG.APP_NAME||"Mock View")+"</h3><p class='muted small'>"+esc(t("tagline"))+"<br>"+L("संस्करण ","Version ","Version ")+esc(CFG.VERSION||"")+"</p><p class='muted' style='margin-top:12px'>"+L("सफलता का सही लक्ष्य, सही अभ्यास के साथ।","The right goal for success, with the right practice.","सफलता का सही लक्ष्य, सही practice के साथ।")+"</p></div><button class='btn btn-accent block' data-act='close-modal' style='margin-top:20px'>"+t("close")+"</button>");}
    else if(act==="nav"){navContext=el.dataset.v;view={name:el.dataset.v};render();}
    else if(act==="logout"){if(await confirmBox(L("साइन आउट करें?","Sign out?","Sign out?"),L("ऐप इस्तेमाल करने के लिए फिर साइन इन करना होगा।","You will need to sign in again to use the app.","App इस्तेमाल करने के लिए फिर sign in करना होगा।"),t("signOut")))signOut();}
    else if(act==="install"&&deferredInstall){deferredInstall.prompt();await deferredInstall.userChoice;deferredInstall=null;render();}
    else if(act==="scroll-jobs"){const t=document.getElementById("jobsAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="scroll-foundation"){const t=document.getElementById("foundationAnchor");if(t)t.scrollIntoView({behavior:"smooth",block:"start"});}
    else if(act==="subject-tile"){
      const name=el.dataset.name;
      const ts=content.topics.filter(t=>t.name===name);
      modal("<h3>"+esc(name)+"</h3><p class='muted small'>"+L("अभ्यास के लिए परीक्षा चुनिए: ","Choose an exam to practice ","Practice के लिए exam चुनिए: ")+esc(name)+".</p><div class='list' style='margin-top:14px'>"+
        ts.map(tp=>{const sec=sectionById(tp.section_id);const n=questionsOf(tp.id).length;
          const meta=sec?sectionMeta(sec):{icon:"book",cls:"ex-book"};
          return '<button class="list-item" data-act="open-topic" data-id="'+tp.id+'"><span class="exam-ic sm '+meta.cls+'">'+ic(meta.icon)+'</span><span class="attempt-main"><b>'+esc(sec?sec.name:"")+"</b><span>"+n+" "+t("questions")+"</span></span>"+ic("chevR")+"</button>";}).join("")+"</div>");
    }
    else if(act==="open-category"){view={name:"category",id};render();}
    else if(act==="open-section"){sectionEraFilter="all";sectionSearch="";view={name:"section",id};render();}
    else if(act==="open-topic"){closeModal();topicQShown=50;topicChapterFilter="all";topicSearch="";view={name:"topic",id};render();}
    else if(act==="q-more"){topicQShown+=50;render();}
    else if(act==="toggle-reveal"){if(revealedQs.has(id))revealedQs.delete(id);else revealedQs.add(id);render();}
    else if(act==="toggle-reveal-all"){
      const qs=visibleBookmarkedQuestions();
      const allShown=qs.length>0&&qs.every(q=>revealedQs.has(q.id));
      if(allShown)qs.forEach(q=>revealedQs.delete(q.id));
      else qs.forEach(q=>revealedQs.add(q.id));
      render();
    }
    else if(act==="search-show-all-home"){homeSearchAll=true;const inp=$("#homeSearch");if(inp)inp.dispatchEvent(new Event("input",{bubbles:true}));}
    else if(act==="search-show-all-exams"){examSearchAll=true;const inp=$("#examSearch");if(inp)inp.dispatchEvent(new Event("input",{bubbles:true}));}
    else if(act==="open-attempt"){reviewFilter="all";view={name:"attempt",id};render();}
    else if(act==="start-setup")startSetup(id,el.dataset.topic||null);
    else if(act==="start-test"){
      const mt=allTests().find(x=>x.id===id);
      if(mt)startSetup(mt.section_id,mt.topic_id||null,null,mt);
    }
    else if(act==="start-bookmarks")startSetup(null,null,{questions:visibleBookmarkedQuestions(),sectionName:L("दोहराव","Revision","Revision"),topicName:t("bookmarks"),testType:"topic"});
    else if(act==="open-mistakes"){view={name:"mistakes"};render();}
    else if(act==="start-wrong"){const wq=wrongQuestions();
      if(wq.length)startSetup(null,null,{questions:wq,sectionName:L("दोहराव","Revision","Revision"),topicName:t("mistakesCopy"),testType:"topic"});
      else{view={name:"mistakes"};render();}}
    else if(act==="start-wrong-attempt"){
      const att=mine.attempts.find(x=>x.id===id)||(view.name==="result"?view.attempt:null);
      const wq=attemptWrongQuestions(att,visibleQuestions());
      if(wq.length)startSetup(null,null,{questions:wq,sectionName:(att&&att.section_name)||L("दोहराव","Revision","Revision"),
        topicName:L("गलत सवाल ही फिर करें","Retry Incorrect Only","Retry Incorrect Only")+(att&&att.topic_name?" — "+att.topic_name:""),
        testType:"topic",defCount:wq.length,preserveOrder:true});
      else if(att)toast(L("इस प्रयास में कोई गलत सवाल नहीं मिला।","No incorrect questions found in this attempt.","इस attempt में कोई गलत सवाल नहीं मिला।"));
      else{view={name:"mistakes"};render();}}
    else if(act==="pick"){if(!test)return;if(testTimeUp())return expireTest();if(test.checked[test.cur])return;test.answers[test.cur]=parseInt(el.dataset.i);persistTest();renderTest({keepScroll:true});}
    else if(act==="next"){if(!test)return;if(testTimeUp())return expireTest();bankTime();test.cur++;persistTest();renderTest();}
    else if(act==="prev"){if(!test)return;if(testTimeUp())return expireTest();bankTime();test.cur--;persistTest();renderTest();}
    else if(act==="jump"){if(!test)return;if(testTimeUp())return expireTest();bankTime();test.cur=parseInt(el.dataset.i);if(window.innerWidth<1024)paletteOpen=false;persistTest();renderTest();}
    else if(act==="mark"){if(!test)return;if(testTimeUp())return expireTest();test.marked[test.cur]=!test.marked[test.cur];persistTest();renderTest({keepScroll:true});}
    else if(act==="check"){if(!test)return;if(testTimeUp())return expireTest();await checkPractice();}
    else if(act==="clear"){if(!test)return;if(testTimeUp())return expireTest();delete test.answers[test.cur];persistTest();renderTest({keepScroll:true});}
    else if(act==="submit"){if(!test)return;if(testTimeUp())expireTest();else submitTest(false);}
    else if(act==="exit-test"){if(!test)return;if(testTimeUp())return expireTest();
      if(!(await confirmBox(L("परीक्षण से बाहर जाएँ?","Exit this test?","Test से बाहर जाएँ?"),L("आपके उत्तर सहेजे रहेंगे — होम से वहीं से फिर शुरू कर सकते हैं। समय रुका रहेगा।","Your answers are saved — resume from Home where you left. The timer will pause.","आपके उत्तर saved रहेंगे — Home से वहीं से resume कर सकते हैं। Timer रुका रहेगा।"),L("बाहर जाएँ","Exit","Exit"))))return;
      bankTime();test.curSince=null;test.pausedLeft=Math.max(0,test.endsAt-Date.now());await persistTest();resumeSnap=test;test=null;testLangOverride=null;paletteOpen=false;clearInterval(timerInt);view={name:"home"};render();toast(L("प्रगति सहेजी गई — होम से जारी रखें","Progress saved — resume from Home","Progress saved — Home से resume करें"));}
    else if(act==="resume"||act==="resume-from-modal"){
      if(act==="resume-from-modal")closeModal();
      if(!resumeSnap)return;
      testLangOverride=null;paletteOpen=false;test=resumeSnap;resumeSnap=null;
      if(test.pausedLeft!=null){test.endsAt=Date.now()+test.pausedLeft;delete test.pausedLeft;}
      if(testTimeUp()){view={name:"test"};renderTest();expireTest();return;}
      if(typeof test.activeMs!=="number"){test.activeMs=Object.values(test.times||{}).reduce((s,v)=>s+(Number(v)||0),0)*1000;}
      test.curSince=Date.now();view={name:"test"};renderTest();
    }
    else if(act==="discard-resume"){resumeSnap=null;paletteOpen=false;await clearPersisted();render();}
    else if(act==="bookmark"){
      const i=mine.bookmarks.indexOf(id);
      if(i>=0){mine.bookmarks.splice(i,1);
        if(CLOUD)await sb("/rest/v1/bookmarks?user_id=eq."+me.id+"&question_id=eq."+id,{method:"DELETE",headers:{Prefer:"return=minimal"}});
      }else{mine.bookmarks.push(id);
        if(CLOUD)await cloud.upsert("bookmarks",{user_id:me.id,question_id:id});}
      if(!CLOUD)await local.saveMine();
      if(view.name==="test")renderTest({keepScroll:true});else render();
      toast(i>=0?L("बुकमार्क हटाया गया","Bookmark removed","Bookmark removed"):L("बुकमार्क किया गया","Bookmarked","Bookmarked"));
    }
    else if(act==="report"){
      const existingReps=CLOUD?[]:((await idb.get("reports"))||[]);
      if(myOpenReports.has(id)||hasOpenDuplicateReport(existingReps,id,me.email)){
        return toast(L("आप इस सवाल की शिकायत पहले ही भेज चुके हैं — यह जाँच में है।","You already reported this question — it is under review.","आप इस सवाल की report पहले ही भेज चुके हैं — यह review में है।"));
      }
      const presets=[
        L("उत्तर कुंजी गलत है","Wrong answer key","Wrong answer key"),
        L("वर्तनी या छपाई की गलती","Typo / formatting error","Typo / formatting error"),
        L("सवाल या विकल्प अस्पष्ट हैं","Question or options unclear","Question या options unclear हैं"),
        L("गलत अध्याय या विषय में है","Wrong chapter / topic","Wrong chapter / topic")
      ];
      modal("<h3>"+L("सवाल की शिकायत करें","Report Question","Report Question")+"</h3>"+
        "<p class='muted small'>"+L("नीचे समस्या चुनिए या विस्तार से लिखिए (कम से कम 5 अक्षर)।","Pick an issue below or describe what is wrong (at least 5 characters).","नीचे issue चुनिए या कम से कम 5 अक्षरों में लिखिए।")+"</p>"+
        "<div class='chips-row' style='margin:10px 0 6px'>"+presets.map(p=>"<button type='button' class='filter-chip' data-rep-preset='"+esc(p)+"'>"+esc(p)+"</button>").join("")+"</div>"+
        "<label for='repTxt'>"+L("विवरण","Details","Details")+"</label>"+
        "<textarea id='repTxt' rows='3' maxlength='500' placeholder='"+L("इस सवाल में क्या गलत है? (गलत उत्तर, वर्तनी, अस्पष्ट आदि)","What is wrong with this question? (wrong answer, typo, unclear, etc.)","इस सवाल में क्या गलत है? (wrong answer, typo, unclear आदि)")+"'></textarea>"+
        "<div id='repErr' class='err' role='alert' aria-live='polite' style='display:none;margin-top:10px'></div>"+
        "<div class='row' style='margin-top:18px'><button class='btn btn-ghost' data-act='close-modal' style='flex:1'>"+t("cancel")+"</button>"+
        "<button class='btn btn-accent' id='repGo' style='flex:1'>"+L("शिकायत भेजें","Submit Report","Submit Report")+"</button></div>");
      $("#modalRoot").querySelectorAll("[data-rep-preset]").forEach(b=>b.onclick=()=>{
        const ta=$("#repTxt");if(!ta)return;
        ta.value=b.dataset.repPreset;
        const er=$("#repErr");if(er)er.style.display="none";
        ta.focus();
      });
      $("#repGo").onclick=async()=>{
        const v=validateReportReason($("#repTxt")?$("#repTxt").value:"");
        const er=$("#repErr");
        if(!v.ok){if(er){er.textContent=v.error;er.style.display="block";}return;}
        if(er)er.style.display="none";
        const reps=CLOUD?[]:((await idb.get("reports"))||[]);
        if(myOpenReports.has(id)||hasOpenDuplicateReport(reps,id,me.email)){
          closeModal();
          return toast(L("आप इस सवाल की शिकायत पहले ही भेज चुके हैं।","You already reported this question.","आप इस सवाल की report पहले ही भेज चुके हैं।"));
        }
        const rep={id:uid(),question_id:id,reason:v.reason,status:"open",admin_note:"",by:me.email,created_at:new Date().toISOString()};
        if(CLOUD)await sb("/rest/v1/question_reports",{method:"POST",headers:{Prefer:"return=minimal"},
          body:JSON.stringify({question_id:id,reason:v.reason})});
        else{reps.unshift(rep);await idb.set("reports",reps);if(isAdmin())adminData.reports=reps;}
        myOpenReports.add(id);
        closeModal();
        toast(L("शिकायत भेज दी गई। धन्यवाद ✓","Report sent. Thank you ✓","Report भेज दी गई। धन्यवाद ✓"));
      };
    }
    /* ---- admin content & workflow actions ---- */
    else if(act==="q-workflow"&&isAdmin()){
      const q=content.questions.find(x=>x.id===id);if(!q)return;
      const to=el.dataset.to;const from=q.status||"published";
      q.status=to;q.updated_at=new Date().toISOString();
      if(CLOUD)await cloud.patch("questions",q.id,{status:to,updated_at:q.updated_at});
      else await local.saveContent();
      logAudit("status_change","question",q.id,{from,to});
      render();toast(L("स्थिति बदली: ","Moved to ","Moved to ")+statusLabel(to)+" ✓");
    }
    else if(act==="bulk-workflow"&&isAdmin()){
      const from=el.dataset.from,to=el.dataset.to;
      const targets=content.questions.filter(q=>(q.status||"published")===from);
      if(!targets.length)return;
      if(!(await confirmBox(L("सभी की स्थिति बदलें?","Bulk status update?","Bulk status update?"),targets.length+" "+L("सवाल ","question(s) from ","question(s) ")+statusLabel(from)+L(" से "," to "," से ")+statusLabel(to)+L(" में ले जाएँ?","?"," में ले जाएँ?"),L("पक्का करें","Confirm","Confirm"))))return;
      const now=new Date().toISOString();
      targets.forEach(q=>{q.status=to;q.updated_at=now;});
      if(CLOUD)await sb("/rest/v1/questions?status=eq."+encodeURIComponent(from),{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({status:to,updated_at:now})});
      else await local.saveContent();
      logAudit("bulk_status_change","question","bulk",{from,to,count:targets.length});
      render();toast(targets.length+" "+L("सवाल ","question(s) moved to ","question(s) moved to ")+statusLabel(to)+" ✓");
    }
    else if(act==="resolve-report"&&isAdmin()){
      const st=el.dataset.st||"resolved";
      const note=await nameModal(st==="resolved"?L("शिकायत सुलझाएँ","Resolve Report","Resolve Report"):L("शिकायत खारिज करें","Dismiss Report","Dismiss Report"),L("एडमिन टिप्पणी (वैकल्पिक, जैसे उत्तर कुंजी ठीक की)","Admin note (optional, e.g. Fixed answer key)","Admin note (optional)"))||"";
      const reps=adminData.reports||[];
      const rep=reps.find((r,i)=>String(r.id||i)===String(id));
      if(!rep)return;
      rep.status=st;rep.admin_note=note;rep.resolved_at=new Date().toISOString();
      if(CLOUD&&rep.id)await cloud.patch("question_reports",rep.id,{status:st,admin_note:note,resolved_at:rep.resolved_at,resolved_by:me.id});
      else await idb.set("reports",reps);
      logAudit("resolve_report","question_report",rep.id||id,{status:st,note});
      render();toast(L("शिकायत की स्थिति: ","Report marked ","Report marked ")+st+" ✓");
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
      render();toast(L("परीक्षण की स्थिति: ","Test is now ","Test is now ")+statusLabel(mt.status));
    }
    else if(act==="del-test"&&isAdmin()){
      const mt=allTests().find(x=>x.id===id);
      if(await confirmBox(L("परीक्षण हटाएँ?","Delete test?","Delete test?"),L("हटाएँ: ","Delete ","Delete ")+(mt?mt.title:L("यह परीक्षण","this test","this test"))+L("? विद्यार्थियों के पुराने प्रयास बने रहेंगे।","? Past student attempts will remain intact.","? Past student attempts बने रहेंगे।"),t("del"))){
        content.tests=allTests().filter(x=>x.id!==id);
        await deleteEntity("mock_tests",id);
        logAudit("delete_test","mock_test",id,{title:mt?mt.title:""});
        render();toast(L("परीक्षण हटाया गया","Test deleted","Test deleted"));
      }
    }
    else if(act==="add-job"){
      const name=await nameModal(L("परीक्षा जोड़ें","Add Exam","Add Exam"),L("परीक्षा का नाम (जैसे SSC GD)","Exam name (e.g. SSC GD)","Exam name (e.g. SSC GD)"));if(!name)return;
      const s={id:uid(),kind:"job",name,publication_id:null,parent_id:el.dataset.parent||null};
      content.sections.push(s);
      await saveEntity("sections",s);logAudit("create_exam","section",s.id,{name});render();toast(L("परीक्षा जोड़ी गई ✓","Exam added ✓","Exam added ✓"));
    }
    else if(act==="add-category"){
      const name=await nameModal(L("श्रेणी जोड़ें","Add Category","Add Category"),L("श्रेणी का नाम","Category name","Category name"));if(!name)return;
      const s={id:uid(),kind:"category",name,publication_id:null,parent_id:null};
      content.sections.push(s);
      await saveEntity("sections",s);logAudit("create_category","section",s.id,{name});render();toast(L("श्रेणी जोड़ी गई ✓","Category added ✓","Category added ✓"));
    }
    else if(act==="add-topic"){
      const s=sectionById(id);
      const name=await nameModal(L("विषय जोड़ें","Add Subject","Add Subject"),L("विषय का नाम","Subject name","Subject name"));if(!name)return;
      const t={id:uid(),section_id:id,name};content.topics.push(t);
      await saveEntity("topics",t);logAudit("create_topic","topic",t.id,{name,section:s?s.name:""});render();toast(L("जोड़ा गया ✓","Added ✓","Added ✓"));
    }
    else if(act==="add-question")questionModal(id,null);
    else if(act==="edit-question"){
      const q=content.questions.find(x=>x.id===id);if(q)questionModal(q.topic_id,q);
    }
    else if(act==="import")importModal(id);
    else if(act==="del-question"){
      if(await confirmBox(L("सवाल हटाएँ?","Delete question?","Delete question?"),L("यह सवाल हमेशा के लिए हट जाएगा।","This question will be permanently removed.","यह सवाल permanently हट जाएगा।"),t("del"))){
        content.questions=content.questions.filter(q=>q.id!==id);
        await deleteEntity("questions",id);logAudit("delete_question","question",id,{});render();toast(L("सवाल हटाया गया","Question deleted","Question deleted"));
      }
    }
    else if(act==="del-topic"){
      const t=topicById(id);
      if(await confirmBox(L("हटाएँ: ","Delete ","Delete ")+(t?t.name:"")+"?",L("इसके सभी सवाल भी हट जाएँगे।","All its questions will also be deleted.","इसके सभी questions भी delete हो जाएँगे।"),t("del"))){
        content.questions=content.questions.filter(q=>q.topic_id!==id);
        content.topics=content.topics.filter(x=>x.id!==id);
        await deleteEntity("topics",id);logAudit("delete_topic","topic",id,{name:t?t.name:""});render();toast(L("हटाया गया","Deleted","Deleted"));
      }
    }
    else if(act==="del-section"){
      const s=sectionById(id);
      if(await confirmBox(L("हटाएँ: ","Delete ","Delete ")+(s?s.name:"")+"?",L("इसके सभी विषय और सवाल भी हट जाएँगे।","All its subjects and questions will also be deleted.","इसके सभी subjects और questions भी delete हो जाएँगे।"),t("del"))){
        const tids=topicsOf(id).map(t=>t.id);
        content.questions=content.questions.filter(q=>!tids.includes(q.topic_id));
        content.topics=content.topics.filter(t=>t.section_id!==id);
        content.tests=allTests().filter(mt=>mt.section_id!==id);
        content.sections=content.sections.filter(x=>x.id!==id);
        await deleteEntity("sections",id);logAudit("delete_section","section",id,{name:s?s.name:""});view={name:"home"};render();toast(L("हटाया गया","Deleted","Deleted"));
      }
    }
    else if(act==="export"){
      const blob=new Blob([JSON.stringify(content,null,2)],{type:"application/json"});
      const a=document.createElement("a");a.href=URL.createObjectURL(blob);
      a.download="mock-test-content-backup.json";a.click();URL.revokeObjectURL(a.href);
      logAudit("export_backup","content","all",{questions:content.questions.length,tests:allTests().length});
    }
    else if(act==="import-backup")$("#backupFile").click();
  }catch(err){toast(L("गलती: ","Error: ","Error: ")+(err.message||err));}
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
  if(e.target.id==="practiceSearch"){practiceSearch=e.target.value;const v=e.target.value,pos=e.target.selectionStart;render();const n=$("#practiceSearch");if(n){n.focus();n.setSelectionRange(pos,pos);}return;}
  if(e.target.id==="sectionSearch"){sectionSearch=e.target.value;const pos=e.target.selectionStart;render();const n=$("#sectionSearch");if(n){n.focus();n.setSelectionRange(pos,pos);}return;}
  if(e.target.id==="adminSearch"){adminSearch=e.target.value;adminPage=1;const pos=e.target.selectionStart;render();const n=$("#adminSearch");if(n){n.focus();n.setSelectionRange(pos,pos);}return;}
  if(e.target.id==="homeSearch"){
    const v=e.target.value.trim();const box=document.getElementById("searchResults");
    if(!box)return;
    if(e.isTrusted)homeSearchAll=false;
    const body=document.getElementById("homeBody");if(body)body.style.display=v?"none":"";
    if(!v){box.innerHTML="";homeSearchAll=false;return;}
    const hits=[];
    for(const mt of sortChapterOrder(visibleTests())){
      const sec=sectionById(mt.section_id);
      const era=eraOfTest(mt);
      const title=testDisplayTitle(mt);
      const hay=title+" "+(sec?sec.name+" "+sectionLabel(sec.name):"")+" "+(era?era.hi+" "+era.en:"")+" "+(mt.test_type||"");
      if(matchesSearch(hay,v)){
        hits.push({rank:1,label:title,sub:(sec?sectionLabel(sec.name)+" • ":"")+testTypeLabel(mt.test_type)+" • "+qty(testQuestions(mt).length,"सवाल","Question","Questions"),act:"start-test",id:mt.id,icon:ic("play")});
      }
    }
    for(const sec of content.sections)if(sec.kind!=="book"&&!(sec.kind==="job"&&sectionById(sec.parent_id)&&sec.name.trim().toLowerCase()===sectionById(sec.parent_id).name.trim().toLowerCase())){
      const hay=sec.name+" "+sectionLabel(sec.name)+(sec.kind==="foundation"?" foundation नींव basics":"");
      if(matchesSearch(hay,v)){
        hits.push(sec.kind==="category"
          ?{rank:2,label:sec.name,sub:qty(examsOf(sec.id).length,"परीक्षा प्रकार","exam type","exam types"),act:"open-category",id:sec.id,icon:ic(catMeta(sec.name).icon)}
          :{rank:sec.kind==="foundation"?0:2,label:sectionLabel(sec.name),sub:sec.kind==="foundation"?L("नींव • मूल बातें सबसे पहले","Foundation • basics first","Foundation • basics सबसे पहले"):(sectionById(sec.parent_id)?sectionById(sec.parent_id).name:t("exams")),act:"open-section",id:sec.id,icon:ic(sectionMeta(sec).icon)});
      }
    }
    for(const tp of content.topics){
      const sec=sectionById(tp.section_id);
      const hay=tp.name+" "+subjectLabel(tp.name)+" "+(sec?sec.name:"");
      if(matchesSearch(hay,v)){
        const qn=publishedQuestionsOf(tp.id).length;
        hits.push({rank:1,label:subjectLabel(tp.name),sub:(sec?sectionLabel(sec.name):"")+(qn?" • "+qty(qn,"सवाल","Question","Questions"):""),act:"open-topic",id:tp.id,icon:ic((SUBJECT_META[tp.name]||{}).icon||"book")});
      }
    }
    const seenHit=new Set();const uniq=hits.filter(h=>{const k=h.act+"|"+h.id+"|"+h.label.toLowerCase();
      if(seenHit.has(k))return false;seenHit.add(k);return true;}).sort((a,b)=>(a.rank-b.rank));
    const shown=homeSearchAll?uniq:uniq.slice(0,20);
    const hasMore=uniq.length>shown.length;
    box.innerHTML='<div class="search-results"><div class="sec-head" style="margin:14px 0 4px"><h2>'+t("searchResults")+' ('+uniq.length+')</h2><div class="sp"></div>'+
      (hasMore?'<span class="chip">'+L("दिख रहे हैं","Showing","Showing")+" "+shown.length+" / "+uniq.length+"</span>":"")+'</div>'+
      (shown.length?shown.map(h=>
        '<button class="list-item" data-act="'+h.act+'" data-id="'+h.id+'"><span class="exam-ic sm">'+h.icon+'</span><span class="attempt-main"><b>'+esc(h.label)+"</b><span>"+esc(h.sub)+"</span></span>"+ic("chevR")+"</button>").join("")+
        (hasMore?'<button class="btn btn-ghost block" style="margin-top:10px" data-act="search-show-all-home">'+L("सभी ","Show all ","Show all ")+uniq.length+" "+L("परिणाम दिखाएँ","results","results")+'</button>':"")
      :'<div class="empty" style="padding:18px"><b>'+t("noResult")+'</b><span>'+L("इतिहास, नींव, SSC, Railway या गणित लिखकर देखिए।","Try History, Foundation, SSC, Railway or Maths.","इतिहास, Foundation, SSC, Railway या Maths लिखकर देखिए।")+'</span></div>')+"</div>";
    return;
  }
  if(e.target.id==="examSearch"){
    const v=e.target.value.trim();const box=document.getElementById("examSearchResults");
    if(!box)return;
    if(e.isTrusted)examSearchAll=false;
    const body=document.getElementById("examsBody");if(body)body.style.display=v?"none":"";
    if(!v){box.innerHTML="";examSearchAll=false;return;}
    const hits=[];
    const fnd=foundationSection();
    if(fnd&&matchesSearch("foundation नींव "+fnd.name,v))
      hits.push({label:sectionLabel(fnd.name),sub:L("मूल बातें सबसे पहले • ","Basics first • ","Basics सबसे पहले • ")+qty(topicsOf(fnd.id).length,"विषय","Subject","Subjects"),act:"open-section",id:fnd.id,icon:ic("layers")});
    for(const c of categories())if(matchesSearch(c.name,v))
      hits.push({label:c.name,sub:qty(examsOf(c.id).length,"परीक्षा प्रकार","exam type","exam types"),act:"open-category",id:c.id,icon:ic(catMeta(c.name).icon)});
    for(const ex of content.sections.filter(x=>x.kind==="job"&&!(sectionById(x.parent_id)&&x.name.trim().toLowerCase()===sectionById(x.parent_id).name.trim().toLowerCase()))){
      const cat=sectionById(ex.parent_id);
      if(matchesSearch(ex.name+" "+(cat?cat.name:""),v)){
        hits.push({label:ex.name,sub:cat?cat.name:t("exams"),act:"open-section",id:ex.id,icon:ic(sectionMeta(ex).icon)});
      }
    }
    const seenHit=new Set();const uniq=hits.filter(h=>{const k=h.act+"|"+h.id+"|"+h.label.toLowerCase();
      if(seenHit.has(k))return false;seenHit.add(k);return true;});
    const shown=examSearchAll?uniq:uniq.slice(0,20);
    const hasMore=uniq.length>shown.length;
    box.innerHTML='<div class="search-results" style="margin-bottom:16px"><div class="sec-head" style="margin:4px 0"><h2>'+t("searchResults")+' ('+uniq.length+')</h2><div class="sp"></div>'+
      (hasMore?'<span class="chip">'+L("दिख रहे हैं","Showing","Showing")+" "+shown.length+" / "+uniq.length+"</span>":"")+'</div>'+
      (shown.length?shown.map(h=>
        '<button class="list-item" data-act="'+h.act+'" data-id="'+h.id+'"><span class="exam-ic sm">'+h.icon+'</span><span class="attempt-main"><b>'+esc(h.label)+"</b><span>"+esc(h.sub)+"</span></span>"+ic("chevR")+"</button>").join("")+
        (hasMore?'<button class="btn btn-ghost block" style="margin-top:10px" data-act="search-show-all-exams">'+L("सभी ","Show all ","Show all ")+uniq.length+" "+L("परिणाम दिखाएँ","results","results")+'</button>':"")
      :'<div class="empty" style="padding:18px"><b>'+t("noResult")+'</b><span>'+L("नींव, रेलवे, बैंकिंग, SSC, NDA या BPSC लिखकर देखिए।","Try Foundation, Railway, Banking, SSC, NDA or BPSC.","Foundation, रेलवे, SSC, Banking, NDA या BPSC लिखकर देखिए।")+'</span></div>')+"</div>";
    return;
  }
  if(e.target.id==="qSearch"){
    topicSearch=e.target.value;topicQShown=50;
    const pos=e.target.selectionStart;render();
    const n=$("#qSearch");if(n){n.focus();n.setSelectionRange(pos,pos);}
  }
});
document.addEventListener("change",async e=>{
  if(e.target.id==="practiceSort"){practiceSort=e.target.value;render();return;}
  if(e.target.id==="practiceAttempt"){practiceAttemptFilter=e.target.value;render();return;}
  if(e.target.id==="topicChapter"){topicChapterFilter=e.target.value;topicQShown=50;render();return;}
  if(e.target.id!=="backupFile"||!e.target.files[0])return;
  try{
    const data=JSON.parse(await e.target.files[0].text());
    if(!data.publications||!data.sections||!data.topics||!data.questions)throw new Error(L("बैकअप फ़ाइल सही नहीं है।","Invalid backup file.","Invalid backup file."));
    if(!(await confirmBox(L("बैकअप डालें?","Import backup?","Import backup?"),L("मौजूदा सामग्री बैकअप से बदल जाएगी।","Current content will be replaced by the backup.","Current content backup से replace हो जाएगा।"),L("डालें","Import","Import"))))return;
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
    render();toast(L("बैकअप डाला गया ✓","Backup imported ✓","Backup imported ✓"));
  }catch(err){toast(L("आयात नहीं हो सका: ","Import failed: ","Import failed: ")+err.message);}
});

}
/* ---------------- init ---------------- */
if(typeof window!=="undefined"){window.addEventListener("offline",()=>toast(L("आप ऑफ़लाइन हैं। आपकी प्रगति इसी डिवाइस पर सहेजी है।","You are offline. Your progress is saved on this device.","आप offline हैं। आपकी progress इसी device पर saved है।")));window.addEventListener("online",()=>toast(L("फिर ऑनलाइन हैं।","Back online.","Back online.")));}
if(typeof window!=="undefined")window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();deferredInstall=e;if(me)render();});
if(typeof document!=="undefined")document.addEventListener("visibilitychange",()=>{
  if(!test||view.name!=="test"||submitting)return;
  if(document.hidden){bankTime();test.curSince=null;persistTest();}
  else if(!test.curSince){test.curSince=Date.now();}
});
async function init(){
  document.title=CFG.APP_NAME||"Mock View";
  const splash=document.getElementById("splash");
  if(splash){const hide=()=>{splash.classList.add("hide");setTimeout(()=>splash.remove(),320);};
    splash.addEventListener("click",hide);
    setTimeout(hide,matchMedia("(prefers-reduced-motion: reduce)").matches?60:850);}
  $("#app").innerHTML='<div class="skeleton-wrap" aria-busy="true" aria-label="Loading Mock View">'+
    '<div class="sk sk-hero"><div class="sk-bar w40"></div><div class="sk-bar w70"></div><div class="sk-pills"><i class="sk-pill"></i><i class="sk-pill"></i><i class="sk-pill"></i></div></div>'+
    '<div class="sk sk-line w60"></div>'+
    '<div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div></div>';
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
        const np=await nameModal(L("नया पासवर्ड बनाएँ","Set New Password","Set New Password"),L("नया पासवर्ड (कम से कम 6 अक्षर)","New password (min 6 characters)","New password (min 6 characters)"));
        if(np&&np.length>=6){
          try{await sb("/auth/v1/user",{method:"PUT",body:JSON.stringify({password:np})});toast(L("पासवर्ड बदला गया ✓","Password updated ✓","Password updated ✓"));}
          catch(e){toast(L("पासवर्ड नहीं बदला जा सका: ","Password update failed: ","Password update failed: ")+e.message);}
        }
      }
      const localSnap=(await idb.get("inprogress:"+me.email))||null;
      const snapValid=s=>!!(s&&((s.pausedLeft!=null&&s.pausedLeft>0)||s.endsAt>Date.now()));
      const snapExpired=s=>!!(s&&s.questions&&s.questions.length&&s.pausedLeft==null&&s.endsAt&&s.endsAt<=Date.now());
      if(snapValid(localSnap))resumeSnap=localSnap;
      else if(resumeSnap&&!snapValid(resumeSnap)&&!snapExpired(resumeSnap))resumeSnap=null;
      render();
      const expiredSnap=snapExpired(localSnap)?localSnap:(snapExpired(resumeSnap)?resumeSnap:null);
      if(expiredSnap&&!test){
        test=expiredSnap;resumeSnap=null;testLangOverride=null;paletteOpen=false;
        view={name:"test"};renderTest();expireTest();
      }}else renderAuth();
  }catch(e){renderAuth(L("डेटा नहीं खुल सका: ","Could not load data: ","Data नहीं खुल सका: ")+e.message);}
}
if(typeof document!=="undefined")init();
