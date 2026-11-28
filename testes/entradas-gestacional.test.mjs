import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {criarServico} from "../servidor/nuvem.mjs";
import {expurgarVencidos} from "../servidor/retencao.mjs";
import {ORIGEM_GESTACIONAL as ORIGEM, ROTA_ENTRADA as ROTA} from "../servidor/entradas-gestacional.mjs";

const DIA=86400000, BASE=Date.parse("2026-11-28T02:59:58.000Z");
function bancada(){
  const docs=new Map();
  let tempo=BASE,serial=0,perder=false;
  const store={async get(k){return structuredClone(docs.get(k)?.data??null);},
    async getWithMetadata(k){return structuredClone(docs.get(k)??null);},
    async setJSON(k,data,cond={}){
      if(cond.onlyIfNew&&docs.has(k)||cond.onlyIfMatch&&cond.onlyIfMatch!==docs.get(k)?.etag)return {modified:false};
      docs.set(k,{data:structuredClone(data),etag:String(++serial)});
      if(perder){perder=false;throw new Error("A resposta da gravação ficou indisponível.");}
      return {modified:true};
    },
    async *list({prefix,directories}){
      const chaves=[...docs.keys()].filter(k=>k.startsWith(prefix));
      yield {directories:directories?[...new Set(chaves.filter(k=>k.slice(prefix.length).includes("/")).map(k=>prefix+k.slice(prefix.length).split("/")[0]))]:[],
        blobs:directories?[]:chaves.map(key=>({key,etag:docs.get(key).etag}))};
    }};
  const serv=()=>criarServico({store,agora:()=>tempo,rotas:{"orquestrator.ai":["/"],"calculadoragestacional.orquestrator.ai":["/","/index.html"]},
    administrador:async h=>h==="Bearer prova"?200:403,namespace:"teste"});
  const req=(rota,{body,origin=ORIGEM,bearer,metodo=body===undefined?"GET":"POST",svc=serv(),cab={}}={})=>{
    const headers={...cab};if(origin)headers.origin=origin;if(bearer)headers.authorization="Bearer "+bearer;
    return svc(new Request("https://api.exemplo/api/"+rota,{method:metodo,headers,body:body===undefined?undefined:JSON.stringify(body)}),{});
  };
  const entrada=(id,op)=>req(ROTA,{body:{id},...op});
  const painel=async(rota)=>{const r=await req(rota,{origin:"https://orquestrator.ai",bearer:"prova"});assert.equal(r.status,200,rota);return r.json();};
  return {store,docs,serv,req,entrada,painel,avancar:n=>{tempo+=n;},perder:()=>{perder=true;},agora:()=>tempo};
}
test("aceita apenas a liberação da origem exata e um UUIDv4; escreve um total e nenhum dado de navegação",async()=>{
  const c=bancada(),id=randomUUID();
  for(const origin of [null,"https://orquestrator.ai","https://calculadoragestacional.orquestrator.ai.falso.invalid","null"])
    assert.equal((await c.entrada(id,{origin})).status,403);
  for(const body of [{},{id:1},{id:"abcdef"},{id:id+"x"},{id,rota:"/privado"},{id,dum:"dado-clinico"}])
    assert.equal((await c.req(ROTA,{body})).status,400);
  assert.equal((await c.req(ROTA,{metodo:"GET"})).status,405);
  const pre=await c.req(ROTA,{metodo:"OPTIONS"});
  assert.equal(pre.status,204);assert.equal(pre.headers.get("access-control-allow-origin"),ORIGEM);assert.doesNotMatch(pre.headers.get("access-control-allow-headers")||"",/authorization/i);
  const resposta=await c.entrada(id,{cab:{"user-agent":"Agente que não deve ser gravado","referer":"https://segredo.invalid","dnt":"1"}});
  assert.equal(resposta.status,202);assert.equal(await resposta.text(),"");
  assert.equal((await c.req("visao?site=4",{origin:"https://orquestrator.ai"})).status,401);
  assert.ok([...c.docs.keys()].every(k=>/^entradas-gestacional\/v1\/[0-9a-f]$/.test(k)));
  const serializado=JSON.stringify([...c.docs]);
  for(const privado of [id,"Agente","segredo.invalid","dado-clinico","visitante","caminho","aparelho","origem","pais"])assert.ok(!serializado.includes(privado));
});
test("retries simultâneos e uma resposta perdida não somam duas liberações, inclusive atravessando a meia-noite de São Paulo",async()=>{
 const c=bancada(),id=randomUUID();
 c.perder();assert.equal((await c.entrada(id)).status,503);
 assert.ok((await Promise.all([c.entrada(id),c.entrada(id.toUpperCase()),c.entrada(id)])).every(r=>r.status===202));
 let v=await c.painel("visao?site=4&periodo=hoje");assert.equal(v.entradasLiberadas,1);assert.equal(v.desde,BASE);
 c.avancar(4000);assert.equal((await c.entrada(id)).status,202);
 v=await c.painel("visao?site=4&periodo=hoje");assert.equal(v.entradasLiberadas,0);assert.equal(v.desde,BASE);
 assert.equal((await c.painel("visao?site=4&periodo=7d")).entradasLiberadas,1);
 const ids=[];while(ids.length<8){const v=randomUUID();if(createHash("sha256").update(v).digest("hex")[0]==="a")ids.push(v);}
 const envios=ids.flatMap(i=>[c.entrada(i),c.entrada(i)]);
 assert.ok((await Promise.all(envios)).every(r=>r.status===202));
 assert.equal((await c.painel("visao?site=4&periodo=hoje")).entradasLiberadas,8);
 assert.equal((await c.painel("visao?site=4&periodo=30d")).entradasLiberadas,9);
});
test("API e CSV distinguem entradas liberadas de visitantes, visualizações, ativos ou conversões",async()=>{
 const c=bancada(),antes=await c.painel("visao?site=4&periodo=hoje");
 assert.equal(antes.entradasLiberadas,0);assert.equal(antes.desde,null);
 await c.entrada(randomUUID());
 const v=await c.painel("visao?site=4&periodo=hoje");
 assert.equal(v.entradasLiberadas,1);
 assert.deepEqual(v.totais,antes.totais);assert.deepEqual(v.serie,antes.serie);
 assert.equal((await c.painel("vivo?site=4")).agora,0);
 const metas=await c.painel("tabela?site=4&nome=metas&periodo=hoje");
 assert.deepEqual(metas.linhas,[{tipo:"texto",rotulo:"Entradas na calculadora",chave:"entradas-liberadas",v:1,unidade:"entradas"}]);
 assert.equal(metas.sessoes,0);
 const filtrada=await c.painel("visao?site=4&periodo=hoje&filtro=%2F");
 assert.equal(filtrada.entradasLiberadas,undefined);assert.equal(filtrada.desde,BASE);
 assert.deepEqual((await c.painel("tabela?site=4&nome=metas&periodo=hoje&filtro=%2F")).linhas,[]);
 const csvFiltrado=await(await c.req("exportar?site=4&periodo=hoje&filtro=%2F",{bearer:"prova",origin:"https://orquestrator.ai"})).text();
 assert.ok(!csvFiltrado.includes("entradas_liberadas")&&!csvFiltrado.includes("Entradas na calculadora"));
 assert.equal((await c.painel("visao?site=1&periodo=hoje")).entradasLiberadas,undefined);
 assert.deepEqual((await c.painel("tabela?site=1&nome=metas")).linhas,[]);
 const r=await c.req("exportar?site=4&periodo=hoje",{bearer:"prova",origin:"https://orquestrator.ai"}),csv=await r.text();
 assert.match(csv,/"visitantes";"entradas_liberadas"/);assert.match(csv,/"Entradas na calculadora";"entradas-liberadas";"";"1"/);
});
test("retenção descarta recibos efêmeros sem perder totais e respeita a retenção dos dias",async()=>{
 const c=bancada(),id=randomUUID(),digest=createHash("sha256").update(id).digest("hex");
 await c.entrada(id);const key=[...c.docs.keys()][0];assert.ok(JSON.stringify(await c.store.get(key)).includes(digest));
 c.avancar(4*DIA);const limpeza=await expurgarVencidos(c.store,{data:c.agora()});assert.equal(limpeza.entradas.recibos,1);
 let d=await c.store.get(key);assert.deepEqual(d.recibos,{});assert.equal(Object.values(d.dias)[0],1);
 assert.equal((await c.painel("visao?site=4&periodo=7d")).entradasLiberadas,1);
 c.avancar(800*DIA);await expurgarVencidos(c.store,{data:c.agora()});d=await c.store.get(key);assert.deepEqual(d.dias,{});
});

test("períodos usam dias civis e o primeiro horário real prevalece sobre a primeira PV",async()=>{
 const c=bancada();await c.entrada(randomUUID());const primeiro=c.agora();
 c.avancar(58*DIA);await c.entrada(randomUUID());c.avancar(17*DIA);await c.entrada(randomUUID());c.avancar(3*DIA);await c.entrada(randomUUID());
 for(const [periodo,n] of [["hoje",1],["7d",2],["30d",3],["12m",4]]){
   const v=await c.painel("visao?site=4&periodo="+periodo);assert.equal(v.entradasLiberadas,n);assert.equal(v.desde,primeiro);
 }
 await c.store.setJSON("inicio/4",primeiro-DIA);
 const antes=await c.painel("visao?site=4&periodo=hoje");assert.equal(antes.desde,primeiro-DIA);assert.equal(antes.entradasLiberadas,1);
});
