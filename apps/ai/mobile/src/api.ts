import {selectAIEndpoint} from "./endpoint";
const configuredEndpoint=process.env.EXPO_PUBLIC_YNX_AI_URL;
export let API_BASE=selectAIEndpoint(configuredEndpoint,"android");
export function configureAPIPlatform(platform:string){API_BASE=selectAIEndpoint(configuredEndpoint,platform)}
export type Session={token:string;deviceId:string;taskCredentials?:import("./tasks").TaskCredentials;taskRuntime?:import("./taskSession").TaskSessionRuntime};
export type Conversation={id:string;title:string;archived:boolean;updatedAt:string;messageCount:number};
export type Message={id:string;role:"user"|"assistant";content:string;status:string;provider?:string;model?:string;cost?:{inputTokensEstimate:number;outputTokensEstimate:number;moneyUsdEstimate:number;moneyKnown:boolean}};
export type GenerationObservation={generationId:string;state:"INPUT_OBSERVED_OUTCOME_UNCONFIRMED"|"OUTPUT_OBSERVED";inputMessageId:string;output?:Message;scope:"LOCAL_HISTORY_ONLY";binding:"UNVERIFIED_LOCAL_METADATA";durability:"NOT_PROVEN";contentMayBePolicyPlaceholder:true};
export type Attachment={id:string;name:string;mimeType:string;size:number;sha256:string};
export type Permission={id:string;scope:string;purpose:string;status:string;gatewayId?:string;expiresAt:string};
export type Usage={generations:number;inputTokensEstimate:number;outputTokensEstimate:number;resourceUnitsEstimate:number;moneyUsdEstimate:number;moneyKnown:boolean;actualUsageReported:boolean};

async function request<T>(path:string,init:RequestInit={},session?:Session):Promise<T>{
  const headers=new Headers(init.headers); headers.set("Accept","application/json");
  if(init.body) headers.set("Content-Type","application/json");
  if(session){headers.set("Authorization",`Bearer ${session.token}`);headers.set("X-YNX-Device-ID",session.deviceId);}
  let response:Response;
  try{response=await fetch(`${API_BASE}${path}`,{...init,headers});}catch{throw new Error("OFFLINE");}
  if(!response.ok){let detail="";try{detail=(await response.json()).error||"";}catch{} const error=new Error(detail||`HTTP_${response.status}`);(error as Error&{status?:number}).status=response.status;throw error;}
  return (response.status===204?undefined:await response.json()) as T;
}
export const api={
  meta:()=>request<{integratedCentral:boolean;localFixtureAuthEnabled:boolean;walletAuthMode:string}>("/api/meta"),
  createWalletRequest:(productDeviceKey:string)=>request<{request:unknown;requestDigest:string;walletUrl:string}>("/api/auth/wallet/requests",{method:"POST",body:JSON.stringify({productDeviceKey})}),
  approveWallet:(response:unknown)=>request<{challenge:import("./walletProtocol").GatewayChallenge}>("/api/auth/wallet/approvals",{method:"POST",body:JSON.stringify({response})}),
  completeWallet:(completion:unknown)=>request<{token:string;deviceId:string;account:string;scopes:string[]}>("/api/auth/wallet/sessions",{method:"POST",body:JSON.stringify(completion)}),
  conversations:(session:Session,archived=false,query="")=>request<{conversations:Conversation[]}>(`/api/conversations?archived=${archived}&q=${encodeURIComponent(query)}`,{},session),
  createConversation:(session:Session,title:string)=>request<Conversation>("/api/conversations",{method:"POST",body:JSON.stringify({title})},session),
  conversation:(session:Session,id:string)=>request<{conversation:Conversation;messages:Message[]}>(`/api/conversations/${encodeURIComponent(id)}`,{},session),
  generationObservation:async(session:Session,id:string,generationId:string)=>{
    const value=await request<GenerationObservation>(`/api/conversations/${encodeURIComponent(id)}/generation-observation?generationId=${encodeURIComponent(generationId)}`,{},session);
    if(!value||value.generationId!==generationId||typeof value.inputMessageId!=="string"||!value.inputMessageId||value.scope!=="LOCAL_HISTORY_ONLY"||value.binding!=="UNVERIFIED_LOCAL_METADATA"||value.durability!=="NOT_PROVEN"||value.contentMayBePolicyPlaceholder!==true||!(value.state==="INPUT_OBSERVED_OUTCOME_UNCONFIRMED"&&!value.output||value.state==="OUTPUT_OBSERVED"&&value.output?.role==="assistant"&&value.output.status==="complete"&&typeof value.output.id==="string"&&!!value.output.id&&typeof value.output.content==="string"))throw Error("INVALID_GENERATION_OBSERVATION");
    return value;
  },
  patchConversation:(session:Session,id:string,value:{title?:string;archived?:boolean})=>request<Conversation>(`/api/conversations/${encodeURIComponent(id)}`,{method:"PATCH",body:JSON.stringify(value)},session),
  deleteConversation:(session:Session,id:string)=>request<void>(`/api/conversations/${encodeURIComponent(id)}?confirm=delete`,{method:"DELETE"},session),
  branchConversation:(session:Session,id:string,throughMessageId:string,title:string)=>request<Conversation>(`/api/conversations/${encodeURIComponent(id)}/branch`,{method:"POST",body:JSON.stringify({throughMessageId,title})},session),
  provider:(session:Session)=>request<Record<string,unknown>>("/api/provider",{},session),
  usage:(session:Session)=>request<{usage:Usage;quotaKnown:boolean;quota:string;warning:string}>("/api/usage",{},session),
  permissions:(session:Session)=>request<{permissions:Permission[]}>("/api/permissions",{},session),
  actions:(session:Session)=>request<{actions:unknown[]}>("/api/actions",{},session),
  reviewAction:(session:Session,id:string,decision:"approve"|"reject",permissionGatewayId="")=>request<unknown>(`/api/actions/${encodeURIComponent(id)}/review`,{method:"POST",body:JSON.stringify({decision,permissionGatewayId})},session),
  audit:(session:Session)=>request<{audit:unknown[]}>("/api/audit",{},session),
  privacy:(session:Session)=>request<Record<string,unknown>>("/api/privacy",{},session),
  updatePrivacy:(session:Session,value:unknown)=>request<Record<string,unknown>>("/api/privacy",{method:"PUT",body:JSON.stringify(value)},session),
  deleteAll:(session:Session)=>request<void>("/api/privacy/data?confirm=delete-all",{method:"DELETE"},session),
  attachments:(session:Session,id:string)=>request<{attachments:Attachment[]}>(`/api/conversations/${encodeURIComponent(id)}/attachments`,{},session),
  addAttachment:(session:Session,id:string,value:{name:string;mimeType:string;contentBase64:string})=>request<Attachment>(`/api/conversations/${encodeURIComponent(id)}/attachments`,{method:"POST",body:JSON.stringify(value)},session),
  cancel:(session:Session,id:string)=>request<unknown>(`/api/generations/${encodeURIComponent(id)}/cancel`,{method:"POST"},session),
  revoke:(session:Session)=>request<void>("/api/auth/revoke",{method:"POST"},session)
};

export type StreamCallbacks={onMetadata:(value:unknown)=>void;onToken:(text:string)=>void;onDone:(value:unknown)=>void;onError:(error:Error)=>void};
export function createSSEParser(callbacks:StreamCallbacks){
  let pending="",terminal=false;
  const deliver=(block:string)=>{let event="",data="";for(const rawLine of block.split(/\r?\n/)){const line=rawLine.endsWith("\r")?rawLine.slice(0,-1):rawLine;if(line.startsWith("event:"))event=line.slice(6).trim();else if(line.startsWith("data:"))data+=(data?"\n":"")+line.slice(5).trimStart();}if(!data||terminal)return;try{const value=JSON.parse(data);if(event==="token")callbacks.onToken(value.text||"");else if(event==="metadata")callbacks.onMetadata(value);else if(event==="done"){terminal=true;callbacks.onDone(value);}else if(event==="error"){terminal=true;callbacks.onError(new Error(value.error||"PROVIDER_UNAVAILABLE"));}}catch(error){terminal=true;callbacks.onError(error instanceof Error?error:new Error("INVALID_SSE_JSON"));}};
  const push=(chunk:string)=>{pending+=chunk;let match=pending.match(/\r?\n\r?\n/);while(match&&match.index!==undefined){deliver(pending.slice(0,match.index));pending=pending.slice(match.index+match[0].length);match=pending.match(/\r?\n\r?\n/);}};
  const finish=()=>{if(pending.trim())deliver(pending);pending="";return terminal;};
  return {push,finish,isTerminal:()=>terminal};
}
export function streamGeneration(session:Session,conversationId:string,body:Record<string,unknown>,callbacks:StreamCallbacks){
  const xhr=new XMLHttpRequest();let cursor=0;const parser=createSSEParser(callbacks);
  const parse=()=>{parser.push(xhr.responseText.slice(cursor));cursor=xhr.responseText.length;};
  xhr.open("POST",`${API_BASE}/api/conversations/${encodeURIComponent(conversationId)}/generate`);
  xhr.setRequestHeader("Authorization",`Bearer ${session.token}`);xhr.setRequestHeader("X-YNX-Device-ID",session.deviceId);xhr.setRequestHeader("Content-Type","application/json");xhr.onprogress=parse;xhr.onload=()=>{parse();const terminal=parser.finish();if(!terminal&&xhr.status>=400)callbacks.onError(Object.assign(new Error(xhr.responseText||`HTTP_${xhr.status}`),{status:xhr.status}));else if(!terminal)callbacks.onError(new Error("STREAM_ENDED_WITHOUT_TERMINAL_EVENT"));};xhr.onerror=()=>{if(!parser.isTerminal())callbacks.onError(new Error("OFFLINE"));};xhr.ontimeout=()=>{if(!parser.isTerminal())callbacks.onError(new Error("TIMEOUT"));};xhr.timeout=50000;xhr.send(JSON.stringify(body));
  return {abort:()=>xhr.abort()};
}
