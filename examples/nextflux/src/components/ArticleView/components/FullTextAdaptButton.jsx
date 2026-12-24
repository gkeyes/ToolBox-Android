import { useStore } from "@nanostores/react";
import { Button, Tooltip } from "@heroui/react";
import {
  AdaptIcon as WandSparkles,
} from "@/components/ui/icons.jsx";
import { useEffect, useRef, useState } from "react";
import { activeArticle } from "@/stores/articlesStore.js";
import { feeds } from "@/stores/feedsStore.js";
import { settingsState } from "@/stores/settingsStore.js";
import minifluxAPI from "@/api/miniflux.js";
import { authState } from "@/stores/authStore.js";
import CustomModal from "@/components/ui/CustomModal.jsx";
import { fetchSourceSnapshot, inspectSelector } from "@/toolbox/fulltext-adapter/fulltext-source.mjs";
import { isMiniMaxProvider, suggestScraperRule } from "@/toolbox/fulltext-adapter/fulltext-ai.mjs";
import { applyScraperRule, assertNoPendingRollback, contentMetrics, testScraperRule } from "@/toolbox/fulltext-adapter/fulltext-server.mjs";
import { replayRollbacks, rollbackJournal } from "@/toolbox/fulltext-adapter/rollbacks.js";
import "@/toolbox/fulltext-adapter/fulltext-adapter.css";

const STREAM_VIEW_LIMIT = 24000;
function visibleStream(text) {
  const value = String(text || "");
  if (value.length <= STREAM_VIEW_LIMIT) return value;
  return "…前文已截断，仅保留最近输出…\n" + value.slice(-STREAM_VIEW_LIMIT);
}

const UNSET_RULE="（未设置，使用 Miniflux Readability/预置规则）";
const owedFrom=(e)=>({failure:e.failure,candidate:e.candidate||"",baselineRule:e.baselineRule||""});

export default function FullTextAdaptButton() {
  const article = useStore(activeArticle);
  const allFeeds = useStore(feeds);
  const settings = useStore(settingsState);
  const [open,setOpen]=useState(false), [phase,setPhase]=useState("idle"), [error,setError]=useState("");
  // The rollback still owed for this feed ({failure, candidate, baselineRule}),
  // and the steps of keeping its test rule instead.
  const [owed,setOwed]=useState(null), [confirmKeep,setConfirmKeep]=useState(false), [dropping,setDropping]=useState(false);
  const [baseline,setBaseline]=useState(null), [candidate,setCandidate]=useState(null), [tested,setTested]=useState(null);
  const [aiReasoning,setAiReasoning]=useState(""), [aiOutput,setAiOutput]=useState("");
  const controller=useRef(null);
  const stream=useRef({ reasoning:"", output:"", raf:null });
  const feedId=Number(article?.feedId); const feed=allFeeds.find(f=>Number(f.id)===feedId);

  const flushStream=()=>{
    const current=stream.current;
    setAiReasoning(visibleStream(current.reasoning));
    setAiOutput(visibleStream(current.output));
    current.raf=null;
  };
  const appendStream=(key,chunk)=>{
    if(!chunk)return;
    stream.current[key]+=chunk;
    if(!stream.current.raf)stream.current.raf=requestAnimationFrame(flushStream);
  };
  const resetStream=()=>{
    if(stream.current.raf)cancelAnimationFrame(stream.current.raf);
    stream.current={reasoning:"",output:"",raf:null};
    setAiReasoning("");setAiOutput("");
  };

  useEffect(()=>()=>{controller.current?.abort();if(stream.current.raf)cancelAnimationFrame(stream.current.raf);},[]);
  if (!Number.isSafeInteger(feedId)||feedId<=0) return null;
  const busy=["loading","ai","testing","applying"].includes(phase);
  // Reading the rule/page and streaming the AI suggestion change nothing on the
  // server, so they can always be cancelled. Only a test (temporary write and
  // rollback) or an apply must finish before the sheet may close; otherwise a
  // slow or stalled AI stream would trap the reader behind an uncloseable sheet.
  const locked=phase==="testing"||phase==="applying";
  const close=()=>{
    if(locked)return;
    controller.current?.abort();
    if(phase==="loading"||phase==="ai"){flushStream();setPhase("idle");}
    setOpen(false);
  };

  async function start(previousTest=null){
    setOpen(true); setError(""); setOwed(null); setConfirmKeep(false); setDropping(false); setTested(null); setCandidate(null); resetStream(); setPhase("loading");
    controller.current?.abort();
    const run=new AbortController(); controller.current=run;
    // A cancelled (closed) run must never touch a later run's state.
    const cancelled=()=>{ if(run.signal.aborted) throw {code:"CANCELLED"}; };
    try{
      if(!settings.aiApiKey) throw new Error("请先在 AI 设置中填写 API Key。");
      assertNoPendingRollback(await replayRollbacks({auth:authState.get(),api:minifluxAPI}),feedId);
      const [remote,source]=await Promise.all([minifluxAPI.getFeed(feedId),fetchSourceSnapshot(article.url)]);
      cancelled();
      if(Number(activeArticle.get()?.id)!==Number(article.id)) throw new Error("文章已切换，请重新打开全文适配。");
      setBaseline(remote); setPhase("ai");
      const suggestion=await suggestScraperRule({
        article,feed:remote,structure:source.structure,settings,
        signal:run.signal,previousTest,
        onReasoning:(chunk)=>{ if(!run.signal.aborted) appendStream("reasoning",chunk); },
        onOutput:(chunk)=>{ if(!run.signal.aborted) appendStream("output",chunk); },
      });
      cancelled();
      flushStream();
      const local=inspectSelector(source.html,suggestion.rule);
      if(!local.matches) throw new Error("AI 规则未匹配到原网页内容，请重新生成。");
      setCandidate({...suggestion,local}); setPhase("candidate");
    }catch(e){
      if(run.signal.aborted) return;
      flushStream();
      if(e?.code!=="CANCELLED"){
        setOwed(e?.code==="ROLLBACK_PENDING"?owedFrom(e):null);
        setError(e.message||"全文适配未完成。");setPhase("error");
      }
    }
  }

  // Miniflux keeps refusing the rollback: once confirmed, keep the test rule
  // it holds now and drop the owed rollback, so this feed can be adapted again.
  async function keepTestRule(){
    // Closing the sheet meanwhile aborts this run: then stay closed.
    const run=controller.current;
    setDropping(true);
    try{ await rollbackJournal(authState.get())?.clear(feedId); }
    catch{ setDropping(false); if(!run?.signal.aborted) setError("取消恢复失败，请重试。"); return; }
    if(run?.signal.aborted){ setDropping(false); return; }
    start();
  }

  async function test(){
    if(!candidate||!baseline)return; setError("");setPhase("testing");
    try{
      const result=await testScraperRule({feedId,entryId:article.id,candidate:candidate.rule,baselineRule:baseline.scraper_rules||"",api:minifluxAPI,journal:rollbackJournal(authState.get())});
      setTested(result);setPhase("tested");
    }catch(e){
      setError(e.message||"测试抓取失败。");
      // A rollback still owed blocks every further test: offer the same way
      // out as when the adapter opens.
      if(e?.code==="ROLLBACK_FAILED"||e?.code==="ROLLBACK_PENDING"){setOwed(owedFrom(e));setConfirmKeep(false);setPhase("error");}
      else setPhase("candidate");
    }
  }

  async function apply(){
    if(!candidate||!baseline||!tested)return; setError("");setPhase("applying");
    try{
      const saved=await applyScraperRule({feedId,candidate:candidate.rule,baselineRule:baseline.scraper_rules||"",api:minifluxAPI,journal:rollbackJournal(authState.get())});
      feeds.set(feeds.get().map(f=>Number(f.id)===feedId?{...f,scraper_rules:saved.scraper_rules}:f));
      setPhase("done");
    }catch(e){setError(e.message||"保存规则失败。");setPhase("tested");}
  }

  const current=contentMetrics(article?.content||"");
  const miniMax=isMiniMaxProvider(settings);
  const refused=phase==="error"&&owed?.failure==="server";
  const footer=phase==="done"
    ? <Button fullWidth onPress={close}>完成</Button>
    : refused&&confirmKeep
    ? <><Button variant="tertiary" fullWidth onPress={()=>setConfirmKeep(false)} isDisabled={dropping}>返回</Button>
      <Button variant="danger" fullWidth onPress={keepTestRule} isPending={dropping}>确定保留</Button></>
    : <><Button variant="tertiary" fullWidth onPress={close} isDisabled={locked}>取消</Button>
      {refused&&<Button fullWidth onPress={()=>setConfirmKeep(true)}>保留测试规则</Button>}
      {phase==="error"&&!refused&&<Button fullWidth onPress={()=>start()}>重新生成</Button>}
      {phase==="candidate"&&<Button fullWidth onPress={test}>测试全文抓取</Button>}
      {phase==="tested"&&<Button fullWidth onPress={apply}>应用此规则</Button>}</>;

  return <>
    <Tooltip delay={0}><Button className="nextflux-toolbar-button" aria-label="全文适配" title="全文适配" variant="ghost" isIconOnly size="sm" onPress={()=>start()}><WandSparkles className="size-4 text-muted"/></Button>
      <Tooltip.Content showArrow><Tooltip.Arrow/>全文适配</Tooltip.Content></Tooltip>
    <CustomModal open={open} onOpenChange={next=>{if(!next)close();}} title="AI 全文适配" footer={footer} locked={locked}>
      <div className="nf-fulltext-adapt">
        <p className="nf-fulltext-note">{feed?.title||baseline?.title||"当前订阅"} · AI 会收到文章链接、标题、订阅名、采集规则和压缩后的网页结构，不含 Miniflux 登录凭据。</p>

        {(phase==="loading"||phase==="ai")&&<div className="nf-fulltext-status" role="status">
          <span className="nf-fulltext-spinner" aria-hidden="true"/>
          <span>{phase==="loading"?"正在读取服务器规则和网页结构…":"正在生成 Miniflux 采集规则…"}</span>
        </div>}

        {phase==="ai"&&miniMax&&!aiReasoning&&<p className="nf-fulltext-note">仅当 MiniMax 返回 reasoning 字段时显示思考内容。</p>}

        {aiReasoning&&<details className="nf-fulltext-stream-card" open={phase==="ai"}>
          <summary className="nf-disclosure">AI 思考 · 流式</summary>
          <pre className="nf-fulltext-stream">{aiReasoning}</pre>
        </details>}

        {aiOutput&&<details className="nf-fulltext-stream-card" open>
          <summary className="nf-disclosure">AI 输出 · 流式</summary>
          <pre className="nf-fulltext-stream">{aiOutput}</pre>
        </details>}

        {phase==="error"&&owed&&<div className="nf-fulltext-card"><strong>{owed.failure==="server"?"服务器当前的测试规则":"上次测试规则（可能仍在服务器上）"}</strong><code className="nf-fulltext-rule">{owed.candidate}</code><strong>待恢复的原规则</strong><code className="nf-fulltext-rule">{owed.baselineRule||UNSET_RULE}</code>{confirmKeep&&<p className="nf-fulltext-note">保留测试规则后不再自动恢复原规则。此操作不可撤销。</p>}</div>}
        {baseline&&!(phase==="error"&&owed)&&<div className="nf-fulltext-card"><strong>当前服务器采集规则</strong><code className="nf-fulltext-rule">{baseline.scraper_rules||UNSET_RULE}</code></div>}
        {candidate&&<div className="nf-fulltext-card">
          <strong>AI 候选规则</strong><code className="nf-fulltext-rule">{candidate.rule}</code>
          <p className="nf-fulltext-note">{candidate.reason||"已根据网页结构生成。"}{candidate.confidence!=null?` · 置信度 ${Math.round(candidate.confidence*100)}%`:""}</p>
          <details className="nf-fulltext-stream-card">
            <summary className="nf-disclosure">本地匹配 {candidate.local.matches} 个节点，约 {candidate.local.textChars} 字</summary>
            <p className="nf-fulltext-note">段落 {candidate.local.paragraphs} · 换行 {candidate.local.breaks} · 列表 {candidate.local.listItems} · 标题 {candidate.local.headings} · 图注 {candidate.local.captions}</p>
          </details>
        </div>}
        {tested&&<div className="nf-fulltext-card">
          <strong>Miniflux 实测结果</strong>
          <div className="nf-fulltext-metrics"><span className="nf-fulltext-metric"><b>{tested.metrics.textChars}</b>字</span><span className="nf-fulltext-metric"><b>{tested.metrics.paragraphs}</b>段</span><span className="nf-fulltext-metric"><b>{tested.metrics.breaks+tested.metrics.meaningfulNewlines}</b>换行</span><span className="nf-fulltext-metric"><b>{tested.metrics.listItems}</b>列表</span><span className="nf-fulltext-metric"><b>{tested.metrics.headings}</b>标题</span><span className="nf-fulltext-metric"><b>{tested.metrics.images}</b>图</span></div>
          {tested.metrics.needsRepair&&<p className="nf-fulltext-note" style={{color:"var(--warning, #b7791f)"}}>{tested.metrics.normalizationMode==="restore-lines"?"段落标记少，阅读时保留原换行。可让 AI 优先保留段落、换行和列表。":"正文已合段，只能按可辨认的小标题分段，无法全部还原。可让 AI 重选正文区域。"}</p>}
          {phase==="tested"&&<p className="nf-fulltext-note">当前正文约 {current.textChars} 字。测试已结束，服务器已恢复原规则。点「应用此规则」才会永久保存。</p>}
          <div className="nf-fulltext-preview">{tested.metrics.sample}</div>
          <p className="nf-fulltext-note">再优化会向 AI 发送候选规则和测试结果，含上方正文片段。</p>
          <Button variant="ghost" className="nf-action" size="sm" onPress={()=>start({rule:candidate.rule,metrics:tested.metrics})}>让 AI 再优化</Button>
        </div>}
        {phase==="done"&&<div className="nf-fulltext-card"><strong>规则已应用</strong><p className="nf-fulltext-note">阅读模式将使用此规则。新文章是否自动抓取全文，仍由订阅的「抓取原始内容」开关决定。</p></div>}
        {error&&<p role="alert" className="nf-fulltext-note" style={{color:"var(--danger)"}}>{error}</p>}
      </div>
    </CustomModal>
  </>;
}
