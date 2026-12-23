// O monitor navega apenas nas origens cadastradas aqui. Não entra em contas, envia formulários ou alimenta a contagem.
// Este arquivo roda sozinho no GitHub, por isso repete os domínios da lista do serviço; `testes/farol.test.mjs` acusa se as duas se separarem.
const {chromium}=require('playwright-core');
const {setTimeout:aguardar}=require('node:timers/promises');
const fs=require('node:fs/promises');
const assert=require('node:assert/strict');
const alvos=[
 ['orquestrator.ai','Abre uma ficha da Store e confere o acesso à Calculadora na página Medicina.'],
 ['orquestrator.app','Abre a apresentação do Chat a partir do site do aplicativo.'],
 ['calculadoragestacional.orquestrator.ai','Preenche uma DUM de teste e confere a DPP calculada.'],
 ['encontro.orquestrator.ai','Avança o calendário da página de agendamento.'],
 ['escala.orquestrator.ai','Abre a seção que apresenta a semana de plantões.'],
 ['hub.orquestrator.ai','Expande a lista de documentos da unidade.'],
 ['medpanel.orquestrator.ai','Alterna a visibilidade do painel demonstrativo.'],
 ['rcog.orquestrator.ai','Marca dois fatores do escore e confere a soma e a limpeza.'],
 ['escriba.orquestrator.ai','Busca uma palavra nas notas de exemplo e confere as falas encontradas.']
];
async function fazer(p,d){
 if(d==='orquestrator.ai'){
  await p.locator('a[href="/store/"]:visible').first().click();await p.waitForURL('**/store/');
  await p.locator('a[href="/store/cofre/"]:visible').first().click();await p.waitForURL('**/store/cofre/');
  await p.getByRole('heading',{name:/cofre/i}).first().waitFor();
  const med=await p.goto('https://orquestrator.ai/medicina/',{waitUntil:'domcontentloaded'});assert.ok(med?.ok());
  await p.locator('a[href="https://calculadoragestacional.orquestrator.ai/"]:visible').first().waitFor();return;
 }
 if(d==='orquestrator.app'){
  await p.locator('a[href="/chat/"]:visible').first().click();await p.waitForURL('**/chat/');
  await p.getByRole('heading',{name:/chat/i}).first().waitFor();return;
 }
 if(d.startsWith('calculadoragestacional.')){
  const termos=p.locator('dialog#gestacional-termos[open]');
  if(await termos.count()){
   await termos.getByRole('button',{name:'Continuar',exact:true}).click();
   await p.locator('html[data-gestacional-entrada="liberada"] #idade-gestacional').waitFor();
  }
  const campo=p.locator('#ig-dum'),seletor=p.getByText('DUM',{exact:true}).first();
  await p.waitForLoadState('load');
  for(let i=0;i<4&&!await campo.isVisible();i++){await seletor.click();await campo.waitFor({timeout:1200}).catch(()=>{});}
  await campo.fill('');await campo.pressSequentially('01032026');assert.equal(await campo.inputValue(),'01/03/2026');
  await p.getByText('06/12/2026',{exact:true}).first().waitFor();return;
 }
 if(d.startsWith('encontro.')){
  const grupo=p.getByRole('group',{name:'Escolha o dia'});
  const meses=['janeiro','fevereiro','março','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
  const titulo=grupo.locator('p[aria-live="polite"]').first();
  await grupo.getByText(/(?:19|20|21)\d{2}/).first().waitFor();
  const partes=(await titulo.innerText()).trim().toLocaleLowerCase('pt-BR').split(/\s+/);
  const mes=meses.indexOf(partes[0]),ano=Number(partes.at(-1));assert.ok(mes>=0 && Number.isInteger(ano));
  const esperado=meses[(mes+1)%12]+' '+(ano+Number(mes===11));
  await grupo.getByRole('button',{name:/próximo mês|mês seguinte/i}).first().click();
  await p.waitForFunction(t=>document.querySelector('[role="group"][aria-label="Escolha o dia"] p[aria-live="polite"]')?.textContent.trim().toLowerCase()===t,esperado);return;
 }
 if(d.startsWith('escala.')){
  await p.locator('a[href="#semana"]:visible').first().click();await p.waitForURL('**/#semana');await p.locator('#semana').waitFor();return;
 }
 if(d.startsWith('hub.')){
  const b=p.getByRole('button',{name:/Documentos da unidade/i}).first();await b.waitFor();const antes=await b.getAttribute('aria-expanded');
  assert.ok(['true','false'].includes(antes));await b.click();
  await p.waitForFunction(a=>[...document.querySelectorAll('button[aria-expanded]')].some(b=>/Documentos da unidade/i.test(b.textContent)&&b.getAttribute('aria-expanded')!==a),antes);return;
 }
 if(d.startsWith('medpanel.')){
  const b=p.getByRole('button',{name:/mostrar ou esconder o painel/i}).first();await b.waitFor();const antes=await b.getAttribute('aria-pressed');assert.ok(['true','false'].includes(antes));
  await b.click();await p.waitForFunction(a=>[...document.querySelectorAll('button[aria-label]')].some(b=>/mostrar ou esconder o painel/i.test(b.getAttribute('aria-label'))&&b.getAttribute('aria-pressed')!==a),antes);return;
 }
 if(d.startsWith('escriba.')){
  // A lista de achados vem vazia no HTML: só o programa da página a preenche, depois de montar a demonstração, a errata e o resumo.
  // A palavra é a primeira que a própria página sugere, para uma troca de exemplo não virar alarme falso.
  const palavra=(await p.getByRole('group',{name:'Sugestões de busca'}).getByRole('button').first().innerText()).trim();assert.ok(palavra);
  await p.locator('#pesquisa').fill(palavra);
  await p.waitForFunction(t=>{const falas=[...document.querySelectorAll('#achados li')];return falas.length>0&&falas.every(f=>f.querySelector('mark')?.textContent.toLowerCase()===t);},palavra.toLowerCase());return;
 }
 if(d.startsWith('rcog.')){
  // Os fatores não estão no HTML: só o programa da página os monta, cada um com o seu peso escrito ao lado.
  // Dois de pesos diferentes, para a conta certa não ser confundida com a de quem só conta quantos foram marcados.
  const fatores=p.locator('#app label:has(input[type="checkbox"])');await fatores.first().waitFor();
  const pesos=await fatores.evaluateAll(l=>l.map(f=>f.querySelector('input').disabled?0:Number(f.querySelector('.weight')?.textContent)||0));
  const um=pesos.findIndex(n=>n>0),outro=pesos.findIndex(n=>n>0&&n!==pesos[um]);assert.ok(um>=0&&outro>=0);
  const soma=n=>p.waitForFunction(n=>document.querySelector('#total')?.textContent.trim()===String(n),n);
  await fatores.nth(um).locator('input').check();await soma(pesos[um]);
  await fatores.nth(outro).locator('input').check();await soma(pesos[um]+pesos[outro]);
  await p.locator('#clear').click();await soma(0);assert.equal(await fatores.locator('input:checked').count(),0);return;
 }
 // Site sem jornada não passa por certo só porque a página abriu.
 assert.fail('Site sem jornada: '+d);
}
async function executar(b,dominio,descricao,observar,opcoesDoRunner={}){
 for(let i=1;i<=2;i++){
  const inicio=Date.now();let http=null,carregou=false;const perfil={viewport:{width:1280,height:840},locale:'pt-BR',timezoneId:'America/Sao_Paulo',serviceWorkers:'block',reducedMotion:'reduce'};
  const contexto=b.contextoParaJornada?await b.contextoParaJornada(perfil,{dominio,tentativa:i}):await b.newContext(perfil);
  try{
   const p=await contexto.newPage();p.setDefaultTimeout(opcoesDoRunner.acaoMs??7500);p.setDefaultNavigationTimeout(opcoesDoRunner.navegacaoMs??12000);
   await p.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url());
    if(!['GET','HEAD'].includes(r.method())||u.origin!=='https://'+dominio||['image','media','font'].includes(r.resourceType()))return route.abort();
    return route.continue();
   });
   const resp=await p.goto('https://'+dominio+'/',{waitUntil:'domcontentloaded'});http=resp?.status()??null;if(!resp?.ok())throw Error('HTTP');
   carregou=true;
   if(opcoesDoRunner.esperarCarregamento)await p.waitForLoadState('load',{timeout:opcoesDoRunner.navegacaoMs??12000});
   await fazer(p,dominio);
   return {dominio,descricao,estado:'operacional',tentativas:i,http,latenciaMs:Date.now()-inicio,motivo:'A jornada de teste terminou com o resultado esperado.'};
  }catch(e){
   if(observar)observar({dominio,tentativa:i,http,carregou,saudavel:contexto.saudavel?.()===true,erro:e});
   if(process.env.FAROL_DIAGNOSTICO==='1')console.error(dominio,i,e.message.split('\n').slice(0,4).join(' '));
   if(i===2)return {dominio,descricao,estado:carregou?'degradado':'indisponivel',tentativas:2,http,latenciaMs:Date.now()-inicio,
    motivo:carregou?'O site abriu, mas a jornada não chegou ao resultado esperado em duas tentativas.':'A página inicial não respondeu corretamente em duas tentativas.'};
  }finally{await contexto.close();}
  await aguardar(1200);
 }
}
// A mesma lista e as mesmas jornadas são usadas pelo GitHub Actions e pela reserva.
async function rodarJornadas(b,concorrencia=4,observar,opcoesDoRunner={}) {
 const resultados=[];
 for(let i=0;i<alvos.length;i+=concorrencia)
   resultados.push(...await Promise.all(alvos.slice(i,i+concorrencia).map(([d,t])=>executar(b,d,t,observar,opcoesDoRunner).then(r=>{opcoesDoRunner.concluida?.(r);return r;}))));
 return resultados;
}
module.exports={alvos,rodarJornadas};
if(require.main===module)(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME_BIN||'/usr/bin/google-chrome',headless:true});
 try{
  const resultados=await rodarJornadas(b);
  const rel={id:(process.env.GITHUB_RUN_ID||'local')+':'+(process.env.GITHUB_RUN_ATTEMPT||'1'),em:Date.now(),resultados};
  await fs.writeFile(process.argv[2]||'farol-resultado.json',JSON.stringify(rel,null,2));console.log(resultados.map(x=>x.dominio+' · '+x.estado).join('\n'));
 }finally{await b.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
