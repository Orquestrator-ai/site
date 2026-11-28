import {createHash} from "node:crypto";
import {setTimeout as esperar} from "node:timers/promises";
import {diaLocalDe} from "./consultas.mjs";
import {lerParaAtualizar} from "./registro-nuvem.mjs";

export const DOMINIO_GESTACIONAL = "calculadoragestacional.orquestrator.ai";
export const ORIGEM_GESTACIONAL = "https://" + DOMINIO_GESTACIONAL;
export const SITE_GESTACIONAL = 4;
export const ROTA_ENTRADA = "entrada-gestacional";

const PREFIXO = "entradas-gestacional/v1/";
const CHAVE_VALIDA = /^entradas-gestacional\/v1\/[0-9a-f]$/;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIA = 86400000;
export const idValido = v => typeof v === "string" && v.length === 36 && UUID4.test(v);
const estoqueNovo = () => ({v:1, primeiraLiberacaoEm:null, dias:{}, recibos:{}});

// Dia atual e os dois dias civis anteriores (pelo menos 48 h de proteção). O cliente
// pode repetir uma entrega por até 24 h com o mesmo UUID aleatório da abertura.
function limparRecibos(estoque, instante) {
  const primeiroDia = diaLocalDe(instante - 2*DIA);
  let apagados = 0;
  for (const dia of Object.keys(estoque.recibos)) {
    if (dia < primeiroDia) { apagados += estoque.recibos[dia].length; delete estoque.recibos[dia]; }
  }
  return apagados;
}

async function listarFragmentos(store) {
  const fragmentos = [];
  for await (const pagina of store.list({prefix:PREFIXO, paginate:true})) {
    for (const b of pagina.blobs) if (CHAVE_VALIDA.test(b.key)) fragmentos.push(b);
  }
  return fragmentos;
}

export function criarEntradasGestacionais(store) {
  const cache = new Map();
  async function registrar(id, instante) {
    if (!idValido(id)) throw new TypeError("Identificador de abertura inválido.");
    const digest = createHash("sha256").update(id.toLowerCase()).digest("hex");
    const chave = PREFIXO + digest[0], dia = diaLocalDe(instante);
    // O recibo contém só o hash do UUID aleatório. O incremento e o recibo
    // ficam no MESMO compare-and-swap, inclusive em reenvios que atravessam a meia-noite.
    for (let tentativa=0; tentativa<10; tentativa++) {
      const anterior = await lerParaAtualizar(store,chave);
      const atual = anterior?.data ?? estoqueNovo();
      limparRecibos(atual,instante);
      if (Object.values(atual.recibos).some(rotulo => rotulo.includes(digest))) return;
      (atual.recibos[dia] ??= []).push(digest);
      atual.dias[dia] = (atual.dias[dia] || 0) + 1;
      atual.primeiraLiberacaoEm = Math.min(atual.primeiraLiberacaoEm ?? instante, instante);
      const r = await store.setJSON(chave,atual,anterior ? {onlyIfMatch:anterior.etag} : {onlyIfNew:true});
      if (r.modified) return;
      await esperar(5 + Math.floor(Math.random() * (5+tentativa*10)));
    }
    throw new Error("O contador está recebendo várias aberturas simultâneas.");
  }

  async function resumo(inicio,fim) {
    const de = diaLocalDe(inicio), ate = diaLocalDe(fim);
    const fragmentos = await listarFragmentos(store);
    const agregados = await Promise.all(fragmentos.map(async b => {
      const salvo = cache.get(b.key);
      if (salvo && b.etag && b.etag===salvo.etag) return salvo;
      const atual = await store.getWithMetadata(b.key,{type:"json"});
      if (!atual) throw new Error("Contagem de aberturas indisponível.");
      const s = {etag:atual.etag??b.etag, dias:atual.data.dias, desde:atual.data.primeiraLiberacaoEm};
      cache.set(b.key,s);
      return s;
    }));
    let total=0, desde=null;
    for (const s of agregados) {
      if (s.desde!=null && (desde==null || s.desde<desde)) desde=s.desde;
      for (const [dia,n] of Object.entries(s.dias)) if (dia>=de && dia<=ate) total+=n;
    }
    return {total,desde};
  }
  return {registrar,resumo};
}

export function linhaEntradas(total) {
  return {tipo:"texto",rotulo:"Entradas na calculadora",chave:"entradas-liberadas",v:total,unidade:"entradas"};
}

// Usada pela rotina de retenção já agendada. As gravações concorrentes são preservadas.
export async function expurgarEntradasGestacionais(store,instante,limiteHistorico,prazo) {
  let recibos=0, dias=0;
  for (const {key} of await listarFragmentos(store)) {
    let pronto=false;
    for(let n=0;n<5&&!pronto;n++){
      if(Date.now()>=prazo)return {recibos,dias,pendente:true};
      const anterior=await lerParaAtualizar(store,key);
      if(!anterior){pronto=true;break;}
      const m=anterior.data;const expirados=limparRecibos(m,instante);
      const vencidos=Object.keys(m.dias).filter(d=>d<limiteHistorico);
      if(!expirados&&!vencidos.length){pronto=true;break;}
      for(const d of vencidos)delete m.dias[d];
      if((await store.setJSON(key,m,{onlyIfMatch:anterior.etag})).modified){
        recibos+=expirados;dias+=vencidos.length;pronto=true;
      }
    }
    if(!pronto)return {recibos,dias,pendente:true};
  }
  return {recibos,dias,pendente:false};
}
