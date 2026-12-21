import { extensionNames, getExtensionManifest } from '../../../extensions.js';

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
    const installed=extensionNames.filter(n=>n.startsWith('third-party/')).map(n=>{
        const dir=n.split('/').pop();
        return {dir,label:getExtensionManifest(n)?.display_name || dir};
    });
    const settings=SillyTavern.getContext().extensionSettings;
    const builtin=new Set(extensionNames.filter(n=>!n.includes('/')).map(normalize));
    for (const [root,data] of Object.entries(settings)) {
        if (!data || typeof data!=='object' || ['connectionManager','disabledExtensions','variables','quickReplyV2'].includes(root)) continue;
        const matches=installed.filter(x=>[x.dir,x.label].some(name=>shortName(name)===shortName(root) && shortName(root)));
        if (!matches.length && builtin.has(normalize(root))) continue;
        stats.checked++;
        const owner=matches.length===1?matches[0].label:'확장 미확인';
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
function card(mask,entries,id,number) {
    const item=el('article');
    const services=[...new Set([...entries.values()].flatMap(set=>[...set]))].filter(x=>x!=='제공업체 미확인');
    const title=el('div',null,'kr-title');
    title.append(el('strong',services.join(' / ')||'제공업체 미확인'),el('code','••••'+mask));
    const owners=[...entries.keys()].filter(x=>!x.startsWith('확장 미확인 · '));
    const unknown=[...entries.keys()].filter(x=>x.startsWith('확장 미확인 · '));
    const list=el('ul');
    for (const owner of owners) list.append(el('li',owner));
    item.append(title,el('div','등록된 확장 '+owners.length+'개','kr-count'),list);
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
            if (value && (inventory(value).size || /^(sk-|AIza|gsk_|github_pat_|ghp_)/i.test(value))) {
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
    return item;
}
function openKeyring() {
    if (document.getElementById('kr-dialog')) return;
    const d=el('dialog');
    d.id='kr-dialog';
    d.innerHTML=`
    <header><b><i class="fa-solid fa-key"></i> 열쇠고리 <small>1.0.2</small></b><button type="button" aria-label="닫기">×</button></header>
    <p>같은 키를 등록한 확장을 묶어 표시해요. 제공업체는 추정값이며 실제 호출 여부는 추적하지 않아요.</p>
    <div class="kr-row"><input class="text_pole" type="password" aria-label="API 키 검색" autocomplete="off" spellcheck="false" placeholder="API 키 전체를 붙여넣으세요"><button class="menu_button">검색</button><button class="menu_button">전체</button></div>
    <div role="status"></div><section></section>
    <footer>별칭은 이 브라우저에만 저장돼요. 같은 주소를 쓰는 다른 사용자와 공유될 수 있어요. 서버 비밀 키와 메모리 전용 키는 조회할 수 없어요.</footer>`;
    const [close,search,all]=d.querySelectorAll('button');
    const input=d.querySelector('input'), results=d.querySelector('section'),status=d.querySelector('[role=status]');
    let run=0;
    async function render(filter) {
        const seq=++run;
        results.replaceChildren();
        const query=filter?input.value.trim():'';
        input.value='';
        if (filter&&!query) {status.textContent='검색할 키를 입력하세요.';return;}
        const stats={};
        const groups=inventory(query,stats);
        status.textContent=filter?(groups.size?'일치하는 키':'일치하는 설정이 없어요.'):'API 키별 조회 · '+groups.size+'개';
        if (!groups.size) {
            status.textContent=filter?'입력한 키와 일치하는 설정이 없어요.':'조회 가능한 키가 없어요.';
            results.append(el('p','설정 묶음 '+stats.checked+'개 확인 · 키 후보 '+stats.fields+'개 · 비어 있거나 판별할 수 없는 값 '+stats.unavailable+'개'));
            results.append(el('p',filter?'저장 위치가 다르거나 설정 이름과 확장 이름이 다르면 조회되지 않을 수 있어요.':'설치된 확장과 이름이 일치하는 설정은 필드 이름이 달라도 키 전체로 검색할 수 있어요.'));
        }
        let count=0;
        for (const [key,entries] of groups) {
            let id=null;
            try {id=await aliasId(key);} catch {}
            if (seq!==run || !d.open) return;
            results.append(card(key.slice(-4),entries,id,++count));
        }
    }
    close.onclick=()=>d.close();
    search.onclick=()=>render(true);
    all.onclick=()=>render(false);
    input.onkeydown=e=>{if(e.key==='Enter') search.click();};
    d.onclose=()=>{run++;input.value='';d.remove();};
    document.body.append(d);
    d.showModal();
    render(false);
}
jQuery(()=>{
    if (document.getElementById('kr-open')) return;
    const btn=el('button',' 열쇠고리 · Keyring','menu_button');
    btn.id='kr-open';
    btn.prepend(el('i',null,'fa-solid fa-key'));
    btn.type='button';
    btn.onclick=openKeyring;
    document.getElementById('extensions_settings')?.append(btn);
});
