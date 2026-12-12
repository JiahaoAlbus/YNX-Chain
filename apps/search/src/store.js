import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { canonicalDigest, validateIndexReceipt } from "../../../packages/web4-permissions/src/index.js";
import { validateOutboundUrlSyntax } from "./network.js";
import { ENTITY_REGISTRY, inferQueryIntent, normalizeEntityQuery, resolveEntities } from "./entities.js";
import { SEARCH_DATA_POLICY, SEARCH_SOURCE_USE_POLICY, assertPublicIndexContent, validateAllowedDataClasses, validateDocumentDataClass } from "./data-policy.js";

export const SEARCH_SNIPPET_STORAGE_LIMIT = SEARCH_SOURCE_USE_POLICY.snippetStorageLimit;
const EMPTY = { version: 4, revision: 0, sources: {}, documents: {}, cases: {}, removedUrls: [], aiAudit: [], privacyAudit: [], walletChallenges: {} };

// Normalize only equivalent URL spellings. Query order, reserved escapes, path case,
// trailing slashes and HTTP vs HTTPS remain distinct resources.
export function canonicalDocumentUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("document URL must be HTTP(S) without credentials");
  url.hash = "";
  url.hostname = url.hostname.replace(/\.$/, "");
  const normalizeEscapes = text => text.replace(/%[0-9a-f]{2}/gi, escape => {
    const character = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
    return /[A-Za-z0-9._~-]/.test(character) ? character : escape.toUpperCase();
  });
  url.pathname = normalizeEscapes(url.pathname);
  url.search = normalizeEscapes(url.search);
  return url.href;
}

export function removedDocumentUrls(db) {
  if (db.removedUrls !== undefined && !Array.isArray(db.removedUrls)) throw new Error("invalid removed URL registry");
  const removed = new Set((db.removedUrls ?? []).map(canonicalDocumentUrl));
  for (const item of Object.values(db.cases ?? {})) {
    if (item.status === "removed" || item.audit?.some(event => event.event === "removed")) {
      removed.add(canonicalDocumentUrl(item.sourceUrl));
    }
  }
  return removed;
}

function applyRemovals(db) {
  const removed = removedDocumentUrls(db);
  db.removedUrls = [...removed].sort();
  for (const [id, document] of Object.entries(db.documents)) {
    if (removed.has(canonicalDocumentUrl(document.url))) delete db.documents[id];
  }
  const counts = new Map();
  for (const document of Object.values(db.documents)) counts.set(document.sourceId, (counts.get(document.sourceId) ?? 0) + 1);
  for (const source of Object.values(db.sources)) source.documentCount = counts.get(source.id) ?? 0;
}

export function snapshotWithRemovals(snapshot, urls) {
  const result = structuredClone(snapshot);
  result.removedUrls = [...new Set([...removedDocumentUrls(result), ...urls.map(canonicalDocumentUrl)])];
  applyRemovals(result);
  return result;
}

function requireIndexableUrl(db, value) {
  const url = canonicalDocumentUrl(value);
  if (removedDocumentUrls(db).has(url)) {
    throw Object.assign(new Error("approved URL removal blocks indexing"), { status: 409, code: "SEARCH_DOCUMENT_REMOVED" });
  }
  return url;
}
function requireCurrentSource(db, sourceId, expected) {
  const current = db.sources[sourceId];
  if (current?.enabled !== true) {
    throw Object.assign(new Error("enabled source required"), { status: 409, code: "SEARCH_SOURCE_DISABLED" });
  }
  // A registration is one ingestion incarnation, even when an operator later
  // explicitly reapproves identical rights. Old responses cannot adopt that grant.
  // Existing v4 records without a generation remain compatible until re-registered.
  if (expected && (expected.id !== sourceId || current.registrationGeneration !== expected.registrationGeneration
      || current.url !== expected.url || current.origin !== expected.origin
      || current.authorization?.referenceDigest !== expected.authorization?.referenceDigest)) {
    throw Object.assign(new Error("source registration changed during indexing"), { status: 409, code: "SEARCH_SOURCE_CHANGED" });
  }
  return current;
}
function sourceRightsError(source, documents = []) {
  if (!source?.dataRights || !source?.terms) return null;
  const use = source.terms.permittedUse;
  if (!SEARCH_SOURCE_USE_POLICY.permittedUses.includes(use)) return "source permitted use is invalid";
  if (source.dataRights.aiRetrieval === true && (source.dataRights.storage !== true || source.dataRights.snippets !== true || use === "metadata-only")) return "AI retrieval requires stored, snippet-authorized index content";
  if (use === "index-fulltext-link" && source.dataRights.storage !== true) return "full-text indexing requires storage rights";
  if (use === "index-snippet-link" && (source.dataRights.storage !== true || source.dataRights.snippets !== true)) return "snippet indexing requires storage and snippet rights";
  if (source.dataRights.storage !== true && documents.length) return "stored documents exceed source storage rights";
  if (use === "metadata-only" && documents.some(document => String(document.text ?? "").length > 0)) return "stored document body exceeds metadata-only use";
  if (use === "index-snippet-link" && documents.some(document => String(document.text ?? "").length > SEARCH_SNIPPET_STORAGE_LIMIT)) return "stored document exceeds snippet limit";
  return null;
}
function documentMatchesCurrentSource(document, source) {
  // Re-registration does not rewrite history. Apply the same receipt/source
  // correspondence required by recovery before any historical row is scored.
  try {
    if (source?.enabled !== true || source.dataRights?.storage !== true
        || sourceRightsError(source, [document]) || document.sourceId !== source.id
        || typeof document.title !== "string" || typeof document.text !== "string"
        || !source.languages?.includes(document.language)
        || validateDocumentDataClass(source, document.dataClass) !== document.dataClass) return false;
    const url = new URL(document.url);
    if (url.origin !== source.origin || document.id !== idFor(url.href)) return false;
    const contentDigest = idFor(document.text);
    if (contentDigest !== document.contentDigest) return false;
    const { digest, ...input } = document.indexReceipt;
    const receipt = validateIndexReceipt(input);
    return receipt.sourceId === document.sourceId && receipt.sourceUrl === url.href
      && receipt.authorizationRef === source.authorization?.referenceDigest
      && receipt.contentDigest === contentDigest && receipt.fetchedAt === document.fetchedAt
      && receipt.indexedAt === document.indexedAt && receipt.status === "ready"
      && canonicalDigest("YNX_INDEX_RECEIPT_V1", receipt) === digest;
  } catch { return false; }
}
function migrateDatabase(input) {
  const db = { ...structuredClone(EMPTY), ...input };
  // Older snapshots may already contain a reindexed removed document. Hide it and
  // repair its count on read; the next normal atomic mutation persists this projection.
  applyRemovals(db);
  if ((input?.version ?? 0) < 4) {
    for (const source of Object.values(db.sources)) {
      if (!source.authorization || !source.robots || !source.crawlPolicy || !source.dataRights || !source.dataPolicy?.allowedClasses?.length || !source.dataPolicy?.defaultClass) {
        source.enabled = false;
        source.indexingStatus = "disabled";
        source.migrationRequired = "source-registry-v4";
        source.lastError = "source registry v4 migration requires explicit public data-class review";
      }
    }
    db.version = 4;
  }
  for (const source of Object.values(db.sources)) {
    if (source.migrationRequired) continue;
    const error = sourceRightsError(source, Object.values(db.documents).filter(document => document.sourceId === source.id));
    if (error) {
      source.enabled = false;
      source.indexingStatus = "disabled";
      source.migrationRequired = "source-data-rights-v1";
      source.lastError = error;
    }
  }
  return db;
}
async function read(path) { try { return migrateDatabase(JSON.parse(await readFile(path, "utf8"))); } catch (e) { if (e.code === "ENOENT") return structuredClone(EMPTY); throw e; } }
async function write(path, data) { applyRemovals(data);data.revision=(data.revision??0)+1;await mkdir(dirname(path), { recursive: true }); const temp=`${path}.${process.pid}.tmp`; await writeFile(temp,`${JSON.stringify(data,null,2)}\n`,{mode:0o600}); await rename(temp,path); }
const words = value => (value.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).slice(0, 100_000);
const idFor = value => createHash("sha256").update(value).digest("hex");
const countTerm = (values, term) => values.reduce((count, value) => count + (value === term ? 1 : 0), 0);
const authorityScore = source => ({ "ynx-official": 8, "authorized-public": 5, "external-provider": 3 }[source.sourceType] ?? 0);
const qualityScore = source => [source.authorization?.referenceDigest, source.terms?.url, source.remedies?.removalUrl, source.remedies?.correctionUrl, source.languages?.length, source.dataRights?.storage, source.dataPolicy?.allowedClasses?.length].filter(Boolean).length;

function freshnessScore(document, nowMs) {
  const timestamp = Date.parse(document.publishedAt ?? document.fetchedAt ?? document.indexedAt);
  if (!Number.isFinite(timestamp)) return 0;
  const ageDays = Math.max(0, (nowMs - timestamp) / 86_400_000);
  if (ageDays <= 1) return 6;
  if (ageDays <= 7) return 4;
  if (ageDays <= 30) return 2;
  if (ageDays <= 365) return 1;
  return 0;
}

function entityScore(document, entities) {
  const searchable = normalizeEntityQuery(`${document.title} ${document.url}`);
  let score = 0;
  for (const entity of entities) {
    const canonical = normalizeEntityQuery(entity.canonicalName);
    if (document.url === entity.canonicalUrl || searchable.includes(canonical)) score = Math.max(score, entity.match.type === "exact-alias" ? 40 : 20);
  }
  return score;
}

function explanationFor(factors) {
  return Object.entries(factors)
    .filter(([key, value]) => key !== "vector" && value !== 0)
    .sort(([, left], [, right]) => Math.abs(right) - Math.abs(left))
    .map(([key, value]) => `${key}:${value > 0 ? "+" : ""}${value}`);
}

function requiredText(value, field, minimum = 3, maximum = 500) {
  const result = String(value ?? "").trim();
  if (result.length < minimum || result.length > maximum) throw new Error(`${field} required`);
  return result;
}

function governanceUrl(value, field) {
  const url = validateOutboundUrlSyntax(value);
  if (url.protocol !== "https:") throw new Error(`${field} must use HTTPS`);
  return url.href;
}

export function validateSource(input) {
  const url = validateOutboundUrlSyntax(input.url);
  const authorizationEvidence = requiredText(input.authorizationEvidence, "authorization evidence", 8);
  const owner = requiredText(input.owner, "source owner");
  const sourceType = input.sourceType ?? "authorized-public";
  if (!["ynx-official", "authorized-public", "external-provider"].includes(sourceType)) throw new Error("invalid source type");
  if (!["respect", "explicit-override"].includes(input.robotsPolicy)) throw new Error("robots policy required");
  if (input.robotsPolicy === "explicit-override" && String(input.overrideEvidence ?? "").trim().length < 8) throw new Error("robots override evidence required");
  const permittedScope = [...new Set((input.permittedScope ?? []).map(value => requiredText(value, "permitted scope", 1, 200)))];
  if (!permittedScope.length || permittedScope.length > 20) throw new Error("permitted scope required");
  const languages = [...new Set((input.languages ?? []).map(value => requiredText(value, "language", 2, 35)))];
  if (!languages.length || languages.length > 24) throw new Error("source languages required");
  const allowedDataClasses = validateAllowedDataClasses(input.allowedDataClasses);
  const defaultDataClass = requiredText(input.defaultDataClass, "default data class", 3, 80);
  if (!allowedDataClasses.includes(defaultDataClass)) throw new Error("default data class must be allowed by source policy");
  const permittedUse = input.permittedUse ?? "index-snippet-link";
  if (!SEARCH_SOURCE_USE_POLICY.permittedUses.includes(permittedUse)) throw new Error("invalid permitted use");
  const storageRight = input.storageRight !== false;
  const snippetRight = input.snippetRight !== false;
  const aiRetrievalRight = input.aiRetrievalRight === true;
  if (permittedUse === "index-fulltext-link" && !storageRight) throw new Error("full-text indexing requires storage rights");
  if (permittedUse === "index-snippet-link" && (!storageRight || !snippetRight)) throw new Error("snippet indexing requires storage and snippet rights");
  if (aiRetrievalRight && (!storageRight || !snippetRight || permittedUse === "metadata-only")) throw new Error("AI retrieval requires stored, snippet-authorized index content");
  const retentionDays = Number(input.retentionDays);
  const freshnessSloSeconds = Number(input.freshnessSloSeconds);
  const maxRequestsPerMinute = Number(input.maxRequestsPerMinute);
  const backoffSeconds = Number(input.backoffSeconds);
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) throw new Error("retention days required");
  if (!Number.isInteger(freshnessSloSeconds) || freshnessSloSeconds < 60 || freshnessSloSeconds > 31_536_000) throw new Error("freshness SLO required");
  if (!Number.isInteger(maxRequestsPerMinute) || maxRequestsPerMinute < 2 || maxRequestsPerMinute > 600) throw new Error("source rate limit required");
  if (!Number.isInteger(backoffSeconds) || backoffSeconds < 30 || backoffSeconds > 86_400) throw new Error("source backoff required");
  return {
    id: input.id ?? idFor(url.origin),
    url: url.href,
    origin: url.origin,
    label: String(input.label ?? url.hostname).slice(0, 120),
    sourceType,
    owner,
    jurisdiction: requiredText(input.jurisdiction, "jurisdiction", 2, 120),
    authorization: {
      reference: authorizationEvidence.slice(0, 500),
      referenceDigest: idFor(authorizationEvidence),
      reviewedAt: new Date(input.authorizationReviewedAt ?? Date.now()).toISOString(),
    },
    robots: {
      policy: input.robotsPolicy,
      overrideReference: input.overrideEvidence?.slice(0, 500) ?? null,
      overrideReferenceDigest: input.overrideEvidence ? idFor(input.overrideEvidence) : null,
    },
    permittedScope,
    terms: { url: governanceUrl(input.termsUrl, "terms URL"), permittedUse },
    dataRights: {
      storage: storageRight,
      snippets: snippetRight,
      aiRetrieval: aiRetrievalRight,
    },
    dataPolicy: {
      version: SEARCH_DATA_POLICY.version,
      allowedClasses: allowedDataClasses,
      defaultClass: defaultDataClass,
    },
    retentionDays,
    remedies: {
      removalUrl: governanceUrl(input.removalUrl, "removal URL"),
      correctionUrl: governanceUrl(input.correctionUrl, "correction URL"),
    },
    languages,
    crawlPolicy: { freshnessSloSeconds, maxRequestsPerMinute, backoffSeconds },
    enabled: input.enabled !== false,
  };
}

export class SearchStore {
  constructor(path,{clock=()=>new Date().toISOString()}={}) { this.path=path; this.clock=clock; this.queue=Promise.resolve(); }
  async snapshot(){await this.queue;return read(this.path)}
  async assertIndexableUrl(url){await this.queue;requireIndexableUrl(await read(this.path),url)}
  async assertSourceCurrent(source){await this.queue;requireCurrentSource(await read(this.path),source.id,source)}
  // Internal recovery entry, not an HTTP permission grant. A verified backup rebuild
  // retains URL denials without copying private moderation reasons or operator notes.
  async retainRemovedUrls(urls){const removed=urls.map(canonicalDocumentUrl);return this.mutate(db=>{db.removedUrls=[...new Set([...db.removedUrls,...removed])];applyRemovals(db)})}
  async mutate(operation){const run=this.queue.catch(()=>{}).then(async()=>{const db=await read(this.path);const result=await operation(db);await write(this.path,db);return result});this.queue=run.then(()=>undefined,()=>undefined);return run}
  async registerSource(input){const source=validateSource(input);return this.mutate(db=>{db.sources[source.id]={...source,registrationGeneration:randomUUID(),indexingStatus:source.enabled?"registered":"disabled",lastAttemptAt:null,lastIndexedAt:null,nextEligibleAt:null,lastError:null,documentCount:db.sources[source.id]?.documentCount??0};return db.sources[source.id]})}
  async setSourceStatus(id,status,details={},expectedSource){if(!['registered','checking-robots','indexing','ready','blocked-by-robots','backoff','failed','disabled'].includes(status))throw new Error("invalid indexing status");return this.mutate(db=>{if(!db.sources[id])throw new Error("source not found");if(status!=="disabled"||expectedSource)requireCurrentSource(db,id,expectedSource);Object.assign(db.sources[id],{indexingStatus:status,...details});return db.sources[id]})}
  async indexDocument(sourceId,input,expectedSource){
    return this.mutate(db=>{
      const source=requireCurrentSource(db,sourceId,expectedSource);
      requireIndexableUrl(db,input.url);
      const url=new URL(input.url);
      if(url.origin!==source.origin)throw new Error("document origin is outside registered source");
      if(source.dataRights.storage!==true)throw new Error("source storage right required");
      const permittedUse=source.terms.permittedUse;
      const rawText=String(input.text??"").replace(/\s+/g," ").trim();
      if(rawText.length>2_000_000||(permittedUse!=="metadata-only"&&rawText.length<20))throw new Error("document text size invalid");
      const title=String(input.title??url.pathname).slice(0,300);
      const language=input.language??source.languages[0]??null;
      if(!source.languages.includes(language))throw new Error("document language is outside source policy");
      const dataClass=validateDocumentDataClass(source,input.dataClass??source.dataPolicy.defaultClass);
      assertPublicIndexContent(`${title}\n${url.href}\n${rawText}`);
      const text=permittedUse==="metadata-only"?"":permittedUse==="index-snippet-link"?rawText.slice(0,SEARCH_SNIPPET_STORAGE_LIMIT):rawText;
      const indexedAt=this.clock(),fetchedAt=input.fetchedAt??indexedAt,id=idFor(url.href),contentDigest=createHash("sha256").update(text).digest("hex");
      const receipt=validateIndexReceipt({version:"1",sourceId,sourceUrl:url.href,authorizationRef:source.authorization.referenceDigest,robotsDecision:source.robots.policy==="respect"?"allowed":"override-with-evidence",contentDigest,fetchedAt,indexedAt,revision:(db.revision??0)+1,status:"ready"});
      db.documents[id]={id,sourceId,url:url.href,title,text,dataClass,language,contentType:input.contentType??"text/html",publishedAt:input.publishedAt??null,fetchedAt,indexedAt,contentDigest,indexReceipt:{...receipt,digest:canonicalDigest("YNX_INDEX_RECEIPT_V1",receipt)},terms:words(`${title} ${text}`)};
      source.documentCount=Object.values(db.documents).filter(d=>d.sourceId===sourceId).length;
      source.lastIndexedAt=indexedAt;source.indexingStatus="ready";source.lastError=null;
      return db.documents[id]
    })
  }
  async search(query,{page=1,pageSize=10,sourceId=null,freshnessDays=null,contentType=null,language=null,dataClass=null,aiRetrievalOnly=false}={}){
    const q=String(query??"").trim();
    if(q.length<1||q.length>256)throw new Error("query length invalid");
    if(!Number.isInteger(page)||page<1||page>1000)throw new Error("invalid page");
    if(!Number.isInteger(pageSize)||pageSize<1||pageSize>50)throw new Error("invalid page size");
    const dataClassFilter=dataClass?validateAllowedDataClasses([dataClass])[0]:null;
    const terms=words(q),normalizedQuery=normalizeEntityQuery(q),entityMatches=resolveEntities(q),queryIntent=inferQueryIntent(q,entityMatches);
    await this.queue;
    const db=await read(this.path),clockMs=Date.parse(this.clock()),nowMs=Number.isFinite(clockMs)?clockMs:Date.now(),cutoff=freshnessDays?nowMs-freshnessDays*86400000:null;
    const candidates=Object.values(db.documents).filter(doc=>{const source=db.sources[doc.sourceId];return documentMatchesCurrentSource(doc,source)&&(!aiRetrievalOnly||(source.dataRights?.aiRetrieval===true&&source.dataRights?.snippets===true&&source.terms?.permittedUse!=="metadata-only"))&&(!sourceId||doc.sourceId===sourceId)&&(!contentType||doc.contentType===contentType)&&(!language||doc.language===language||source.languages?.includes(language))&&(!dataClassFilter||doc.dataClass===dataClassFilter)&&(!cutoff||Date.parse(doc.publishedAt??doc.fetchedAt)>=cutoff)}).map(doc=>{
      const source=db.sources[doc.sourceId],titleTerms=words(doc.title),documentTerms=words(`${doc.title} ${doc.text}`),normalizedDocument=normalizeEntityQuery(`${doc.title} ${doc.text}`);
      const factors={
        lexical:terms.reduce((score,term)=>score+countTerm(documentTerms,term),0),
        title:terms.reduce((score,term)=>score+countTerm(titleTerms,term)*4,0),
        exactPhrase:normalizedQuery.length>1&&normalizedDocument.includes(normalizedQuery)?12:0,
        exactEntity:entityScore(doc,entityMatches),
        authority:authorityScore(source),
        freshness:freshnessScore(doc,nowMs),
        language:language&&(doc.language===language||source.languages?.includes(language))?3:0,
        sourceQuality:qualityScore(source),
        domainDiversity:0,
        duplicatePenalty:0,
        vector:0
      };
      const relevance=factors.lexical+factors.title+factors.exactPhrase+factors.exactEntity;
      return{doc,source,factors,relevance,score:Object.values(factors).reduce((sum,value)=>sum+value,0)}
    }).filter(item=>item.relevance>0).sort((left,right)=>right.score-left.score||Date.parse(right.doc.fetchedAt)-Date.parse(left.doc.fetchedAt)||left.doc.url.localeCompare(right.doc.url));
    const digestCounts=new Map(),originCounts=new Map();
    for(const item of candidates){
      const digestCount=digestCounts.get(item.doc.contentDigest)??0,origin=new URL(item.doc.url).origin,originCount=originCounts.get(origin)??0;
      item.factors.duplicatePenalty=-Math.min(20,digestCount*10);
      item.factors.domainDiversity=originCount===0?2:-Math.min(6,originCount*2);
      item.score+=item.factors.duplicatePenalty+item.factors.domainDiversity;
      digestCounts.set(item.doc.contentDigest,digestCount+1);originCounts.set(origin,originCount+1)
    }
    candidates.sort((left,right)=>right.score-left.score||Date.parse(right.doc.fetchedAt)-Date.parse(left.doc.fetchedAt)||left.doc.url.localeCompare(right.doc.url));
    const start=(page-1)*pageSize;
    return{
      query:q,
      indexRevision:db.revision,
      retrieval:"explainable-ranked-index",
      retrievalVersion:"4",
      inference:false,
      queryIntent,
      entityRegistryVersion:ENTITY_REGISTRY.version,
      entityMatches:entityMatches.map(({aliases,...entity})=>({...entity,source:"ynx-entity-registry",asOf:ENTITY_REGISTRY.effectiveAt})),
      correction:{applied:false,suggestion:null,policy:ENTITY_REGISTRY.correctionPolicy},
      vectorRetrieval:{status:"candidate-disabled",scoreUsed:false},
      dataPolicyVersion:SEARCH_DATA_POLICY.version,
      sourceUsePolicyVersion:SEARCH_SOURCE_USE_POLICY.version,
      appliedFilters:{sourceId,freshnessDays,contentType,language,dataClass:dataClassFilter,aiRetrievalOnly},
      page,pageSize,total:candidates.length,totalPages:Math.ceil(candidates.length/pageSize),
      results:candidates.slice(start,start+pageSize).map(({doc,source,factors,score})=>({
        resultType:"indexed-document",
        title:doc.title,
        sourceId:doc.sourceId,
        sourceUrl:doc.url,
        sourceLabel:source.label??doc.sourceId,
        sourceScope:source.permittedScope,
        dataClass:doc.dataClass,
        language:doc.language,
        freshness:{publishedAt:doc.publishedAt,fetchedAt:doc.fetchedAt,indexedAt:doc.indexedAt},
        indexReceiptDigest:doc.indexReceipt?.digest??null,
        contentType:doc.contentType,
        score,
        ranking:{version:"2",queryIntent,factors,whyThisResult:explanationFor(factors),authorityBasis:"registered source type policy",sourceQualityBasis:"source governance completeness proxy",vectorStatus:"candidate-disabled"},
        sourceUse:{permittedUse:source.terms?.permittedUse??null,storage:source.dataRights?.storage===true,snippets:source.dataRights?.snippets===true,aiRetrieval:source.dataRights?.aiRetrieval===true},
        remedies:{removalUrl:source.remedies?.removalUrl??null,correctionUrl:source.remedies?.correctionUrl??null,appealEndpoint:"/api/appeal"},
        snippet:source.dataRights?.snippets===true&&doc.text?snippet(doc.text,terms):null
      })),
      indexStatus:Object.values(db.sources).map(({id,label,url,indexingStatus,lastIndexedAt,lastError,nextEligibleAt,migrationRequired,documentCount})=>({id,label,url,indexingStatus,lastIndexedAt,lastError,nextEligibleAt,migrationRequired,documentCount}))
    }
  }
  async createCase(kind,input){if(!['removal','correction','appeal'].includes(kind))throw new Error("invalid case kind");const sourceUrl=canonicalDocumentUrl(input.sourceUrl);const reason=String(input.reason??"").trim();if(reason.length<8||reason.length>2000)throw new Error("case reason length invalid");return this.mutate(db=>{if(kind==='appeal'&&(!input.parentCaseId||!db.cases[input.parentCaseId]))throw new Error("appeal requires existing parent case");const item={id:randomUUID(),kind,sourceUrl,reason,evidenceUrls:(input.evidenceUrls??[]).slice(0,10).map(value=>new URL(value).href),parentCaseId:input.parentCaseId??null,status:"submitted",createdAt:this.clock(),updatedAt:this.clock(),audit:[{event:"submitted",at:this.clock()}]};db.cases[item.id]=item;return item})}
  async updateCase(id,status,note,actor="operator"){if(!['under-review','accepted','rejected','corrected','removed'].includes(status))throw new Error("invalid case status");return this.mutate(db=>{const item=db.cases[id];if(!item)throw new Error("case not found");item.status=status;item.updatedAt=this.clock();item.audit.push({event:status,note:String(note??"").slice(0,1000),actor,at:this.clock()});applyRemovals(db);return item})}
  async auditAi(record){return this.mutate(db=>{db.aiAudit.unshift({id:randomUUID(),...record,at:this.clock()});db.aiAudit=db.aiAudit.slice(0,1000)})}
  async createWalletChallenge(record){return this.mutate(db=>{db.walletChallenges[record.nonce]={...record,status:"pending",createdAt:this.clock()};return db.walletChallenges[record.nonce]})}
  async consumeWalletChallenge(nonce,{chainId,productClientId,bundleId}){return this.mutate(db=>{const item=db.walletChallenges[nonce];if(!item||item.status!=="pending")throw new Error("wallet callback replay or unknown nonce");if(Date.parse(item.expiresAt)<=Date.now())throw new Error("wallet callback expired");if(chainId!==item.chainId||productClientId!==item.productClientId||bundleId!==item.bundleId)throw new Error("wallet callback product binding mismatch");item.status="gateway-verification-required";item.consumedAt=this.clock();return{verified:false,status:item.status}})}
  async clearPrivateData({walletChallenges=true,aiAudit=true}={}){return this.mutate(db=>{if(walletChallenges)db.walletChallenges={};if(aiAudit)db.aiAudit=[];db.privacyAudit.unshift({id:randomUUID(),event:"user-private-data-cleared",walletChallenges,aiAudit,at:this.clock()});db.privacyAudit=db.privacyAudit.slice(0,100);return{cleared:{walletChallenges,aiAudit},retained:["public source index","moderation cases","operator audit"]}})}
}

function snippet(text,terms){const lower=text.toLocaleLowerCase();let index=Math.min(...terms.map(term=>{const i=lower.indexOf(term);return i<0?Infinity:i}));if(!Number.isFinite(index))index=0;const start=Math.max(0,index-90);return `${start?'…':''}${text.slice(start,start+280)}${start+280<text.length?'…':''}`}
