import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {randomUUID} from "node:crypto";
import {getStore} from "@netlify/blobs";
import {BlobsServer} from "@netlify/blobs/server";
import {criarServico} from "../servidor/nuvem.mjs";
import {ORIGEM_GESTACIONAL} from "../servidor/entradas-gestacional.mjs";

test("POST da Calculadora, reenvio, leitura por outro processo lógico e isolamento das métricas no Blobs HTTP oficial",async()=>{
 const pasta=await mkdtemp(join(tmpdir(),"entradas-gestacional-blobs-"));
 const emulador=new BlobsServer({directory:pasta,token:"teste-local",logger:()=>{}});
 try{
  const {address}=await emulador.start();let agora=Date.parse("2026-11-28T02:59:58Z");
  const store=()=>getStore({name:"teste",apiURL:address+"/api",edgeURL:address,uncachedEdgeURL:address,siteID:"00000000-0000-4000-b000-000000000000",token:"teste-local",consistency:"strong"});
  const novo=()=>criarServico({store:store(),rotas:{"calculadoragestacional.orquestrator.ai":["/"]},agora:()=>agora,administrador:async()=>200});
  const url="https://api.teste/api/";
  const enviar=(id)=>novo()(new Request(url+"entrada-gestacional",{method:"POST",headers:{Origin:ORIGEM_GESTACIONAL,"Content-Type":"text/plain;charset=UTF-8"},body:JSON.stringify({id})}));
  const visao=async periodo=>(await novo()(new Request(url+"visao?site=4&periodo="+periodo,{headers:{authorization:"Bearer usuario-local"}}))).json();
  const id=randomUUID();assert.equal((await enviar(id)).status,202);agora+=4000;assert.equal((await enviar(id)).status,202);
  await enviar(randomUUID());const hoje=await visao("hoje"),semana=await visao("7d");
  assert.equal(hoje.entradasLiberadas,1);assert.equal(semana.entradasLiberadas,2);assert.equal(semana.totais.visitantes[0],0);
  assert.equal(semana.totais.visualizacoes[0],0);assert.equal(semana.desde,Date.parse("2026-11-28T02:59:58Z"));
  assert.equal((await store().list({prefix:"eventos/4/"})).blobs.length,0);
 }finally{await emulador.stop();await rm(pasta,{recursive:true,force:true});}
});
