import * as secretStore from '../../../secrets.js'; import { extensionNames, getExtensionManifest } from '../../../extensions.js';

const normalize = s => s.toLowerCase().replace(/[^a-z0-9가-힣]/g,'');
const shortName = s => normalize(s).replace(/^st(?=[a-z])/, '');
const prefix = 'keyring.v1.';
const known = [
    [/typesafe|jev/i,'TypeSafe Jev'], [/openrouter/i,'OpenRouter'],
    [/gemini|makersuite|googleai/i,'Google Gemini'], [/claude|anthropic/i,'Anthropic'],
    [/novelai/i,'NovelAI'], [/deepseek/i,'DeepSeek'], [/openai/i,'OpenAI'],
    [/mistral/i,'Mistral'], [/groq/i,'Groq'], [/xai|grok/i,'xAI'],
];
function provider(path,obj,key) {
    const hints = [path.slice(1).join(' '),obj.provider,obj.apiProvider,obj.source,obj.api_type,path[0]];
    for (const hint of hints) {
        if (typeof hint!=='string') continue;
        const match=known.find(([pattern])=>pattern.test(hint));
        if (match) return match[1];
    }
    if (key.startsWith('sk-ant-')) return 'Anthropic';
    if (key.startsWith('sk-or-')) return 'OpenRouter';
    if (key.startsWith('AIza')) return 'Google API';
    return '제공업체 미확인';
}
const serviceName = /^(?:google|gemini|openai|anthropic|claude|openrouter|jev|typesafe|novelai|deepseek|groq|mistral|xai|grok|cohere|vertex|azure|custom)$/;
function keyField(field,path,obj) {
    const name=normalize(field).replace(/\d+$/,'');
    const list=path.slice(1).some(p=>/(?:apikeys|apitokens)$/.test(normalize(p)) || (normalize(p)==='keys' && (obj.provider || path.some(x=>serviceName.test(normalize(x))))));
    if (list && (Array.isArray(obj)||serviceName.test(name)||['key','value','token'].includes(name))) return true;
    if (/(?:apikey|apitoken|accesskey)$/.test(name)) return true;
    if (/^api(?:key|token)/.test(name) && serviceName.test(name.replace(/^api(?:key|token)/,''))) return true;
    if (name.endsWith('key') && serviceName.test(name.slice(0,-3))) return true;
    return name==='key' && (!!obj.provider || path.some(p=>serviceName.test(normalize(p))));
}
function inventory(query,stats={}) {
    stats.checked=0;
    stats.fields=0;
    stats.unavailable=0;
    const groups=new Map();
    const settings=SillyTavern.getContext().extensionSettings;
    const builtin=new Set(extensionNames.filter(n=>!n.includes('/')).map(normalize));
    for (const [root,data] of Object.entries(settings)) {
        if (!data || typeof data!=='object' || ['connectionManager','disabledExtensions','variables','quickReplyV2'].includes(root)) continue;
        const matches=ownerMatches(root);
        if (!matches.length && builtin.has(normalize(root))) continue;
        stats.checked++;
        const owner=matches.length===1?(getExtensionManifest(matches[0])?.display_name||matches[0].split('/').pop()):'확장 미확인';
        const seen=new WeakSet();
        function visit(obj,path) {
            if (path.length>8 || seen.has(obj)) return;
            seen.add(obj);
            for (const [field,desc] of Object.entries(Object.getOwnPropertyDescriptors(obj))) {
                const val=desc.value;
                if (val && typeof val==='object') {
                    if (!/^(history|messages|chats|logs|cache|prompts|templates|characters)$/i.test(field)) visit(val,[...path,field]);
                    continue;
                }
                if (typeof val!=='string') continue;
                const key=val.trim();
                const recognized=keyField(field,path,obj) || (normalize(field)==='key' && /^(?:sk-|AIza|gsk_)/.test(key));
                // A user-supplied exact match can identify a custom field without listing its value.
                if (!recognized && !(query && key===query && matches.length===1)) continue;
                stats.fields++;
                if (key.length<8 || /[\s*•]/.test(key) || /^(?:https?:|\{\{|\$\{|undefined|null$)/i.test(key)) {
                    stats.unavailable++;
                    continue;
                }
                if (query && key!==query) continue;
                if (!groups.has(key)) groups.set(key,new Map());
                const label=owner==='확장 미확인' ? owner+' · '+root : owner;
                const service=provider([...path,field],obj,key);
                const entries=groups.get(key);
                if (!entries.has(label)) entries.set(label,new Set());
                entries.get(label).add(service);
            }
        }
        visit(data,[root]);
    }
    return groups;
}

// Persist aliases only. No key material is inserted into card attributes or logs.
async function aliasId(key) {
    if (!globalThis.crypto?.subtle) return null;
    let salt=localStorage.getItem(prefix+'salt');
    if (!salt) {
        salt=crypto.randomUUID();
        localStorage.setItem(prefix+'salt',salt);
    }
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'|'+key));
    return prefix+Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
function el(tag,text,cls) {
    const node=document.createElement(tag);
    if (text) node.textContent=text;
    if (cls) node.className=cls;
    return node;
}
const logKey='keyring.usage.v2';
function historyRows(){
    try {
        const rows=JSON.parse(localStorage.getItem(logKey)||'[]');
        return Array.isArray(rows)?rows.filter(r=>r && typeof r.id==='string' && Number.isFinite(r.at)):[];
    } catch {return [];}
}
function recordUse({hash,mask,service,extension,profile='',preset='',operation='',selectedProfile='',selectedPreset=''}) {
    if (!/^[0-9a-f]{64}$/.test(hash) || typeof mask!=='string' || mask.length!==4 || !extension || !service) return;
    const row={id:prefix+hash,mask,service,extension,profile,preset,operation,selectedProfile,selectedPreset};
    const same=r=>Object.keys(row).every(k=>row[k]===r[k]);
    const next=historyRows().filter(r=>!same(r));
    next.unshift({...row,at:Date.now()});
    localStorage.setItem(logKey,JSON.stringify(next.slice(0,500)));
}
function currentSelection(){
    const ctx=SillyTavern.getContext();
    const cm=ctx.extensionSettings.connectionManager;
    return {
        selectedProfile:cm?.profiles?.find(p=>p.id===cm.selectedProfile)?.name||'',
        selectedPreset:ctx.getPresetManager?.()?.getSelectedPresetName?.()||'',
    };
}
function bindings(){
    const ctx=SillyTavern.getContext();
    const sources=[];
    for(const p of ctx.extensionSettings.connectionManager?.profiles||[]){
        sources.push({kind:'연결 프로필',name:p.name||'이름 없음',obj:p});
    }
    for(const api of ['openai','textgenerationwebui','kobold','novel']){
        try {
            const {presets,preset_names}=ctx.getPresetManager?.(api)?.getPresetList?.()||{};
            for (const [n,index] of Object.entries(preset_names||{})) {
                const array=Array.isArray(preset_names);
                const obj=presets?.[array?n:index];
                if(obj && typeof obj==='object') sources.push({kind:'프리셋',name:array?index:n,obj});
            }
        } catch { /* Older versions may not expose this preset manager. */ }
    }
    return sources;
}
function addBindings(groups,query) {
    const refs=new Map();
    for(const {kind,name,obj} of bindings()){
        const label=kind+' · '+name;
        const ref=obj['secret-id']||obj.secretId;
        if(typeof ref==='string' && ref.trim()){
            if(!refs.has(ref)) refs.set(ref,new Set());
            refs.get(ref).add(label+(kind==='연결 프로필' && obj.preset?' → 지정 프리셋 '+obj.preset:''));
        }
        for(const [field,value] of Object.entries(obj)){
            if(typeof value!=='string'||!keyField(field,['settings'],obj)) continue;
            const key=value.trim();
            if(key.length<8 || /[\s*•]/.test(key) || /^(https?:|\{\{|\$\{|undefined|null$)/i.test(key) || (query&&key!==query)) continue;
            if(!groups.has(key)) groups.set(key,new Map());
            groups.get(key).set(label,new Set([provider(['settings',field],obj,key)]));
        }
    }
    return refs;
}
const registerKey='keyring.registry.v1';
function registry(){
    try {return new Map(JSON.parse(localStorage.getItem(registerKey)||'[]'));} catch {return new Map();}
}
async function register(key,service,alias){
    key=key.trim();
    if(key.length<8 || /[\s*•]/.test(key)) throw Error('마스킹되지 않은 전체 키를 입력하세요.');
    if(alias && (alias.includes(key)||/^(sk-|AIza|gsk_|github_pat_|ghp_)/i.test(alias))) throw Error('별칭에 키를 넣지 마세요.');
    const id=await aliasId(key);
    if(!id) throw Error('HTTPS 또는 localhost에서 등록해 주세요.');
    const reg=registry();
    if(reg.has(id)) return false;
    reg.set(id,{mask:key.slice(-4),service});
    localStorage.setItem(registerKey,JSON.stringify([...reg]));
    if(alias) localStorage.setItem(id,alias);
    return true;
}
function unregister(id){
    const reg=registry();
    reg.delete(id);
    localStorage.setItem(registerKey,JSON.stringify([...reg]));
    localStorage.removeItem(id);
}
async function matchRegistered(rows,reg,query){
    const pending=new Map();
    const masks=new Set([...reg.values()].map(r=>r.mask));
    function visit(obj,label,depth,seen) {
        if(!obj||typeof obj!=='object'||depth>8||seen.has(obj))return;
        seen.add(obj);
        for(const [field,desc] of Object.entries(Object.getOwnPropertyDescriptors(obj))){
            if(/^(history|messages|chats|logs|cache|prompts?|templates|characters|prompt_order|content)$/i.test(field))continue;
            const v=desc.value;
            if(typeof v==='object') visit(v,label,depth+1,seen);
            if(typeof v!=='string'||v.length<8)continue;
            const value=v.trim();
            if(!masks.has(value.slice(-4)) || (query && query!==value) || /\s/.test(value))continue;
            if(!pending.has(value))pending.set(value,new Set());
            pending.get(value).add(label);
        }
    }
    for(const {kind,name,obj} of bindings())visit(obj,kind+' · '+name,0,new WeakSet());
    const settings=SillyTavern.getContext().extensionSettings;
    for(const [root,data] of Object.entries(settings)){
        if(['connectionManager','disabledExtensions','variables','quickReplyV2'].includes(root))continue;
        const matches=ownerMatches(root);
        const owner=matches.length===1?(getExtensionManifest(matches[0])?.display_name||matches[0].split('/').pop()):'확장 미확인 · '+root;
        visit(data,owner,0,new WeakSet());
    }
    for(const [candidate,labels] of pending){
        const id=await aliasId(candidate);
        if(!reg.has(id)||!rows.has(id))continue;
        const entries=rows.get(id).entries;
        for(const label of labels) if(!entries.has(label)) entries.set(label,new Set());
    }
}

const adapters=[
    ['SuperObjective_KO','SuperObjective 한국어 · Jev','superObjectiveKO',[['plan','목표 생성'],['judge','완료 판정']]],
    ['lorebook-triage','Jev Lorebook','jevLorebook',[['convertProfileId','변환']]],
    ['st-StoryIdeas','Story Ideas','st-StoryIdeas',[['connectionProfileId','아이디어 생성']]],
    ['peaches-cream-core-2','Peaches & Cream Core','peaches-cream-core',[]],
    ['SillyTavern-WorldInfoInfo','WorldInfo Info (Sloth)',null,[]],
    ['in_tr','알잘딱깔센','inputTranslator',[['profileId','입력 번역·컴파일']]],
    ['lore-manager','로어북 매니저','simple-lorebook',[['profileId','로어북 번역']]],
    ['verba','베르바','verba',[['profileId','번역 A'],['fallbackProfileId','번역 B'],['thirdProfileId','번역 C']]],
    ['charmM','참메모리','charm-memory',[['connectionProfileId','기본'],['askProfileId','질문']]],
    ['cue-card','큐카드 (Cue Card)','cueCard',[['judgeProfile','판정']]],
    ['chatsy-phone','Chatsy Phone','chatsy-phone',[['connectionProfileId','기본'],['translationProfileId','번역']]],
    ['SillyTavern-CT','Peek 👀','peek',[['profileId','번역']]],
    ['Ghostpen','고스트펜','ghostpen',[['profileId','대필']]],
    ['ttottonsfw','🔞또또NSFW','ttotto-nsfw',[['refineProfileId','정제']]],
    ['ttotto-n-sfw','또또(N)SFW','ttotto-unified',[['engines.sfw.refineProfileId','SFW 정제'],['engines.nsfw.refineProfileId','NSFW 정제']]],
    ['ttotto','🌀또또','ttotto',[['smartProfileId','스마트'],['dragAiProfile','드래그 보조']]],
];
function installedAdapter(dir,label){
    return extensionNames.find(n=>n.startsWith('third-party/') && n.split('/').pop().toLowerCase()===dir.toLowerCase())
        ||extensionNames.find(n=>n.startsWith('third-party/') && getExtensionManifest(n)?.display_name===label);
}
function ownerMatches(root){
    const adapter=adapters.find(a=>a[2]===root);
    if(adapter){
        const n=installedAdapter(...adapter);
        return n?[n]:[];
    }
    return extensionNames.filter(n=>n.startsWith('third-party/') && [n.split('/').pop(),getExtensionManifest(n)?.display_name||''].some(s=>shortName(s)&&shortName(s)===shortName(root)));
}
async function adapterLinks(rows,query,only,includeDormant=false){
    const settings=SillyTavern.getContext().extensionSettings;
    const profiles=settings.connectionManager?.profiles||[];
    const links=[];
    for(const [dir,label,root,fields] of adapters){
        const n=installedAdapter(dir,label);
        if(!n)continue;
        const owner=getExtensionManifest(n)?.display_name||dir;
        const data=root==='chatsy-phone'?(globalThis.__chatsyPhoneCache || (settings[root]?._movedToFile?null:settings[root])):settings[root];
        const mode = root==='st-StoryIdeas' && data?.apiSource==='main' ? '현재 메인 연결'
            : root==='simple-lorebook' && data?.translationProvider==='google' ? 'Google 번역'
            : root==='verba' && data?.translationEngine==='google-free' ? 'Google 무료 번역'
            : root==='jevLorebook' && data && !data.convertProfileId ? '변환 · 현재 메인 연결'
            : root==='peaches-cream-core' ? '일반 생성 · 실리태번 현재 연결'
            : dir==='SillyTavern-WorldInfoInfo' ? '표시 기능 · 별도 키 및 지정 프로필 미확인' : '';
        if(mode) links.push({line:owner+' → '+mode});
        for(const [path,role] of fields){
            if(mode){
                const saved=path.split('.').reduce((a,k)=>a?.[k],data);
                if(includeDormant && saved && saved!=='off')links.push({id:saved,owner,role,dir:n,dormant:true});
                continue;
            }
            if(root==='superObjectiveKO' && (data?.[path]==='jev' || !data?.[path])){
                links.push({line:owner+' · '+role+' → '+(data?.[path]==='jev' || (path==='judge' && data?.judge==null)?'TypeSafe Jev 직접 연결':'현재 메인 연결')});
                continue;
            }
            const id=path.split('.').reduce((a,k)=>a?.[k],data);
            if(!id || id==='off')continue;
            const profile=profiles.find(p=>p.id===id);
            const line=owner+' · '+role+' → '+(profile?.name||'프로필 미확인')+(profile?.preset?' → '+profile.preset:'');
            links.push({line,id,owner,role,dir:n,ref:profile?.['secret-id']||profile?.secretId});
            if(profile && profiles.filter(p=>p.name===profile.name).length===1){
                for(const r of rows.values()) if(r.entries.has('연결 프로필 · '+profile.name)){
                    (r.links??=[]).push(line);
                }
            }
        }
        // Separate stores are compared only against a user-supplied or registered key.
        if(!query && ![...rows.values()].some(r=>r.registered))continue;
        async function compare(value,service,source) {
            if(typeof value!=='string')return;
            const key=value.trim();
            if(key.length<8 || (query && key!==query) || /[\s*•]/.test(key))return;
            if(!query && ![...rows.values()].some(r=>r.registered && r.mask===key.slice(-4)))return;
            const id=await aliasId(key);
            if(!id)return;
            if(query && !only && !rows.has(id))rows.set(id,{id,mask:key.slice(-4),entries:new Map(),uses:[]});
            const row=rows.get(id);
            if(!row || (!query && !row.registered))return;
            if(!row.entries.has(owner))row.entries.set(owner,new Set());
            row.entries.get(owner).add(service);
            (row.links??=[]).push(owner+' · '+source);
        }
        try{
            if(root==='jevLorebook'){
                await compare(data?.jevApiKey,'TypeSafe Jev','로어북 판정 · 직접 설정'+(data?.enabled===false?' (꺼짐)':''));
            }
            if(root==='charm-memory'){
                await compare(data?.jevKey,'TypeSafe Jev','Jev 설정');
                await compare(data?.embeddingApiKey,'Google API','임베딩 설정');
            }
            if(root==='chatsy-phone' && data){
                const [value,source]=[[data.jev?.key,'자체 설정'],[settings['charm-memory']?.jevKey,'참메모리 참조'],[settings.gateSlot?.jevKey,'gateSlot 참조']].find(([v])=>typeof v==='string' && v.trim())||[];
                await compare(value,'TypeSafe Jev','Jev · '+source+(data.jev?.enabled===true?'':' (꺼짐)'));
            }
            if(root==='ttotto'){
                for(const [provider,service] of [['typesafe','TypeSafe Jev'],['nanogpt','NanoGPT']]){
                    await compare(localStorage.getItem('ttotto.'+provider+'Key'),service,service+' · 브라우저 저장'+((data?.jevProvider||'typesafe')===provider?' (선택됨)':''));
                }
            }
        }catch{ /* Unavailable local storage must not block the other adapters. */ }
    }
    return links;
}

async function collect(query,stats,only=false){
    const groups=inventory(query,stats);
    const refs=addBindings(groups,query);
    const rows=new Map();
    let target=null;
    try { if(query) target=await aliasId(query); } catch {}
    for(const [key,entries] of groups){
        let id=null;
        try { id=await aliasId(key); } catch {}
        rows.set(id||Symbol(),{id,mask:key.slice(-4),entries,uses:[]});
    }
    for(const use of historyRows()){
        if(query && use.id!==target) continue;
        if(!rows.has(use.id)) rows.set(use.id,{id:use.id,mask:use.mask,entries:new Map(),uses:[]});
        rows.get(use.id).uses.push(use);
    }
    const reg=registry();
    for(const [id,info] of reg){
        if(query && target!==id)continue;
        if(!rows.has(id))rows.set(id,{id,mask:info.mask,entries:new Map(),uses:[]});
        rows.get(id).registered=info;
    }
    if(reg.size && globalThis.crypto?.subtle)await matchRegistered(rows,reg,query);
    const profileLinks=await adapterLinks(rows,query,only);
    for(const {ref,line} of profileLinks) if(ref&&refs.has(ref))refs.get(ref).add(line);
    return {refs,profileLinks,items:[...rows.values()].filter(r=>!only||r.registered).sort((a,b)=>(b.uses[0]?.at||0)-(a.uses[0]?.at||0))};
}
function showUses(item,uses){
    if(!uses.length){item.append(el('small','확인된 호출 이력 없음'));return;}
    const fmt=at=>new Date(at).toLocaleString('ko-KR',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
    item.append(el('div','최근 성공 · '+fmt(uses[0].at),'kr-count'));
    const details=el('details');
    details.append(el('summary','이전 사용처 '+(uses.length-1)+'개'));
    uses.forEach((u,i)=>{
        const block=el('div',null,'kr-use');
        block.append(el('b',[u.extension,u.operation].filter(Boolean).join(' · ')));
        if(i) block.append(el('small',fmt(u.at)));
        if(u.profile) block.append(el('small','사용 프로필 · '+u.profile));
        if(u.preset) block.append(el('small','사용 프리셋 · '+u.preset));
        if(u.selectedProfile||u.selectedPreset) block.append(el('small','호출 당시 선택 (사용 여부 미확인) · '+[u.selectedProfile&&'프로필 '+u.selectedProfile,u.selectedPreset&&'프리셋 '+u.selectedPreset].filter(Boolean).join(' / ')));
        (i?details:item).append(block);
    });
    if(uses.length>1) item.append(details);
}

function card(mask,entries,id,number,uses=[],registered=null,refresh=null) {
    const item=el('article');
    const services=[...new Set([...entries.values()].flatMap(set=>[...set]).concat(uses.map(u=>u.service)))].filter(x=>x!=='제공업체 미확인');
    const title=el('div',null,'kr-title');
    title.append(el('strong',registered?.service||services.join(' / ')||'제공업체 미확인'),el('code','••••'+mask));
    const linked=[...entries.keys()].filter(x=>/^(연결 프로필|프리셋) · /.test(x));
    const owners=[...entries.keys()].filter(x=>!x.startsWith('확장 미확인 · ')&&!linked.includes(x));
    const unknown=[...entries.keys()].filter(x=>x.startsWith('확장 미확인 · '));
    const list=el('ul');
    for (const owner of owners) list.append(el('li',owner));
    item.append(title);
    if(registered && !entries.size)item.append(el('small','현재 설정에서 일치하는 사용처를 찾지 못했어요.'));
    showUses(item,uses);
    for (const link of linked) item.append(el('div','직접 등록 · '+link,'kr-line'));
    if(owners.length) item.append(el('div','등록된 확장 '+owners.length+'개','kr-count'),list);
    if (unknown.length) {
        const other=el('details');
        other.append(el('summary','확장 미확인 설정 '+unknown.length+'개'));
        for (const label of unknown) other.append(el('div',label.slice('확장 미확인 · '.length)));
        item.append(other);
    }
    if (!id) {
        item.append(el('small','별칭 저장은 로컬 저장소가 허용된 HTTPS 또는 localhost에서 지원합니다.'));
        return item;
    }
    const row=el('div',null,'kr-row');
    const name=el('input',null,'text_pole');
    name.placeholder='별칭 입력';
    name.setAttribute('aria-label','키 '+number+' 별칭');
    name.maxLength=48;
    name.autocomplete='off';
    name.value=localStorage.getItem(id)||'';
    const save=el('button','저장','menu_button');
    const clear=el('button','삭제','menu_button');
    const msg=el('small');
    const editor=el('details');
    const caption=el('summary',name.value?'별칭 · '+name.value:'별칭 설정');
    function update(value) {
        try {
            if (value && ([...registry().values()].some(r=>value.length>=8 && value.endsWith(r.mask)) || inventory(value).size || /^(sk-|AIza|gsk_|github_pat_|ghp_)/i.test(value))) {
                msg.textContent='별칭에는 API 키를 입력할 수 없어요.';
                name.value='';
                return;
            }
            if (value) localStorage.setItem(id,value);
            else localStorage.removeItem(id);
            name.value=value;
            caption.textContent=value?'별칭 · '+value:'별칭 설정';
            msg.textContent=value?'별칭을 저장했어요.':'별칭을 삭제했어요.';
        } catch { msg.textContent='브라우저 저장소를 확인해 주세요.'; }
    }
    save.onclick=()=>update(name.value.trim());
    clear.onclick=()=>update('');
    name.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing) save.click();};
    row.append(name,save,clear);
    editor.append(caption,row,msg);
    item.append(editor);
    if(registered){
        const actions=el('div',null,'kr-row');
        const again=el('button','다시 조회','menu_button');
        const remove=el('button','등록 해제','menu_button');
        again.onclick=refresh;
        remove.onclick=()=>{
            if(!confirm('키링 등록과 별칭만 지웁니다. 다른 확장의 키와 사용 이력은 유지됩니다.'))return;
            unregister(id);refresh();
        };
        actions.append(again,remove);
        item.append(actions);
    }
    return item;
}
async function profileIndex(){
    const settings=SillyTavern.getContext().extensionSettings;
    const cm=settings.connectionManager||{};
    const profiles=Array.isArray(cm.profiles)?cm.profiles:[];
    const rows=new Map(profiles.filter(p=>p?.id).map(p=>[p.id,{
        id:p.id,name:p.name||'이름 없음',model:p.model,api:p.api,preset:p.preset,
        current:cm.selectedProfile===p.id,owners:new Map(),candidates:new Set(),inactive:new Set(),
        codex:p.api==='custom' && (p.codexUsage?.model && p.codexUsage.model===p.model ||
            /^http:\/\/(?:127\.0\.0\.1|localhost):7861\/v1\/?$/i.test(p['api-url']||'')),
        effort:p.codexUsage?.model===p.model?p.codexUsage?.effort:null
    }]));
    const indirect=new Set(),missing=new Set(),disabled=new Set(settings.disabledExtensions||[]);
    const links=await adapterLinks(new Map(),'',false,true);
    for(const link of links){
        if(!link.id){indirect.add(link.line);continue;}
        const r=rows.get(link.id);
        const label=link.owner+' · '+link.role;
        if(!r){missing.add(label);continue;}
        if(link.dormant){r.inactive.add(label+' (다른 모드 선택됨)');continue;}
        if(disabled.has(link.dir)||disabled.has(link.dir.split('/').pop())){
            r.inactive.add(label);continue;
        }
        if(!r.owners.has(link.dir))r.owners.set(link.dir,{name:link.owner,roles:new Set()});
        r.owners.get(link.dir).roles.add(link.role);
    }
    // Only ID references in profile fields, never prompts or request payloads.
    function inspect(obj,owner,skip,depth=0,seen=new WeakSet()){
        if(!obj||typeof obj!=='object'||depth>6||seen.has(obj))return;
        seen.add(obj);
        for(const field of Object.keys(obj)){
            if(/^(?:chat|history|messages|logs|cache|prompts?|templates|characters|content|examples|prompt_order)$/i.test(field))continue;
            const value=Object.getOwnPropertyDescriptor(obj,field)?.value;
            if(value&&typeof value==='object'){
                if(/profileIds$/i.test(field)&&Array.isArray(value)){
                    for(const id of value)rows.get(id)?.candidates.add(owner+' · '+field);
                }else inspect(value,owner,skip,depth+1,seen);
            }else if(!skip.has(field) && /(?:profile_?id|connection_?profile|profile)$/i.test(field) && rows.has(value)){
                rows.get(value).candidates.add(owner+' · '+field);
            }
        }
    }
    for(const [root,data] of Object.entries(settings)){
        if(['connectionManager','disabledExtensions','variables','quickReplyV2'].includes(root))continue;
        const adapter=adapters.find(a=>a[2]===root);
        const matches=ownerMatches(root);
        if(matches.length!==1)continue;
        const skip=new Set((adapter?.[3]||[]).map(([path])=>path.split('.').pop()));
        inspect(data,getExtensionManifest(matches[0])?.display_name||matches[0].split('/').pop(),skip);
    }
    for(const {kind,name,obj} of bindings())if(kind==='프리셋')inspect(obj,'프리셋 · '+name,new Set());
    const items=[...rows.values()];
    for(const r of items)r.duplicate=items.some(other=>other!==r&&other.name===r.name);
    items.sort((a,b)=>b.owners.size-a.owners.size||a.name.localeCompare(b.name,'ko'));
    return {items,indirect,missing};
}
function renderProfiles(target,index,query,filter){
    target.replaceChildren();
    const matches=s=>String(s).toLowerCase().includes(query.trim().toLowerCase());
    let count=0;
    for(const r of index.items){
        const owners=[...r.owners.values()].map(x=>x.name+' — '+[...x.roles].join(', '));
        const info=[r.codex?'Codex 연결 추정':r.api,r.model,r.codex&&r.effort?'추론 '+r.effort:'',r.preset?'프리셋 · '+r.preset:''].filter(Boolean);
        if(filter==='linked'&&!owners.length)continue;
        if(filter==='none'&&(owners.length||r.candidates.size||r.inactive.size))continue;
        if(![r.name,r.id,...info,...owners,...r.candidates,...r.inactive].some(matches))continue;
        count++;
        const article=el('article');
        const heading=el('div',null,'kr-profile-title');
        heading.append(el('strong',r.name));
        if(r.current)heading.append(el('small','현재 선택'));
        article.append(heading);
        if(r.duplicate)article.append(el('small','ID · '+r.id));
        if(info.length)article.append(el('small',info.join(' · ')));
        article.append(el('div',owners.length?'지정 확장 '+owners.length+'개':'확인된 지정 확장 없음','kr-count'));
        if(owners.length){
            const list=el('ul');
            for(const text of owners)list.append(el('li',text));
            article.append(list);
        }
        for(const text of r.inactive)article.append(el('small','비활성 지정 · '+text));
        for(const text of r.candidates)article.append(el('small','ID 일치 후보 · '+text));
        target.append(article);
    }
    target.prepend(el('div','프로필 '+count+' / '+index.items.length+'개','kr-count'));
    if(filter==='all'){
        for(const [title,values] of [['프로필을 찾을 수 없는 지정',index.missing],['고정 프로필 외 연결 방식',index.indirect]]){
            const shown=[...values].filter(matches);
            if(!shown.length)continue;
            const box=el('details');
            box.append(el('summary',title+' · '+shown.length+'개'));
            for(const value of shown)box.append(el('div',value,'kr-line'));
            target.append(box);
        }
    }
}
function profileTabs(dialog,reset,startProfiles,loadKeys){
    const keys=dialog.querySelector('#kr-keys');
    const profiles=el('div');
    profiles.id='kr-profiles';
    profiles.hidden=true;
    profiles.innerHTML=`<p>저장된 프로필 ID 기준입니다. 지정 내역이 없어도 메인 연결이나 다른 확장에서 사용할 수 있어요.</p>
    <div class="kr-row"><input type="search" class="text_pole" aria-label="연결 프로필 검색" placeholder="프로필·확장·모델·프리셋 검색"><button class="menu_button">새로고침</button></div>
    <select class="text_pole" aria-label="프로필 필터"><option value="all">모든 프로필</option><option value="linked">지정 확장 있음</option><option value="none">확인된 참조 없음</option></select><section></section>`;
    const tabs=el('div',null,'kr-tabs');
    const left=el('button','API 키'),right=el('button','연결 프로필');
    tabs.append(left,right);
    keys.before(tabs);
    keys.after(profiles);
    const input=profiles.querySelector('input'),select=profiles.querySelector('select'),out=profiles.querySelector('section');
    let index,revision=0;
    const draw=()=>{if(index)renderProfiles(out,index,input.value,select.value);};
    async function refresh(){
        const ticket=++revision;
        out.textContent='프로필 확인 중…';
        try{
            const data=await profileIndex();
            if(ticket!==revision)return;
            index=data;draw();
        }catch{out.textContent='프로필 정보를 불러오지 못했어요. 연결 관리자 설정을 확인하세요.';}
    }
    function show(active){
        keys.hidden=active;
        profiles.hidden=!active;
        left.setAttribute('aria-pressed',String(!active));
        right.setAttribute('aria-pressed',String(active));
        if(active){reset();refresh();}
    }
    input.oninput=select.onchange=draw;
    profiles.querySelector('button').onclick=refresh;
    left.onclick=()=>{show(false);if(!keys.querySelector('[role=status]').textContent)loadKeys();};
    right.onclick=()=>show(true);
    show(startProfiles);
}

function openKeyring(startProfiles=false) {
    if (document.getElementById('kr-dialog')) return;
    const d=el('dialog');
    d.id='kr-dialog';
    d.innerHTML=`
    <header><div class="kr-brand"><img class="kr-image" alt=""><b>Keyring</b></div><button type="button" aria-label="닫기">×</button></header>
    <div id="kr-keys"><p>연동된 확장의 최근 성공 순입니다. 등록 정보와 호출 당시 선택은 실제 사용과 구분해요.</p>
    <div class="kr-row"><input class="text_pole" type="password" aria-label="API 키 검색" autocomplete="off" spellcheck="false" placeholder="API 키 전체를 붙여넣으세요"><button class="menu_button">검색</button><button class="menu_button">전체</button></div>
    <details id="kr-add"><summary>＋ API 키 등록</summary>
    <select class="text_pole" aria-label="제공업체"><option value="">자동 추정</option></select>
    <input type="password" class="text_pole" autocomplete="off" aria-label="등록할 API 키" placeholder="등록할 전체 키">
    <input class="text_pole" maxlength="48" autocomplete="off" aria-label="등록 별칭" placeholder="별칭 (선택)">
    <small>키 원문은 저장하지 않아요. 별칭에는 키를 넣지 마세요.</small>
    <button class="menu_button">등록하고 조회</button></details>
    <label class="kr-only"><input type="checkbox"> 등록된 키만 표시</label>
    <div role="status"></div><section></section>
    <footer>이력과 별칭은 이 브라우저에만 저장되며 같은 주소의 다른 사용자와 공유될 수 있어요. <button type="button" class="menu_button">이력 삭제</button></footer></div>`;
    d.querySelector('.kr-image').src=artwork('keyring.webp');
    const [close,search,all,add,clearLog]=d.querySelectorAll('button');
    const input=d.querySelector('input'), results=d.querySelector('section'),status=d.querySelector('[role=status]');
    const panel=d.querySelector('#kr-add'),select=panel.querySelector('select');
    const [secret,nickname]=panel.querySelectorAll('input');
    const only=d.querySelector('input[type=checkbox]');
    for(const label of new Set([...known.map(x=>x[1]),'기타']))select.add(new Option(label,label));
    try{only.checked=localStorage.getItem('keyring.only')==='1';}catch{}
    function setOnly(on){
        only.checked=on;
        try{localStorage.setItem('keyring.only',on?'1':'0');}catch{}
    }
    only.onchange=()=>{setOnly(only.checked);render(false);};
    panel.ontoggle=()=>{if(!panel.open)secret.value='';};
    add.onclick=async()=>{
        add.disabled=true;
        const key=secret.value;
        secret.value='';
        try{
            const created=await register(key,select.value,nickname.value.trim());
            nickname.value='';select.value='';panel.open=false;
            setOnly(true);
            await render(false);
            status.textContent=(created?'등록했어요. ':'이미 등록된 키예요. ')+status.textContent;
        }catch(e){status.textContent=e instanceof DOMException?'브라우저 저장 권한을 확인하세요.':e.message;}
        finally{add.disabled=false;}
    };
    let run=0;
    async function render(filter) {
        const seq=++run;
        results.replaceChildren();
        const query=filter?input.value.trim():'';
        input.value='';
        if (filter&&!query) {status.textContent='검색할 키를 입력하세요.';return;}
        const stats={};
        const {items,refs,profileLinks}=await collect(query,stats,!filter&&only.checked);
        if(seq!==run || !d.open) return;
        status.textContent=filter?(items.length?'일치하는 키':'일치하는 이력 또는 등록 정보가 없어요.'):'API 키별 조회 · '+items.length+'개';
        if(!items.length && !only.checked && !filter && profileLinks.length) results.append(el('p','키가 직접 등록되지 않은 연결은 아래 확장별 연결 방식에서 확인하세요.'));
        else if(!items.length) results.append(el('p','확장 설정 묶음 '+stats.checked+'개 확인 · 연동 전 호출 및 서버 키 원문은 조회할 수 없어요.'));
        items.forEach((r,i)=>{
            const article=card(r.mask,r.entries,r.id,i+1,r.uses,r.registered,()=>render(false));
            if(r.links?.length){
                const info=el('div',null,'kr-use');
                for(const line of r.links)info.append(el('small',line));
                article.querySelector('.kr-title').after(info);
            }
            results.append(article);
        });
        if(!filter && !only.checked && profileLinks.length){
            const box=el('details');
            box.append(el('summary','확장별 연결 방식 · '+profileLinks.length+'개'));
            box.append(el('small','설정 기준입니다. 실제 호출이나 키 일치를 의미하지 않아요.'));
            for(const {line} of profileLinks)box.append(el('div',line,'kr-line'));
            results.append(box);
        }
        if(!filter && !only.checked && refs.size){
            const panel=el('details');
            panel.append(el('summary','서버 키 참조 '+refs.size+'개 · 원문 대조 불가'));
            let n=0;
            for(const [ref,labels] of refs){
                const block=el('article');
                const meta=Object.values(secretStore.secret_state||{}).flat().find(x=>x?.id===ref);
                const suffix=typeof meta?.value==='string' && meta.value.length>=8?' · ••••'+meta.value.slice(-4):'';
                block.append(el('strong','서버 키 '+(++n)+suffix));
                for(const label of labels) block.append(el('div',label,'kr-line'));
                panel.append(block);
            }
            results.append(panel);
        }
    }
    clearLog.onclick=()=>{if(confirm('이 브라우저의 키 사용 이력을 모두 삭제할까요? 별칭은 유지됩니다.')){localStorage.removeItem(logKey);render(false);}};
    close.onclick=()=>d.close();
    search.onclick=()=>render(true);
    all.onclick=()=>{setOnly(false);render(false);};
    input.onkeydown=e=>{if(e.key==='Enter') search.click();};
    d.onclose=()=>{run++;input.value='';secret.value='';d.remove();};
    profileTabs(d,()=>{input.value='';secret.value='';panel.open=false;},startProfiles,()=>render(false));
    document.body.append(d);
    d.showModal();
    if(!startProfiles)render(false);
}
function artwork(name){
    return new URL(name,import.meta.url).href;
}
jQuery(()=>{
    window.STKeyringV2=Object.freeze({recordUse,currentSelection});
    if (document.getElementById('kr-settings')) return;
    const wrapper=el('div');
    wrapper.id='kr-settings';
    wrapper.innerHTML=`
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b class="kr-brand"><span class="kr-mini" aria-hidden="true"></span>Keyring</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="kr-launch">
                    <button type="button" class="menu_button" id="kr-open">API 키 관리</button>
                    <button type="button" class="menu_button" id="kr-open-profiles">연결 프로필 조회</button>
                </div>
            </div>
        </div>`;
    wrapper.querySelector('.kr-mini').style.backgroundImage='url("'+artwork('keyring-mini.webp')+'")';
    wrapper.querySelector('#kr-open').onclick=()=>openKeyring();
    wrapper.querySelector('#kr-open-profiles').onclick=()=>openKeyring(true);
    document.getElementById('extensions_settings')?.append(wrapper);
});


/* Follow Korean Custom Fonts in both chat-only and global mode. */
if (typeof MutationObserver !== 'undefined' && document.head) {
    const syncKwcFamily = () => {
        const style = document.getElementById('kwc-applied-style');
        let family = '';
        for (const rule of style?.sheet?.cssRules || []) {
            family = rule.style?.getPropertyValue('font-family') || '';
            if (family) break;
        }
        const root = document.documentElement.style;
        if (family) root.setProperty('--kr-kwc-family', family);
        else root.removeProperty('--kr-kwc-family');
    };
    new MutationObserver(syncKwcFamily).observe(document.head, {childList:true, subtree:true, characterData:true});
    syncKwcFamily();
}
